import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { filterArtworks, filterEvents } from '../../src/core/db/queries';
import { executeIngestPlan, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('Model: Event detail (views + works expanding to wall/crop/detail/view) & pure filters', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-model-evdetail-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('returns 2 installation views and works expanding to crop/wall/detail/view shots, plus pure filters', async () => {
    const archiveDir = path.join(tmpRoot, 'archive');
    const cacheDir = path.join(tmpRoot, 'cache');
    const stagingDir = path.join(tmpRoot, 'staging');
    const dropDir = path.join(tmpRoot, 'drop');
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.mkdirSync(dropDir, { recursive: true });

    // 3 work shots (crop + wall + detail of Work 1; plus a crop of Work 2) + 2 installation views
    fs.writeFileSync(path.join(dropDir, '01_w1_crop.jpg'), await makeJpegBuffer(200, 150));
    fs.writeFileSync(path.join(dropDir, '02_w1_wall.jpg'), await makeJpegBuffer(200, 150));
    fs.writeFileSync(path.join(dropDir, '03_w1_detail.jpg'), await makeJpegBuffer(200, 150));
    fs.writeFileSync(path.join(dropDir, '04_view1.jpg'), await makeJpegBuffer(200, 150));
    fs.writeFileSync(path.join(dropDir, '05_view2.jpg'), await makeJpegBuffer(200, 150));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);

    try {
      await svc.openArchive(archiveDir);
      const cards = await scanIncomingFolder(dropDir, platform);

      const work1 = {
        invNo: 'TK-26-ED01',
        title: 'Noc nad Wisłą',
        creator: 'Katarzyna Kobro',
        year: '2026',
        medium: 'Olej na płótnie',
        artworkType: 'Painting',
        heightCm: 100,
        widthCm: 140,
        depthCm: null,
        dimensionsRaw: '100 × 140 cm',
        copyright: null,
      };
      const work2 = {
        invNo: 'TK-26-ED02',
        title: 'Rzeźba z gliny',
        creator: 'Katarzyna Kobro',
        year: '2025',
        medium: 'Ceramika',
        artworkType: 'Sculpture',
        heightCm: 45,
        widthCm: 30,
        depthCm: 25,
        dimensionsRaw: '45 × 30 × 25 cm',
        copyright: null,
      };

      const planHandle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: dropDir,
        targetArchiveRoot: archiveDir,
        exhibition: {
          eventKind: 'biennial',
          showKind: 'duo',
          year: '2026',
          showTitle: 'Zimowe Przesilenie',
          venue: 'Permafo Wrocław',
          city: 'Wrocław',
          country: 'Polska',
          curator: ['Ewa Kowal'],
          photographer: 'Jan Nowak',
          credit: 'Fot. Jan Nowak',
        },
        items: [
          { cardId: cards[0].cardId, classification: 'artwork', artwork: work1, shotVariant: 'crop' },
          { cardId: cards[1].cardId, classification: 'artwork', artwork: work1, shotVariant: 'wall' },
          { cardId: cards[2].cardId, classification: 'artwork', artwork: work1, shotVariant: 'detail' },
          { cardId: cards[3].cardId, classification: 'view', viewKind: 'install', visibleArtworks: [work1, work2] },
          { cardId: cards[4].cardId, classification: 'view', viewKind: 'install', visibleArtworks: [work1] },
        ],
      });
      const plan = svc.getPendingIngestPlan(planHandle.planId);
      if (!plan) throw new Error('pending ingest plan evicted');
      expect(plan.validation.valid).toBe(true);
      await executeIngestPlan(plan, { platform, exiftool: engine, stagingRootDir: stagingDir });
      await svc.rescanArchive();

      const events = svc.listEvents();
      expect(events).toHaveLength(1);
      const ev = events[0];
      expect(ev.kind).toBe('biennial');
      expect(ev.composition).toBe('duo');
      expect(ev.artworkCount).toBe(2);
      expect(ev.viewCount).toBe(2);

      const detail = svc.listEventDetail(ev.eventId)!;
      expect(detail).not.toBeNull();
      expect(detail.views).toHaveLength(2);
      expect(detail.artworks).toHaveLength(2);

      const w1Entry = detail.artworks.find((a) => a.artwork.artworkInvNo === 'TK-26-ED01')!;
      // Work 1 expands to crop, wall, detail, AND the 2 view stacks!
      expect(w1Entry.shots).toHaveLength(5);
      expect(w1Entry.shots[0].parsed.shotVariant).toBe('crop');
      expect(w1Entry.shots[1].parsed.shotVariant).toBe('wall');
      expect(w1Entry.shots[2].parsed.shotVariant).toBe('detail');
      expect(w1Entry.shots[3].assetRole).toBe('exhibition_view');
      expect(w1Entry.shots[4].assetRole).toBe('exhibition_view');

      const w1Detail = svc.listArtworkDetail('TK-26-ED01')!;
      expect(w1Detail.shotsByVariant.crop).toHaveLength(1);
      expect(w1Detail.shotsByVariant.wall).toHaveLength(1);
      expect(w1Detail.shotsByVariant.detail).toHaveLength(1);
      expect(w1Detail.shotsByVariant.view).toHaveLength(2);

      // Pure filter tests (no Electron)
      const allWorks = svc.listArtworks();
      expect(filterArtworks(allWorks, { medium: 'Olej na płótnie' })).toHaveLength(1);
      expect(filterArtworks(allWorks, { medium: 'Ceramika' })).toHaveLength(1);
      expect(filterArtworks(allWorks, { artworkType: 'Painting' })).toHaveLength(1);
      expect(filterArtworks(allWorks, { year: '2025' })).toHaveLength(1);
      expect(filterArtworks(allWorks, { minHeightCm: 80, maxHeightCm: 120 })).toHaveLength(1);
      expect(filterArtworks(allWorks, { minWidthCm: 20, maxWidthCm: 40 })).toHaveLength(1);

      expect(filterEvents(events, { kind: 'biennial', composition: 'duo' })).toHaveLength(1);
      expect(filterEvents(events, { city: 'Wrocław', country: 'Polska' })).toHaveLength(1);
      expect(filterEvents(events, { venue: 'Permafo Wrocław', year: '2026' })).toHaveLength(1);
      expect(filterEvents(events, { kind: 'auction' })).toHaveLength(0);
    } finally {
      await svc.close();
    }
  });
});
