import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CacheDb } from '../../src/core/db/database';
import { deriveFileId } from '../../src/core/identity';
import {
  loadShotPresentation,
  readPresentation,
  saveShotCover,
} from '../../src/core/vault/presentation';
import { reconcileExternalMove } from '../../src/core/watcher/archive-watcher';
import type { FileRecord } from '../../src/shared/types';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

function makeFileRecord(overrides: Partial<FileRecord> & { canonicalNfcPath: string }): FileRecord {
  const fileName = path.basename(overrides.canonicalNfcPath);
  const parentDir = path.dirname(overrides.canonicalNfcPath);
  const imageDataHash =
    overrides.imageDataHash !== undefined ? overrides.imageDataHash : 'jpeg-scan:aaaa';
  return {
    fileId: overrides.fileId ?? deriveFileId(imageDataHash, overrides.canonicalNfcPath),
    rawFsPath: overrides.canonicalNfcPath,
    relativeNfcPath: overrides.canonicalNfcPath.replace('/vault/', ''),
    parentDirNfc: parentDir,
    logicalParentDirNfc: parentDir,
    fileNameNfc: fileName,
    extension: path.extname(fileName).toLowerCase(),
    shotKey: `2026/work/${fileName.replace(/\.[^.]+$/, '')}`,
    assetRole: 'work_stack',
    imageRole: 'master',
    mediaFamily: 'raster',
    pixelWidth: 1000,
    pixelHeight: 800,
    stDev: 1,
    stIno: 42,
    stSize: 1024,
    stMtimeMs: 1000,
    isDataless: false,
    imageDataHash,
    pdq: null,
    headTailHash: 'ht-aaaa',
    xmpDocId: null,
    xmpInstanceId: null,
    metadataJson: null,
    indexedAt: 1000,
    ...overrides,
  };
}

describe('S-1: reused inode never transfers identity when content differs', () => {
  it('rejects a Tier 1 inode match when imageDataHash differs', () => {
    const existing = makeFileRecord({
      canonicalNfcPath: '/vault/2026/old/old_master.jpg',
      stDev: 1,
      stIno: 42,
      stSize: 1024,
      headTailHash: 'ht-same',
      imageDataHash: 'jpeg-scan:aaaa',
    });

    const match = reconcileExternalMove(
      {
        stDev: 1,
        stIno: 42,
        xmpDocId: null,
        stSize: 1024,
        headTailHash: 'ht-same',
        imageDataHash: 'jpeg-scan:bbbb',
      },
      [existing],
    );
    expect(match).toBeNull();
  });

  it('rejects a Tier 1 inode match without imageDataHash when size or headTailHash differs or is missing', () => {
    const existing = makeFileRecord({
      canonicalNfcPath: '/vault/2026/old/old_master.jpg',
      stDev: 1,
      stIno: 42,
      stSize: 1024,
      headTailHash: 'ht-aaaa',
      imageDataHash: null,
    });

    expect(
      reconcileExternalMove(
        {
          stDev: 1,
          stIno: 42,
          xmpDocId: null,
          stSize: 2048,
          headTailHash: 'ht-aaaa',
          imageDataHash: null,
        },
        [existing],
      ),
    ).toBeNull();

    expect(
      reconcileExternalMove(
        {
          stDev: 1,
          stIno: 42,
          xmpDocId: null,
          stSize: 1024,
          headTailHash: 'ht-bbbb',
          imageDataHash: null,
        },
        [existing],
      ),
    ).toBeNull();

    expect(
      reconcileExternalMove(
        {
          stDev: 1,
          stIno: 42,
          xmpDocId: null,
          stSize: 1024,
          headTailHash: null,
          imageDataHash: null,
        },
        [existing],
      ),
    ).toBeNull();
  });

  it('accepts a genuine Tier 1 inode move when imageDataHash matches even if size/headTail changed', () => {
    const existing = makeFileRecord({
      canonicalNfcPath: '/vault/2026/old/old_master.jpg',
      stDev: 1,
      stIno: 42,
      stSize: 1024,
      headTailHash: 'ht-old',
      imageDataHash: 'jpeg-scan:aaaa',
    });

    const match = reconcileExternalMove(
      {
        stDev: 1,
        stIno: 42,
        xmpDocId: null,
        stSize: 1200,
        headTailHash: 'ht-new-header',
        imageDataHash: 'jpeg-scan:aaaa',
      },
      [existing],
    );
    expect(match?.tier).toBe('inode');
    expect(match?.record.fileId).toBe(existing.fileId);
  });

  it('accepts a genuine Tier 1 inode move without imageDataHash when size and headTailHash match', () => {
    const existing = makeFileRecord({
      canonicalNfcPath: '/vault/2026/old/old_master.jpg',
      stDev: 1,
      stIno: 42,
      stSize: 1024,
      headTailHash: 'ht-aaaa',
      imageDataHash: null,
    });

    const match = reconcileExternalMove(
      {
        stDev: 1,
        stIno: 42,
        xmpDocId: null,
        stSize: 1024,
        headTailHash: 'ht-aaaa',
        imageDataHash: null,
      },
      [existing],
    );
    expect(match?.tier).toBe('inode');
    expect(match?.record.fileId).toBe(existing.fileId);
  });

  it('indexes a new file separately when it reuses a deleted file inode in syncScannedFiles', () => {
    const tmpRoot = createTempDir('teka-s1-inode-');
    const db = new CacheDb(path.join(tmpRoot, 'index.sqlite'), tmpRoot);
    try {
      const hashA = 'jpeg-scan:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const hashB = 'jpeg-scan:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

      const fileA = makeFileRecord({
        canonicalNfcPath: '/vault/2026/work-a/work-a_master.jpg',
        stDev: 1,
        stIno: 42,
        stSize: 1024,
        headTailHash: 'ht-a',
        imageDataHash: hashA,
        pdq: 'pdq-a',
      });
      db.syncScannedFiles([fileA]);
      const vaultRoot = path.join(tmpRoot, 'vault');
      // S6-25: a save never creates a missing vault folder, so it must exist first.
      fs.mkdirSync(vaultRoot);
      const indexedA = db.getAllFiles();
      saveShotCover(vaultRoot, indexedA, indexedA, indexedA[0]);

      // File A is deleted; unrelated file B appears at a new path reusing (stDev: 1, stIno: 42).
      const fileB = makeFileRecord({
        canonicalNfcPath: '/vault/2026/work-b/work-b_master.jpg',
        stDev: 1,
        stIno: 42,
        stSize: 2048,
        headTailHash: 'ht-b',
        imageDataHash: hashB,
        pdq: null,
      });
      db.syncScannedFiles([fileB]);

      const storedB = db.getFileById(fileB.fileId);
      expect(storedB).not.toBeNull();
      expect(storedB?.fileId).not.toBe(fileA.fileId);
      expect(storedB?.canonicalNfcPath).toBe(fileB.canonicalNfcPath);
      expect(storedB?.imageDataHash).toBe(hashB);
      expect(storedB?.pdq).toBeNull();

      // The cover choice belonged to file A, never transferred to file B, and is kept for A's return.
      const covers = loadShotPresentation(vaultRoot, indexedA, db.getAllFiles()).coverByShotKey;
      expect(covers.size).toBe(0);
      expect(readPresentation(vaultRoot).map((photo) => photo.contentHash)).toEqual([hashA]);
    } finally {
      db.close();
      cleanupTempDir(tmpRoot);
    }
  });
});
