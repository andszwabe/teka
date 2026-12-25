import path from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { filterArtworks } from '../../src/core/db/queries';
import { isJointEffort, resolveCreators } from '../../src/shared/creators';
import type { NavigationLocation } from '../../src/shared/history';
import type { ArtworkFilter, ArtworkSummary } from '../../src/shared/types';
import { ARTWORK_TYPE_SEEDS } from '../../src/shared/vocabularies';

function work(invNo: string, creators?: string[], creator: string | null = null): ArtworkSummary {
  return {
    artworkInvNo: invNo,
    title: `Work ${invNo}`,
    ...(creators ? { creators } : {}),
    creator: creators?.[0] ?? creator,
  } as unknown as ArtworkSummary;
}

describe('P7 joint-effort filter: derived from count(creators) > 1, never stored', () => {
  const works = [
    work('1', ['Anna Kowalska']),
    work('2', ['Anna Kowalska', 'Ugo Nowak']),
    work('3', undefined, 'Legacy Mirror Only'),
    work('4'),
    work('5', ['Ugo Nowak', 'Anna Kowalska', 'Zofia Łukasiewicz']),
    work('6', ['Anna Kowalska', 'anna kowalska']),
  ];

  it('returns only works crediting more than one distinct creator', () => {
    const hits = filterArtworks(works, { jointEffortOnly: true });
    expect(hits.map((w) => w.artworkInvNo)).toEqual(['2', '5']);
  });

  it('leaves the list untouched when the filter is off, and composes with search', () => {
    expect(filterArtworks(works, {})).toHaveLength(6);
    const hits = filterArtworks(works, { jointEffortOnly: true, search: 'zofia' });
    expect(hits.map((w) => w.artworkInvNo)).toEqual(['5']);
  });

  it('treats no creator, a mirror-only creator and a one-name list as single-handed', () => {
    expect(isJointEffort(work('4'))).toBe(false);
    expect(isJointEffort(work('3', undefined, 'Legacy Mirror Only'))).toBe(false);
    expect(resolveCreators(work('3', undefined, 'Legacy Mirror Only'))).toEqual(['Legacy Mirror Only']);
    expect(isJointEffort(null)).toBe(false);
  });
});

function workWithMeta(
  invNo: string,
  creators: string[],
  meta: Partial<ArtworkSummary>,
): ArtworkSummary {
  return {
    ...work(invNo, creators),
    ...meta,
  };
}

describe('P7 joint-effort filter: non-invention of group artworkType & filter composition', () => {
  it('does not invent a group-work artworkType in ARTWORK_TYPE_SEEDS and ignores group/collaboration types for single-artist works', () => {
    const forbidden = new Set(['group', 'group-work', 'joint', 'joint-effort', 'collaboration']);
    for (const entry of ARTWORK_TYPE_SEEDS) {
      expect(forbidden.has(entry.slug.toLowerCase())).toBe(false);
    }

    const worksWithTypes: ArtworkSummary[] = [
      workWithMeta('single-group', ['Anna Kowalska'], {
        artworkType: 'group',
        artworkTypes: ['collaboration'],
        year: '2024',
        medium: 'oil on canvas',
      }),
      workWithMeta('joint-painting', ['Anna Kowalska', 'Ugo Nowak'], {
        artworkType: 'painting',
        year: '2024',
        medium: 'oil on canvas',
      }),
    ];

    const hits = filterArtworks(worksWithTypes, { jointEffortOnly: true });
    expect(hits.map((w) => w.artworkInvNo)).toEqual(['joint-painting']);
  });

  it('composes jointEffortOnly with year, medium, artworkType, and search', () => {
    const corpus: ArtworkSummary[] = [
      workWithMeta('solo-match', ['Anna Kowalska'], {
        title: 'Winter Studio',
        year: '2024',
        medium: 'oil on canvas',
        artworkType: 'painting',
      }),
      workWithMeta('joint-target', ['Anna Kowalska', 'Ugo Nowak'], {
        title: 'Winter Horizon',
        year: '2024',
        medium: 'oil on canvas',
        artworkType: 'painting',
      }),
      workWithMeta('joint-wrong-year', ['Anna Kowalska', 'Ugo Nowak'], {
        title: 'Winter Study',
        year: '2023',
        medium: 'oil on canvas',
        artworkType: 'painting',
      }),
      workWithMeta('joint-wrong-medium', ['Anna Kowalska', 'Ugo Nowak'], {
        title: 'Winter Sketch',
        year: '2024',
        medium: 'charcoal on paper',
        artworkType: 'painting',
      }),
      workWithMeta('joint-wrong-type', ['Anna Kowalska', 'Ugo Nowak'], {
        title: 'Winter Relief',
        year: '2024',
        medium: 'oil on canvas',
        artworkType: 'sculpture',
      }),
      workWithMeta('joint-wrong-search', ['Anna Kowalska', 'Zofia Łukasiewicz'], {
        title: 'Summer Field',
        year: '2024',
        medium: 'oil on canvas',
        artworkType: 'painting',
      }),
    ];

    expect(
      filterArtworks(corpus, { jointEffortOnly: true, year: '2024' }).map((w) => w.artworkInvNo),
    ).toEqual(['joint-target', 'joint-wrong-medium', 'joint-wrong-type', 'joint-wrong-search']);

    expect(
      filterArtworks(corpus, { jointEffortOnly: true, medium: 'oil on canvas' }).map(
        (w) => w.artworkInvNo,
      ),
    ).toEqual(['joint-target', 'joint-wrong-year', 'joint-wrong-type', 'joint-wrong-search']);

    expect(
      filterArtworks(corpus, { jointEffortOnly: true, artworkType: 'painting' }).map(
        (w) => w.artworkInvNo,
      ),
    ).toEqual(['joint-target', 'joint-wrong-year', 'joint-wrong-medium', 'joint-wrong-search']);

    expect(
      filterArtworks(corpus, { jointEffortOnly: true, search: 'horizon' }).map(
        (w) => w.artworkInvNo,
      ),
    ).toEqual(['joint-target']);

    expect(
      filterArtworks(corpus, {
        jointEffortOnly: true,
        year: '2024',
        medium: 'oil on canvas',
        artworkType: 'painting',
        search: 'winter',
      }).map((w) => w.artworkInvNo),
    ).toEqual(['joint-target']);
  });
});

interface AppModule {
  toggleJointEffortFilter: (prev: NavigationLocation) => NavigationLocation;
  applyArtworkFilterChange: (
    prev: NavigationLocation,
    patch: Partial<ArtworkFilter>,
  ) => NavigationLocation;
}

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeLocation(
  overrides: {
    stage?: NavigationLocation['stage'];
    viewMode?: NavigationLocation['viewMode'];
    selection?: Partial<NavigationLocation['selection']>;
    artworkFilter?: ArtworkFilter;
  } = {},
): NavigationLocation {
  return {
    stage: overrides.stage ?? 'browse',
    viewMode: overrides.viewMode ?? 'artworks',
    selection: {
      folderPathNfc: null,
      artworkInvNo: null,
      eventId: null,
      venueKey: null,
      personKey: null,
      shotKeys: [],
      loupeShotKey: null,
      ...overrides.selection,
    },
    filters: {
      search: '',
      year: null,
      assetRole: 'all',
      missingJpegOnly: false,
      cloudOnly: false,
      artwork: overrides.artworkFilter ?? {},
      event: {},
      venue: {},
      person: {},
    },
  };
}

describe('P7 joint-effort filter: App navigation helpers', () => {
  let server: ViteDevServer;
  let appMod: AppModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as AppModule;
  });

  afterAll(async () => {
    await server?.close();
  });

  it('toggleJointEffortFilter toggles jointEffortOnly, routes to browse/artworks, clears artworkInvNo on activation, and preserves year/medium', () => {
    const initial = makeLocation({
      stage: 'describe',
      viewMode: 'people',
      selection: {
        artworkInvNo: 'AO-001',
        loupeShotKey: 'shot-1',
      },
      artworkFilter: {
        year: '2024',
        medium: 'oil on canvas',
      },
    });

    const activated = appMod.toggleJointEffortFilter(initial);
    expect(activated.stage).toBe('browse');
    expect(activated.viewMode).toBe('artworks');
    expect(activated.selection.artworkInvNo).toBeNull();
    expect(activated.selection.loupeShotKey).toBeNull();
    expect(activated.filters.artwork).toEqual({
      year: '2024',
      medium: 'oil on canvas',
      jointEffortOnly: true,
    });

    const deactivated = appMod.toggleJointEffortFilter(activated);
    expect(deactivated.stage).toBe('browse');
    expect(deactivated.viewMode).toBe('artworks');
    expect(deactivated.filters.artwork.jointEffortOnly).toBeUndefined();
    expect('jointEffortOnly' in deactivated.filters.artwork).toBe(false);
    expect(deactivated.filters.artwork).toEqual({
      year: '2024',
      medium: 'oil on canvas',
    });
  });

  it('applyArtworkFilterChange updates and cleans filters.artwork while preserving jointEffortOnly', () => {
    const initial = makeLocation({
      artworkFilter: {
        jointEffortOnly: true,
        year: '2023',
        medium: 'oil on canvas',
      },
    });

    const updated = appMod.applyArtworkFilterChange(initial, {
      year: '2024',
      artworkType: 'painting',
    });
    expect(updated.filters.artwork).toEqual({
      jointEffortOnly: true,
      year: '2024',
      medium: 'oil on canvas',
      artworkType: 'painting',
    });

    const cleaned = appMod.applyArtworkFilterChange(updated, {
      year: null,
      medium: '',
    });
    expect('year' in cleaned.filters.artwork).toBe(false);
    expect('medium' in cleaned.filters.artwork).toBe(false);
    expect(cleaned.filters.artwork).toEqual({
      jointEffortOnly: true,
      artworkType: 'painting',
    });
  });
});
