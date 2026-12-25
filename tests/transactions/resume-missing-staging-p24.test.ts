import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OpsDb } from '../../src/core/db/ops-db';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter, type PlatformAdapter } from '../../src/core/platform';
import {
  WalTransactionEngine,
  type TxOpInput,
} from '../../src/core/transactions/tx-engine';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

describe('P-24: resume refuses when staged files are missing and target is not applied', () => {
  let tmpRoot: string;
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
    tmpRoot = createTempDir('teka-p24-resume-');
    archive = path.join(tmpRoot, 'archive');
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
      backupRootDir: path.join(tmpRoot, 'cache', 'backup'),
    });
  });

  afterEach(() => {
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

  it('throws a recovery conflict for non-history exif_args_write when staging is missing and target is unchanged', async () => {
    const a = await makeJpeg('a.jpg', 10);
    const b = await makeJpeg('b.jpg', 200);
    await expect(
      engine.execute('metadata_save', [writeOp(a.file), writeOp(b.file)], {
        simulateCrashAt: 'mid_committing',
      }),
    ).rejects.toThrow(/SIMULATED_CRASH/);

    const txId = pendingTxId();
    const txRow = ops.db.prepare('SELECT staging_dir FROM batch_tx WHERE tx_id = ?').get(txId) as {
      staging_dir: string;
    };
    fs.rmSync(txRow.staging_dir, { recursive: true, force: true });

    await expect(engine.recoverTransaction(txId, 'resume')).rejects.toThrow(
      /Recovery conflict.*missing/i,
    );

    expect(fs.readFileSync(b.file).equals(b.bytes)).toBe(true);
    expect(engine.listPendingRecoveryTransactions()).toHaveLength(1);
    const op1 = ops.db
      .prepare('SELECT status FROM tx_ops WHERE tx_id = ? AND op_order = 1')
      .get(txId) as { status: string };
    expect(op1.status).not.toBe('DONE');
  });

  it('completes resume for non-history exif_args_write when staging is missing but target already matches staged bytes', async () => {
    const a = await makeJpeg('a.jpg', 10);
    const b = await makeJpeg('b.jpg', 200);
    await expect(
      engine.execute('metadata_save', [writeOp(a.file), writeOp(b.file)], {
        simulateCrashAt: 'mid_committing',
      }),
    ).rejects.toThrow(/SIMULATED_CRASH/);

    const txId = pendingTxId();
    const op1 = ops.db
      .prepare('SELECT staging_path FROM tx_ops WHERE tx_id = ? AND op_order = 1')
      .get(txId) as { staging_path: string };
    fs.copyFileSync(op1.staging_path, b.file);
    const txRow = ops.db.prepare('SELECT staging_dir FROM batch_tx WHERE tx_id = ?').get(txId) as {
      staging_dir: string;
    };
    fs.rmSync(txRow.staging_dir, { recursive: true, force: true });

    await expect(engine.recoverTransaction(txId, 'resume')).resolves.toBeUndefined();
    expect(engine.listPendingRecoveryTransactions()).toEqual([]);
    expect(engine.listRecentTransactions(1)[0].state).toBe('COMPLETED');
  });

  it('throws a recovery conflict for commit_staged when staging is missing and target is absent', async () => {
    const firstOp = commitOp('one.txt', 'first');
    const secondOp = commitOp('two.txt', 'second');
    await expect(
      engine.execute('ingest', [firstOp, secondOp], {
        simulateCrashAt: 'mid_committing',
      }),
    ).rejects.toThrow(/SIMULATED_CRASH/);

    const txId = pendingTxId();
    fs.rmSync(secondOp.sourcePath, { force: true });

    await expect(engine.recoverTransaction(txId, 'resume')).rejects.toThrow(
      /Recovery conflict.*missing/i,
    );

    expect(fs.existsSync(path.join(archive, 'two.txt'))).toBe(false);
    expect(engine.listPendingRecoveryTransactions()).toHaveLength(1);
    const op1 = ops.db
      .prepare('SELECT status FROM tx_ops WHERE tx_id = ? AND op_order = 1')
      .get(txId) as { status: string };
    expect(op1.status).not.toBe('DONE');
  });
});
