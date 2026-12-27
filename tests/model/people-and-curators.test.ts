import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { resolveArchiveCachePaths } from '../../src/core/db/paths';
import { buildPeopleSummaries } from '../../src/core/db/queries';
import { scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { createDefaultBatchDefaults } from '../../src/shared/ingest-draft';
import type { ArtworkSummary, EventSummary } from '../../src/shared/types';
import { CURATOR_SEEDS } from '../../src/shared/vocabularies';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('Step 1: People & Curators taxonomy, curator/text-author seeds, and XMP round-trip', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-people-curators-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('seeds curator autocomplete on a fresh vault and ranks learned curators ahead of seeds', async () => {
    const archiveDir = path.join(tmpRoot, 'fresh-archive');
    const cacheDir = path.join(tmpRoot, 'fresh-cache');
    const configDir = path.join(tmpRoot, 'fresh-config');
    fs.mkdirSync(archiveDir, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      const emptyHits = svc.suggestField('curator', '', 12);
      expect(emptyHits.length).toBeGreaterThan(0);
      expect(emptyHits.every((h) => h.source === 'seed')).toBe(true);
      expect(emptyHits.map((h) => h.value)).toEqual(expect.arrayContaining([...CURATOR_SEEDS]));

      const queryHits = svc.suggestField('curator', 'sze', 8);
      expect(queryHits.some((h) => h.value === 'Harald Szeemann')).toBe(true);

      // Session curator ranks ahead of seeds
      svc.recordSessionSuggestion('curator', 'Arnold Bode');
      const withSession = svc.suggestField('curator', 'ar', 8);
      expect(withSession[0]).toMatchObject({ value: 'Arnold Bode', source: 'session' });
      expect(withSession.some((h) => h.value === 'Harald Szeemann' && h.source === 'seed')).toBe(
        true,
      );
    } finally {
      await svc.close();
    }
  });

  it('aggregates People with merged roles (artist, curator, text_author), feeds curator autocomplete, and rebuilds from XMP', async () => {
    const archiveDir = path.join(tmpRoot, 'people-archive');
    const cacheDir = path.join(tmpRoot, 'people-cache');
    const configDir = path.join(tmpRoot, 'people-config');
    const dropDir = path.join(tmpRoot, 'people-drop');
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.mkdirSync(dropDir, { recursive: true });
    fs.writeFileSync(path.join(dropDir, '01_work.jpg'), await makeJpegBuffer(400, 300));
    fs.writeFileSync(path.join(dropDir, '02_view.jpg'), await makeJpegBuffer(400, 300));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      const cards = await scanIncomingFolder(dropDir, platform);
      const planHandle = await svc.planIngest({
        branch: 'exhibition',
        inputFolder: dropDir,
        targetArchiveRoot: archiveDir,
        batchDefaults: {
          ...createDefaultBatchDefaults(),
          captureType: 'exhibition',
          year: '2026',
          eventName: 'Przejście',
          venue: 'Iolas Gallery',
          curator: ['Ewa Kowal'],
          exhibitionText: 'Tekst kuratorski o wystawie.',
          exhibitionTextAuthor: ['ewa kowal'],
          pressRelease: 'Informacja prasowa.',
          pressReleaseAuthor: 'Marek Nowak',
          artistName: 'Katarzyna Kobro',
          eventParticipants: [{ name: 'Zofia Lis', isSelf: false }],
        },
        items: [
          {
            cardId: cards[0].cardId,
            classification: 'artwork',
            shotVariant: 'crop',
            artwork: {
              invNo: 'TK-26-PC01',
              title: 'Świt',
              creator: 'Katarzyna Kobro',
              year: '2026',
              medium: 'oil on canvas',
              heightCm: 80,
              widthCm: 100,
              depthCm: null,
              dimensionsRaw: '80 × 100 cm',
              copyright: null,
            },
          },
          {
            cardId: cards[1].cardId,
            classification: 'view',
            viewKind: 'install',
          },
        ],
      });
      const plan = svc.getPendingIngestPlan(planHandle.planId);
      if (!plan) throw new Error('pending ingest plan evicted');
      expect(plan.validation.valid).toBe(true);
      await svc.executeIngest(planHandle.planId);

      const people = svc.listPeople();
      const ewa = people.find((p) => p.name.toLowerCase() === 'ewa kowal');
      expect(ewa).toBeDefined();
      expect(ewa!.roles).toEqual(['curator', 'text_author']);
      expect(ewa!.eventCount).toBe(1);

      const marek = people.find((p) => p.name === 'Marek Nowak');
      expect(marek).toBeDefined();
      expect(marek!.roles).toEqual(['text_author']);

      const katarzyna = people.find((p) => p.name === 'Katarzyna Kobro');
      expect(katarzyna).toBeDefined();
      expect(katarzyna!.roles).toEqual(['artist']);
      expect(katarzyna!.artworkCount).toBe(1);

      const zofia = people.find((p) => p.name === 'Zofia Lis');
      expect(zofia).toBeDefined();
      expect(zofia!.roles).toEqual(['artist']);

      expect(svc.listPeople({ role: 'curator' }).map((p) => p.name.toLowerCase())).toContain(
        'ewa kowal',
      );
      expect(svc.listPeople({ role: 'text_author' })).toHaveLength(2);

      // Exhibition text authors & curators both appear in curator autocomplete
      const curatorHits = svc.suggestField('curator', 'marek', 8);
      expect(curatorHits.some((h) => h.value === 'Marek Nowak')).toBe(true);
    } finally {
      await svc.close();
    }

    // Wipe disposable SQLite cache and verify full reconstruction from embedded XMP
    const cachePaths = resolveArchiveCachePaths(cacheDir, archiveDir);
    fs.rmSync(cachePaths.archiveCacheDir, { recursive: true, force: true });

    const reopened = new ArchiveService(platform, engine);
    try {
      await reopened.openArchive(archiveDir);
      const peopleAfterRebuild = reopened.listPeople();
      const ewaRebuilt = peopleAfterRebuild.find((p) => p.name.toLowerCase() === 'ewa kowal');
      expect(ewaRebuilt?.roles).toEqual(['curator', 'text_author']);
      expect(peopleAfterRebuild.find((p) => p.name === 'Marek Nowak')?.roles).toEqual([
        'text_author',
      ]);
      expect(reopened.suggestField('curator', 'marek', 8).some((h) => h.value === 'Marek Nowak')).toBe(
        true,
      );
    } finally {
      await reopened.close();
    }
  });
});

function makeArtwork(invNo: string, creator: string): ArtworkSummary {
  return {
    artworkInvNo: invNo,
    title: `Work ${invNo}`,
    creators: [creator],
    creator,
    year: '2026',
    dimensionsRaw: null,
    heightCm: null,
    widthCm: null,
    depthCm: null,
    medium: null,
    copyright: null,
    stackCount: 1,
    folderPathNfc: null,
  };
}

function makeEvent(overrides: Partial<EventSummary> = {}): EventSummary {
  return {
    eventId: 'ev-1',
    title: 'Wystawa',
    kind: 'gallery',
    composition: 'solo',
    participants: [],
    year: '2026',
    venue: 'Galeria',
    city: null,
    country: null,
    textAuthors: [],
    curators: [],
    defaultFolderPath: null,
    artworkCount: 1,
    viewCount: 0,
    fileCount: 0,
    stackCount: 0,
    ...overrides,
  };
}

describe('D-142: the vault artist is the first person, always', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-self-first-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('emits exactly one person on an empty vault: index 0, marked Me, named after the artist', async () => {
    const archiveDir = path.join(tmpRoot, 'self-empty-archive');
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'self-empty-cache'),
      configBaseDirOverride: path.join(tmpRoot, 'self-empty-config'),
    });
    fs.mkdirSync(archiveDir, { recursive: true });

    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      svc.saveArtistProfile({ ...svc.getArtistProfile(), artistName: 'Katarzyna Kobro' });

      const people = svc.listPeople();
      expect(people).toHaveLength(1);
      expect(people[0]).toMatchObject({ name: 'Katarzyna Kobro', isSelf: true });
      expect(people[0].roles).toContain('artist');
      expect(people[0].artworkCount).toBe(0);
    } finally {
      await svc.close();
    }
  });

  it('keeps the artist at index 0 when the other names sort ahead of theirs', () => {
    const people = buildPeopleSummaries({
      artworkSummaries: [makeArtwork('TK-26-01', 'Anna Nowak'), makeArtwork('TK-26-02', 'Marek Nowak')],
      eventSummaries: [],
      eventParticipants: [],
      selfName: 'Zofia Lis',
    });

    expect(people.map((p) => p.name)).toEqual(['Zofia Lis', 'Anna Nowak', 'Marek Nowak']);
    expect(people[0].isSelf).toBe(true);
    expect(people.slice(1).every((p) => !p.isSelf)).toBe(true);
  });

  it('marks works by the artist as self and counts them without an event participant row', () => {
    const people = buildPeopleSummaries({
      artworkSummaries: [makeArtwork('TK-26-03', 'Zofia Lis')],
      eventSummaries: [],
      eventParticipants: [],
      selfName: 'Zofia Lis',
    });

    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({ name: 'Zofia Lis', isSelf: true, artworkCount: 1 });
    expect(people[0].artworkInvNos).toEqual(['TK-26-03']);
  });

  it('does not duplicate or promote a curator or participant who shares the artist name', () => {
    const people = buildPeopleSummaries({
      artworkSummaries: [makeArtwork('TK-26-04', 'Zofia Lis')],
      eventSummaries: [makeEvent({ curators: ['Zofia Lis'] })],
      eventParticipants: [{ event_id: 'ev-1', person_name: 'Zofia Lis', is_self: 0 }],
      selfName: 'Zofia Lis',
    });

    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({ name: 'Zofia Lis', isSelf: true, artworkCount: 1 });
    expect(people[0].roles).toEqual(['artist', 'curator']);
  });

  it('lists every curator of an event', () => {
    const people = buildPeopleSummaries({
      artworkSummaries: [],
      eventSummaries: [makeEvent({ curators: ['Marek Nowak', 'Anna Nowak'] })],
      eventParticipants: [],
    });

    expect(people.map((p) => p.name).sort()).toEqual(['Anna Nowak', 'Marek Nowak']);
    expect(people.every((p) => p.roles.includes('curator'))).toBe(true);
  });
});
