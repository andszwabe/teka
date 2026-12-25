import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { executeIngestPlan, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { ARTWORK_SHOT_VARIANTS } from '../../src/shared/shot-variants';
import type { ArtworkObjectEntry } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('Task 1: Shot variants order, artwork-scoped view, and verso', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-shot-variants-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('exposes the six artwork shot variants in exact documented order with Back labelled Back', () => {
    expect(ARTWORK_SHOT_VARIANTS.map((o) => o.value)).toEqual([
      'crop',
      'wall',
      'view',
      'detail',
      'angle',
      'verso',
    ]);
    const verso = ARTWORK_SHOT_VARIANTS.find((o) => o.value === 'verso');
    expect(verso?.label).toBe('Back');
    expect(verso?.help).toBe('Back of the work (verso): signature, inscription, stamp or label');
  });

  it('persists artwork-scoped view and verso through files -> EXIF -> SQLite and excludes verso/angle/detail from thumbnails', async () => {
    const deliveryDir = path.join(tmpRoot, 'delivery');
    const archiveDir = path.join(tmpRoot, 'archive');
    const cacheDir = path.join(tmpRoot, 'cache');
    const stagingDir = path.join(tmpRoot, 'staging');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    fs.writeFileSync(path.join(deliveryDir, 'IMG_01.jpg'), await makeJpegBuffer(300, 200));
    fs.writeFileSync(path.join(deliveryDir, 'IMG_02.jpg'), await makeJpegBuffer(300, 200));
    fs.writeFileSync(path.join(deliveryDir, 'IMG_03.jpg'), await makeJpegBuffer(300, 200));
    fs.writeFileSync(path.join(deliveryDir, 'IMG_04.jpg'), await makeJpegBuffer(300, 200));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      const cards = await scanIncomingFolder(deliveryDir, platform);
      expect(cards).toHaveLength(4);

      const workView: ArtworkObjectEntry = {
        invNo: 'TK-26-VIEW1',
        title: 'Obraz z widokiem',
        creator: 'Katarzyna Kobro',
        year: '2026',
        medium: 'Oil on canvas',
        heightCm: 100,
        widthCm: 120,
        depthCm: null,
        dimensionsRaw: '100 × 120 cm',
        copyright: null,
      };
      const workVersoOnly: ArtworkObjectEntry = {
        invNo: 'TK-26-VERSO1',
        title: 'Tylko rewers',
        creator: 'Katarzyna Kobro',
        year: '2026',
        medium: 'Oil on canvas',
        heightCm: 80,
        widthCm: 60,
        depthCm: null,
        dimensionsRaw: '80 × 60 cm',
        copyright: null,
      };

      const planHandle = await svc.planIngest({
        branch: 'studio',
        inputFolder: deliveryDir,
        targetArchiveRoot: archiveDir,
        studio: {
          year: '2026',
          photographer: 'Jan Kowalski',
          credit: '',
          artistName: 'Katarzyna Kobro',
          defaultMedium: 'Oil on canvas',
          defaultCopyright: '',
        },
        items: [
          {
            cardId: cards[0].cardId,
            classification: 'artwork',
            artwork: workView,
            shotVariant: 'view',
          },
          {
            cardId: cards[1].cardId,
            classification: 'artwork',
            artwork: workVersoOnly,
            shotVariant: 'verso',
          },
          {
            cardId: cards[2].cardId,
            classification: 'artwork',
            artwork: workVersoOnly,
            shotVariant: 'angle',
          },
          {
            cardId: cards[3].cardId,
            classification: 'artwork',
            artwork: workVersoOnly,
            shotVariant: 'detail',
          },
        ],
      });
      const plan = svc.getPendingIngestPlan(planHandle.planId);
      if (!plan) throw new Error('pending ingest plan evicted');
      expect(plan.validation.valid).toBe(true);
      await executeIngestPlan(plan, { platform, exiftool: engine, stagingRootDir: stagingDir });
      await svc.rescanArchive();

      // Re-open from cold SQLite DB to verify persistence through EXIF -> SQLite
      await svc.closeArchive();
      await svc.openArchive(archiveDir);

      const stacks = svc.listStacks({});
      const viewStack = stacks.find((s) => s.metadata?.artworks[0]?.invNo === 'TK-26-VIEW1')!;
      expect(viewStack.assetRole).toBe('work_stack');
      expect(viewStack.metadata?.assetType).toBe('artwork');
      expect(viewStack.metadata?.shotVariant).toBe('view');

      const detailViewWork = svc.listArtworkDetail('TK-26-VIEW1')!;
      expect(detailViewWork.shotsByVariant.view).toHaveLength(1);
      expect(detailViewWork.artwork.thumbnailVariant).toBe('view');
      expect(detailViewWork.artwork.missingDisplayShot).toBe(false);

      // Verso, angle, and detail NEVER become thumbnails
      const versoWork = svc.listArtworks().find((a) => a.artworkInvNo === 'TK-26-VERSO1')!;
      expect(versoWork.thumbnailFile).toBeNull();
      expect(versoWork.thumbnailVariant).toBeNull();
      expect(versoWork.missingDisplayShot).toBe(true);

      const versoDetail = svc.listArtworkDetail('TK-26-VERSO1')!;
      expect(versoDetail.shotsByVariant.verso).toHaveLength(1);
      expect(versoDetail.shotsByVariant.angle).toHaveLength(1);
      expect(versoDetail.shotsByVariant.detail).toHaveLength(1);
      expect(versoDetail.shotsByVariant.wall).toHaveLength(0);
    } finally {
      await svc.close();
    }
  }, 60_000);
});
