import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import type { CacheDb } from '../../src/core/db/database';
import { resolveArchiveCachePaths } from '../../src/core/db/paths';
import { SCHEMA_VERSION } from '../../src/core/db/schema';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { TxOpInput, WalTransactionEngine } from '../../src/core/transactions/tx-engine';
import { readVaultId } from '../../src/core/vault/vault-id';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

/**
 * The index can be damaged, outdated or deleted at any time and the vault still opens; the record of
 * an interrupted write lives in `ops.sqlite` and survives all three (docs/71).
 */
describe('Disposable index, durable recovery record', () => {
  let tmpRoot: string;
  let exiftool: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-disposable-index-');
    exiftool = new PersistentExifToolEngine({ maxWorkers: 1 });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await exiftool.close();
    cleanupTempDir(tmpRoot);
  });

  const internals = (svc: ArchiveService) =>
    svc as unknown as { db: CacheDb; txEngine: WalTransactionEngine };

  function derivedRows(svc: ArchiveService): unknown {
    const { db } = internals(svc);
    return {
      files: db.getAllFiles().map((file) => ({ ...file, indexedAt: 0 })),
      artworks: db.getAllArtworkRows(),
      fileArtworks: db.getAllFileArtworkLinks(),
      events: db.getAllEventRows(),
    };
  }

  /** A vault that was opened, scanned and closed, with what its index held. */
  async function scannedVault(name: string) {
    const vault = path.join(tmpRoot, name, 'vault');
    const files = ['fog_40x30cm', 'harbour_50x60cm'].map((work) =>
      path.join(vault, '2026', work, `${work}_web_crop.jpg`),
    );
    for (const [i, file] of files.entries()) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, await makeJpegBuffer(160, 120, { r: 60 + i * 90, g: 90, b: 120 }));
    }
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, name, 'cache'),
      configBaseDirOverride: path.join(tmpRoot, name, 'config'),
    });
    const open = async (): Promise<ArchiveService> => {
      const svc = new ArchiveService(platform, exiftool);
      await svc.openArchive(vault);
      return svc;
    };
    const svc = await open();
    const before = derivedRows(svc);
    expect(internals(svc).db.getAllArtworkRows()).toHaveLength(2);
    await svc.closeArchive();

    const paths = resolveArchiveCachePaths(platform.getCacheBaseDir(), vault, {
      dataBaseDir: platform.getDataBaseDir(),
      vaultId: readVaultId(vault),
    });
    const setAside = (dbPath: string, label: string): string[] =>
      fs
        .readdirSync(path.dirname(dbPath))
        .filter((entry) => entry.startsWith(`${path.basename(dbPath)}-${label}-`))
        .filter((entry) => !/-(wal|shm)$/.test(entry))
        .map((entry) => path.join(path.dirname(dbPath), entry));
    return { vault, files, open, before, paths, setAside };
  }

  const writeOps = (files: string[]): TxOpInput[] =>
    files.map((file) => ({
      opType: 'exif_args_write',
      sourcePath: file,
      targetPath: file,
      args: ['-XMP-dc:Title=Written by TEKA'],
      operation: 'metadata_write',
    }));

  it.each([
    ['header', 0],
    ['inner pages', 4096],
  ])('opens a vault whose index has damaged %s, keeps the damaged file and rebuilds', async (_, from) => {
    const ctx = await scannedVault(`corrupt-${from}`);
    const bytes = fs.readFileSync(ctx.paths.dbPath);
    bytes.fill(0xa5, from, bytes.length);
    fs.writeFileSync(ctx.paths.dbPath, bytes);

    const svc = await ctx.open();
    try {
      expect(derivedRows(svc)).toEqual(ctx.before);
      const kept = ctx.setAside(ctx.paths.dbPath, 'corrupt');
      expect(kept).toHaveLength(1);
      expect(fs.readFileSync(kept[0]).equals(bytes)).toBe(true);
    } finally {
      await svc.closeArchive();
    }
  });

  it('sets an index of another schema version aside and rebuilds', async () => {
    const ctx = await scannedVault('outdated');
    const setVersion = "UPDATE meta SET value = '17' WHERE key = 'schema_version'";
    const old = new Database(ctx.paths.dbPath);
    old.prepare(setVersion).run();
    old.close();

    const svc = await ctx.open();
    try {
      expect(derivedRows(svc)).toEqual(ctx.before);
      expect(internals(svc).db.getMeta('schema_version')).toBe(String(SCHEMA_VERSION));
    } finally {
      await svc.closeArchive();
    }
    const kept = ctx.setAside(ctx.paths.dbPath, 'old');
    expect(kept).toHaveLength(1);
    const keptDb = new Database(kept[0], { readonly: true });
    try {
      expect(keptDb.prepare('SELECT COUNT(*) AS n FROM files').get()).toEqual({ n: 2 });
    } finally {
      keptDb.close();
    }

    // The rebuilt index is current: the next open keeps it.
    await (await ctx.open()).closeArchive();
    expect(ctx.setAside(ctx.paths.dbPath, 'old')).toHaveLength(1);
  });

  it('keeps the recovery record outside the vault and out of the index', async () => {
    const ctx = await scannedVault('location');
    expect(fs.existsSync(ctx.paths.opsDbPath)).toBe(true);
    expect(path.basename(path.dirname(ctx.paths.opsDbPath))).toBe(readVaultId(ctx.vault));
    expect(path.relative(ctx.vault, ctx.paths.opsDbPath).startsWith('..')).toBe(true);
    const inVault = fs.readdirSync(ctx.vault, { recursive: true }).map(String);
    expect(inVault.filter((entry) => entry.includes('.sqlite'))).toEqual([]);

    const svc = await ctx.open();
    try {
      const { tables } = svc.getDatabaseDiagnostics();
      expect(tables).not.toContain('batch_tx');
      expect(tables).not.toContain('tx_ops');
    } finally {
      await svc.closeArchive();
    }
  });

  it('still offers an interrupted write for recovery after the index was deleted', async () => {
    const ctx = await scannedVault('pending');
    const originals = ctx.files.map((file) => fs.readFileSync(file));
    const crashed = await ctx.open();
    await expect(
      internals(crashed).txEngine.execute('metadata_save', writeOps(ctx.files), {
        simulateCrashAt: 'mid_committing',
      }),
    ).rejects.toThrow(/SIMULATED_CRASH/);
    await crashed.closeArchive();
    expect(fs.readFileSync(ctx.files[0]).equals(originals[0])).toBe(false);

    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${ctx.paths.dbPath}${suffix}`, { force: true });
    }

    const svc = await ctx.open();
    try {
      const { txEngine } = internals(svc);
      const pending = txEngine.listPendingRecoveryTransactions();
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ txType: 'metadata_save', opCount: 2, doneCount: 1 });
      await txEngine.recoverTransaction(pending[0].txId, 'rollback');
      expect(ctx.files.map((file, i) => fs.readFileSync(file).equals(originals[i]))).toEqual([
        true,
        true,
      ]);
    } finally {
      await svc.closeArchive();
    }
  });

  /** Turns the index into one from before schema 18, whose own `batch_tx` holds one write in `state`. */
  function makePreV18Index(dbPath: string, state: string): void {
    const old = new Database(dbPath);
    old.exec(`CREATE TABLE batch_tx (
      tx_id TEXT PRIMARY KEY, tx_type TEXT NOT NULL, state TEXT NOT NULL, payload_json TEXT NOT NULL,
      staging_dir TEXT, backup_dir TEXT, error_message TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    )`);
    old.prepare("INSERT INTO batch_tx VALUES ('tx-old', 'metadata_save', ?, '{}', NULL, NULL, NULL, 1, 1)").run(state);
    old.prepare("UPDATE meta SET value = '17' WHERE key = 'schema_version'").run();
    old.close();
  }

  it('refuses writes after setting aside an old index with an unfinished write, until it is moved away', async () => {
    const ctx = await scannedVault('old-interrupted');
    makePreV18Index(ctx.paths.dbPath, 'COMMITTING');

    // Twice: the refusal must outlive a restart, when the index is already a current one.
    for (let round = 0; round < 2; round += 1) {
      const svc = await ctx.open();
      try {
        expect(derivedRows(svc)).toEqual(ctx.before);
        const kept = ctx.setAside(ctx.paths.dbPath, 'interrupted');
        expect(kept).toHaveLength(1);
        const error = await internals(svc)
          .txEngine.execute('metadata_save', writeOps(ctx.files))
          .then(() => null, (err: Error) => err);
        expect(error?.message).toContain('interrupted while writing to this archive');
        expect(error?.message).toContain(kept[0]);
      } finally {
        await svc.closeArchive();
      }
    }
    const [kept] = ctx.setAside(ctx.paths.dbPath, 'interrupted');
    const keptDb = new Database(kept, { readonly: true });
    try {
      expect(keptDb.prepare('SELECT tx_id, state FROM batch_tx').all()).toEqual([
        { tx_id: 'tx-old', state: 'COMMITTING' },
      ]);
    } finally {
      keptDb.close();
    }

    fs.renameSync(kept, path.join(tmpRoot, 'old-interrupted', 'checked.sqlite'));
    const svc = await ctx.open();
    try {
      const result = await internals(svc).txEngine.execute('metadata_save', writeOps(ctx.files));
      expect(result.opsCompleted).toBe(2);
    } finally {
      await svc.closeArchive();
    }
  });

  it('does not block writes for an old index whose writes all finished', async () => {
    const ctx = await scannedVault('old-finished');
    makePreV18Index(ctx.paths.dbPath, 'COMPLETED');
    const svc = await ctx.open();
    try {
      expect(ctx.setAside(ctx.paths.dbPath, 'old')).toHaveLength(1);
      expect(ctx.setAside(ctx.paths.dbPath, 'interrupted')).toEqual([]);
      const result = await internals(svc).txEngine.execute('metadata_save', writeOps(ctx.files));
      expect(result.opsCompleted).toBe(2);
    } finally {
      await svc.closeArchive();
    }
  });

  it('keeps a damaged recovery record and refuses writes until it is moved away', async () => {
    const ctx = await scannedVault('damaged-ops');
    const damaged = Buffer.alloc(8192, 0xa5);
    fs.writeFileSync(ctx.paths.opsDbPath, damaged);

    // Twice: the refusal must outlive a restart, when the new recovery record is already in place.
    for (let round = 0; round < 2; round += 1) {
      const svc = await ctx.open();
      try {
        expect(derivedRows(svc)).toEqual(ctx.before);
        await expect(
          internals(svc).txEngine.execute('metadata_save', writeOps(ctx.files)),
        ).rejects.toThrow(/recovery record of this archive was damaged/);
      } finally {
        await svc.closeArchive();
      }
    }
    const kept = ctx.setAside(ctx.paths.opsDbPath, 'corrupt');
    expect(kept).toHaveLength(1);
    expect(fs.readFileSync(kept[0]).equals(damaged)).toBe(true);

    fs.renameSync(kept[0], path.join(tmpRoot, 'damaged-ops', 'checked.sqlite'));
    const svc = await ctx.open();
    try {
      const result = await internals(svc).txEngine.execute('metadata_save', writeOps(ctx.files));
      expect(result.opsCompleted).toBe(2);
    } finally {
      await svc.closeArchive();
    }
  });
});
