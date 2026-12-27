import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { executeIngestPlan, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('Model: Artwork detail section order (thumbnail -> artwork shots -> event images)', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-model-artdetail-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('partitions artwork shots by variant separately from event installation views containing the work', async () => {
    const archiveDir = path.join(tmpRoot, 'archive');
    const cacheDir = path.join(tmpRoot, 'cache');
    const stagingDir = path.join(tmpRoot, 'staging');
    const dropDir = path.join(tmpRoot, 'drop');
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.mkdirSync(dropDir, { recursive: true });

    fs.writeFileSync(path.join(dropDir, '01_wall.jpg'), await makeJpegBuffer(200, 150));
    fs.writeFileSync(path.join(dropDir, '02_crop.jpg'), await makeJpegBuffer(200, 150));
    fs.writeFileSync(path.join(dropDir, '03_detail.jpg'), await makeJpegBuffer(200, 150));
    fs.writeFileSync(path.join(dropDir, '04_install_a.jpg'), await makeJpegBuffer(240, 160));
    fs.writeFileSync(path.join(dropDir, '05_install_b.jpg'), await makeJpegBuffer(240, 160));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);

    try {
      await svc.openArchive(archiveDir);
      const cards = await scanIncomingFolder(dropDir, platform);

      const work = {
        invNo: 'TK-26-ORD01',
        title: 'Winter Study',
        creator: 'Katarzyna Kobro',
        year: '2026',
        medium: 'Oil on canvas',
        artworkType: 'painting',
        heightCm: 100,
        widthCm: 80,
        depthCm: null,
        dimensionsRaw: '100 × 80 cm',
        copyright: null,
      };
      const otherWork = {
        invNo: 'TK-26-ORD02',
        title: 'Other Work',
        creator: 'Katarzyna Kobro',
        year: '2025',
        medium: 'Oil',
        artworkType: 'painting',
        heightCm: 50,
        widthCm: 40,
        depthCm: null,
        dimensionsRaw: '50 × 40 cm',
        copyright: null,
      };

      const planHandle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: dropDir,
        targetArchiveRoot: archiveDir,
        exhibition: {
          eventKind: 'gallery',
          showKind: 'solo',
          year: '2026',
          showTitle: 'Cold Light',
          venue: 'Iolas',
          city: 'Warsaw',
          country: 'Poland',
          curator: ['Marek Nowak'],
          photographer: 'Jan Nowak',
          credit: 'Fot. Jan Nowak',
        },
        items: [
          { cardId: cards[0].cardId, classification: 'artwork', artwork: work, shotVariant: 'wall' },
          { cardId: cards[1].cardId, classification: 'artwork', artwork: work, shotVariant: 'crop' },
          { cardId: cards[2].cardId, classification: 'artwork', artwork: work, shotVariant: 'detail' },
          {
            cardId: cards[3].cardId,
            classification: 'view',
            viewKind: 'install',
            visibleArtworks: [work],
          },
          {
            cardId: cards[4].cardId,
            classification: 'view',
            viewKind: 'install',
            visibleArtworks: [otherWork],
          },
        ],
      });
      const plan = svc.getPendingIngestPlan(planHandle.planId);
      if (!plan) throw new Error('pending ingest plan evicted');

      expect(plan.validation.valid).toBe(true);
      await executeIngestPlan(plan, { platform, exiftool: engine, stagingRootDir: stagingDir });
      await svc.rescanArchive();

      const detail = svc.listArtworkDetail('TK-26-ORD01');
      expect(detail).not.toBeNull();

      // (a) Thumbnail resolves cleanly
      expect(detail!.artwork.thumbnailFile).toBeTruthy();

      // (b) Artwork shots ordered cleanly (crop, wall, detail) and exclude exhibition views
      expect(detail!.artworkShots.map((s) => s.assetRole)).toEqual([
        'work_stack',
        'work_stack',
        'work_stack',
      ]);
      expect(detail!.artworkShots.map((s) => s.metadata?.shotVariant)).toEqual([
        'crop',
        'wall',
        'detail',
      ]);

      // (c) Event images include only installation views that visibly include this artwork
      expect(detail!.eventImages).toHaveLength(1);
      expect(detail!.eventImages[0].assetRole).toBe('exhibition_view');
    } finally {
      svc.close();
    }
  });
});
