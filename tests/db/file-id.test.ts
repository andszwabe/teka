import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CacheDb } from '../../src/core/db/database';
import { deriveFileId } from '../../src/core/identity';
import type { FileRecord } from '../../src/shared/types';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

/**
 * P-2 / A-02: file identity is content, not a path (D-100). The indexed file id derives from the
 * metadata-invariant content hash; the path hash is only the fallback where no content hash exists.
 */
describe('deriveFileId — the content-keyed file id', () => {
  const hash = 'jpeg-scan:a20babd7a061a71ee3e4289f85163acc0c19fccae2fea7244e4fa998f30b8158';
  const pathA = '/vault/2026/laka-noca_40x30cm/laka-noca_40x30cm_web.jpg';
  const pathB = '/vault/2026/laka-noca_40x30cm/laka-noca_40x30cm_web_v2.jpg';

  it('is stable across renames: the same content hash re-derives the same id', () => {
    expect(deriveFileId(hash, pathA)).toBe(deriveFileId(hash, pathB));
  });

  it('differs from the path-hash fallback, and from a different content key', () => {
    expect(deriveFileId(hash, pathA)).not.toBe(deriveFileId(null, pathA));
    expect(deriveFileId(hash, pathA)).not.toBe(deriveFileId('jpeg-scan:ffff', pathA));
  });

  it('gives identical bytes at two paths distinct ids via the deterministic ordinal', () => {
    const first = deriveFileId(hash, pathA, 0);
    const second = deriveFileId(hash, pathB, 1);
    expect(first).not.toBe(second);
    // Deterministic: same ordinal, same id — a full rebuild re-derives it.
    expect(deriveFileId(hash, pathA, 1)).toBe(second);
  });
});

describe('P-12: deCollideContentIds handles multiple earlier-sorting identical copies', () => {
  const hash = 'jpeg-scan:1111111111111111111111111111111111111111111111111111111111111111';

  const makeCopy = (fileName: string, ordinal: number, ino: number): FileRecord => {
    const canonical = `/vault/2026/dupes/${fileName}`;
    return {
      fileId: deriveFileId(hash, canonical, ordinal),
      rawFsPath: canonical,
      canonicalNfcPath: canonical,
      relativeNfcPath: `2026/dupes/${fileName}`,
      parentDirNfc: '/vault/2026/dupes',
      logicalParentDirNfc: '/vault/2026/dupes',
      fileNameNfc: fileName,
      extension: '.jpg',
      shotKey: `2026/dupes/${fileName.replace(/\.jpg$/, '')}`,
      assetRole: 'work_stack',
      imageRole: 'master',
      mediaFamily: 'raster',
      pixelWidth: 800,
      pixelHeight: 600,
      stDev: 1,
      stIno: ino,
      stSize: 512,
      stMtimeMs: 1000,
      isDataless: false,
      imageDataHash: hash,
      pdq: null,
      headTailHash: 'sample:same',
      xmpDocId: null,
      xmpInstanceId: null,
      metadataJson: null,
      indexedAt: 1000,
    };
  };

  it('indexes three earlier-sorting byte-identical copies without PK collision and preserves the existing id', () => {
    const tmpRoot = createTempDir('teka-p12-dupes-');
    const db = new CacheDb(path.join(tmpRoot, 'index.sqlite'), tmpRoot);
    try {
      // Initial scan: only d.jpg exists, receiving ordinal 0.
      const originalD = makeCopy('d.jpg', 0, 104);
      db.syncScannedFiles([originalD]);
      expect(db.getAllFiles()).toHaveLength(1);
      const dOriginalId = originalD.fileId;

      // Second scan: a.jpg, b.jpg, c.jpg arrive sorting BEFORE d.jpg.
      // The scanner assigns ordinals 0, 1, 2, 3 in path order.
      const scan2 = [
        makeCopy('a.jpg', 0, 101),
        makeCopy('b.jpg', 1, 102),
        makeCopy('c.jpg', 2, 103),
        makeCopy('d.jpg', 3, 104),
      ];
      expect(() => db.syncScannedFiles(scan2)).not.toThrow();

      const rows = db.getAllFiles();
      expect(rows).toHaveLength(4);
      expect(new Set(rows.map((r) => r.fileId)).size).toBe(4);
      expect(rows.every((r) => r.imageDataHash === hash)).toBe(true);
      expect(rows.find((r) => r.fileNameNfc === 'd.jpg')?.fileId).toBe(dOriginalId);

      // Re-scanning again must stay idempotent and collision-free.
      const scan3 = [
        makeCopy('a.jpg', 0, 101),
        makeCopy('b.jpg', 1, 102),
        makeCopy('c.jpg', 2, 103),
        makeCopy('d.jpg', 3, 104),
      ];
      expect(() => db.syncScannedFiles(scan3)).not.toThrow();
      expect(db.getAllFiles()).toHaveLength(4);
      expect(db.getAllFiles().find((r) => r.fileNameNfc === 'd.jpg')?.fileId).toBe(dOriginalId);
    } finally {
      db.close();
      cleanupTempDir(tmpRoot);
    }
  });
});
