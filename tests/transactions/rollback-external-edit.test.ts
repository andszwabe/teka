import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpsDb } from '../../src/core/db/ops-db';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter, type PlatformAdapter } from '../../src/core/platform';
import {
  RollbackConflictError,
  WalTransactionEngine,
  type TxOpInput,
} from '../../src/core/transactions/tx-engine';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const EXTERNAL = Buffer.from('bytes saved by another program');

describe('P-3: rollback undoes only what TEKA committed and nobody changed since', () => {
  let tmpRoot: string;
  let archive: string;
  let backupRoot: string;
  let exiftool: PersistentExifToolEngine;
  let platform: PlatformAdapter;
  let ops: OpsDb;
  let engine: WalTransactionEngine;

  beforeAll(() => {
    exiftool = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await exiftool.close();
  });

  beforeEach(() => {
    tmpRoot = createTempDir('teka-rollback-external-');
    archive = path.join(tmpRoot, 'archive');
    backupRoot = path.join(tmpRoot, 'cache', 'backup');
    fs.mkdirSync(archive, { recursive: true });
    platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache'),
      configBaseDirOverride: path.join(tmpRoot, 'config'),
    });
    ops = new OpsDb(path.join(tmpRoot, 'ops.sqlite'));
    engine = new WalTransactionEngine({
      ops,
      platform,
      exiftool,
      stagingRootDir: path.join(tmpRoot, 'cache', 'staging'),
      backupRootDir: backupRoot,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ops.close();
    cleanupTempDir(tmpRoot);
  });

  async function makeJpeg(name: string, red: number): Promise<{ file: string; bytes: Buffer }> {
    const file = path.join(archive, name);
    await sharp({
      create: { width: 80, height: 60, channels: 3, background: { r: red, g: 90, b: 120 } },
    })
      .jpeg()
      .toFile(file);
    return { file, bytes: fs.readFileSync(file) };
  }

  const writeOp = (file: string): TxOpInput => ({
    opType: 'exif_args_write',
    sourcePath: file,
    targetPath: file,
    args: ['-XMP-dc:Title=Written by TEKA'],
    operation: 'metadata_write',
  });

  function stage(name: string, content: string): string {
    const staged = path.join(tmpRoot, 'cache', 'staging', 'ingest-test', name);
    fs.mkdirSync(path.dirname(staged), { recursive: true });
    fs.writeFileSync(staged, content);
    return staged;
  }

  const commitOp = (name: string, content: string): TxOpInput => {
    const staged = stage(name, content);
    return {
      opType: 'commit_staged',
      sourcePath: staged,
      targetPath: path.join(archive, name),
      stagingPath: staged,
    };
  };

  function pendingTxId(): string {
    const pending = engine.listPendingRecoveryTransactions();
    expect(pending).toHaveLength(1);
    return pending[0].txId;
  }

  async function rollbackConflict(txId: string): Promise<RollbackConflictError> {
    const err = await engine.recoverTransaction(txId, 'rollback').then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(RollbackConflictError);
    return err as RollbackConflictError;
  }

  const backupContents = (txId: string): Buffer[] =>
    fs
      .readdirSync(path.join(backupRoot, txId))
      .map((name) => fs.readFileSync(path.join(backupRoot, txId, name)));

  it('keeps the external save the commit guard refused to overwrite, and its backup', async () => {
    const a = await makeJpeg('a.jpg', 10);
    const b = await makeJpeg('b.jpg', 200);
    const realReplace = platform.coordinatedReplace.bind(platform);
    vi.spyOn(platform, 'coordinatedReplace').mockImplementation(async (staged, target) => {
      await realReplace(staged, target);
      // Another program saves b.jpg between its staging and its commit.
      if (target === a.file) fs.writeFileSync(b.file, EXTERNAL);
    });
    await expect(engine.execute('metadata_save', [writeOp(a.file), writeOp(b.file)])).rejects.toThrow();
    vi.restoreAllMocks();

    const txId = pendingTxId();
    const conflict = await rollbackConflict(txId);

    expect(conflict.conflicts).toEqual([expect.stringContaining('b.jpg')]);
    expect(conflict.backupDir).toBe(path.join(backupRoot, txId));
    expect(fs.readFileSync(b.file).equals(EXTERNAL)).toBe(true);
    expect(fs.readFileSync(a.file).equals(a.bytes)).toBe(true);
    expect(backupContents(txId).some((bytes) => bytes.equals(b.bytes))).toBe(true);
    // The rollback is settled: the archive is not locked behind a conflict nobody can resolve.
    expect(engine.listPendingRecoveryTransactions()).toEqual([]);
    expect(engine.listRecentTransactions(1)[0]).toMatchObject({
      state: 'ROLLED_BACK',
      errorMessage: expect.stringContaining('b.jpg'),
    });
  });

  it('keeps an edit made to a committed file between the crash and the rollback', async () => {
    const a = await makeJpeg('a.jpg', 10);
    const b = await makeJpeg('b.jpg', 200);
    await expect(
      engine.execute('metadata_save', [writeOp(a.file), writeOp(b.file)], {
        simulateCrashAt: 'mid_committing',
      }),
    ).rejects.toThrow(/SIMULATED_CRASH/);
    fs.writeFileSync(a.file, EXTERNAL);

    const txId = pendingTxId();
    await rollbackConflict(txId);

    expect(fs.readFileSync(a.file).equals(EXTERNAL)).toBe(true);
    expect(fs.readFileSync(b.file).equals(b.bytes)).toBe(true);
    expect(backupContents(txId).some((bytes) => bytes.equals(a.bytes))).toBe(true);
  });

  it('restores an unchanged committed file and removes the backup', async () => {
    const a = await makeJpeg('a.jpg', 10);
    const b = await makeJpeg('b.jpg', 200);
    await expect(
      engine.execute('metadata_save', [writeOp(a.file), writeOp(b.file)], {
        simulateCrashAt: 'mid_committing',
      }),
    ).rejects.toThrow(/SIMULATED_CRASH/);
    expect(fs.readFileSync(a.file).equals(a.bytes)).toBe(false);

    const txId = pendingTxId();
    await engine.recoverTransaction(txId, 'rollback');

    expect(fs.readFileSync(a.file).equals(a.bytes)).toBe(true);
    expect(fs.readFileSync(b.file).equals(b.bytes)).toBe(true);
    expect(fs.existsSync(path.join(backupRoot, txId))).toBe(false);
  });

  it.each(['somebody else', 'second'])(
    'never deletes or overwrites a file at an import target it did not write (%j)',
    async (foreign) => {
      // 'second' is byte-identical to the staged file: equal bytes alone do not prove authorship.
      const ops = [commitOp('one.txt', 'first'), commitOp('two.txt', 'second')];
      const target = path.join(archive, 'two.txt');
      const realReplace = platform.coordinatedReplace.bind(platform);
      vi.spyOn(platform, 'coordinatedReplace').mockImplementationOnce(async (staged, dst) => {
        await realReplace(staged, dst);
        fs.writeFileSync(target, foreign);
      });
      await expect(engine.execute('ingest', ops)).rejects.toThrow(/Refusing to commit over/);

      const txId = pendingTxId();
      if (foreign !== 'second') {
        await expect(engine.recoverTransaction(txId, 'resume')).rejects.toThrow(/Recovery conflict/);
        expect(fs.readFileSync(target, 'utf8')).toBe(foreign);
      }
      await rollbackConflict(txId);

      expect(fs.readFileSync(target, 'utf8')).toBe(foreign);
      expect(fs.existsSync(path.join(archive, 'one.txt'))).toBe(false);
    },
  );

  it('leaves a rename that never happened alone, with the edits made to its source', async () => {
    const a = await makeJpeg('a.jpg', 10);
    const b = await makeJpeg('b.jpg', 200);
    const renamed = (file: string): string => file.replace('.jpg', '-renamed.jpg');
    await expect(
      engine.execute(
        'shot_rename',
        [a, b].map(({ file }) => ({
          opType: 'rename' as const,
          sourcePath: file,
          targetPath: renamed(file),
        })),
        { simulateCrashAt: 'mid_committing' },
      ),
    ).rejects.toThrow(/SIMULATED_CRASH/);
    fs.writeFileSync(b.file, EXTERNAL);

    await engine.recoverTransaction(pendingTxId(), 'rollback');

    expect(fs.readFileSync(a.file).equals(a.bytes)).toBe(true);
    expect(fs.existsSync(renamed(a.file))).toBe(false);
    expect(fs.readFileSync(b.file).equals(EXTERNAL)).toBe(true);
  });
});
