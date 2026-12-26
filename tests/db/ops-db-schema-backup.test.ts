import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { OPS_SCHEMA_VERSION, OpsDb } from '../../src/core/db/ops-db';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const V1_SCHEMA_SQL = `
CREATE TABLE batch_tx (
  tx_id TEXT PRIMARY KEY,
  tx_type TEXT NOT NULL,
  state TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  staging_dir TEXT,
  backup_dir TEXT,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE tx_ops (
  op_id TEXT PRIMARY KEY,
  tx_id TEXT NOT NULL,
  op_order INTEGER NOT NULL,
  op_type TEXT NOT NULL,
  source_path TEXT NOT NULL,
  target_path TEXT NOT NULL,
  staging_path TEXT,
  backup_path TEXT,
  expected_instance_id TEXT,
  status TEXT NOT NULL,
  error_message TEXT,
  journal_json TEXT,
  FOREIGN KEY (tx_id) REFERENCES batch_tx(tx_id) ON DELETE CASCADE
);
INSERT INTO batch_tx VALUES ('tx-v1', 'metadata_save', 'COMMITTING', '{"note":"pre-upgrade"}', NULL, NULL, NULL, 100, 101);
INSERT INTO tx_ops VALUES ('op-1', 'tx-v1', 0, 'write_xmp', '/a.tif', '/a.tif', NULL, NULL, 'inst-1', 'PENDING', NULL, '{"k":"v"}');
PRAGMA user_version = 1;
`;

function seedV1OpsDb(dbPath: string): void {
  const legacy = new Database(dbPath);
  try {
    legacy.exec(V1_SCHEMA_SQL);
  } finally {
    legacy.close();
  }
}

function readTableNames(db: Database.Database): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{
      name: string;
    }>
  ).map((r) => r.name);
}

describe('OpsDb pre-upgrade schema backup', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      // Restore write permission in case a failure-path test left a directory read-only.
      try {
        fs.chmodSync(dir, 0o755);
      } catch {
        // Ignore if already removed.
      }
      cleanupTempDir(dir);
    }
  });

  function makeDir(tag: string): string {
    const dir = createTempDir(`teka-ops-backup-${tag}-`);
    dirs.push(dir);
    return dir;
  }

  it('creates a consistent v1 backup via VACUUM INTO before upgrading to v2', () => {
    const dir = makeDir('v1-to-v2');
    const dbPath = path.join(dir, 'ops.sqlite');
    seedV1OpsDb(dbPath);

    const ops = new OpsDb(dbPath);
    try {
      expect(ops.db.pragma('user_version', { simple: true })).toBe(OPS_SCHEMA_VERSION);
      expect(readTableNames(ops.db)).toEqual(
        expect.arrayContaining([
          'batch_tx',
          'tx_ops',
          'journal_entries',
          'journal_checkpoints',
          'ops_meta',
        ]),
      );
      expect(ops.db.prepare('SELECT tx_id, state, payload_json FROM batch_tx').all()).toEqual([
        { tx_id: 'tx-v1', state: 'COMMITTING', payload_json: '{"note":"pre-upgrade"}' },
      ]);
      // Backup sibling must not trip unresolved-record checks.
      expect(() => ops.assertNoUnresolvedRecord()).not.toThrow();
    } finally {
      ops.close();
    }

    const backupPath = `${dbPath}.pre-v1.bak`;
    expect(fs.existsSync(backupPath)).toBe(true);

    const backup = new Database(backupPath, { readonly: true });
    try {
      expect(backup.pragma('user_version', { simple: true })).toBe(1);
      const backupTables = readTableNames(backup);
      expect(backupTables).toEqual(['batch_tx', 'tx_ops']);
      expect(backup.prepare('SELECT tx_id, state, payload_json FROM batch_tx').all()).toEqual([
        { tx_id: 'tx-v1', state: 'COMMITTING', payload_json: '{"note":"pre-upgrade"}' },
      ]);
      expect(backup.prepare('SELECT op_id, tx_id, journal_json FROM tx_ops').all()).toEqual([
        { op_id: 'op-1', tx_id: 'tx-v1', journal_json: '{"k":"v"}' },
      ]);
    } finally {
      backup.close();
    }
  });

  it('captures committed WAL frames in the pre-upgrade backup', () => {
    const dir = makeDir('wal-frames');
    const dbPath = path.join(dir, 'ops.sqlite');
    seedV1OpsDb(dbPath);

    const writer = new Database(dbPath);
    const reader = new Database(dbPath, { readonly: true });
    try {
      writer.pragma('journal_mode = WAL');
      writer.pragma('wal_autocheckpoint = 0');
      // Pin a read snapshot so the new WAL frame is not checkpointed into the main file.
      reader.prepare('SELECT COUNT(*) FROM batch_tx').get();
      writer.exec(
        "INSERT INTO batch_tx VALUES ('tx-wal-only', 'rename', 'PLANNED', '{}', NULL, NULL, NULL, 200, 201);",
      );
      writer.close();

      const ops = new OpsDb(dbPath);
      try {
        expect(ops.db.pragma('user_version', { simple: true })).toBe(OPS_SCHEMA_VERSION);
      } finally {
        ops.close();
      }
    } finally {
      if (writer.open) writer.close();
      reader.close();
    }

    const backup = new Database(`${dbPath}.pre-v1.bak`, { readonly: true });
    try {
      expect(backup.pragma('user_version', { simple: true })).toBe(1);
      expect(backup.prepare('SELECT tx_id FROM batch_tx ORDER BY tx_id').all()).toEqual([
        { tx_id: 'tx-v1' },
        { tx_id: 'tx-wal-only' },
      ]);
    } finally {
      backup.close();
    }
  });

  it('never overwrites an existing backup and picks the next numeric suffix', () => {
    const dir = makeDir('collision');
    const dbPath = path.join(dir, 'ops.sqlite');
    seedV1OpsDb(dbPath);

    const firstBackup = `${dbPath}.pre-v1.bak`;
    const secondBackup = `${dbPath}.pre-v1-2.bak`;
    fs.writeFileSync(firstBackup, 'earlier backup 1');
    fs.writeFileSync(secondBackup, 'earlier backup 2');

    const ops = new OpsDb(dbPath);
    try {
      expect(ops.db.pragma('user_version', { simple: true })).toBe(OPS_SCHEMA_VERSION);
    } finally {
      ops.close();
    }

    expect(fs.readFileSync(firstBackup, 'utf8')).toBe('earlier backup 1');
    expect(fs.readFileSync(secondBackup, 'utf8')).toBe('earlier backup 2');

    const thirdBackup = `${dbPath}.pre-v1-3.bak`;
    expect(fs.existsSync(thirdBackup)).toBe(true);
    const backup = new Database(thirdBackup, { readonly: true });
    try {
      expect(backup.pragma('user_version', { simple: true })).toBe(1);
      expect(backup.prepare('SELECT tx_id FROM batch_tx').all()).toEqual([{ tx_id: 'tx-v1' }]);
    } finally {
      backup.close();
    }
  });

  it('skips backup for a fresh database and for an already-current database', () => {
    const dir = makeDir('fresh-and-current');
    const dbPath = path.join(dir, 'ops.sqlite');

    const first = new OpsDb(dbPath);
    expect(first.db.pragma('user_version', { simple: true })).toBe(OPS_SCHEMA_VERSION);
    first.close();

    const second = new OpsDb(dbPath);
    expect(second.db.pragma('user_version', { simple: true })).toBe(OPS_SCHEMA_VERSION);
    second.close();

    const bakFiles = fs.readdirSync(dir).filter((name) => name.includes('.bak'));
    expect(bakFiles).toEqual([]);
  });

  it('skips backup and refuses unknown future schema versions', () => {
    const dir = makeDir('unknown-version');
    const dbPath = path.join(dir, 'ops.sqlite');
    const future = new Database(dbPath);
    future.pragma('user_version = 99');
    future.close();

    expect(() => new OpsDb(dbPath)).toThrow(/unknown version \(99\)/);
    expect(fs.readdirSync(dir).filter((name) => name.includes('.bak'))).toEqual([]);

    const check = new Database(dbPath, { readonly: true });
    try {
      expect(check.pragma('user_version', { simple: true })).toBe(99);
    } finally {
      check.close();
    }
  });

  it.skipIf(typeof process.getuid !== 'function' || process.getuid() === 0)(
    'aborts the upgrade without modifying ops.sqlite when backup creation fails',
    () => {
      const dir = makeDir('backup-fail');
      const dbPath = path.join(dir, 'ops.sqlite');
      seedV1OpsDb(dbPath);

      // Keep WAL/SHM files present so openSqliteConnection succeeds while creating a new backup file fails.
      const holder = new Database(dbPath);
      try {
        holder.pragma('journal_mode = WAL');
        holder.pragma('synchronous = FULL');
        holder.prepare('SELECT COUNT(*) FROM batch_tx').get();
        fs.chmodSync(dir, 0o555);

        expect(() => new OpsDb(dbPath)).toThrow(/Failed to create pre-upgrade backup/);
      } finally {
        fs.chmodSync(dir, 0o755);
        holder.close();
      }

      const files = fs.readdirSync(dir);
      expect(files.filter((name) => name.includes('-corrupt-'))).toEqual([]);
      expect(files.filter((name) => name.includes('.bak'))).toEqual([]);

      const check = new Database(dbPath, { readonly: true });
      try {
        expect(check.pragma('user_version', { simple: true })).toBe(1);
        expect(readTableNames(check)).toEqual(['batch_tx', 'tx_ops']);
        expect(check.prepare('SELECT tx_id FROM batch_tx').all()).toEqual([{ tx_id: 'tx-v1' }]);
      } finally {
        check.close();
      }
    },
  );
});
