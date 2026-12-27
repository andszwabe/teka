import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { executeIngestPlan, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { createDefaultBatchDefaults } from '../../src/shared/ingest-draft';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('Model: Venues & People tabs queries (ArchiveService.listVenues & listPeople)', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-model-vp-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('groups events by venue and lists participants by role (artist, curator, text_author)', async () => {
    const archiveDir = path.join(tmpRoot, 'archive');
    const cacheDir = path.join(tmpRoot, 'cache');
    const stagingDir = path.join(tmpRoot, 'staging');
    const drop1 = path.join(tmpRoot, 'drop-1');
    const drop2 = path.join(tmpRoot, 'drop-2');
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.mkdirSync(drop1, { recursive: true });
    fs.mkdirSync(drop2, { recursive: true });

    fs.writeFileSync(path.join(drop1, '01_work.jpg'), await makeJpegBuffer(200, 150));
    fs.writeFileSync(path.join(drop1, '02_view.jpg'), await makeJpegBuffer(200, 150));
    fs.writeFileSync(path.join(drop2, '01_view.jpg'), await makeJpegBuffer(200, 150));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);

    try {
      await svc.openArchive(archiveDir);
      svc.saveArtistProfile({
        artistName: 'Katarzyna Kobro',
        defaultMedium: 'Oil on canvas',
        defaultCopyright: '© Katarzyna Kobro',
        defaultCity: 'Warsaw',
        defaultCountry: 'Poland',
      });

      const work1 = {
        invNo: 'TK-26-VP01',
        title: 'Early Morning',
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

      const cards1 = await scanIncomingFolder(drop1, platform);
      const plan1Handle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: drop1,
        targetArchiveRoot: archiveDir,
        exhibition: {
          eventKind: 'gallery',
          showKind: 'solo',
          year: '2026',
          showTitle: 'First Show',
          venue: 'Galeria Iolas',
          city: 'Warsaw',
          country: 'Poland',
          curator: ['Marek Nowak'],
          exhibitionText: 'Intro text.',
          exhibitionTextAuthor: ['Zofia Zielinska'],
          photographer: 'Jan Foto',
          credit: 'Fot. Jan Foto',
        },
        items: [
          { cardId: cards1[0].cardId, classification: 'artwork', artwork: work1, shotVariant: 'crop' },
          { cardId: cards1[1].cardId, classification: 'view', viewKind: 'install', visibleArtworks: [work1] },
        ],
      });
      const plan1 = svc.getPendingIngestPlan(plan1Handle.planId);
      if (!plan1) throw new Error('pending ingest plan evicted');
      expect(plan1.validation.valid).toBe(true);
      await executeIngestPlan(plan1, { platform, exiftool: engine, stagingRootDir: stagingDir });

      // Second show at same venue (different case) to test venue grouping
      const cards2 = await scanIncomingFolder(drop2, platform);
      const plan2Handle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: drop2,
        targetArchiveRoot: archiveDir,
        batchDefaults: {
          ...createDefaultBatchDefaults(svc.getArtistProfile()),
          eventParticipants: [
            { name: 'Katarzyna Kobro', isSelf: true },
            { name: 'Tomasz Zielinski', isSelf: false },
          ],
        },
        exhibition: {
          eventKind: 'gallery',
          showKind: 'duo',
          year: '2025',
          showTitle: 'Second Show',
          venue: 'galeria iolas',
          city: 'Warsaw',
          country: 'Poland',
          curator: ['Ugo Kowalczyk'],
          photographer: 'Jan Foto',
          credit: 'Fot. Jan Foto',
        },
        items: [
          {
            cardId: cards2[0].cardId,
            classification: 'view',
            viewKind: 'install',
            visibleArtworks: [],
            eventParticipants: [
              { name: 'Katarzyna Kobro', isSelf: true },
              { name: 'Tomasz Zielinski', isSelf: false },
            ],
          },
        ],
      });
      const plan2 = svc.getPendingIngestPlan(plan2Handle.planId);
      if (!plan2) throw new Error('pending ingest plan evicted');
      expect(plan2.validation.valid).toBe(true);
      await executeIngestPlan(plan2, { platform, exiftool: engine, stagingRootDir: stagingDir });
      await svc.rescanArchive();

      const venues = svc.listVenues();
      expect(venues).toHaveLength(1);
      expect(venues[0].name).toBe('Galeria Iolas');
      expect(venues[0].city).toBe('Warsaw');
      expect(venues[0].country).toBe('Poland');
      expect(venues[0].eventCount).toBe(2);
      expect(venues[0].artworkCount).toBe(1);
      expect(venues[0].years).toEqual(['2026', '2025']);
      expect(venues[0].events.map((e) => e.title)).toContain('First Show');
      expect(venues[0].events.map((e) => e.title)).toContain('Second Show');

      expect(svc.listVenues({ city: 'warsaw' })).toHaveLength(1);
      expect(svc.listVenues({ city: 'Berlin' })).toHaveLength(0);

      const allPeople = svc.listPeople();
      expect(allPeople.find((p) => p.name === 'Katarzyna Kobro')?.roles).toContain('artist');
      expect(allPeople.find((p) => p.name === 'Tomasz Zielinski')?.roles).toEqual(['artist']);
      expect(allPeople.find((p) => p.name === 'Marek Nowak')?.roles).toEqual(['curator']);
      expect(allPeople.find((p) => p.name === 'Zofia Zielinska')?.roles).toEqual(['text_author']);

      const curatorsOnly = svc.listPeople({ role: 'curator' });
      expect(curatorsOnly.map((c) => c.name).sort()).toEqual(['Marek Nowak', 'Ugo Kowalczyk']);
    } finally {
      svc.close();
    }
  });
});
