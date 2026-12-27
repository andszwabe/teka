import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { executeIngestPlan, planIngest, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('Model: Many-to-many artwork <-> event links and folder-independent event identity', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-model-m2m-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('links one artwork ingested into Event A and later Event B without duplicating the artwork, and refuses index-only unlink', async () => {
    const archiveDir = path.join(tmpRoot, 'archive-m2m');
    const cacheDir = path.join(tmpRoot, 'cache-m2m');
    const stagingDir = path.join(tmpRoot, 'staging-m2m');
    const dropA = path.join(tmpRoot, 'drop-a');
    const dropB = path.join(tmpRoot, 'drop-b');
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.mkdirSync(dropA, { recursive: true });
    fs.mkdirSync(dropB, { recursive: true });

    fs.writeFileSync(path.join(dropA, 'SHOT_A1.jpg'), await makeJpegBuffer(240, 180, { r: 180, g: 70, b: 60 }));
    fs.writeFileSync(path.join(dropA, 'SHOT_A2.jpg'), await makeJpegBuffer(240, 180, { r: 70, g: 120, b: 160 }));
    fs.writeFileSync(path.join(dropA, 'SHOT_A3.jpg'), await makeJpegBuffer(240, 180, { r: 100, g: 140, b: 90 }));
    fs.writeFileSync(path.join(dropB, 'SHOT_B1.jpg'), await makeJpegBuffer(240, 180, { r: 200, g: 170, b: 140 }));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);

    try {
      await svc.openArchive(archiveDir);

      // 1. Ingest Event A ("Ciche ogrody", 2026, Repassage) with 3 artworks (invNo omitted on first, explicit on others)
      const cardsA = await scanIncomingFolder(dropA, platform);
      const planAHandle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: dropA,
        targetArchiveRoot: archiveDir,
        exhibition: {
          eventKind: 'gallery',
          showKind: 'group',
          year: '2026',
          showTitle: 'Ciche ogrody',
          venue: 'Galeria Repassage',
          city: 'Warszawa',
          country: 'Polska',
          curator: ['Małgorzata Żebrowska'],
          photographer: 'Jan Kowalski',
          credit: 'Fot. Jan Kowalski',
        },
        items: [
          {
            cardId: cardsA[0].cardId,
            classification: 'artwork',
            shotVariant: 'crop',
            artwork: {
              invNo: '',
              title: 'Światło nad wodą',
              creator: 'Katarzyna Kobro',
              year: '2025',
              medium: 'Olej na płótnie',
              artworkType: 'Painting',
              heightCm: 100,
              widthCm: 120,
              depthCm: null,
              dimensionsRaw: '100 × 120 cm',
              copyright: null,
            },
          },
          {
            cardId: cardsA[1].cardId,
            classification: 'artwork',
            shotVariant: 'wall',
            artwork: {
              invNo: '',
              title: 'Brzask II',
              creator: 'Katarzyna Kobro',
              year: '2026',
              medium: 'Akryl na płótnie',
              artworkType: 'Painting',
              heightCm: 80,
              widthCm: 60,
              depthCm: null,
              dimensionsRaw: '80 × 60 cm',
              copyright: null,
            },
          },
          {
            cardId: cardsA[2].cardId,
            classification: 'artwork',
            shotVariant: 'crop',
            artwork: {
              invNo: '',
              title: 'Rysunek z pracowni',
              creator: 'Katarzyna Kobro',
              year: '2026',
              medium: 'Węgiel na papierze',
              artworkType: 'Drawing',
              heightCm: 50,
              widthCm: 70,
              depthCm: null,
              dimensionsRaw: '50 × 70 cm',
              copyright: null,
            },
          },
        ],
      });
      const planA = svc.getPendingIngestPlan(planAHandle.planId);
      if (!planA) throw new Error('pending ingest plan evicted');
      expect(planA.validation.valid).toBe(true);
      await executeIngestPlan(planA, {
        platform,
        exiftool: engine,
        stagingRootDir: stagingDir,
      });
      await svc.rescanArchive();

      const worksAfterA = svc.listArtworks();
      expect(worksAfterA).toHaveLength(3);
      const swiatlo = worksAfterA.find((a) => a.title === 'Światło nad wodą')!;
      expect(swiatlo.events).toHaveLength(1);
      const eventAId = swiatlo.events![0].eventId;

      const eventsAfterA = svc.listEvents();
      expect(eventsAfterA).toHaveLength(1);
      expect(eventsAfterA[0].artworkCount).toBe(3);

      // 2. Re-ingest the SAME artwork ("Swiatlo nad woda", 2025, unaccented, NO invNo passed) into Event B ("Salon Jesienny", 2026, Kunsthalle)
      const cardsB = await scanIncomingFolder(dropB, platform);
      const planB = await planIngest(
        {
          branch: 'exhibition',
          inputFolder: dropB,
          targetArchiveRoot: archiveDir,
          exhibition: {
            eventKind: 'museum',
            showKind: 'group',
            year: '2026',
            showTitle: 'Salon Jesienny',
            venue: 'Kunsthalle',
            city: 'Berlin',
            country: 'Niemcy',
            curator: [],
            photographer: 'Anna Nowak',
            credit: '',
          },
          items: [
            {
              cardId: cardsB[0].cardId,
              classification: 'artwork',
              shotVariant: 'wall',
              artwork: {
                invNo: '',
                title: 'Swiatlo nad woda',
                creator: 'Katarzyna Kobro',
                year: '2025',
                medium: 'Olej na płótnie',
                artworkType: 'Painting',
                heightCm: 100,
                widthCm: 120,
                depthCm: null,
                dimensionsRaw: '100 × 120 cm',
                copyright: null,
              },
            },
          ],
        },
        cardsB,
        svc.listArtworks(),
      );
      expect(planB.validation.valid).toBe(true);
      await executeIngestPlan(planB, {
        platform,
        exiftool: engine,
        stagingRootDir: stagingDir,
      });
      await svc.rescanArchive();

      // Still 3 artworks total (NO duplicate created for Światło nad wodą)
      const worksAfterB = svc.listArtworks();
      expect(worksAfterB).toHaveLength(3);
      const swiatloAfterB = worksAfterB.find((a) => a.artworkInvNo === swiatlo.artworkInvNo)!;
      expect(swiatloAfterB.events).toHaveLength(2);
      expect(swiatloAfterB.events!.map((e) => e.title)).toEqual(
        expect.arrayContaining(['Ciche ogrody', 'Salon Jesienny']),
      );

      // Detail confirms both events
      const detail = svc.listArtworkDetail(swiatlo.artworkInvNo)!;
      expect(detail.hasNoEvents).toBe(false);
      expect(detail.events).toHaveLength(2);
      const eventBId = detail.events.find((e) => e.title === 'Salon Jesienny')!.eventId;

      // 3. Index-only unlink is refused because event links are derived from embedded file metadata (P-23)
      expect(() => svc.unlinkArtworkFromEvent(swiatlo.artworkInvNo, eventAId)).toThrow(
        /derived from embedded file metadata|not supported/i,
      );

      const afterRefusedUnlink = svc.listArtworkDetail(swiatlo.artworkInvNo)!;
      expect(afterRefusedUnlink).not.toBeNull();
      expect(afterRefusedUnlink.events).toHaveLength(2);
      expect(afterRefusedUnlink.events.map((e) => e.eventId)).toEqual(
        expect.arrayContaining([eventAId, eventBId]),
      );

      const eventsAfterRefusedUnlink = svc.listEvents();
      const eventA = eventsAfterRefusedUnlink.find((e) => e.eventId === eventAId)!;
      expect(eventA).toBeDefined();
      expect(eventA.artworkCount).toBe(3);
    } finally {
      await svc.close();
    }
  });

  it('re-ingesting the same show into a different folder attaches to the SAME event identity', async () => {
    const archiveDir = path.join(tmpRoot, 'archive-same-show');
    const cacheDir = path.join(tmpRoot, 'cache-same-show');
    const stagingDir = path.join(tmpRoot, 'staging-same-show');
    const drop1 = path.join(tmpRoot, 'drop-s1');
    const drop2 = path.join(tmpRoot, 'drop-s2');
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.mkdirSync(drop1, { recursive: true });
    fs.mkdirSync(drop2, { recursive: true });

    fs.writeFileSync(path.join(drop1, 'V1.jpg'), await makeJpegBuffer(200, 150));
    fs.writeFileSync(path.join(drop2, 'V2.jpg'), await makeJpegBuffer(200, 150));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);

      // First delivery uses default folder `26_galeria-repassage_wiosna-2026`
      const cards1 = await scanIncomingFolder(drop1, platform);
      const plan1Handle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: drop1,
        targetArchiveRoot: archiveDir,
        exhibition: {
          eventKind: 'gallery',
          showKind: 'solo',
          year: '2026',
          showTitle: 'Wiosna',
          venue: 'Galeria Repassage',
          city: 'Warszawa',
          country: 'Polska',
          curator: [],
          photographer: '',
          credit: '',
        },
        items: [{ cardId: cards1[0].cardId, classification: 'view', viewKind: 'install' }],
      });
      const plan1 = svc.getPendingIngestPlan(plan1Handle.planId);
      if (!plan1) throw new Error('pending ingest plan evicted');
      await executeIngestPlan(plan1, { platform, exiftool: engine, stagingRootDir: stagingDir });

      // Second delivery uses a different folder template / exhibition folder name, same show title+year+venue
      const cards2 = await scanIncomingFolder(drop2, platform);
      const plan2Handle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: drop2,
        targetArchiveRoot: archiveDir,
        exhibition: {
          eventKind: 'gallery',
          showKind: 'solo',
          year: '2026',
          showTitle: 'Wiosna',
          venue: 'Galeria Repassage',
          city: 'Warszawa',
          country: 'Polska',
          curator: [],
          photographer: '',
          credit: '',
        },
        settings: {
          exhibitionFilenameTemplate: '26_alt-folder_{view}_{seq}',
        },
        items: [{ cardId: cards2[0].cardId, classification: 'view', viewKind: 'space' }],
      });
      const plan2 = svc.getPendingIngestPlan(plan2Handle.planId);
      if (!plan2) throw new Error('pending ingest plan evicted');
      // Adjust target folder path to simulate a completely different folder on disk
      for (const op of plan2.operations) {
        op.targetPath = op.targetPath.replace('26_galeria-repassage_wiosna', '26_repassage_wiosna-dodatek');
        op.relativeTargetNfc = op.relativeTargetNfc.replace(
          '26_galeria-repassage_wiosna',
          '26_repassage_wiosna-dodatek',
        );
      }
      await executeIngestPlan(plan2, { platform, exiftool: engine, stagingRootDir: stagingDir });

      await svc.rescanArchive();
      const events = svc.listEvents();
      expect(events).toHaveLength(1);
      expect(events[0].title).toBe('Wiosna');
      expect(events[0].viewCount).toBe(2);
    } finally {
      await svc.close();
    }
  });
});
