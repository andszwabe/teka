import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpsDb } from '../../src/core/db/ops-db';
import type { ExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { WalTransactionEngine, type TxOpInput } from '../../src/core/transactions/tx-engine';
import type { DualLayerMetadata } from '../../src/shared/types';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const MB = 1024 * 1024;

/** ExifTool is reached only once the space check has let the transaction through. */
const PASSED_PREFLIGHT = 'the pre-flight check let the write through';
const exiftool = new Proxy({} as ExifToolEngine, {
  get: () => () => Promise.reject(new Error(PASSED_PREFLIGHT)),
});

describe('the pre-flight space check counts the bytes still to be written', () => {
  let root: string;
  let archive: string;
  let staging: string;
  let ops: OpsDb;
  let engine: WalTransactionEngine;

  beforeEach(() => {
    root = createTempDir('teka-preflight-space-');
    archive = path.join(root, 'archive');
    staging = path.join(root, 'cache', 'staging');
    fs.mkdirSync(archive, { recursive: true });
    fs.mkdirSync(staging, { recursive: true });
    ops = new OpsDb(path.join(root, 'ops.sqlite'));
    engine = new WalTransactionEngine({
      ops,
      platform: createDefaultPlatformAdapter({
        cacheBaseDirOverride: path.join(root, 'cache'),
        configBaseDirOverride: path.join(root, 'config'),
      }),
      exiftool,
      stagingRootDir: staging,
      backupRootDir: path.join(root, 'cache', 'backup'),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ops.close();
    cleanupTempDir(root);
  });

  /** A sparse file: its size is real, the space it takes is not. */
  function makeFile(filePath: string, bytes: number): string {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, '');
    fs.truncateSync(filePath, bytes);
    return filePath;
  }

  function setFree(bytes: number, blocks = 1): void {
    vi.spyOn(fs.promises, 'statfs').mockResolvedValue({
      blocks,
      bsize: 1,
      bavail: bytes,
    } as unknown as fs.StatsFs);
  }

  const metadataWrite = (filePath: string): TxOpInput => ({
    opType: 'metadata_write',
    sourcePath: filePath,
    targetPath: filePath,
    metadata: {} as DualLayerMetadata,
  });

  it('places staged files without asking for their size again', async () => {
    const stagingPath = makeFile(path.join(staging, 'ingest-1', 'one.jpg'), 32 * MB);
    const targetPath = path.join(archive, 'one.jpg');
    setFree(17 * MB); // the old check wanted 2 x 32 + 16 MB
    await engine.execute('ingest', [
      { opType: 'commit_staged', sourcePath: stagingPath, targetPath, stagingPath },
    ]);
    expect(fs.statSync(targetPath).size).toBe(32 * MB);
  });

  it('needs a staged copy and a backup for a file edited in place', async () => {
    const file = makeFile(path.join(archive, 'edit.jpg'), 32 * MB);
    setFree(81 * MB);
    await expect(engine.execute('save', [metadataWrite(file)])).rejects.toThrow(PASSED_PREFLIGHT);

    setFree(80 * MB); // 2 x 32 + 16 MB, without the 64 KB the metadata may add
    await expect(engine.execute('save', [metadataWrite(file)])).rejects.toThrow(
      `Pre-flight aborted: insufficient local cache disk space (need ${80 * MB + 64 * 1024} bytes, free ${80 * MB} bytes).`,
    );
    expect(fs.statSync(file).size).toBe(32 * MB);
  });

  it('counts everything inside a folder that is moved, because all of it is backed up', async () => {
    makeFile(path.join(archive, 'work', 'work_master', 'one.tif'), 32 * MB);
    const move: TxOpInput = {
      opType: 'rename_dir',
      sourcePath: path.join(archive, 'work'),
      targetPath: path.join(archive, 'renamed'),
    };
    setFree(40 * MB);
    await expect(engine.execute('rename', [move])).rejects.toThrow(/insufficient local cache/);
    expect(fs.existsSync(path.join(archive, 'work'))).toBe(true);

    setFree(49 * MB);
    await engine.execute('rename', [move]);
    expect(fs.existsSync(path.join(archive, 'renamed', 'work_master', 'one.tif'))).toBe(true);
  });

  it('does not refuse on a volume that reports no size', async () => {
    const file = makeFile(path.join(archive, 'edit.jpg'), MB);
    setFree(0, 0);
    await expect(engine.execute('save', [metadataWrite(file)])).rejects.toThrow(PASSED_PREFLIGHT);
  });
});
