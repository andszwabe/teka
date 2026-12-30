import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NavigationLocation, NavigationViewMode } from '../../src/shared/history';
import type { VaultIdentityStatus } from '../../src/shared/profile';
import type {
  AppStage,
  ArchiveSummary,
  ArtworkFilter,
  EventFilter,
  PersonFilter,
  UserProfile,
  VaultState,
  VenueFilter,
  ViewMode,
} from '../../src/shared/types';
import type { VaultLinkStatus } from '../../src/shared/vault-link';
import { createFakeDom, type FakeDomElement } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface TopBarModule {
  TopBar: React.FC<Record<string, unknown>>;
  getBrowseSearchPlaceholder: (viewMode: ViewMode) => string;
}

interface ModesModule {
  modeRegistry: {
    register: (def: {
      id: string;
      label: string;
      shortcut: string;
      component?: React.ComponentType<Record<string, unknown>>;
    }) => () => void;
  };
}

interface AppModule {
  App: React.FC<{
    initialState?: {
      startup?: 'app';
      summary?: ArchiveSummary | null;
      vaultState?: VaultState;
      userProfile?: UserProfile;
      vaultIdentityStatus?: VaultIdentityStatus | null;
      stage?: AppStage;
      viewMode?: NavigationViewMode;
      vaultLink?: VaultLinkStatus;
    };
  }>;
  createEmptyCategorySearchMap: () => Record<NavigationViewMode, string>;
  reconcileCategorySearch: (
    prev: NavigationLocation,
    next: NavigationLocation,
    searchByCategory: Record<NavigationViewMode, string>,
  ) => { next: NavigationLocation; searchByCategory: Record<NavigationViewMode, string> };
}

interface DetailsPanelModule {
  EMPTY_METADATA_HISTORY_STATUS: Record<string, unknown>;
}

const SUMMARY: ArchiveSummary = {
  archiveRootNfc: '/vaults/studio',
  archiveHash: 'hash-t2',
  totalFiles: 4,
  totalStacks: 2,
  unclassifiedCount: 0,
  cloudOnlyCount: 0,
  missingJpegCount: 0,
  years: ['2026'],
  mediums: ['oil on canvas'],
  eventKinds: ['gallery'],
  artworkTypes: ['painting'],
  venues: ['Example Gallery'],
  cities: ['Brussels'],
  countries: ['Belgium'],
  indexedAt: 1_700_000_000_000,
};

const VAULT_STATE: VaultState = {
  vaults: [{ id: 'v1', path: '/vaults/studio', label: 'Example Gallery Vault', artistName: null }],
  activeVaultId: 'v1',
};

const OK_LINK: VaultLinkStatus = { state: 'ok', path: '/vaults/studio', found: [], scanProblem: null };

const IDENTITY: VaultIdentityStatus = {
  vaultRoot: '/vaults/studio',
  hasVaultProfile: true,
  isEmptyVault: false,
  needsFirstRunIdentity: false,
  profile: { displayName: 'TEKA', role: 'artist' },
};

function makeLocation(overrides: Partial<NavigationLocation> & { search?: string } = {}): NavigationLocation {
  const { search = '', ...rest } = overrides;
  return {
    stage: 'browse',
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
    filters: {
      search,
      year: null,
      assetRole: 'all',
      missingJpegOnly: false,
      cloudOnly: false,
      artwork: {},
      event: {},
      venue: {},
      person: {},
    },
    ...rest,
  };
}

function makeTopBarProps(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    stage: 'browse',
    viewMode: 'artworks',
    summary: SUMMARY,
    search: '',
    artworkFilter: {},
    eventFilter: {},
    venueFilter: {},
    personFilter: {},
    year: null,
    assetRole: 'all',
    missingJpegOnly: false,
    cloudOnly: false,
    theme: 'light',
    loading: false,
    onStageChange: vi.fn(),
    onSearchChange: vi.fn(),
    onArtworkFilterChange: vi.fn(),
    onEventFilterChange: vi.fn(),
    onVenueFilterChange: vi.fn(),
    onPersonFilterChange: vi.fn(),
    onYearChange: vi.fn(),
    onAssetRoleChange: vi.fn(),
    onToggleMissingJpeg: vi.fn(),
    onToggleCloudOnly: vi.fn(),
    onRescan: vi.fn(),
    onToggleTheme: vi.fn(),
    ...overrides,
  };
}

describe('T2 Browse search and filter row under category tabs', () => {
  let server: ViteDevServer;
  let topBarMod: TopBarModule;
  let modesMod: ModesModule;
  let appMod: AppModule;
  let detailsMod: DetailsPanelModule;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    topBarMod = (await server.ssrLoadModule(
      '/src/renderer/components/TopBar.tsx',
    )) as unknown as TopBarModule;
    modesMod = (await server.ssrLoadModule('/src/renderer/modes.ts')) as unknown as ModesModule;
    appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as AppModule;
    detailsMod = (await server.ssrLoadModule(
      '/src/renderer/components/DetailsPanel.tsx',
    )) as unknown as DetailsPanelModule;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      },
    );
    dom = createFakeDom();
    const { document } = dom.win as unknown as { document: { documentElement: object } };
    Object.assign(document.documentElement, { dataset: {} });
    Object.assign(dom.win as unknown as Record<string, unknown>, {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
    vi.unstubAllGlobals();
  });

  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 15))));

  async function click(testId: string): Promise<void> {
    const el = find(testId);
    expect(el, `Expected element [data-testid="${testId}"]`).not.toBeNull();
    await act(async () => el!.click());
    await settle();
  }

  async function typeInto(el: FakeDomElement, value: string): Promise<void> {
    await act(async () => {
      (dom.doc as { activeElement: unknown }).activeElement = el;
      el.dispatchEvent(new dom.FakeEvent('focusin', { bubbles: true }));
      const setter = Object.getOwnPropertyDescriptor(dom.FakeElement.prototype, 'value')?.set;
      setter?.call(el, value);
      el.dispatchEvent(new dom.FakeEvent('input', { bubbles: true }));
      el.dispatchEvent(new dom.FakeEvent('change', { bubbles: true }));
      el.dispatchEvent(new dom.FakeEvent('keyup', { bubbles: true }));
    });
    await settle();
  }

  async function dispatchWinKey(init: {
    key: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
  }) {
    const ev = new dom.FakeEvent('keydown', {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    await act(async () => {
      dom.win.dispatchEvent(ev);
    });
    await settle();
  }

  it('removes search from the primary top bar row and places it flush-left in browse-filter-bar beneath tabs', () => {
    const expectedPlaceholders: ReadonlyArray<[ViewMode, string]> = [
      ['artworks', 'Search artworks'],
      ['events', 'Search events'],
      ['venues', 'Search venues'],
      ['people', 'Search people'],
      ['folders', 'Search folders'],
    ];

    for (const [viewMode, placeholder] of expectedPlaceholders) {
      expect(topBarMod.getBrowseSearchPlaceholder(viewMode)).toBe(placeholder);

      const html = renderToStaticMarkup(
        React.createElement(
          topBarMod.TopBar,
          makeTopBarProps({
            viewMode,
            vaultName: 'Example Gallery Vault',
            search: 'query',
            categoryTabs: React.createElement(
              'div',
              { 'data-testid': 'test-category-tabs' },
              'Tabs',
            ),
          }),
        ),
      );

      const primaryStart = html.indexOf('data-testid="topbar-primary-row"');
      const tabsStart = html.indexOf('data-testid="test-category-tabs"');
      const filterBarStart = html.indexOf('data-testid="browse-filter-bar"');
      const searchStart = html.indexOf('data-testid="topbar-search-input"');
      const filtersStart = html.indexOf('data-testid="browse-filter-controls"');

      expect(primaryStart).toBeGreaterThan(-1);
      expect(tabsStart).toBeGreaterThan(primaryStart);
      expect(filterBarStart).toBeGreaterThan(tabsStart);
      expect(searchStart).toBeGreaterThan(filterBarStart);
      expect(filtersStart).toBeGreaterThan(searchStart);

      const primarySlice = html.slice(primaryStart, tabsStart);
      expect(primarySlice).toContain('data-testid="topbar-wordmark"');
      expect(primarySlice).toContain('data-testid="topbar-vault-name"');
      expect(primarySlice).toContain('data-testid="nav-history-controls"');
      expect(primarySlice).toContain('data-testid="topbar-modes"');
      expect(primarySlice).toContain('data-testid="topbar-export-btn"');
      expect(primarySlice).not.toContain('data-testid="topbar-search-input"');
      expect(primarySlice).not.toContain('data-testid="topbar-search-clear"');

      const searchTag =
        html.match(/<input[^>]*data-testid="topbar-search-input"[^>]*>/)?.[0] ?? '';
      expect(searchTag).toContain(`placeholder="${placeholder}"`);
      expect(searchTag).toContain(`aria-label="${placeholder}"`);
      expect(html).toContain('data-testid="topbar-search-clear"');
    }
  });

  it('omits browse-filter-controls when a category has no filters, leaving search only', () => {
    for (const [viewMode, overrides] of [
      ['venues', { onVenueFilterChange: undefined }],
      ['people', { onPersonFilterChange: undefined }],
    ] as const) {
      const html = renderToStaticMarkup(
        React.createElement(
          topBarMod.TopBar,
          makeTopBarProps({ viewMode, ...overrides }),
        ),
      );
      expect(html).toContain('data-testid="browse-filter-bar"');
      expect(html).toContain('data-testid="topbar-search-input"');
      expect(html).not.toContain('data-testid="browse-filter-controls"');
    }
  });

  it('hides browse-filter-bar and search in Import and non-Browse modes', () => {
    const ingestHtml = renderToStaticMarkup(
      React.createElement(topBarMod.TopBar, makeTopBarProps({ stage: 'ingest', activeMode: 'ingest' })),
    );
    expect(ingestHtml).not.toContain('data-testid="browse-filter-bar"');
    expect(ingestHtml).not.toContain('data-testid="topbar-search-input"');

    const portfolioHtml = renderToStaticMarkup(
      React.createElement(
        topBarMod.TopBar,
        makeTopBarProps({
          stage: 'browse',
          activeMode: 'portfolio',
          modes: [
            { id: 'ingest', label: 'Import', shortcut: 'i' },
            { id: 'browse', label: 'Browse', shortcut: 'b' },
            { id: 'portfolio', label: 'Portfolio', shortcut: 'p' },
          ],
        }),
      ),
    );
    expect(portfolioHtml).not.toContain('data-testid="browse-filter-bar"');
    expect(portfolioHtml).not.toContain('data-testid="topbar-search-input"');
  });

  it('defines T2 layout tokens and <=800px wrapping rules in CSS without stale 36px override', () => {
    const topbarCss = fs.readFileSync(
      path.join(REPO_ROOT, 'src/renderer/styles/topbar.css'),
      'utf8',
    );
    const globalsCss = fs.readFileSync(
      path.join(REPO_ROOT, 'src/renderer/styles/globals.css'),
      'utf8',
    );

    expect(topbarCss).toContain('.teka-browse-filter-bar');
    expect(topbarCss).toContain('min-height: 40px');
    expect(topbarCss).toContain('column-gap: 24px');
    expect(topbarCss).toContain('flex-wrap: wrap');
    expect(topbarCss).toContain('clamp(200px, 24vw, 320px)');
    expect(topbarCss).toContain('column-gap: 16px');
    expect(topbarCss).toContain('@media (max-width: 800px)');
    expect(topbarCss).toMatch(/@media \(max-width: 800px\)[\s\S]*\.teka-browse-filters[\s\S]*flex:\s*1 1 100%/);
    expect(globalsCss).not.toContain("min-height: 36px");
  });

  it('keeps App DOM tab order as tabs -> search -> filters -> tabpanel content', () => {
    (dom.win as unknown as { teka: object }).teka = {};
    const html = renderToStaticMarkup(
      React.createElement(appMod.App, {
        initialState: {
          startup: 'app',
          summary: SUMMARY,
          vaultState: VAULT_STATE,
          userProfile: IDENTITY.profile,
          vaultIdentityStatus: IDENTITY,
          stage: 'browse',
          viewMode: 'artworks',
          vaultLink: OK_LINK,
        },
      }),
    );

    const tabsIdx = html.indexOf('class="category-folder-tabs"');
    const searchIdx = html.indexOf('data-testid="topbar-search-input"');
    const filtersIdx = html.indexOf('data-testid="browse-filter-controls"');
    const panelIdx = html.indexOf('id="category-tabpanel"');

    expect(tabsIdx).toBeGreaterThan(-1);
    expect(searchIdx).toBeGreaterThan(tabsIdx);
    expect(filtersIdx).toBeGreaterThan(searchIdx);
    expect(panelIdx).toBeGreaterThan(filtersIdx);
  });

  it('reconciles per-category searches cleanly without leaking between tabs', () => {
    const empty = appMod.createEmptyCategorySearchMap();

    const a1 = makeLocation({ viewMode: 'artworks', search: 'Mussel' });
    const s1 = appMod.reconcileCategorySearch(makeLocation({ viewMode: 'artworks' }), a1, empty);
    expect(s1.searchByCategory.artworks).toBe('Mussel');

    // Switching from Artworks to Events saves 'Mussel' and restores Events' ''
    const e1 = appMod.reconcileCategorySearch(
      a1,
      makeLocation({ viewMode: 'events', search: 'Mussel' }),
      s1.searchByCategory,
    );
    expect(e1.next.filters.search).toBe('');
    expect(e1.searchByCategory.artworks).toBe('Mussel');

    // Typing in Events updates Events only
    const e2 = makeLocation({ viewMode: 'events', search: 'Brussels' });
    const s2 = appMod.reconcileCategorySearch(e1.next, e2, e1.searchByCategory);
    expect(s2.searchByCategory).toMatchObject({ artworks: 'Mussel', events: 'Brussels' });

    // Switching back to Artworks restores 'Mussel'
    const back = appMod.reconcileCategorySearch(
      e2,
      makeLocation({ viewMode: 'artworks', search: 'Brussels' }),
      s2.searchByCategory,
    );
    expect(back.next.filters.search).toBe('Mussel');
    expect(back.searchByCategory).toMatchObject({ artworks: 'Mussel', events: 'Brussels' });
  });

  it('preserves and scopes per-category search across tabs, folders, Import, Ctrl+K, and resets on Home', async () => {
    const listArtworks = vi.fn(async (_f: ArtworkFilter) => []);
    const listEvents = vi.fn(async (_f: EventFilter) => []);
    const listVenues = vi.fn(async (_f: VenueFilter) => []);
    const listPeople = vi.fn(async (_f: PersonFilter) => []);
    const listStacks = vi.fn(async (_f: Record<string, unknown>) => []);

    const empty = async () => [];
    (dom.win as unknown as { teka: object }).teka = {
      getUserProfile: async () => IDENTITY.profile,
      getArtistProfile: async () => ({
        artistName: 'Marcel Broodthaers',
        defaultMedium: '',
        defaultMedia: [],
        defaultTypes: [],
        defaultCreditTemplate: '© {artist}',
        defaultCopyright: '',
        defaultCity: '',
        defaultCountry: '',
      }),
      getAppSettings: async () => ({ gridColumns: 5, showStackIndicators: false }),
      getVaultState: async () => VAULT_STATE,
      getLastArchivePath: async () => null,
      getSummary: async () => SUMMARY,
      getVaultLinkStatus: async () => OK_LINK,
      onVaultLinkStatus: () => () => undefined,
      onArchiveExternalChange: () => () => undefined,
      listDisagreements: empty,
      listPendingRecoveryTransactions: empty,
      listResumableImports: async () => ({ ok: true, data: [] }),
      getFolderTree: empty,
      listArtworks,
      listEvents,
      listEventDetail: async () => null,
      listArtworkDetail: async () => null,
      listVenues,
      listPeople,
      listStacks,
      getMetadataHistoryStatus: async () => detailsMod.EMPTY_METADATA_HISTORY_STATUS,
      listImportSources: empty,
      nextStudioImportName: async () => '2026-12-30-studio-01',
      getImportDefaults: async () => ({ defaultMedia: [], defaultTypes: [] }),
      getIngestDefaults: async () => ({ defaultMedia: [], defaultTypes: [] }),
      getArchiveFieldSuggestions: async () => ({
        people: [],
        venues: [],
        cities: [],
        countries: [],
        curators: [],
        photographers: [],
        credits: [],
        eventNames: [],
        mediums: [],
      }),
      suggestField: empty,
    };

    const unregisterPortfolio = modesMod.modeRegistry.register({
      id: 'portfolio',
      label: 'Portfolio',
      shortcut: 'p',
      component: () => React.createElement('div', { 'data-testid': 'portfolio-stub' }, 'Portfolio'),
    });

    try {
      await act(async () => {
        root = createRoot(dom.container as unknown as Element);
        root.render(
          React.createElement(appMod.App, {
            initialState: {
              startup: 'app',
              summary: SUMMARY,
              vaultState: VAULT_STATE,
              userProfile: IDENTITY.profile,
              vaultIdentityStatus: IDENTITY,
              stage: 'browse',
              viewMode: 'artworks',
              vaultLink: OK_LINK,
            },
          }),
        );
      });
      await settle();

      // Artworks query
      await typeInto(find('topbar-search-input') as FakeDomElement, 'Eagle');
      expect(listArtworks.mock.calls.at(-1)?.[0]).toMatchObject({ search: 'Eagle' });
      expect(listEvents.mock.calls.at(-1)?.[0]?.search).toBeUndefined();

      // Events query
      await click('view-tab-events');
      expect((find('topbar-search-input') as FakeDomElement).value).toBe('');
      expect((find('topbar-search-input') as FakeDomElement).getAttribute('placeholder')).toBe('Search events');
      await typeInto(find('topbar-search-input') as FakeDomElement, 'Brussels');
      expect(listEvents.mock.calls.at(-1)?.[0]).toMatchObject({ search: 'Brussels' });
      expect(listArtworks.mock.calls.at(-1)?.[0]?.search).toBeUndefined();

      // Venues query
      await click('view-tab-venues');
      expect((find('topbar-search-input') as FakeDomElement).value).toBe('');
      await typeInto(find('topbar-search-input') as FakeDomElement, 'Example');
      expect(listVenues.mock.calls.at(-1)?.[0]).toMatchObject({ search: 'Example' });

      // People query
      await click('view-tab-people');
      expect((find('topbar-search-input') as FakeDomElement).value).toBe('');
      await typeInto(find('topbar-search-input') as FakeDomElement, 'Marcel');
      expect(listPeople.mock.calls.at(-1)?.[0]).toMatchObject({ search: 'Marcel' });

      // Folders query
      await click('view-tab-folders');
      expect((find('topbar-search-input') as FakeDomElement).value).toBe('');
      expect((find('topbar-search-input') as FakeDomElement).getAttribute('placeholder')).toBe('Search folders');
      await typeInto(find('topbar-search-input') as FakeDomElement, '2026');
      expect(listStacks.mock.calls.at(-1)?.[0]).toMatchObject({ viewMode: 'folders', search: '2026' });

      // Restore Events query
      await click('view-tab-events');
      expect((find('topbar-search-input') as FakeDomElement).value).toBe('Brussels');

      // Import hides filter bar and search; Ctrl+K switches back and focuses search
      await dispatchWinKey({ key: 'i', ctrlKey: true });
      expect(find('browse-filter-bar')).toBeNull();
      expect(find('topbar-search-input')).toBeNull();

      await dispatchWinKey({ key: 'k', ctrlKey: true });
      expect(find('browse-filter-bar')).not.toBeNull();
      expect((find('topbar-search-input') as FakeDomElement).value).toBe('Brussels');
      expect((dom.doc as { activeElement: unknown }).activeElement).toBe(find('topbar-search-input'));

      // Portfolio mode hides filter bar and search
      await dispatchWinKey({ key: 'p', ctrlKey: true });
      expect(find('portfolio-stub')).not.toBeNull();
      expect(find('browse-filter-bar')).toBeNull();

      // Return to Browse, then switch via Ctrl+1 from Import to restore Artworks query
      await dispatchWinKey({ key: 'i', ctrlKey: true });
      await dispatchWinKey({ key: '1', ctrlKey: true });
      expect(find('view-tab-artworks')!.getAttribute('aria-selected')).toBe('true');
      expect((find('topbar-search-input') as FakeDomElement).value).toBe('Eagle');

      // Wordmark Home clears every category's saved search
      await click('topbar-wordmark');
      expect((find('topbar-search-input') as FakeDomElement).value).toBe('');
      for (const tab of ['view-tab-events', 'view-tab-venues', 'view-tab-people', 'view-tab-folders']) {
        await click(tab);
        expect((find('topbar-search-input') as FakeDomElement).value).toBe('');
      }
    } finally {
      unregisterPortfolio();
    }
  });
});
