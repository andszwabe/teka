import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import type { CacheDb } from '../../src/core/db/database';
import { writeJsonAtomic } from '../../src/core/import-session/atomic-json';
import {
  ACTIVE_DRAFT_STAGES,
  syncDraftSuggestions as syncDrafts,
} from '../../src/core/import-session/drafts';
import {
  abandonSession,
  createSession,
  describeShot,
  getSessionWithContext,
  setStage,
} from '../../src/core/import-session/service';
import {
  SESSION_RECORD_FILE,
  type ImportStage,
  type SessionRecord,
} from '../../src/core/import-session/types';
import type { ExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { ImportContext } from '../../src/shared/import-context';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const DATE = '2026-05-04T10:00:00.000Z';

function context(overrides: Partial<ImportContext> = {}): ImportContext {
  return {
    captureType: 'exhibition',
    photographer: 'Jan Kowalski',
    eventName: 'Spring Show',
    credit: 'Fot. Jan Kowalski',
    year: '2026',
    venue: 'Example Gallery',
    city: 'Warszawa',
    country: 'Polska',
    curator: ['Ewa Kowal', 'Marek Nowak'],
    untitledWord: 'untitled',
    withArtists: ['Anna Nowak'],
    ...overrides,
  };
}

const stubExiftool = {
  close: async () => {},
  readRawTagsBatch: async () => new Map(),
} as unknown as ExifToolEngine;

function dbOf(service: ArchiveService): CacheDb {
  return (service as unknown as { db: CacheDb }).db;
}

function makeService(root: string): ArchiveService {
  const platform = createDefaultPlatformAdapter({
    cacheBaseDirOverride: path.join(root, 'cache'),
    configBaseDirOverride: path.join(root, 'config'),
  });
  return new ArchiveService(platform, stubExiftool);
}

function advanceToDescribe(importsRoot: string, id: string): void {
  const pathToDescribe: ImportStage[] = [
    'context',
    'source',
    'summary',
    'copy',
    'classify',
    'describe',
  ];
  for (const stage of pathToDescribe) setStage(importsRoot, id, stage);
}

function advanceToCommitted(importsRoot: string, id: string): void {
  advanceToDescribe(importsRoot, id);
  setStage(importsRoot, id, 'review');
  const { record, sessionDir } = getSessionWithContext(importsRoot, id);
  writeJsonAtomic(path.join(sessionDir, SESSION_RECORD_FILE), { ...record, stage: 'committed' });
}

function patchSessionJson(
  vault: string,
  record: SessionRecord,
  patch: Partial<SessionRecord>,
): void {
  const filePath = path.join(vault, 'imports', record.folderName, 'session.json');
  const current = JSON.parse(fs.readFileSync(filePath, 'utf8')) as SessionRecord;
  fs.writeFileSync(filePath, `${JSON.stringify({ ...current, ...patch }, null, 2)}\n`, 'utf8');
}

function stripTimestamps(
  rows: ReturnType<CacheDb['getDraftSuggestionRows']>,
): Array<Omit<ReturnType<CacheDb['getDraftSuggestionRows']>[number], 'updated_at'>> {
  return rows.map(({ updated_at: _updatedAt, ...row }) => row);
}

describe('S5B-08 / S7: paused drafts feed the suggestion pool', () => {
  const roots: string[] = [];
  const services: ArchiveService[] = [];

  afterEach(async () => {
    for (const service of services.splice(0)) {
      await service.closeArchive();
    }
    for (const root of roots.splice(0)) {
      cleanupTempDir(root);
    }
  });

  function makeVault(prefix: string): string {
    const root = createTempDir(prefix);
    roots.push(root);
    const vault = path.join(root, 'vault');
    fs.mkdirSync(vault, { recursive: true });
    return vault;
  }

  function track(service: ArchiveService): ArchiveService {
    services.push(service);
    return service;
  }

  it('an active describe session populates rows and the suggestion pool', async () => {
    const vault = makeVault('teka-draft-sync-active-');
    const importsRoot = path.join(vault, 'imports');
    const record = createSession({
      vault,
      branch: 'event',
      context: context({
        withArtists: ['Anna Nowak', 'Marcel Broodthaers'],
        artistName: 'Marcel Broodthaers',
        hostGalleries: ['Gallery One', 'Gallery Two'],
        defaultMedium: 'Oil on canvas',
      }),
      dateIso: DATE,
    });
    advanceToDescribe(importsRoot, record.id);
    describeShot(importsRoot, record.id, 'shot-1', {
      workTitle: 'Laka Noca',
      medium: 'Oil on canvas',
      viewKind: 'Installation view',
      artworkType: 'Painting',
      venue: 'Example Annex',
      curator: 'Ewa Kowal',
      credit: 'Fot. Jan Kowalski',
      eventName: 'Spring Show',
    });
    describeShot(importsRoot, record.id, 'shot-2', {
      workTitle: 'Second Work',
      medium: 'Oil on board',
      viewKind: 'Detail',
    });

    const service = track(makeService(path.dirname(vault)));
    await service.openArchive(vault);
    const db = dbOf(service);
    expect(service.syncDraftSuggestions()).toBe(1);

    const rows = db.getDraftSuggestionRows(record.id);
    expect(rows.length).toBeGreaterThan(0);
    expect(ACTIVE_DRAFT_STAGES.has(record.stage)).toBe(true);
    expect(rows.map((row) => `${row.field}:${row.value_nfc}`)).toEqual(
      expect.arrayContaining([
        'people:Anna Nowak',
        'people:Marcel Broodthaers',
        'venues:Example Gallery',
        'venues:Example Annex',
        'venues:Gallery One',
        'venues:Gallery Two',
        'cities:Warszawa',
        'countries:Polska',
        'curators:Ewa Kowal',
        'curators:Marek Nowak',
        'photographers:Jan Kowalski',
        'credits:Fot. Jan Kowalski',
        'eventNames:Spring Show',
        'mediums:Oil on canvas',
        'mediums:Oil on board',
        'artworkTypes:Painting',
        'viewKinds:Installation view',
        'viewKinds:Detail',
        'workTitles:Laka Noca',
        'workTitles:Second Work',
      ]),
    );

    const pool = db.getArchiveSuggestionPool();
    expect(pool.people).toEqual(['Anna Nowak', 'Marcel Broodthaers']);
    expect(pool.venues).toEqual(
      expect.arrayContaining(['Example Gallery', 'Example Annex', 'Gallery One', 'Gallery Two']),
    );
    expect(pool.cities).toContain('Warszawa');
    expect(pool.countries).toContain('Polska');
    expect(pool.curators).toContain('Ewa Kowal');
    expect(pool.photographers).toContain('Jan Kowalski');
    expect(pool.credits).toContain('Fot. Jan Kowalski');
    expect(pool.eventNames).toContain('Spring Show');
    expect(pool.mediums).toEqual(expect.arrayContaining(['Oil on canvas', 'Oil on board']));
    expect(pool.artworkTypes).toContain('Painting');
    expect(pool.viewKinds).toEqual(expect.arrayContaining(['Installation view', 'Detail']));
    expect(pool.workTitles).toEqual(expect.arrayContaining(['Laka Noca', 'Second Work']));
  });

  it('deleting the SQLite index and reopening rebuilds identical rows', async () => {
    const vault = makeVault('teka-draft-sync-rebuild-');
    const importsRoot = path.join(vault, 'imports');
    const record = createSession({
      vault,
      branch: 'event',
      context: context({
        withArtists: ['Anna Nowak', 'Marcel Broodthaers'],
        hostGalleries: ['Gallery One'],
        defaultMedium: 'Oil on canvas',
      }),
      dateIso: DATE,
    });
    advanceToDescribe(importsRoot, record.id);
    describeShot(importsRoot, record.id, 'shot-1', {
      workTitle: 'Laka Noca',
      medium: 'Oil on board',
      viewKind: 'Installation view',
    });

    const first = track(makeService(path.dirname(vault)));
    await first.openArchive(vault);
    expect(first.syncDraftSuggestions()).toBe(1);
    const before = dbOf(first).getDraftSuggestionRows();
    expect(before.length).toBeGreaterThan(0);
    const dbPath = dbOf(first).dbPath;
    expect(fs.existsSync(dbPath)).toBe(true);

    await first.closeArchive();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${dbPath}${suffix}`, { force: true });
    expect(fs.existsSync(dbPath)).toBe(false);

    const reopened = track(makeService(path.dirname(vault)));
    await reopened.openArchive(vault);
    await reopened.rescanArchive();
    const after = dbOf(reopened).getDraftSuggestionRows();

    expect(after.map((row) => row.session_id)).toEqual(before.map((row) => row.session_id));
    expect(stripTimestamps(after)).toEqual(stripTimestamps(before));
    expect(after.length).toBe(before.length);
  });

  it('abandoning a session drops its rows and a following rescan keeps them gone', async () => {
    const vault = makeVault('teka-draft-sync-abandon-');
    const importsRoot = path.join(vault, 'imports');
    const record = createSession({
      vault,
      branch: 'event',
      context: context({ venue: 'Abandoned Gallery' }),
      dateIso: DATE,
    });
    advanceToDescribe(importsRoot, record.id);
    describeShot(importsRoot, record.id, 'shot-1', { workTitle: 'Abandoned Work' });

    const service = track(makeService(path.dirname(vault)));
    await service.openArchive(vault);
    expect(dbOf(service).getDraftSuggestionRows(record.id).length).toBeGreaterThan(0);

    abandonSession(importsRoot, record.id);
    expect(service.syncDraftSuggestions()).toBe(0);
    expect(dbOf(service).getDraftSuggestionRows(record.id)).toEqual([]);

    await service.rescanArchive();
    expect(dbOf(service).getDraftSuggestionRows(record.id)).toEqual([]);
    expect(dbOf(service).getArchiveSuggestionPool().venues).not.toContain('Abandoned Gallery');
  });

  it('committed sessions and sessions whose folder vanished contribute no rows', async () => {
    const vault = makeVault('teka-draft-sync-inactive-');
    const importsRoot = path.join(vault, 'imports');
    const active = createSession({
      vault,
      branch: 'event',
      context: context({ venue: 'Active Gallery', eventName: 'Active Show' }),
      dateIso: DATE,
    });
    advanceToDescribe(importsRoot, active.id);
    describeShot(importsRoot, active.id, 'shot-1', { workTitle: 'Active Work' });

    const committed = createSession({
      vault,
      branch: 'event',
      context: context({ venue: 'Committed Gallery', eventName: 'Committed Show' }),
      dateIso: DATE,
    });
    // The draft is seeded while the session is still editable; P-39 now refuses describeShot after commit.
    describeShot(importsRoot, committed.id, 'shot-1', { workTitle: 'Committed Work' });
    advanceToCommitted(importsRoot, committed.id);

    const deleted = createSession({
      vault,
      branch: 'event',
      context: context({ venue: 'Deleted Gallery', eventName: 'Deleted Show' }),
      dateIso: DATE,
    });
    advanceToDescribe(importsRoot, deleted.id);
    describeShot(importsRoot, deleted.id, 'shot-1', { workTitle: 'Deleted Work' });
    fs.rmSync(path.join(importsRoot, deleted.folderName), { recursive: true, force: true });

    const service = track(makeService(path.dirname(vault)));
    await service.openArchive(vault);
    expect(service.syncDraftSuggestions()).toBe(1);
    const rows = dbOf(service).getDraftSuggestionRows();
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((row) => row.session_id))).toEqual(new Set([active.id]));
    expect(rows.some((row) => row.session_id === committed.id)).toBe(false);
    expect(rows.some((row) => row.session_id === deleted.id)).toBe(false);
    expect(dbOf(service).getArchiveSuggestionPool().venues).not.toContain('Committed Gallery');
    expect(dbOf(service).getArchiveSuggestionPool().venues).not.toContain('Deleted Gallery');
  });

  it('schema v1, corrupt and missing import.json records do not throw', async () => {
    const vault = makeVault('teka-draft-sync-tolerate-');
    const importsRoot = path.join(vault, 'imports');

    const goodOne = createSession({
      vault,
      branch: 'event',
      context: context({ venue: 'Good One Gallery', eventName: 'Good One Show' }),
      dateIso: DATE,
    });
    advanceToDescribe(importsRoot, goodOne.id);
    describeShot(importsRoot, goodOne.id, 'shot-1', { workTitle: 'Good One Work' });

    const missingImport = createSession({
      vault,
      branch: 'event',
      context: context({
        venue: 'Missing Import Gallery',
        photographer: 'Missing Import Photographer',
      }),
      dateIso: DATE,
    });
    advanceToDescribe(importsRoot, missingImport.id);
    describeShot(importsRoot, missingImport.id, 'shot-1', { workTitle: 'Missing Import Work' });
    fs.rmSync(path.join(importsRoot, missingImport.folderName, 'import.json'), { force: true });

    const v1 = createSession({
      vault,
      branch: 'event',
      context: context({ venue: 'V1 Ghost Gallery' }),
      dateIso: DATE,
    });
    advanceToDescribe(importsRoot, v1.id);
    patchSessionJson(vault, v1, { schemaVersion: 1 as unknown as 2 });

    const corrupt = createSession({
      vault,
      branch: 'event',
      context: context({ venue: 'Corrupt Ghost Gallery' }),
      dateIso: DATE,
    });
    advanceToDescribe(importsRoot, corrupt.id);
    fs.writeFileSync(
      path.join(importsRoot, corrupt.folderName, 'session.json'),
      'this is not json {{{',
      'utf8',
    );

    const goodTwo = createSession({
      vault,
      branch: 'event',
      context: context({ venue: 'Good Two Gallery', eventName: 'Good Two Show' }),
      dateIso: DATE,
    });
    advanceToDescribe(importsRoot, goodTwo.id);
    describeShot(importsRoot, goodTwo.id, 'shot-1', { workTitle: 'Good Two Work' });

    const service = track(makeService(path.dirname(vault)));
    await expect(service.openArchive(vault)).resolves.toBeDefined();
    expect(() => service.syncDraftSuggestions()).not.toThrow();
    expect(service.syncDraftSuggestions()).toBe(3);

    const rows = dbOf(service).getDraftSuggestionRows();
    const bySession = new Map<string, string[]>();
    for (const row of rows) {
      const list = bySession.get(row.session_id) ?? [];
      list.push(`${row.field}:${row.value_nfc}`);
      bySession.set(row.session_id, list);
    }
    expect(bySession.get(goodOne.id)).toContain('workTitles:Good One Work');
    expect(bySession.get(goodOne.id)).toContain('venues:Good One Gallery');
    expect(bySession.get(goodTwo.id)).toContain('workTitles:Good Two Work');
    expect(bySession.get(missingImport.id)).toContain('workTitles:Missing Import Work');
    expect(bySession.get(missingImport.id)).not.toContain('venues:Missing Import Gallery');
    expect(bySession.has(v1.id)).toBe(false);
    expect(bySession.has(corrupt.id)).toBe(false);

    const pool = dbOf(service).getArchiveSuggestionPool();
    expect(pool.workTitles).toEqual(
      expect.arrayContaining(['Good One Work', 'Good Two Work', 'Missing Import Work']),
    );
    expect(pool.venues).not.toContain('V1 Ghost Gallery');
    expect(pool.venues).not.toContain('Corrupt Ghost Gallery');

    // The pure sync helper also tolerates a missing imports directory.
    expect(() => syncDrafts(path.join(vault, 'no-imports-dir'), dbOf(service))).not.toThrow();
    expect(dbOf(service).getDraftSuggestionRows()).toEqual([]);
  });
});
