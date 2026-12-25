import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpsDb } from '../../src/core/db/ops-db';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter, type PlatformAdapter } from '../../src/core/platform';
import { WalTransactionEngine, type TxOpInput } from '../../src/core/transactions/tx-engine';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

/** S-7: a move never replaces what is at its destination, on commit, on resume or on rollback. */
describe('A move never replaces its destination', () => {
  let root: string;
  let archive: string;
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
    root = createTempDir('teka-move-destination-');
    archive = path.join(root, 'archive');
    for (const name of ['one', 'two']) {
      fs.mkdirSync(path.join(archive, name), { recursive: true });
      fs.writeFileSync(path.join(archive, name, 'file.txt'), name);
      fs.writeFileSync(path.join(archive, `${name}.txt`), name);
    }
    platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(root, 'cache'),
      configBaseDirOverride: path.join(root, 'config'),
    });
    ops = new OpsDb(path.join(root, 'ops.sqlite'));
    engine = new WalTransactionEngine({
      ops,
      platform,
      exiftool,
      stagingRootDir: path.join(root, 'cache', 'staging'),
      backupRootDir: path.join(root, 'cache', 'backup'),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ops.close();
    cleanupTempDir(root);
  });

  const at = (...parts: string[]): string => path.join(archive, ...parts);
  const read = (...parts: string[]): string => fs.readFileSync(at(...parts), 'utf8');
  const pendingTxId = (): string => engine.listPendingRecoveryTransactions()[0].txId;

  const opsFor = (opType: 'rename' | 'rename_dir'): TxOpInput[] => {
    const ext = opType === 'rename' ? '.txt' : '';
    return ['one', 'two'].map((name) => ({
      opType,
      sourcePath: at(`${name}${ext}`),
      targetPath: at(`${name}-new${ext}`),
    }));
  };
  const destination = (opType: 'rename' | 'rename_dir'): string[] =>
    opType === 'rename' ? ['two-new.txt'] : ['two-new', 'file.txt'];
  const source = (opType: 'rename' | 'rename_dir'): string[] =>
    opType === 'rename' ? ['two.txt'] : ['two', 'file.txt'];

  function occupy(opType: 'rename' | 'rename_dir'): void {
    const file = at(...destination(opType));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'somebody else');
  }

  it.each(['rename', 'rename_dir'] as const)(
    'refuses to resume a %s onto a destination that appeared after the interruption',
    async (opType) => {
      await expect(
        engine.execute('shot_rename', opsFor(opType), { simulateCrashAt: 'mid_committing' }),
      ).rejects.toThrow(/SIMULATED_CRASH/);
      occupy(opType);

      await expect(engine.recoverTransaction(pendingTxId(), 'resume')).rejects.toThrow(
        /not overwritten/,
      );
      expect(read(...destination(opType))).toBe('somebody else');
      expect(read(...source(opType))).toBe('two');

      // Rollback stays available and leaves the newcomer alone too.
      await engine.recoverTransaction(pendingTxId(), 'rollback');
      expect(read(...destination(opType))).toBe('somebody else');
      expect(read(...source(opType))).toBe('two');
    },
  );

  it.each(['rename', 'rename_dir'] as const)(
    'refuses a %s whose destination appears while the batch commits',
    async (opType) => {
      const realMove = platform.coordinatedMove.bind(platform);
      vi.spyOn(platform, 'coordinatedMove').mockImplementationOnce(async (from, to) => {
        await realMove(from, to);
        occupy(opType);
      });
      await expect(engine.execute('shot_rename', opsFor(opType))).rejects.toThrow(
        /Refusing to rename over/,
      );
      expect(read(...destination(opType))).toBe('somebody else');
      expect(read(...source(opType))).toBe('two');
    },
  );

  it('does not replace a dangling link at the old name when rolling back', async () => {
    await expect(
      engine.execute('shot_rename', opsFor('rename'), { simulateCrashAt: 'mid_committing' }),
    ).rejects.toThrow(/SIMULATED_CRASH/);
    fs.symlinkSync(at('nowhere'), at('one.txt'));

    await expect(engine.recoverTransaction(pendingTxId(), 'rollback')).rejects.toThrow();
    expect(fs.lstatSync(at('one.txt')).isSymbolicLink()).toBe(true);
    expect(read('one-new.txt')).toBe('one');
  });

  it('still completes and resumes a normal rename', async () => {
    await engine.execute('shot_rename', opsFor('rename'));
    expect([read('one-new.txt'), read('two-new.txt')]).toEqual(['one', 'two']);

    await expect(
      engine.execute('folder_rename', opsFor('rename_dir'), { simulateCrashAt: 'mid_committing' }),
    ).rejects.toThrow(/SIMULATED_CRASH/);
    await engine.recoverTransaction(pendingTxId(), 'resume');
    expect([read('one-new', 'file.txt'), read('two-new', 'file.txt')]).toEqual(['one', 'two']);
  });

  it('has no delete in the native macOS move', () => {
    // The addon only builds on macOS; this pins its source. Its behaviour needs a macOS run.
    const native = fs.readFileSync(
      fileURLToPath(new URL('../../native/macos/teka_macos.mm', import.meta.url)),
      'utf8',
    );
    expect(native).not.toContain('removeItemAtURL');
    expect(native).toContain('NSFileWriteFileExistsError');
  });
});
