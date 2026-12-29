import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { OpsDb } from '../../src/core/db/ops-db';
import {
  resolveArchiveCachePaths,
  resolveVaultHistoryStatePath,
  resolveVaultJournalPath,
} from '../../src/core/db/paths';
import { readOrCreateVaultId } from '../../src/core/vault/vault-id';
import {
  NavigationHistory,
  type NavigationClock,
} from '../../src/core/history/navigation';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  HISTORY_CORRUPT_SAVE_MESSAGE,
  type NavigationLocation,
} from '../../src/shared/history';
import type { DualLayerMetadata } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';
import { seedExternalExifTool } from '../fixtures/metadata-fixtures';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

class FakeClock implements NavigationClock {
  private nextHandle = 1;

  private now = 0;

  private readonly timers = new Map<number, { dueAt: number; callback: () => void }>();

  setTimeout(callback: () => void, delayMs: number): number {
    const handle = this.nextHandle;
    this.nextHandle += 1;
    this.timers.set(handle, { dueAt: this.now + delayMs, callback });
    return handle;
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }

  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      let nextHandle: number | null = null;
      let nextDue = Number.POSITIVE_INFINITY;
      for (const [handle, timer] of this.timers) {
        if (timer.dueAt <= target && timer.dueAt < nextDue) {
          nextHandle = handle;
          nextDue = timer.dueAt;
        }
      }
      if (nextHandle === null) break;
      const timer = this.timers.get(nextHandle);
      this.timers.delete(nextHandle);
      if (timer === undefined) continue;
      this.now = timer.dueAt;
      timer.callback();
    }
    this.now = target;
  }

  pendingCount(): number {
    return this.timers.size;
  }
}

interface LocationPatch {
  stage?: NavigationLocation['stage'];
  viewMode?: NavigationLocation['viewMode'];
  selection?: Partial<NavigationLocation['selection']>;
  filters?: Partial<NavigationLocation['filters']>;
}

function makeLocation(patch: LocationPatch = {}): NavigationLocation {
  return {
    stage: patch.stage ?? 'browse',
    viewMode: patch.viewMode ?? 'artworks',
    selection: {
      folderPathNfc: null,
      artworkInvNo: null,
      eventId: null,
      venueKey: null,
      personKey: null,
      shotKeys: [],
      loupeShotKey: null,
      ...patch.selection,
    },
    filters: {
      search: '',
      year: null,
      assetRole: 'all',
      missingJpegOnly: false,
      cloudOnly: false,
      artwork: {},
      event: {},
      venue: {},
      person: {},
      ...patch.filters,
    },
  };
}

function makeHistory(): { nav: NavigationHistory; clock: FakeClock } {
  const clock = new FakeClock();
  return { nav: new NavigationHistory({ clock }), clock };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('NavigationHistory stack semantics', () => {
  it('makes the first committed location present with empty past and future', () => {
    const { nav } = makeHistory();
    const location = makeLocation({ selection: { artworkInvNo: 'AOS-1' } });

    expect(nav.status().present).toBeNull();
    expect(nav.commit(location)).toBe(true);

    const status = nav.status();
    expect(status.present).toEqual(location);
    expect(status.canBack).toBe(false);
    expect(status.canForward).toBe(false);
    expect(status.pendingCoalesced).toBe(false);
  });

  it('treats an identical commit as a no-op', () => {
    const { nav } = makeHistory();
    const location = makeLocation({ selection: { artworkInvNo: 'AOS-1' } });

    nav.commit(location);
    expect(nav.commit(makeLocation({ selection: { artworkInvNo: 'AOS-1' } }))).toBe(false);
    expect(nav.status().canBack).toBe(false);
    expect(nav.back()).toBe(false);
  });

  it('ignores object key order but retains array order when comparing commits', () => {
    const { nav } = makeHistory();
    nav.commit(
      makeLocation({
        filters: {
          artwork: { search: 'ruiny', year: '2020' },
        },
      }),
    );

    const reordered: NavigationLocation = {
      ...makeLocation(),
      filters: {
        ...makeLocation().filters,
        artwork: { year: '2020', search: 'ruiny' },
      },
    };
    expect(nav.commit(reordered)).toBe(false);

    nav.commit(makeLocation({ selection: { shotKeys: ['s1', 's2'] } }));
    expect(nav.commit(makeLocation({ selection: { shotKeys: ['s2', 's1'] } }))).toBe(true);
  });

  it('a discrete push clears the forward stack', () => {
    const { nav } = makeHistory();
    nav.commit(makeLocation({ selection: { artworkInvNo: 'A' } }));
    nav.commit(makeLocation({ selection: { artworkInvNo: 'B' } }));
    expect(nav.back()).toBe(true);
    expect(nav.status().canForward).toBe(true);

    nav.commit(makeLocation({ selection: { artworkInvNo: 'C' } }));
    expect(nav.status().canForward).toBe(false);
    expect(nav.status().present?.selection.artworkInvNo).toBe('C');
  });

  it('back and forward move between entries without pushing new ones', () => {
    const { nav } = makeHistory();
    const a = makeLocation({ selection: { artworkInvNo: 'A' } });
    const b = makeLocation({ selection: { artworkInvNo: 'B' } });
    const c = makeLocation({ selection: { artworkInvNo: 'C' } });
    nav.commit(a);
    nav.commit(b);
    nav.commit(c);

    expect(nav.back()).toBe(true);
    expect(nav.status().present).toEqual(b);
    expect(nav.status().canBack).toBe(true);
    expect(nav.status().canForward).toBe(true);

    expect(nav.back()).toBe(true);
    expect(nav.status().present).toEqual(a);
    expect(nav.status().canBack).toBe(false);
    expect(nav.status().canForward).toBe(true);

    expect(nav.forward()).toBe(true);
    expect(nav.status().present).toEqual(b);
    expect(nav.forward()).toBe(true);
    expect(nav.status().present).toEqual(c);
    expect(nav.status().canForward).toBe(false);
  });

  it('refuses back and forward at the empty ends without throwing', () => {
    const { nav } = makeHistory();
    nav.commit(makeLocation());

    expect(nav.back()).toBe(false);
    expect(nav.forward()).toBe(false);
    expect(nav.status().present).toEqual(makeLocation());
  });

  const pushCases: Array<[string, LocationPatch]> = [
    ['stage change', { stage: 'describe' }],
    ['viewMode change', { viewMode: 'events' }],
    ['selection change', { selection: { artworkInvNo: 'AOS-2' } }],
    ['discrete filter change', { filters: { year: '2021' } }],
    ['loupe open', { selection: { loupeShotKey: 'shot-1' } }],
  ];

  it.each(pushCases)('pushes on a %s', (_label, patch) => {
    const { nav } = makeHistory();
    nav.commit(makeLocation());
    nav.commit(makeLocation(patch));

    expect(nav.status().canBack).toBe(true);
    expect(nav.status().present).toEqual(makeLocation(patch));
  });

  it('replaces the present entry when only the loupe closes', () => {
    const { nav } = makeHistory();
    const withLoupe = makeLocation({ selection: { artworkInvNo: 'AOS-1', loupeShotKey: 's1' } });
    const withoutLoupe = makeLocation({ selection: { artworkInvNo: 'AOS-1' } });

    nav.commit(withLoupe);
    expect(nav.commit(withoutLoupe)).toBe(true);

    const status = nav.status();
    expect(status.present).toEqual(withoutLoupe);
    expect(status.canBack).toBe(false);
    expect(status.canForward).toBe(false);
  });

  it('supports loupe back/forward and replaces present in place on close so next back returns to pre-loupe location', () => {
    const { nav } = makeHistory();
    const grid = makeLocation({ selection: { shotKeys: ['s1'], loupeShotKey: null } });
    const loupe = makeLocation({ selection: { shotKeys: ['s1'], loupeShotKey: 's1' } });
    const loupeClose = makeLocation({ selection: { shotKeys: ['s1'], loupeShotKey: null } });

    expect(nav.commit(grid)).toBe(true);
    expect(nav.commit(loupe)).toBe(true);

    expect(nav.back()).toBe(true);
    expect(nav.status()).toMatchObject({
      present: grid,
      canBack: false,
      canForward: true,
    });

    expect(nav.forward()).toBe(true);
    expect(nav.status().present).toEqual(loupe);

    expect(nav.commit(loupeClose)).toBe(true);
    expect(nav.status()).toMatchObject({
      present: loupeClose,
      canBack: true,
      canForward: false,
    });

    expect(nav.back()).toBe(true);
    expect(nav.status().present).toEqual(grid);
    expect(nav.status().present?.selection.loupeShotKey).toBeNull();
    expect(nav.status().canBack).toBe(false);
  });
});

describe('NavigationHistory coalescing', () => {
  it('coalesces same-key commits into one replace after the idle window', () => {
    const { nav, clock } = makeHistory();
    const base = makeLocation();
    nav.commit(base);

    nav.commit(makeLocation({ filters: { search: 'r' } }), { coalesceKey: 'search' });
    nav.commit(makeLocation({ filters: { search: 'ru' } }), { coalesceKey: 'search' });

    expect(nav.status().present).toEqual(base);
    expect(nav.status().pendingCoalesced).toBe(true);
    expect(clock.pendingCount()).toBe(1);

    clock.advance(799);
    expect(nav.status().present).toEqual(base);

    clock.advance(1);
    const status = nav.status();
    expect(status.present).toEqual(makeLocation({ filters: { search: 'ru' } }));
    expect(status.canBack).toBe(false);
    expect(status.canForward).toBe(false);
    expect(status.pendingCoalesced).toBe(false);
  });

  it('flushes a different coalesce key before starting the new pending entry', () => {
    const { nav, clock } = makeHistory();
    nav.commit(makeLocation());

    nav.commit(makeLocation({ filters: { search: 'ruiny' } }), { coalesceKey: 'search' });
    nav.commit(makeLocation({ filters: { year: '2020' } }), { coalesceKey: 'year' });

    // The old pending entry was applied as a replace, not a push.
    expect(nav.status().present).toEqual(makeLocation({ filters: { search: 'ruiny' } }));
    expect(nav.status().canBack).toBe(false);
    expect(nav.status().pendingCoalesced).toBe(true);

    clock.advance(800);
    expect(nav.status().present).toEqual(makeLocation({ filters: { year: '2020' } }));
    expect(nav.status().canBack).toBe(false);
  });

  it('a discrete commit flushes the pending entry before pushing', () => {
    const { nav } = makeHistory();
    nav.commit(makeLocation());

    const coalesced = makeLocation({ filters: { search: 'ruiny' } });
    nav.commit(coalesced, { coalesceKey: 'search' });
    const discrete = makeLocation({ stage: 'describe' });
    nav.commit(discrete);

    expect(nav.status().present).toEqual(discrete);
    expect(nav.status().canBack).toBe(true);
    expect(nav.status().pendingCoalesced).toBe(false);

    nav.back();
    expect(nav.status().present).toEqual(coalesced);
  });

  it('flush applies the pending entry immediately and clears the timer', () => {
    const { nav, clock } = makeHistory();
    nav.commit(makeLocation());
    nav.commit(makeLocation({ filters: { search: 'ru' } }), { coalesceKey: 'search' });

    expect(nav.flush()).toBe(true);
    expect(nav.status().present).toEqual(makeLocation({ filters: { search: 'ru' } }));
    expect(nav.status().pendingCoalesced).toBe(false);
    expect(clock.pendingCount()).toBe(0);
    expect(nav.flush()).toBe(false);
  });

  it('back and forward apply a pending entry first', () => {
    const { nav } = makeHistory();
    nav.commit(makeLocation({ selection: { artworkInvNo: 'A' } }));
    nav.commit(makeLocation({ selection: { artworkInvNo: 'B' } }));

    nav.commit(makeLocation({ selection: { artworkInvNo: 'B' }, filters: { year: '2022' } }), {
      coalesceKey: 'year',
    });

    expect(nav.back()).toBe(true);
    expect(nav.status().present).toEqual(makeLocation({ selection: { artworkInvNo: 'A' } }));

    nav.forward();
    expect(nav.status().present).toEqual(
      makeLocation({ selection: { artworkInvNo: 'B' }, filters: { year: '2022' } }),
    );
  });

  it('applying a pending entry equal to present is a no-op', () => {
    const { nav } = makeHistory();
    nav.commit(makeLocation());
    nav.commit(makeLocation(), { coalesceKey: 'search' });

    expect(nav.flush()).toBe(false);
    expect(nav.status().present).toEqual(makeLocation());
    expect(nav.status().canBack).toBe(false);
  });
});

describe('NavigationHistory reset', () => {
  it('discards both stack directions and the pending entry', () => {
    const { nav } = makeHistory();
    nav.commit(makeLocation({ selection: { artworkInvNo: 'A' } }));
    nav.commit(makeLocation({ selection: { artworkInvNo: 'B' } }));
    nav.back();
    nav.commit(makeLocation({ filters: { search: 'x' } }), { coalesceKey: 'search' });

    const replacement = makeLocation({ stage: 'ingest', viewMode: 'folders' });
    nav.reset(replacement);

    const status = nav.status();
    expect(status.present).toEqual(replacement);
    expect(status.canBack).toBe(false);
    expect(status.canForward).toBe(false);
    expect(status.pendingCoalesced).toBe(false);
  });
});

describe('NavigationHistory is inert', () => {
  it('performs zero filesystem writes across commit/back/forward/flush/reset', () => {
    const { nav, clock } = makeHistory();
    const writeFileSync = vi.spyOn(fs, 'writeFileSync');
    const openSync = vi.spyOn(fs, 'openSync');
    const renameSync = vi.spyOn(fs, 'renameSync');
    const mkdirSync = vi.spyOn(fs, 'mkdirSync');
    const fsyncSync = vi.spyOn(fs, 'fsyncSync');

    const a = makeLocation({ selection: { artworkInvNo: 'A' } });
    const b = makeLocation({ selection: { artworkInvNo: 'B' } });
    nav.commit(a);
    nav.commit(b);
    nav.commit(makeLocation({ filters: { search: 'ru' } }), { coalesceKey: 'search' });
    clock.advance(800);
    nav.back();
    nav.forward();
    nav.flush();
    nav.reset(a);

    expect(writeFileSync).not.toHaveBeenCalled();
    expect(openSync).not.toHaveBeenCalled();
    expect(renameSync).not.toHaveBeenCalled();
    expect(mkdirSync).not.toHaveBeenCalled();
    expect(fsyncSync).not.toHaveBeenCalled();
  });

  it('imports no filesystem, archive, metadata, journal or transaction module', () => {
    const source = fs.readFileSync(
      path.join(REPO_ROOT, 'src', 'core', 'history', 'navigation.ts'),
      'utf8',
    );
    const specifiers = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);

    expect(specifiers).toEqual(['../../shared/history']);
    expect(source).not.toMatch(/\brequire\s*\(/);
    expect(source).not.toMatch(/archive-service|metadata\/journal|transactions|node:fs/);
  });
});

interface SeedWorkSpec {
  workFolder: string;
  invNo: string;
  title: string;
  creator?: string;
  eventTitle?: string;
  venue?: string;
  city?: string;
  country?: string;
  roles?: string[];
}

async function createSeededVault(
  root: string,
  name: string,
  works: SeedWorkSpec[],
): Promise<{
  vaultDir: string;
  filePaths: string[];
}> {
  const vaultDir = path.join(root, name);
  fs.mkdirSync(vaultDir, { recursive: true });
  const filePaths: string[] = [];

  for (const work of works) {
    const workDir = path.join(vaultDir, '2026', work.workFolder);
    fs.mkdirSync(workDir, { recursive: true });
    const creator = work.creator ?? 'Katarzyna Kobro';
    const eventTitle = work.eventTitle ?? 'Wystawa Testowa';
    const venue = work.venue ?? 'Galeria Test';
    const city = work.city ?? 'Warszawa';
    const country = work.country ?? 'Polska';
    const roles = work.roles ?? ['crop'];

    for (const role of roles) {
      const filePath = path.join(workDir, `${work.workFolder}_${role}.jpg`);
      fs.writeFileSync(filePath, await makeJpegBuffer(80, 60));

      await seedExternalExifTool(filePath, [
        `-XMP-xmpMM:DocumentID=xmp.did:${crypto.randomUUID()}`,
        `-XMP-dc:Title=${work.title}`,
        `-IPTC:ObjectName=${work.title}`,
        `-XMP-iptcExt:ArtworkOrObject={AOSourceInvNo=${work.invNo},AOTitle=${work.title},AOCreator=${creator}}`,
        `-XMP-iptcExt:Event=${eventTitle}`,
        `-XMP-iptcExt:LocationShown={Sublocation=${venue},City=${city},CountryName=${country}}`,
        '-XMP-dc:Subject+=type:artwork',
        '-XMP-dc:Subject+=shot:crop',
        '-XMP-dc:Subject+=event:gallery',
        '-XMP-dc:Subject+=show:solo',
        '-XMP-dc:Subject+=event-year:2026',
      ]);
      filePaths.push(filePath);
    }
  }

  return { vaultDir, filePaths };
}

function makeSaveMeta(
  title: string,
  invNo = 'TK-26-NAV1',
  creator = 'Katarzyna Kobro',
): DualLayerMetadata {
  return {
    assetType: 'artwork',
    shotVariant: 'crop',
    artworks: [
      {
        invNo,
        title,
        creator,
        year: '2026',
        medium: 'oil on canvas',
        heightCm: 80,
        widthCm: 100,
        depthCm: null,
        dimensionsRaw: '80 × 100 cm',
        copyright: null,
      },
    ],
    eventTitle: 'Wystawa Testowa',
    eventKind: 'gallery',
    eventYear: '2026',
    openingDate: '2026-03-01',
    closingDate: '2026-05-01',
    showKind: 'solo',
    venue: 'Galeria Test',
    city: 'Warszawa',
    country: 'Polska',
    curator: null,
    photographer: null,
    credit: null,
    copyright: null,
    destinations: ['website'],
    autoGeneratedJpeg: false,
    captionExtra: null,
    documentId: null,
    instanceId: null,
  };
}

function readBatchTxCount(dbPath: string): number {
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db.prepare('SELECT COUNT(*) AS cnt FROM batch_tx').get() as { cnt: number };
    return row.cnt;
  } finally {
    db.close();
  }
}

describe('ArchiveService navigation session wiring and refusals', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;
  const openedServices: ArchiveService[] = [];

  beforeAll(() => {
    tmpRoot = createTempDir('teka-nav-service-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterEach(async () => {
    for (const svc of openedServices.splice(0)) {
      await svc.close();
    }
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  function createService(name: string): {
    svc: ArchiveService;
    root: string;
    cacheDir: string;
    configDir: string;
  } {
    const root = path.join(tmpRoot, name);
    const cacheDir = path.join(root, 'cache');
    const configDir = path.join(root, 'config');
    fs.mkdirSync(root, { recursive: true });
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    openedServices.push(svc);
    return { svc, root, cacheDir, configDir };
  }

  function createPlatform(root: string): ReturnType<typeof createDefaultPlatformAdapter> {
    return createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(root, 'cache'),
      configBaseDirOverride: path.join(root, 'config'),
    });
  }

  it('returns empty navigation status without throwing on a closed service', async () => {
    const { svc, root } = createService('closed');
    const empty = {
      present: null,
      canBack: false,
      canForward: false,
      pendingCoalesced: false,
    };

    expect(svc.navigationStatus()).toEqual(empty);
    expect(svc.navigationCommit(makeLocation({ selection: { artworkInvNo: 'TK-26-X' } }))).toEqual(
      empty,
    );
    expect(svc.navigationBack()).toEqual(empty);
    expect(svc.navigationForward()).toEqual(empty);
    expect(svc.navigationFlush()).toEqual(empty);

    const { vaultDir } = await createSeededVault(root, 'vault-a', [
      { workFolder: '26_closed_test_80x100cm', invNo: 'TK-26-C1', title: 'Closed Test' },
    ]);
    await svc.openArchive(vaultDir);
    svc.navigationCommit(makeLocation({ selection: { artworkInvNo: 'TK-26-C1' } }));
    expect(svc.navigationStatus().present?.selection.artworkInvNo).toBe('TK-26-C1');

    await svc.closeArchive();
    expect(svc.navigationStatus()).toEqual(empty);
    expect(svc.navigationCommit(makeLocation({ selection: { artworkInvNo: 'TK-26-C1' } }))).toEqual(
      empty,
    );
    expect(svc.navigationBack()).toEqual(empty);
    expect(svc.navigationForward()).toEqual(empty);
    expect(svc.navigationFlush()).toEqual(empty);
  });

  it('wires historySessionId on open and keeps navigation inert (zero WAL tx, zero history-state.json)', async () => {
    const { svc, root } = createService('wired-inert');
    const { vaultDir } = await createSeededVault(root, 'vault-a', [
      {
        workFolder: '26_inert_one_80x100cm',
        invNo: 'TK-26-IN1',
        title: 'Inert One',
        creator: 'Katarzyna Kobro',
        eventTitle: 'Inert Show',
        venue: 'Galeria Inert',
      },
      {
        workFolder: '26_inert_two_80x100cm',
        invNo: 'TK-26-IN2',
        title: 'Inert Two',
        creator: 'Jan Kowalski',
        eventTitle: 'Second Show',
        venue: 'Galeria Druga',
      },
    ]);

    await svc.openArchive(vaultDir);

    const sessionId = svc.getHistorySessionState().historySessionId;
    expect(typeof sessionId).toBe('string');
    expect(sessionId).not.toBe('');
    expect((await svc.getMetadataHistoryStatus()).historySessionId).toBe(sessionId);

    const artworks = svc.listArtworks();
    const events = svc.listEvents();
    const venues = svc.listVenues();
    const people = svc.listPeople();
    // D-142: people[0] is the archive artist's Me row, which carries no links on an unconfigured vault.
    const linkedPerson = people.find(
      (p) => p.artworkInvNos.length > 0 || p.eventIds.length > 0,
    )!;
    const stacks = svc.listStacks();
    const folders = svc.getFolderTree();

    expect(artworks).toHaveLength(2);
    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(venues.length).toBeGreaterThanOrEqual(2);
    expect(people.length).toBeGreaterThanOrEqual(2);
    expect(stacks).toHaveLength(2);
    expect(folders.length).toBeGreaterThanOrEqual(1);

    const folderPathNfc = folders[0].children[0]?.pathNfc ?? folders[0].pathNfc;
    const locArtwork = makeLocation({
      viewMode: 'artworks',
      selection: {
        artworkInvNo: artworks[0].artworkInvNo,
        shotKeys: [stacks[0].shotKey],
      },
    });
    const locEventVenuePersonFolder = makeLocation({
      stage: 'describe',
      viewMode: 'events',
      selection: {
        folderPathNfc,
        eventId: events[0].eventId,
        venueKey: venues[0].venueKey,
        personKey: linkedPerson.personKey,
        shotKeys: [stacks[1].shotKey],
      },
    });
    const locLoupeOpen = makeLocation({
      stage: 'describe',
      viewMode: 'events',
      selection: {
        folderPathNfc,
        eventId: events[0].eventId,
        venueKey: venues[0].venueKey,
        personKey: linkedPerson.personKey,
        shotKeys: [stacks[1].shotKey],
        loupeShotKey: stacks[1].shotKey,
      },
    });
    const locLoupeClosed = makeLocation({
      stage: 'describe',
      viewMode: 'events',
      selection: {
        folderPathNfc,
        eventId: events[0].eventId,
        venueKey: venues[0].venueKey,
        personKey: linkedPerson.personKey,
        shotKeys: [stacks[1].shotKey],
        loupeShotKey: null,
      },
    });

    expect(svc.navigationCommit(locArtwork).present).toEqual(locArtwork);
    expect(svc.navigationCommit(locEventVenuePersonFolder).canBack).toBe(true);

    // Coalesced search commit stays pending until flush
    const pendingSearch = makeLocation({
      stage: 'describe',
      viewMode: 'events',
      selection: {
        folderPathNfc,
        eventId: events[0].eventId,
        venueKey: venues[0].venueKey,
        personKey: linkedPerson.personKey,
        shotKeys: [stacks[1].shotKey],
      },
      filters: { search: 'inert' },
    });
    const duringCoalesce = svc.navigationCommit(pendingSearch, { coalesceKey: 'search' });
    expect(duringCoalesce.pendingCoalesced).toBe(true);
    expect(duringCoalesce.present).toEqual(locEventVenuePersonFolder);

    const flushed = svc.navigationFlush();
    expect(flushed.pendingCoalesced).toBe(false);
    expect(flushed.present).toEqual(pendingSearch);

    // Loupe open pushes; loupe close replaces without adding another back step
    expect(svc.navigationCommit(locLoupeOpen).canBack).toBe(true);
    const afterLoupeClose = svc.navigationCommit(locLoupeClosed);
    expect(afterLoupeClose.present).toEqual(locLoupeClosed);

    const backToSearch = svc.navigationBack();
    expect(backToSearch.present).toEqual(pendingSearch);
    expect(backToSearch.canForward).toBe(true);

    const backToArtwork = svc.navigationBack();
    expect(backToArtwork.present).toEqual(locArtwork);
    expect(backToArtwork.canBack).toBe(false);
    expect(backToArtwork.canForward).toBe(true);

    expect(svc.navigationForward().present).toEqual(pendingSearch);
    expect(svc.navigationForward().present).toEqual(locLoupeClosed);
    expect(svc.navigationForward().canForward).toBe(false);

    // Zero WAL transactions and zero history-state.json writes during navigation
    expect(svc.listRecentTransactions()).toHaveLength(0);
    const opsDbPath = path.join(path.dirname(svc.getDatabaseDiagnostics().dbPath), 'ops.sqlite');
    expect(readBatchTxCount(opsDbPath)).toBe(0);
    expect(fs.existsSync(resolveVaultHistoryStatePath(vaultDir))).toBe(false);
  });

  it('drops stale artwork, folder, and shot selections after deletion + rescan without substituting another work', async () => {
    const { svc, root } = createService('stale-drop');
    const { vaultDir, filePaths } = await createSeededVault(root, 'vault-a', [
      { workFolder: '26_stale_one_80x100cm', invNo: 'TK-26-ST1', title: 'Stale One' },
      { workFolder: '26_stale_two_80x100cm', invNo: 'TK-26-ST2', title: 'Stale Two' },
    ]);

    await svc.openArchive(vaultDir);
    const art1 = svc.listArtworks().find((a) => a.artworkInvNo === 'TK-26-ST1')!;
    const art2 = svc.listArtworks().find((a) => a.artworkInvNo === 'TK-26-ST2')!;
    const stack1 = svc.listStacks().find((s) => s.relativeFolderNfc.includes('26_stale_one'))!;
    const stack2 = svc.listStacks().find((s) => s.relativeFolderNfc.includes('26_stale_two'))!;
    const folder1 = path.dirname(filePaths[0]);

    const loc1 = makeLocation({
      stage: 'describe',
      viewMode: 'artworks',
      selection: {
        artworkInvNo: art1.artworkInvNo,
        folderPathNfc: folder1,
        shotKeys: [stack1.shotKey],
        loupeShotKey: stack1.shotKey,
      },
      filters: { search: 'Stale', year: '2026' },
    });
    const loc2 = makeLocation({
      stage: 'browse',
      viewMode: 'artworks',
      selection: {
        artworkInvNo: art2.artworkInvNo,
        shotKeys: [stack2.shotKey],
      },
    });

    svc.navigationCommit(loc1);
    svc.navigationCommit(loc2);

    fs.rmSync(filePaths[0], { force: true });
    await svc.rescanArchive();

    const backStatus = svc.navigationBack();
    expect(backStatus.present).toEqual({
      stage: 'describe',
      viewMode: 'artworks',
      selection: {
        folderPathNfc: null,
        artworkInvNo: null,
        eventId: null,
        venueKey: null,
        personKey: null,
        shotKeys: [],
        loupeShotKey: null,
      },
      filters: loc1.filters,
    });
    expect(backStatus.present?.selection.artworkInvNo).not.toBe(art2.artworkInvNo);
    expect(svc.navigationStatus()).toEqual(backStatus);
  });

  it('resets navigation and metadata history across switchVault, open-vault addVault, and active removeVault fallback', async () => {
    const { svc, root } = createService('two-vault-switch');
    const { vaultDir: vaultA } = await createSeededVault(root, 'vault-a', [
      { workFolder: '26_alpha_80x100cm', invNo: 'TK-26-SW1', title: 'Alpha A' },
    ]);
    const { vaultDir: vaultB } = await createSeededVault(root, 'vault-b', [
      { workFolder: '26_beta_80x100cm', invNo: 'TK-26-SW2', title: 'Beta B' },
    ]);
    const { vaultDir: vaultC } = await createSeededVault(root, 'vault-c', [
      { workFolder: '26_gamma_80x100cm', invNo: 'TK-26-SW3', title: 'Gamma C' },
    ]);

    const addedA = await svc.addVault({ path: vaultA, label: 'Vault A' });
    const addedB = await svc.addVault({ path: vaultB, label: 'Vault B' });
    await svc.switchVault(addedA.vault.id);

    const sessionIdA1 = svc.getHistorySessionState().historySessionId!;
    const shotA = svc.listStacks()[0].shotKey;
    const saveA = await svc.saveMetadataCommand({
      items: [{ shotKey: shotA, metadata: makeSaveMeta('Alpha Edited', 'TK-26-SW1') }],
    });
    expect(saveA.ok).toBe(true);
    expect((await svc.getMetadataHistoryStatus()).canUndo).toBe(true);

    // Build past + present + future on Vault A
    svc.navigationCommit(makeLocation({ selection: { artworkInvNo: 'TK-26-SW1' } }));
    svc.navigationCommit(
      makeLocation({ stage: 'describe', selection: { artworkInvNo: 'TK-26-SW1', shotKeys: [shotA] } }),
    );
    svc.navigationBack();
    expect(svc.navigationStatus().canForward).toBe(true);

    // switchVault(B): resets navigation & undo, writes NO boundary mirror in Vault B
    await svc.switchVault(addedB.vault.id);
    expect(svc.navigationStatus()).toEqual({
      present: null,
      canBack: false,
      canForward: false,
      pendingCoalesced: false,
    });
    expect((await svc.getMetadataHistoryStatus()).canUndo).toBe(false);
    expect(fs.existsSync(resolveVaultHistoryStatePath(vaultB))).toBe(false);
    const sessionIdB = svc.getHistorySessionState().historySessionId!;
    const sessionsB = (await svc.getMetadataJournal().readHistoryRecords()).v2Records.filter(
      (r) => r.recordType === 'session',
    );
    expect(sessionsB[sessionsB.length - 1]).toMatchObject({ historySessionId: sessionIdB });

    // Switch back to Vault A: starts a NEW historySessionId chaining previousSessionId = sessionIdA1
    await svc.switchVault(addedA.vault.id);
    const sessionIdA2 = svc.getHistorySessionState().historySessionId!;
    expect(sessionIdA2).not.toBe(sessionIdA1);
    expect(fs.existsSync(resolveVaultHistoryStatePath(vaultA))).toBe(false);
    const sessionsA2 = (await svc.getMetadataJournal().readHistoryRecords()).v2Records.filter(
      (r) => r.recordType === 'session',
    );
    expect(sessionsA2[sessionsA2.length - 1]).toMatchObject({
      historySessionId: sessionIdA2,
      previousSessionId: sessionIdA1,
    });
    expect(svc.navigationStatus()).toEqual({
      present: null,
      canBack: false,
      canForward: false,
      pendingCoalesced: false,
    });
    expect((await svc.getMetadataHistoryStatus()).canUndo).toBe(false);

    // addVault while Vault A is open resets navigation & metadata session
    expect(
      (
        await svc.saveMetadataCommand({
          items: [{ shotKey: shotA, metadata: makeSaveMeta('Alpha Edited 2', 'TK-26-SW1') }],
        })
      ).ok,
    ).toBe(true);
    expect((await svc.getMetadataHistoryStatus()).canUndo).toBe(true);
    svc.navigationCommit(makeLocation({ selection: { artworkInvNo: 'TK-26-SW1' } }));
    svc.navigationCommit(makeLocation({ stage: 'describe', selection: { artworkInvNo: 'TK-26-SW1' } }));
    expect(svc.navigationStatus().canBack).toBe(true);

    const addedC = await svc.addVault({ path: vaultC, label: 'Vault C' });
    const sessionIdC = svc.getHistorySessionState().historySessionId!;
    expect(sessionIdC).not.toBe(sessionIdA2);
    expect(svc.navigationStatus()).toEqual({
      present: null,
      canBack: false,
      canForward: false,
      pendingCoalesced: false,
    });
    expect((await svc.getMetadataHistoryStatus()).canUndo).toBe(false);
    expect(fs.existsSync(resolveVaultHistoryStatePath(vaultC))).toBe(false);

    // removeVault on the active vault resets when falling back to remaining vault
    const shotC = svc.listStacks()[0].shotKey;
    expect(
      (
        await svc.saveMetadataCommand({
          items: [{ shotKey: shotC, metadata: makeSaveMeta('Gamma Edited', 'TK-26-SW3') }],
        })
      ).ok,
    ).toBe(true);
    svc.navigationCommit(makeLocation({ selection: { artworkInvNo: 'TK-26-SW3' } }));
    svc.navigationCommit(makeLocation({ stage: 'describe', selection: { artworkInvNo: 'TK-26-SW3' } }));

    const removedC = await svc.removeVault(addedC.vault.id);
    expect(removedC.state.activeVaultId).toBe(addedA.vault.id);
    expect(svc.navigationStatus()).toEqual({
      present: null,
      canBack: false,
      canForward: false,
      pendingCoalesced: false,
    });
    expect((await svc.getMetadataHistoryStatus()).canUndo).toBe(false);
    const sessionIdA3 = svc.getHistorySessionState().historySessionId!;
    expect(sessionIdA3).not.toBe(sessionIdA2);
    const sessionsA3 = (await svc.getMetadataJournal().readHistoryRecords()).v2Records.filter(
      (r) => r.recordType === 'session',
    );
    expect(sessionsA3[sessionsA3.length - 1]).toMatchObject({
      historySessionId: sessionIdA3,
      previousSessionId: sessionIdA2,
    });
  });

  it('restarts with resume (empty navigation, preserved historySessionId and undo) and startup addVault resumes too', async () => {
    const root = path.join(tmpRoot, 'resume-vs-startup');
    fs.mkdirSync(root, { recursive: true });
    const { vaultDir } = await createSeededVault(root, 'vault-a', [
      { workFolder: '26_resume_80x100cm', invNo: 'TK-26-RS1', title: 'Resume Original' },
    ]);

    const platform = createPlatform(root);
    const svc1 = new ArchiveService(platform, engine);
    openedServices.push(svc1);
    await svc1.openArchive(vaultDir);
    const shotKey = svc1.listStacks()[0].shotKey;

    expect(
      (
        await svc1.saveMetadataCommand({
          items: [{ shotKey, metadata: makeSaveMeta('Resume Saved', 'TK-26-RS1') }],
        })
      ).ok,
    ).toBe(true);

    svc1.navigationCommit(makeLocation({ selection: { artworkInvNo: 'TK-26-RS1' } }));
    svc1.navigationCommit(makeLocation({ stage: 'describe', selection: { artworkInvNo: 'TK-26-RS1' } }));
    expect(svc1.navigationStatus().canBack).toBe(true);
    const sessionIdBefore = svc1.getHistorySessionState().historySessionId!;
    await svc1.closeArchive();

    // Reopen with a new ArchiveService via openArchive(..., { historyMode: 'resume' })
    const svc2 = new ArchiveService(platform, engine);
    openedServices.push(svc2);
    await svc2.openArchive(vaultDir, { historyMode: 'resume' });
    expect(svc2.navigationStatus()).toEqual({
      present: null,
      canBack: false,
      canForward: false,
      pendingCoalesced: false,
    });
    expect(svc2.getHistorySessionState().historySessionId).toBe(sessionIdBefore);
    expect((await svc2.getMetadataHistoryStatus()).canUndo).toBe(true);
    await svc2.closeArchive();

    // Startup addVault({ path: vaultA }) on a fresh ArchiveService with no archive open also resumes
    const svc3 = new ArchiveService(platform, engine);
    openedServices.push(svc3);
    await svc3.addVault({ path: vaultDir });
    expect(svc3.navigationStatus()).toEqual({
      present: null,
      canBack: false,
      canForward: false,
      pendingCoalesced: false,
    });
    expect(svc3.getHistorySessionState().historySessionId).toBe(sessionIdBefore);
    expect((await svc3.getMetadataHistoryStatus()).canUndo).toBe(true);
  });

  it('ignores legacy history-state 2.json conflict sibling and keeps navigation working when ops.sqlite journal is corrupt', async () => {
    const { svc, root } = createService('corrupt-sibling');
    const { vaultDir } = await createSeededVault(root, 'vault-a', [
      { workFolder: '26_corrupt_80x100cm', invNo: 'TK-26-CR1', title: 'Corrupt Sibling' },
    ]);

    const journalDir = path.dirname(resolveVaultJournalPath(vaultDir));
    fs.mkdirSync(journalDir, { recursive: true });
    const siblingPath = path.join(journalDir, 'history-state 2.json');
    const siblingBytes = Buffer.from('{"historySessionId":"drive-conflict"}\n', 'utf8');
    fs.writeFileSync(siblingPath, siblingBytes);

    await svc.openArchive(vaultDir);
    expect((await svc.getHistoryHealth()).corrupt).toBe(false);
    expect(fs.readFileSync(siblingPath).equals(siblingBytes)).toBe(true);

    // Corrupt a row inside ops.sqlite journal_entries; navigation still works.
    const opsDbPath = path.join(path.dirname(svc.getDatabaseDiagnostics().dbPath), 'ops.sqlite');
    const ops = new OpsDb(opsDbPath);
    try {
      ops.db
        .prepare(
          `INSERT INTO journal_entries (
             schema_version, record_type, record_key, history_session_id,
             tx_id, document_id, timestamp, payload_json, self_digest
           ) VALUES (2, 'file', 'corrupt-key', NULL, NULL, NULL, '2026-12-03T10:00:00.000Z', '{bad', NULL)`,
        )
        .run();
    } finally {
      ops.close();
    }

    const health = await svc.getHistoryHealth();
    expect(health.corrupt).toBe(true);
    expect(health.message).toBe(HISTORY_CORRUPT_SAVE_MESSAGE);

    const loc1 = makeLocation({ selection: { artworkInvNo: 'TK-26-CR1' } });
    const loc2 = makeLocation({ stage: 'describe', selection: { artworkInvNo: 'TK-26-CR1' } });
    expect(svc.navigationCommit(loc1).present).toEqual(loc1);
    expect(svc.navigationCommit(loc2).canBack).toBe(true);
    expect(svc.navigationBack().present).toEqual(loc1);
    expect(svc.navigationForward().present).toEqual(loc2);
    expect(fs.readFileSync(siblingPath).equals(siblingBytes)).toBe(true);
  });

  it('refuses openArchive, switchVault, addVault, and removeVault while a metadata write is in flight', async () => {
    const { svc, root } = createService('in-flight-refusal');
    const { vaultDir: vaultA } = await createSeededVault(root, 'vault-a', [
      { workFolder: '26_inflight_a_80x100cm', invNo: 'TK-26-IF1', title: 'Inflight A' },
    ]);
    const { vaultDir: vaultB } = await createSeededVault(root, 'vault-b', [
      { workFolder: '26_inflight_b_80x100cm', invNo: 'TK-26-IF2', title: 'Inflight B' },
    ]);

    const addedA = await svc.addVault({ path: vaultA, label: 'Vault A' });
    const addedB = await svc.addVault({ path: vaultB, label: 'Vault B' });
    await svc.switchVault(addedA.vault.id);

    const shotKey = svc.listStacks()[0].shotKey;
    expect(
      (
        await svc.saveMetadataCommand({
          items: [{ shotKey, metadata: makeSaveMeta('Inflight Saved', 'TK-26-IF1') }],
        })
      ).ok,
    ).toBe(true);

    svc.navigationCommit(makeLocation({ selection: { artworkInvNo: 'TK-26-IF1' } }));
    svc.navigationCommit(makeLocation({ stage: 'describe', selection: { artworkInvNo: 'TK-26-IF1' } }));
    const navBefore = svc.navigationStatus();
    const sessionBefore = svc.getHistorySessionState().historySessionId;

    let releaseWrite!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    let markHookEntered!: () => void;
    const hookEntered = new Promise<void>((resolve) => {
      markHookEntered = resolve;
    });

    const undoPromise = svc.undoMetadataSave({
      beforeEngineExecute: async () => {
        markHookEntered();
        await gate;
      },
    });

    await hookEntered;

    await expect(svc.openArchive(vaultB)).rejects.toThrow(/still saving, so the vault was not changed/);
    await expect(svc.switchVault(addedB.vault.id)).rejects.toThrow(/still saving, so the vault was not changed/);
    await expect(svc.addVault({ path: vaultB })).rejects.toThrow(/still saving, so the vault was not changed/);
    await expect(svc.removeVault(addedA.vault.id)).rejects.toThrow(/still saving, so the vault was not changed/);

    expect(svc.getSummary()?.archiveRootNfc).toBe(path.resolve(vaultA));
    expect(svc.navigationStatus()).toEqual(navBefore);
    expect(svc.getHistorySessionState().historySessionId).toBe(sessionBefore);

    releaseWrite();
    const undoResult = await undoPromise;
    expect(undoResult.ok).toBe(true);
  });

  it('refuses openArchive, switchVault, addVault, and removeVault while a transaction requires recovery', async () => {
    const { svc, root } = createService('pending-recovery-refusal');
    const { vaultDir: vaultA } = await createSeededVault(root, 'vault-a', [
      {
        workFolder: '26_rec_a_80x100cm',
        invNo: 'TK-26-PR1',
        title: 'Recovery A',
        roles: ['master_crop', 'web_crop'],
      },
    ]);
    const { vaultDir: vaultB } = await createSeededVault(root, 'vault-b', [
      { workFolder: '26_rec_b_80x100cm', invNo: 'TK-26-PR2', title: 'Recovery B' },
    ]);

    const addedA = await svc.addVault({ path: vaultA, label: 'Vault A' });
    const addedB = await svc.addVault({ path: vaultB, label: 'Vault B' });
    await svc.switchVault(addedA.vault.id);

    svc.navigationCommit(makeLocation({ selection: { artworkInvNo: 'TK-26-PR1' } }));
    svc.navigationCommit(makeLocation({ stage: 'describe', selection: { artworkInvNo: 'TK-26-PR1' } }));
    const navBefore = svc.navigationStatus();
    const sessionBefore = svc.getHistorySessionState().historySessionId;

    await expect(
      svc.propagateArtworkEdit(
        'TK-26-PR1',
        {
          invNo: 'TK-26-PR1',
          title: 'Recovery Crash Title',
          creator: 'Katarzyna Kobro',
          year: '2026',
          medium: 'oil on canvas',
          heightCm: 80,
          widthCm: 100,
          depthCm: null,
          dimensionsRaw: '80 × 100 cm',
          copyright: null,
        },
        { simulateCrashAt: 'mid_committing' },
      ),
    ).rejects.toThrow('SIMULATED_CRASH_MID_COMMITTING');

    const pending = svc.listPendingRecoveryTransactions();
    expect(pending).toHaveLength(1);

    await expect(svc.openArchive(vaultB)).rejects.toThrow(/last save in this vault was interrupted/);
    await expect(svc.switchVault(addedB.vault.id)).rejects.toThrow(/last save in this vault was interrupted/);
    await expect(svc.addVault({ path: vaultB })).rejects.toThrow(/last save in this vault was interrupted/);
    await expect(svc.removeVault(addedA.vault.id)).rejects.toThrow(/last save in this vault was interrupted/);

    expect(svc.getSummary()?.archiveRootNfc).toBe(path.resolve(vaultA));
    expect(svc.navigationStatus()).toEqual(navBefore);
    expect(svc.getHistorySessionState().historySessionId).toBe(sessionBefore);

    await svc.recoverTransaction(pending[0].txId, 'rollback');
    expect(svc.listPendingRecoveryTransactions()).toHaveLength(0);
  });

  it('refuses switching to a missing vault folder and keeps Vault A and its navigation stack intact', async () => {
    const { svc, root } = createService('missing-vault-refusal');
    const { vaultDir: vaultA } = await createSeededVault(root, 'vault-a', [
      { workFolder: '26_missing_a_80x100cm', invNo: 'TK-26-MS1', title: 'Missing A' },
    ]);
    const missingVault = path.join(root, 'vault-missing');
    fs.mkdirSync(missingVault, { recursive: true });

    const addedA = await svc.addVault({ path: vaultA, label: 'Vault A' });
    const addedMissing = await svc.addVault({ path: missingVault, label: 'Vault Missing' });
    await svc.switchVault(addedA.vault.id);

    svc.navigationCommit(makeLocation({ selection: { artworkInvNo: 'TK-26-MS1' } }));
    svc.navigationCommit(makeLocation({ stage: 'describe', selection: { artworkInvNo: 'TK-26-MS1' } }));
    const navBefore = svc.navigationStatus();
    const sessionBefore = svc.getHistorySessionState().historySessionId;

    fs.rmSync(missingVault, { recursive: true, force: true });

    await expect(svc.switchVault(addedMissing.vault.id)).rejects.toThrow(/is not there/i);
    expect(svc.getSummary()?.archiveRootNfc).toBe(path.resolve(vaultA));
    expect(svc.navigationStatus()).toEqual(navBefore);
    expect(svc.getHistorySessionState().historySessionId).toBe(sessionBefore);
  });

  it('resets navigation on switchVault and keeps canBack/canForward false after initial Vault B commit while preserving Vault A journal', async () => {
    const { svc, root } = createService('two-vault-initial-commit');
    const { vaultDir: vaultA } = await createSeededVault(root, 'vault-a', [
      { workFolder: '26_alpha_init_80x100cm', invNo: 'TK-26-VA1', title: 'Alpha Initial' },
    ]);
    const { vaultDir: vaultB } = await createSeededVault(root, 'vault-b', [
      { workFolder: '26_beta_init_80x100cm', invNo: 'TK-26-VB1', title: 'Beta Initial' },
    ]);

    const addedA = await svc.addVault({ path: vaultA, label: 'Vault A' });
    const addedB = await svc.addVault({ path: vaultB, label: 'Vault B' });
    await svc.switchVault(addedA.vault.id);

    const shotA = svc.listStacks()[0].shotKey;
    const saveA = await svc.saveMetadataCommand({
      items: [{ shotKey: shotA, metadata: makeSaveMeta('Alpha Edited', 'TK-26-VA1') }],
    });
    expect(saveA.ok).toBe(true);

    expect(fs.existsSync(path.join(vaultA, '.teka', 'journal'))).toBe(false);
    const opsAPath = resolveArchiveCachePaths(svc.getPlatform().getCacheBaseDir(), vaultA, {
      dataBaseDir: svc.getPlatform().getDataBaseDir(),
      vaultId: readOrCreateVaultId(vaultA),
    }).opsDbPath;
    const readEntries = (dbPath: string): string[] => {
      const ops = new OpsDb(dbPath);
      try {
        return (
          ops.db.prepare('SELECT payload_json FROM journal_entries ORDER BY seq ASC').all() as Array<{
            payload_json: string;
          }>
        ).map((r) => r.payload_json);
      } finally {
        ops.close();
      }
    };
    const entriesABefore = readEntries(opsAPath);
    expect(entriesABefore.some((e) => e.includes('Alpha Edited'))).toBe(true);

    svc.navigationCommit(makeLocation({ selection: { artworkInvNo: 'TK-26-VA1' } }));
    svc.navigationCommit(
      makeLocation({ stage: 'describe', selection: { artworkInvNo: 'TK-26-VA1', shotKeys: [shotA] } }),
    );
    expect(svc.navigationStatus().canBack).toBe(true);

    await svc.switchVault(addedB.vault.id);
    expect(svc.navigationStatus()).toEqual({
      present: null,
      canBack: false,
      canForward: false,
      pendingCoalesced: false,
    });

    const initialLoc = makeLocation({ selection: { artworkInvNo: 'TK-26-VB1' } });
    const afterInitial = svc.navigationCommit(initialLoc);
    expect(afterInitial).toEqual({
      present: initialLoc,
      canBack: false,
      canForward: false,
      pendingCoalesced: false,
    });
    expect(svc.navigationStatus()).toEqual(afterInitial);

    expect(fs.existsSync(path.join(vaultA, '.teka', 'journal'))).toBe(false);
    expect(readEntries(opsAPath)).toEqual(entriesABefore);
  });
});
