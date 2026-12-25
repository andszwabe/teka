import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { CacheDb } from '../../src/core/db/database';
import { deriveFileId } from '../../src/core/identity';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { ProvenanceService } from '../../src/core/provenance/provenance-service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { writeGeneratedJpeg } from '../fixtures/generated-images';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

/**
 * P-2 / A-02 end to end: the indexed file id is content-keyed, so a rename keeps the id and the
 * provenance fingerprint and link survive it with NO reconciliation. And because a full index rebuild
 * re-derives ids from content, even delete-the-index + rescan lands on the same identity, and the
 * source link re-resolves through the matching cascade — not through any path bookkeeping.
 */
describe('The content key keeps identity and provenance across renames and rebuilds', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;
  let service: ArchiveService;
  let vaultDir: string;
  let platform = createDefaultPlatformAdapter();

  interface RowSnapshot {
    fileId: string;
    hash: string;
    path: string;
  }

  /** The row for a content hash — rename-invariant, which is the whole point of the content key. */
  function rowByHash(db: CacheDb, hash: string): RowSnapshot {
    const row = db.db
      .prepare(
        `SELECT file_id, image_data_hash, canonical_nfc_path FROM files WHERE image_data_hash = ?`,
      )
      .get(hash) as { file_id: string; image_data_hash: string; canonical_nfc_path: string };
    if (!row) throw new Error(`no file row for content hash ${hash.slice(0, 16)}...`);
    return { fileId: row.file_id, hash: row.image_data_hash, path: row.canonical_nfc_path };
  }

  let initial: { master: RowSnapshot; deriv: RowSnapshot } | null = null;

  beforeAll(async () => {
    tmpRoot = createTempDir('teka-content-key-');
    vaultDir = path.join(tmpRoot, 'vault');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
    platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: path.join(tmpRoot, 'cache') });
    service = new ArchiveService(platform, engine);

    const workDir = path.join(vaultDir, '2026', 'laka-noca_40x30cm');
    fs.mkdirSync(workDir, { recursive: true });
    const masterPath = path.join(workDir, 'laka-noca_40x30cm_master.jpg');
    await writeGeneratedJpeg(masterPath, 1);
    // A genuine derivative: smaller, re-encoded — different bytes, same picture.
    await sharp(masterPath).resize(500).jpeg({ quality: 85 }).toFile(
      path.join(workDir, 'laka-noca_40x30cm_web.jpg'),
    );
    await service.openArchive(vaultDir);
  });

  afterAll(async () => {
    await service.close();
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('indexes raster files with a content key and derives file_id from it', async () => {
    const db = (service as unknown as { db: CacheDb }).db;
    const master = rowByHash(db, (db.db
      .prepare(`SELECT image_data_hash FROM files WHERE file_name_nfc LIKE '%_master.jpg'`)
      .get() as { image_data_hash: string }).image_data_hash);
    const deriv = rowByHash(db, (db.db
      .prepare(`SELECT image_data_hash FROM files WHERE file_name_nfc LIKE '%_web.jpg'`)
      .get() as { image_data_hash: string }).image_data_hash);
    initial = { master, deriv };
    expect(master.hash).toMatch(/^jpeg-scan:[0-9a-f]{64}$/);
    expect(deriv.hash).toMatch(/^jpeg-scan:[0-9a-f]{64}$/);
    expect(master.hash).not.toBe(deriv.hash);
    expect(master.fileId).toBe(deriveFileId(master.hash, master.path));
    expect(deriv.fileId).toBe(deriveFileId(deriv.hash, deriv.path));
  });

  it('a rename keeps the file_id and the provenance link, with no reconciliation', async () => {
    if (!initial) throw new Error('snapshot missing');
    const db = (service as unknown as { db: CacheDb }).db;
    const { master, deriv } = initial;
    const provenance = new ProvenanceService({ db: db.db });
    await provenance.fingerprintAsset(master.fileId, master.path);
    await provenance.fingerprintAsset(deriv.fileId, deriv.path);
    const before = await provenance.findSource(deriv.fileId);
    expect(before.status).toBe('linked');

    // The rename: a plain file-system move the index knows nothing about yet — no reconciliation call.
    const renamedPath = path.join(path.dirname(deriv.path), 'laka-noca_40x30cm_web_v2.jpg');
    fs.renameSync(deriv.path, renamedPath);
    await service.rescanArchive();

    const after = rowByHash(db, deriv.hash);
    expect(after.path.endsWith('_web_v2.jpg')).toBe(true);
    // Same bytes, new place: the same identity, re-derived from content.
    expect(after.fileId).toBe(deriv.fileId);
    // The fingerprint and the link survived untouched — same asset_id, same rows.
    const link = (service as unknown as { db: CacheDb }).db.db
      .prepare('SELECT status, source_asset_id FROM provenance_link WHERE asset_id = ?')
      .get(deriv.fileId) as { status: string; source_asset_id: string | null };
    expect(link.status).toBe('linked');
    expect(link.source_asset_id).toBe(master.fileId);
  });

  it('delete the index, rescan — identity re-derives from content and the link re-resolves', async () => {
    if (!initial) throw new Error('snapshot missing');
    const { master, deriv } = initial;
    const dbPath = path.join(path.dirname(vaultDir), 'cache');
    await service.close();

    // Delete the whole disposable index — ids, fingerprints, links, everything.
    const cacheDir = dbPath;
    expect(fs.existsSync(cacheDir)).toBe(true);
    fs.rmSync(cacheDir, { recursive: true, force: true });

    const reopened = new ArchiveService(platform, engine);
    try {
      await reopened.openArchive(vaultDir);
      const db = (reopened as unknown as { db: CacheDb }).db;
      const rebuiltDeriv = rowByHash(db, deriv.hash);
      const rebuiltMaster = rowByHash(db, master.hash);

      // The rebuild re-derived the same identities — from content, not from any persisted memory.
      expect(rebuiltDeriv.fileId).toBe(deriv.fileId);
      expect(rebuiltMaster.fileId).toBe(master.fileId);
      expect(rebuiltDeriv.hash).toBe(deriv.hash);

      // And the source link re-resolves through the matching cascade: re-fingerprint, match by content.
      const provenance = new ProvenanceService({ db: db.db });
      await provenance.fingerprintAsset(rebuiltMaster.fileId, master.path);
      await provenance.fingerprintAsset(rebuiltDeriv.fileId, rebuiltDeriv.path);
      const match = await provenance.findSource(rebuiltDeriv.fileId);
      expect(match.status).toBe('linked');
      expect(match.sourceAssetId).toBe(master.fileId);
    } finally {
      await reopened.close();
    }
  }, 60_000);
});
