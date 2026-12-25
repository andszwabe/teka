import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CacheDb } from '../../src/core/db/database';
import { resolveArchiveCachePaths } from '../../src/core/db/paths';
import { getFingerprint, getLink, listLinks } from '../../src/core/db/queries';
import { ProvenanceService } from '../../src/core/provenance/provenance-service';
import { writeGeneratedJpeg } from '../fixtures/generated-images';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

function insertTestFileRow(db: CacheDb, fileId: string, filePath: string): void {
  const fileName = path.basename(filePath);
  const ext = path.extname(filePath).toLowerCase();
  db.db
    .prepare(
      `INSERT INTO files (
        file_id, raw_fs_path, canonical_nfc_path, relative_nfc_path,
        parent_dir_nfc, logical_parent_dir_nfc, file_name_nfc, extension,
        shot_key, asset_role, image_role, st_dev, st_ino, st_size, st_mtime_ms, indexed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'work_stack', 'web', 1, 1, 100, 1000, 1000)`,
    )
    .run(
      fileId,
      filePath,
      filePath,
      fileName,
      path.dirname(filePath),
      path.dirname(filePath),
      fileName,
      ext,
      `::${fileId}`,
    );
}

describe('ProvenanceService end-to-end', () => {
  let tmpRoot: string;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-prov-service-');
  });

  afterAll(() => {
    cleanupTempDir(tmpRoot);
  });

  it('fingerprints, matches, stays idempotent on findSource/relink, reports stats, and cascades on file delete', async () => {
    const archiveDir = path.join(tmpRoot, 'archive');
    const cacheDir = path.join(tmpRoot, 'cache');
    fs.mkdirSync(archiveDir, { recursive: true });
    const cachePaths = resolveArchiveCachePaths(cacheDir, archiveDir);

    const masterPath = path.join(archiveDir, 'master.jpg');
    const resizedDerivativePath = path.join(archiveDir, 'web-copy.jpg');
    const unrelatedPath = path.join(archiveDir, 'unrelated.jpg');

    await writeGeneratedJpeg(masterPath, 1);
    await sharp(masterPath).resize(400).jpeg({ quality: 80 }).toFile(resizedDerivativePath);
    await writeGeneratedJpeg(unrelatedPath, 2);

    const db = new CacheDb(cachePaths.dbPath, cachePaths.archiveCacheDir);
    try {
      insertTestFileRow(db, 'asset-master', masterPath);
      insertTestFileRow(db, 'asset-deriv', resizedDerivativePath);
      insertTestFileRow(db, 'asset-other', unrelatedPath);

      const service = new ProvenanceService({
        db: db.db,
        now: () => '2026-11-28T23:00:00.000Z',
      });

      const fpMaster = await service.fingerprintAsset('asset-master', masterPath);
      const fpDeriv = await service.fingerprintAsset('asset-deriv', resizedDerivativePath);
      const fpOther = await service.fingerprintAsset('asset-other', unrelatedPath);

      expect(fpMaster.pdq.length).toBe(32);
      expect(fpMaster.fileSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(fpMaster.imageDataHash).toMatch(/^[0-9a-f]{64}$/);
      expect(fpDeriv.anchorWidth).toBe(400);
      expect(fpOther.assetId).toBe('asset-other');

      // Re-fingerprinting is idempotent
      await service.fingerprintAsset('asset-deriv', resizedDerivativePath);

      // Derivative links to master via PDQ duplicate (or hash if identical)
      const matchDeriv = await service.findSource('asset-deriv');
      expect(matchDeriv.status).toBe('linked');
      expect(matchDeriv.sourceAssetId).toBe('asset-master');

      // Repeated findSource returns stored link without duplicating rows
      const matchDerivAgain = await service.findSource('asset-deriv');
      expect(matchDerivAgain).toEqual(matchDeriv);
      expect(listLinks(db.db).filter((l) => l.assetId === 'asset-deriv')).toHaveLength(1);

      // relink re-evaluates cleanly without creating duplicate rows
      const relinked = await service.relink('asset-deriv');
      expect(relinked.status).toBe('linked');
      expect(relinked.sourceAssetId).toBe('asset-master');
      expect(listLinks(db.db).filter((l) => l.assetId === 'asset-deriv')).toHaveLength(1);

      // Unrelated image has no match -> unresolved
      const matchOther = await service.findSource('asset-other');
      expect(matchOther.status).toBe('unresolved');

      const stats = await service.stats();
      expect(stats.totalFingerprints).toBe(3);
      expect(stats.totalLinks).toBe(2);
      expect(stats.byStatus.linked).toBe(1);
      expect(stats.byStatus.unresolved).toBe(1);

      // Deleting master sets source_asset_id = NULL on asset-deriv's link and cascades its own fingerprint
      db.db.prepare('DELETE FROM files WHERE file_id = ?').run('asset-master');
      expect(getFingerprint(db.db, 'asset-master')).toBeNull();
      const derivLinkAfterMasterDelete = getLink(db.db, 'asset-deriv');
      expect(derivLinkAfterMasterDelete).not.toBeNull();
      expect(derivLinkAfterMasterDelete?.sourceAssetId).toBeNull();

      // Deleting derivative cascades its fingerprint and link row
      db.db.prepare('DELETE FROM files WHERE file_id = ?').run('asset-deriv');
      expect(getFingerprint(db.db, 'asset-deriv')).toBeNull();
      expect(getLink(db.db, 'asset-deriv')).toBeNull();
    } finally {
      db.close();
    }
  });
});
