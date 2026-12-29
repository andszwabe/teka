import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { PlatformAdapter } from '../platform/types';
import { VaultRootGuard } from '../vault/root-guard';
import { readOrCreateVaultId } from '../vault/vault-id';
import { INDEX_DB_FILE, resolveArchiveCachePaths, type ArchiveCachePaths } from './paths';
import { DamagedDatabaseError, openCheckedConnection, setAsideDatabase } from './sqlite-driver';

export const OPS_SCHEMA_VERSION = 2;

const OPS_JOURNAL_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS journal_entries (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  schema_version INTEGER NOT NULL,
  record_type TEXT NOT NULL,
  record_key TEXT,
  history_session_id TEXT,
  tx_id TEXT,
  document_id TEXT,
  timestamp TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  self_digest TEXT
);

CREATE INDEX IF NOT EXISTS idx_journal_entries_key
  ON journal_entries(record_key) WHERE record_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_journal_entries_session
  ON journal_entries(history_session_id, seq) WHERE history_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_journal_entries_tx
  ON journal_entries(tx_id) WHERE tx_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_journal_entries_doc
  ON journal_entries(document_id) WHERE document_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS journal_checkpoints (
  checkpoint_seq INTEGER PRIMARY KEY AUTOINCREMENT,
  history_session_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  record_count INTEGER NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ops_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

const OPS_SCHEMA_SQL = `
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
  -- P4 §2.5 step 1: history-eligible pre-commit facts (both raw snapshots, beforeStat, expected
  -- InstanceID, session/sequence/command). TRANSIENT RECOVERY SCRATCH only: cleared once the
  -- command marker is durable in journal_entries and the transaction is COMPLETED.
  -- The journal_entries table in ops.sqlite is the durable undo authority (D-148).
  journal_json TEXT,
  FOREIGN KEY (tx_id) REFERENCES batch_tx(tx_id) ON DELETE CASCADE
);

CREATE INDEX idx_tx_ops_tx ON tx_ops(tx_id, op_order);
${OPS_JOURNAL_SCHEMA_SQL}
`;

/** Supported older `ops.sqlite` schema versions that can be migrated to `OPS_SCHEMA_VERSION`. */
const UPGRADEABLE_OPS_SCHEMA_VERSIONS = new Set<number>([1]);

/**
 * Picks a non-existing sibling backup path (`ops.sqlite.pre-v<N>.bak`, then `ops.sqlite.pre-v<N>-2.bak`,
 * ...) so an earlier backup is never overwritten or deleted.
 */
function resolvePreUpgradeBackupPath(dbPath: string, fromVersion: number): string {
  const base = `${dbPath}.pre-v${fromVersion}`;
  let candidate = `${base}.bak`;
  for (let n = 2; fs.existsSync(candidate); n += 1) {
    candidate = `${base}-${n}.bak`;
  }
  return candidate;
}

/**
 * Creates a consistent pre-upgrade snapshot via SQLite `VACUUM INTO` outside any transaction.
 * Wraps errors in a plain `Error` (without a SQLite `code`) so `openCheckedConnection` aborts the
 * open/upgrade rather than treating a backup failure as database damage.
 */
function backupOpsBeforeUpgrade(db: Database.Database, fromVersion: number): string {
  const backupPath = resolvePreUpgradeBackupPath(db.name, fromVersion);
  try {
    db.prepare('VACUUM INTO ?').run(backupPath);
    return backupPath;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to create pre-upgrade backup of recovery record ${db.name} (schema v${fromVersion}) at ${backupPath}: ${detail}. Upgrade was aborted and the database was not modified.`,
      { cause: err },
    );
  }
}

/** Creates or upgrades the schema in `ops.sqlite`; refuses versions this build does not understand. */
function prepareOpsSchema(db: Database.Database): void {
  const initialVersion = Number(db.pragma('user_version', { simple: true }));
  if (
    !db.memory &&
    initialVersion > 0 &&
    initialVersion < OPS_SCHEMA_VERSION &&
    UPGRADEABLE_OPS_SCHEMA_VERSIONS.has(initialVersion)
  ) {
    backupOpsBeforeUpgrade(db, initialVersion);
  }

  db.transaction(() => {
    const version = Number(db.pragma('user_version', { simple: true }));
    if (version === OPS_SCHEMA_VERSION) return;
    if (version === 1) {
      db.exec(OPS_JOURNAL_SCHEMA_SQL);
      db.pragma(`user_version = ${OPS_SCHEMA_VERSION}`);
      return;
    }
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM sqlite_master').get() as { n: number };
    if (version !== 0 || n > 0) {
      throw new Error(
        `The recovery record ${db.name} has an unknown version (${version}); it was not changed.`,
      );
    }
    db.exec(OPS_SCHEMA_SQL);
    db.pragma(`user_version = ${OPS_SCHEMA_VERSION}`);
  }).immediate();
}

/**
 * The vault's local operations database (`<app data>/teka/archives/<vaultId>/ops.sqlite`):
 * crash-recovery state (`batch_tx`, `tx_ops`) plus the metadata undo/redo journal
 * (`journal_entries`, `journal_checkpoints`, `ops_meta` — D-148 exception to D-113).
 * Unlike the index beside it, nothing can rebuild it, so TEKA never deletes it. A damaged one is
 * set aside, and that copy blocks new writes until a person has dealt with it: it may hold an
 * interrupted write, and starting empty would quietly forget that.
 */
export class OpsDb {
  readonly db: Database.Database;
  readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    this.db = OpsDb.open(dbPath);
  }

  private static open(dbPath: string): Database.Database {
    try {
      return openCheckedConnection(dbPath, prepareOpsSchema);
    } catch (err) {
      if (!(err instanceof DamagedDatabaseError)) throw err;
      const asidePath = setAsideDatabase(dbPath, 'corrupt');
      console.warn(`[TEKA] Damaged recovery record set aside at ${asidePath}: ${err.message}`);
      return openCheckedConnection(dbPath, prepareOpsSchema);
    }
  }

  /**
   * Throws while a set-aside file that may describe an interrupted write lies beside this record: a
   * damaged recovery record, or an index from before schema 18 with an unfinished write in it. Read
   * from disk, so it outlives a restart; moving the file to another folder is what clears it.
   */
  assertNoUnresolvedRecord(): void {
    const dir = path.dirname(this.dbPath);
    const names = fs.readdirSync(dir).filter((name) => !/-(wal|shm)$/.test(name));
    const damaged = names.find((name) => name.startsWith(`${path.basename(this.dbPath)}-corrupt-`));
    if (damaged) {
      throw new Error(
        `The recovery record of this archive was damaged and is kept at ${path.join(dir, damaged)}. ` +
          'It may describe an interrupted write, so nothing was written. Check the most recently changed ' +
          'files, then move that record to another folder to allow writing again.',
      );
    }
    const interrupted = names.find((name) => name.startsWith(`${INDEX_DB_FILE}-interrupted-`));
    if (interrupted) {
      throw new Error(
        'An earlier version of TEKA was interrupted while writing to this archive. Its record is kept at ' +
          `${path.join(dir, interrupted)}. This version cannot finish or undo that write, so nothing was ` +
          'written. Check the most recently changed files, then move that record to another folder to ' +
          'allow writing again.',
      );
    }
  }

  close(): void {
    this.db.close();
  }
}

/**
 * Opens a vault's recovery record without opening the vault, keyed exactly as `openArchive` keys it, so
 * a transaction recorded here is the one the app offers to recover.
 */
export function openVaultOps(
  platform: PlatformAdapter,
  vaultRoot: string,
): { ops: OpsDb; paths: ArchiveCachePaths; guard: VaultRootGuard } {
  const vaultId = readOrCreateVaultId(vaultRoot);
  const guard = new VaultRootGuard(vaultRoot, vaultId, { platform });
  const paths = resolveArchiveCachePaths(platform.getCacheBaseDir(), vaultRoot, {
    dataBaseDir: platform.getDataBaseDir(),
    vaultId,
  });
  return { ops: new OpsDb(paths.opsDbPath), paths, guard };
}
