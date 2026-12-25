import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CacheDb } from '../../src/core/db/database';
import {
  getFingerprint,
  getLink,
  listFingerprints,
  listUnresolvedLinks,
  upsertFingerprint,
  upsertLink,
} from '../../src/core/db/queries';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

describe('Provenance queries on the index', () => {
  let tmpRoot: string;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-prov-db-');
  });

  afterAll(() => {
    cleanupTempDir(tmpRoot);
  });

  it('round-trips fingerprints and links', () => {
    const index = new CacheDb(path.join(tmpRoot, 'index.sqlite'), tmpRoot);
    try {
      const insertFile = index.db.prepare(
        `INSERT INTO files (
          file_id, raw_fs_path, canonical_nfc_path, relative_nfc_path,
          parent_dir_nfc, logical_parent_dir_nfc, file_name_nfc, extension,
          shot_key, asset_role, image_role, st_dev, st_ino, st_size, st_mtime_ms, indexed_at
        ) VALUES (?, ?, ?, ?, '/a', '/a', ?, '.jpg', ?, 'work_stack', 'web', 1, ?, 10, 10, 10)`,
      );
      for (const n of [1, 2]) {
        insertFile.run(`f-${n}`, `/a/${n}.jpg`, `/a/${n}.jpg`, `${n}.jpg`, `${n}.jpg`, `::${n}`, n);
      }

      const pdq1 = new Uint8Array(32).fill(0xab);
      upsertFingerprint(index.db, {
        assetId: 'f-1',
        pdq: pdq1,
        pdqQuality: 95,
        fileSha256: 'sha-1',
        imageDataHash: 'img-1',
        anchorSource: 'preview',
        anchorWidth: 1200,
        anchorHeight: 800,
        computedAt: '2026-11-28T23:00:00.000Z',
      });

      expect(getFingerprint(index.db, 'f-1')?.pdq).toEqual(pdq1);
      expect(listFingerprints(index.db)).toHaveLength(1);

      upsertLink(index.db, {
        assetId: 'f-1',
        sourceAssetId: null,
        status: 'unresolved',
        method: 'pdq',
        confidence: 'low',
        evidence: { bestPdqDistance: 120 },
        reason: 'no_candidates',
        updatedAt: '2026-11-28T23:00:01.000Z',
      });
      upsertLink(index.db, {
        assetId: 'f-2',
        sourceAssetId: 'f-1',
        status: 'ambiguous',
        method: 'geometric',
        confidence: 'low',
        evidence: { passingCount: 2 },
        reason: 'multiple_geometric_matches',
        updatedAt: '2026-11-28T23:00:02.000Z',
      });

      expect(getLink(index.db, 'f-1')?.reason).toBe('no_candidates');
      expect(listUnresolvedLinks(index.db)).toHaveLength(2);
      expect(listUnresolvedLinks(index.db, { includeAmbiguous: false })).toHaveLength(1);
    } finally {
      index.close();
    }
  });
});
