import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventFields } from '../../src/shared/event-fields';
import type { NavigationLocation, NavigationViewMode } from '../../src/shared/history';
import type { VaultIdentityStatus } from '../../src/shared/profile';
import type {
  AppStage,
  ArchiveSummary,
  ImageStack,
  UserProfile,
  VaultState,
} from '../../src/shared/types';
import type { VaultLinkStatus } from '../../src/shared/vault-link';
import { createFakeDom, type FakeDomElement } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface ModesModule {
  DEFAULT_MODES: ReadonlyArray<{ id: string; label: string; shortcut: string }>;
  modeRegistry: {
    list: () => ReadonlyArray<{ id: string; label: string; shortcut: string; component?: React.ComponentType<unknown> }>;
    get: (id: string) => { id: string; label: string; shortcut: string } | undefined;
    register: (def: { id: string; label: string; shortcut: string; component?: React.ComponentType<Record<string, unknown>> }) => () => void;
  };
  createModeRegistry: () => ModesModule['modeRegistry'];
  createInitialViewState: (loc: NavigationLocation, initialMode?: string) => {
    activeMode: string;
    browseLocation: NavigationLocation;
    modeState: Record<string, Record<string, unknown>>;
  };
  resolveModeShortcutAction: (
    input: {
      key: string;
      metaKey: boolean;
      ctrlKey: boolean;
      altKey: boolean;
      shiftKey: boolean;
      needsFirstRunIdentity: boolean;
      modalOpen: boolean;
      richTextFocus?: boolean;
    },
    modes?: ReadonlyArray<{ id: string; label: string; shortcut: string; ignoreInRichText?: boolean }>,
  ) => string | null;
}

interface ShortcutsDialogModule {
  getShortcutGroups: (
    modes?: ReadonlyArray<{ id: string; label: string; shortcut: string }>,
  ) => ReadonlyArray<{ title: string; keys: ReadonlyArray<readonly [string, string]> }>;
  SHORTCUT_GROUPS: ReadonlyArray<{ title: string; keys: ReadonlyArray<readonly [string, string]> }>;
  ShortcutsDialog: React.FC<{
    onClose: () => void;
    modes?: ReadonlyArray<{ id: string; label: string; shortcut: string }>;
  }>;
}

interface TopBarModule {
  TopBar: React.FC<Record<string, unknown>>;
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
      stacks?: ImageStack[];
      focusedShotKey?: string | null;
      vaultLink?: VaultLinkStatus;
    };
  }>;
  resolveStageShortcutAction: (input: {
    key: string;
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    needsFirstRunIdentity: boolean;
    modalOpen: boolean;
    richTextFocus?: boolean;
  }) => string | null;
  resolveGlobalCategoryTabShortcut: (input: {
    activeMode: string;
    viewMode: NavigationViewMode;
    key: string;
    modifiers: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean };
    modalOpen: boolean;
  }) => { mode: 'browse'; viewMode: string } | null;
  scrollBrowseContentToTop: (root: Element | null) => void;
}

interface DetailsPanelModule {
  DetailsPanel: React.FC<Record<string, unknown>>;
  MetadataHistoryContext: React.Context<Record<string, unknown> | null>;
  EMPTY_METADATA_HISTORY_STATUS: Record<string, unknown>;
  createDetailsDrafts: () => unknown;
}

interface EventPanelModule {
  EventPanel: React.FC<Record<string, unknown>>;
}

interface DraftStoreModule {
  DraftStore: new () => unknown;
}

const SUMMARY: ArchiveSummary = {
  archiveRootNfc: '/vaults/studio',
  archiveHash: 'hash-t1',
  totalFiles: 2,
  totalStacks: 1,
  unclassifiedCount: 0,
  cloudOnlyCount: 0,
  missingJpegCount: 0,
  years: ['2026'],
  mediums: ['oil on canvas'],
  eventKinds: ['gallery'],
  artworkTypes: ['painting'],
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

function makeStack(shotKey = 'shot-1', title = 'Mussel Pot'): ImageStack {
  return {
    shotKey,
    logicalParentDirNfc: '/vaults/studio/2026/mussel-pot',
    baseName: '2026_mussel-pot',
    displayTitle: title,
    year: '2026',
    assetRole: 'work_stack',
    files: [
      {
        fileId: `file-${shotKey}`,
        rawFsPath: `/vaults/studio/2026/mussel-pot/${shotKey}.tif`,
        pathNfc: `/vaults/studio/2026/mussel-pot/${shotKey}.tif`,
        fileNameNfc: `${shotKey}.tif`,
        extension: '.tif',
        fileSize: 1024,
        mtimeMs: 1_700_000_000_000,
        isDataless: false,
        imageRole: 'master',
      },
    ],
    previewFile: null,
    hasCloudOnlyFiles: false,
    parsed: { dimensionsRaw: null },
    metadata: {
      assetType: 'artwork',
      artworks: [
        {
          invNo: 'TK-26-0001',
          title,
          creators: ['Marcel Broodthaers'],
          creator: 'Marcel Broodthaers',
          year: '2026',
          medium: 'oil on canvas',
          heightCm: 50,
          widthCm: 40,
          depthCm: null,
          dimensionsRaw: '50 × 40 cm',
          copyright: null,
        },
      ],
      eventId: null,
      eventName: null,
      venue: null,
      city: null,
      country: null,
      photographer: null,
      credit: null,
      caption: null,
      destinations: [],
      projects: [],
    },
  } as unknown as ImageStack;
}

function makeEventFields(title = 'Autumn Show'): EventFields {
  return {
    title,
    year: '2026',
    eventKind: 'gallery',
    venue: 'Example Gallery',
    city: 'Brussels',
    country: 'Belgium',
    openingDate: '2026-10-01',
    closingDate: '2026-11-01',
    curator: [],
    exhibitionTextAuthor: [],
    withArtists: [],
    hostGalleries: [],
    untitledWord: '',
  } as unknown as EventFields;
}

function makeTopBarProps(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    stage: 'browse',
    viewMode: 'artworks',
    summary: SUMMARY,
    search: '',
    artworkFilter: {},
    eventFilter: {},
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
    onYearChange: vi.fn(),
    onAssetRoleChange: vi.fn(),
    onToggleMissingJpeg: vi.fn(),
    onToggleCloudOnly: vi.fn(),
    onRescan: vi.fn(),
    onToggleTheme: vi.fn(),
    ...overrides,
  };
}

describe('T1 top-bar modes, registry, shortcuts, and wordmark Home', () => {
  let server: ViteDevServer;
  let modesMod: ModesModule;
  let shortcutsMod: ShortcutsDialogModule;
  let topBarMod: TopBarModule;
  let appMod: AppModule;
  let detailsMod: DetailsPanelModule;
  let eventMod: EventPanelModule;
  let draftStoreMod: DraftStoreModule;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    modesMod = (await server.ssrLoadModule('/src/renderer/modes.ts')) as unknown as ModesModule;
    shortcutsMod = (await server.ssrLoadModule(
      '/src/renderer/components/ShortcutsDialog.tsx',
    )) as unknown as ShortcutsDialogModule;
    topBarMod = (await server.ssrLoadModule(
      '/src/renderer/components/TopBar.tsx',
    )) as unknown as TopBarModule;
    appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as AppModule;
    detailsMod = (await server.ssrLoadModule(
      '/src/renderer/components/DetailsPanel.tsx',
    )) as unknown as DetailsPanelModule;
    eventMod = (await server.ssrLoadModule(
      '/src/renderer/components/EventPanel.tsx',
    )) as unknown as EventPanelModule;
    draftStoreMod = (await server.ssrLoadModule(
      '/src/renderer/lib/draft-store.ts',
    )) as unknown as DraftStoreModule;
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
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
    vi.unstubAllGlobals();
  });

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

  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 15))));

  async function click(testId: string): Promise<void> {
    const el = find(testId);
    expect(el, `Expected element [data-testid="${testId}"]`).not.toBeNull();
    await act(async () => el!.click());
    await settle();
  }

  async function dispatchWinKey(init: {
    key: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    target?: unknown;
  }) {
    const ev = new dom.FakeEvent('keydown', {
      bubbles: true,
      cancelable: true,
      ...init,
    }) as { defaultPrevented: boolean; target?: unknown };
    if (init.target) ev.target = init.target;
    await act(async () => {
      dom.win.dispatchEvent(ev);
    });
    await settle();
    return ev;
  }

  function installAppTekaMock(overrides: Record<string, unknown> = {}) {
    const empty = async () => [];
    const teka = {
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
      listArtworks: empty,
      listEvents: async () => [
        {
          eventId: 'ev-1',
          title: 'Autumn Show',
          year: '2026',
          venue: 'Example Gallery',
          city: 'Brussels',
          country: 'Belgium',
          kind: 'gallery',
          composition: 'solo',
          curators: [],
          textAuthors: [],
          artists: [],
          shotCount: 0,
          artworkCount: 0,
        },
      ],
      listEventDetail: async () => null,
      listArtworkDetail: async () => null,
      listVenues: empty,
      listPeople: empty,
      listStacks: empty,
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
      ...overrides,
    };
    (dom.win as unknown as { teka: object }).teka = teka;
    return teka;
  }

  it('registers Import, Browse and Portfolio, keeps ViewState isolated, and plugs in a new mode cleanly', async () => {
    expect(modesMod.DEFAULT_MODES.map((m) => [m.id, m.label, m.shortcut])).toEqual([
      ['ingest', 'Import', 'i'],
      ['browse', 'Browse', 'b'],
      ['portfolio', 'Portfolio', 'p'],
    ]);

    const loc: NavigationLocation = {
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
        search: '',
        year: null,
        assetRole: 'all',
        missingJpegOnly: false,
        cloudOnly: false,
        artwork: {},
        event: {},
        venue: {},
        person: {},
      },
    };
    const vs1 = modesMod.createInitialViewState(loc, 'browse');
    const vs2 = modesMod.createInitialViewState(loc, 'browse');
    vs1.modeState.portfolio = { versionId: 'v1' };
    expect(vs2.modeState.portfolio).toBeUndefined();

    // Before a mode is registered, its key does nothing and ShortcutsDialog omits it.
    expect(
      appMod.resolveStageShortcutAction({
        key: 'w',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        needsFirstRunIdentity: false,
        modalOpen: false,
      }),
    ).toBeNull();
    const defaultEverywhere = shortcutsMod.getShortcutGroups().find((g) => g.title === 'Everywhere')!;
    expect(defaultEverywhere.keys).toContainEqual(['Ctrl + B', 'Browse']);
    expect(defaultEverywhere.keys).toContainEqual(['Ctrl + I', 'Import']);
    expect(defaultEverywhere.keys).toContainEqual(['Ctrl + P', 'Portfolio']);
    expect(defaultEverywhere.keys.some(([k]) => k === 'Ctrl + W')).toBe(false);

    // Register a mode and confirm TopBar, its key, ShortcutsDialog, and App all pick it up.
    const Stub: React.FC<Record<string, unknown>> = () =>
      React.createElement('div', { 'data-testid': 'website-mode-stub' }, 'Website Stub');

    const unregister = modesMod.modeRegistry.register({
      id: 'website',
      label: 'Website',
      shortcut: 'w',
      component: Stub,
    });

    try {
      expect(
        appMod.resolveStageShortcutAction({
          key: 'w',
          ctrlKey: true,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          needsFirstRunIdentity: false,
          modalOpen: false,
        }),
      ).toBe('website');

      const withStubEverywhere = shortcutsMod
        .getShortcutGroups()
        .find((g) => g.title === 'Everywhere')!;
      expect(withStubEverywhere.keys).toContainEqual(['Ctrl + W', 'Website']);

      installAppTekaMock();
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
              vaultLink: OK_LINK,
            },
          }),
        );
      });
      await settle();

      expect(find('topbar-mode-website')).not.toBeNull();
      await dispatchWinKey({ key: 'w', ctrlKey: true });
      expect(find('website-mode-stub')).not.toBeNull();
      expect(find('topbar-mode-website')!.getAttribute('aria-current')).toBe('page');
    } finally {
      unregister();
    }

    expect(modesMod.modeRegistry.get('website')).toBeUndefined();
    expect(
      appMod.resolveStageShortcutAction({
        key: 'w',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        needsFirstRunIdentity: false,
        modalOpen: false,
      }),
    ).toBeNull();
  });

  it('renders 1fr auto 1fr TopBar with accessible wordmark button, no duplicate vault name, and borderless modes CSS', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        topBarMod.TopBar,
        makeTopBarProps({
          stage: 'browse',
          vaultName: 'Example Gallery Vault',
        }),
      ),
    );
    expect(html).toContain('data-testid="topbar-primary-row"');
    expect(html).toContain('class="teka-topbar-primary"');
    expect(html).toMatch(/<button[^>]*type="button"[^>]*data-testid="topbar-wordmark"[^>]*>/);
    expect(html).toContain('aria-label="TEKA — Home"');
    expect(html).not.toContain('data-testid="topbar-vault-name"');
    expect(html).not.toContain('Example Gallery Vault');
    expect(html).toContain('<nav aria-label="Modes" data-testid="topbar-modes"');

    const css = fs.readFileSync(
      path.join(REPO_ROOT, 'src/renderer/styles/topbar.css'),
      'utf8',
    );
    expect(css).toContain('grid-template-columns: 1fr auto 1fr');
    expect(css).toContain('gap: 24px');
    expect(css).toMatch(/\.teka-topbar-mode-btn[\s\S]*border:\s*0/);
    expect(css).toMatch(/\.teka-topbar-mode-btn[\s\S]*background:\s*transparent/);
    expect(css).toContain('@media (max-width: 900px)');
    expect(css).not.toContain('.teka-topbar-vault-name');
  });

  it('restores Browse place across mode switches, ignores active Browse click, and resets on Wordmark Home while preserving Import and zoom', async () => {
    installAppTekaMock();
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

    // Navigate to Events, enter search text, and simulate a scrolled container.
    await click('view-tab-events');
    expect(find('view-tab-events')!.getAttribute('aria-selected')).toBe('true');

    const searchInput = find('topbar-search-input') as FakeDomElement;
    await typeInto(searchInput, 'Brussels');
    expect((find('topbar-search-input') as FakeDomElement).value).toBe('Brussels');

    // Clicking active Browse must NOT reset view or search.
    await click('topbar-mode-browse');
    expect(find('view-tab-events')!.getAttribute('aria-selected')).toBe('true');
    expect((find('topbar-search-input') as FakeDomElement).value).toBe('Brussels');

    // Switch to Import via Ctrl+I; Import pane mounts.
    await dispatchWinKey({ key: 'i', ctrlKey: true });
    expect(find('topbar-mode-ingest')!.getAttribute('aria-current')).toBe('page');
    expect(find('ingest-mode-pane')).not.toBeNull();
    expect(find('ingest-mode-pane')!.getAttribute('hidden')).toBeNull();

    // Switch back to Browse via Ctrl+B; Events tab and search query are restored.
    await dispatchWinKey({ key: 'b', ctrlKey: true });
    expect(find('topbar-mode-browse')!.getAttribute('aria-current')).toBe('page');
    expect(find('view-tab-events')!.getAttribute('aria-selected')).toBe('true');
    expect((find('topbar-search-input') as FakeDomElement).value).toBe('Brussels');
    // Import pane stays mounted (hidden) so Import progress persists.
    expect(find('ingest-mode-pane')).not.toBeNull();
    expect(find('ingest-mode-pane')!.getAttribute('hidden')).not.toBeNull();

    // Attach a scrolled descendant to verify Home resets scrollTop to 0.
    const browseDiv = dom.container
      .querySelectorAll('div')
      .find((el) => el.getAttribute('role') === 'tabpanel');
    expect(browseDiv).toBeDefined();
    Object.assign(browseDiv!, { scrollTop: 340 });

    // Click Wordmark = Home -> Artworks, search cleared, scrolled to top, Import still mounted.
    await click('topbar-wordmark');
    expect(find('topbar-mode-browse')!.getAttribute('aria-current')).toBe('page');
    expect(find('view-tab-artworks')!.getAttribute('aria-selected')).toBe('true');
    expect((find('topbar-search-input') as FakeDomElement).value).toBe('');
    expect((browseDiv as unknown as { scrollTop: number }).scrollTop).toBe(0);
    expect(find('ingest-mode-pane')).not.toBeNull();

    // Direct helper check for scrollBrowseContentToTop.
    const fakeChild = { scrollTop: 120 };
    const fakeRoot = {
      scrollTop: 80,
      querySelectorAll: () => [fakeChild],
    } as unknown as Element;
    appMod.scrollBrowseContentToTop(fakeRoot);
    expect((fakeRoot as unknown as { scrollTop: number }).scrollTop).toBe(0);
    expect(fakeChild.scrollTop).toBe(0);
  });

  it('implements the full shortcuts matrix including rich-text Ctrl+B guard, Ctrl+1..4 from Import, Esc, and Alt+1..9', async () => {
    // Rich-text editors suppress Ctrl/Cmd+B.
    const richTextEl = {
      tagName: 'DIV',
      isContentEditable: true,
      getAttribute: (n: string) => (n === 'contenteditable' ? 'true' : null),
      closest: () => null,
    };
    const markedRichTextEl = {
      tagName: 'TEXTAREA',
      isContentEditable: false,
      getAttribute: (n: string) => (n === 'data-rich-text-editor' ? 'true' : null),
      closest: () => null,
    };
    const plainInput = {
      tagName: 'INPUT',
      type: 'text',
      isContentEditable: false,
      getAttribute: () => null,
      closest: () => null,
    };

    expect(
      appMod.resolveStageShortcutAction({
        key: 'b',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        needsFirstRunIdentity: false,
        modalOpen: false,
        richTextFocus: true,
      }),
    ).toBeNull();

    // Category shortcuts in Browse and Import: Ctrl+Tab stays free; Ctrl+Shift+Tab cycles forward.
    const mods = { altKey: false, ctrlKey: true, metaKey: false, shiftKey: false };
    expect(
      appMod.resolveGlobalCategoryTabShortcut({
        activeMode: 'browse',
        viewMode: 'artworks',
        key: 'Tab',
        modifiers: mods,
        modalOpen: false,
      }),
    ).toBeNull();
    expect(
      appMod.resolveGlobalCategoryTabShortcut({
        activeMode: 'browse',
        viewMode: 'artworks',
        key: 'Tab',
        modifiers: { ...mods, shiftKey: true },
        modalOpen: false,
      }),
    ).toEqual({ mode: 'browse', viewMode: 'events' });
    expect(
      appMod.resolveGlobalCategoryTabShortcut({
        activeMode: 'ingest',
        viewMode: 'artworks',
        key: 'Tab',
        modifiers: mods,
        modalOpen: false,
      }),
    ).toBeNull();
    expect(
      appMod.resolveGlobalCategoryTabShortcut({
        activeMode: 'ingest',
        viewMode: 'artworks',
        key: '3',
        modifiers: mods,
        modalOpen: false,
      }),
    ).toEqual({ mode: 'browse', viewMode: 'venues' });
    for (const n of ['1', '2', '3', '4', '5', '6', '7', '8', '9']) {
      expect(
        appMod.resolveGlobalCategoryTabShortcut({
          activeMode: 'browse',
          viewMode: 'artworks',
          key: n,
          modifiers: { ...mods, altKey: true, ctrlKey: false },
          modalOpen: false,
        }),
      ).toBeNull();
    }

    // Mounted App keyboard flow.
    installAppTekaMock();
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
            stage: 'ingest',
            viewMode: 'artworks',
            vaultLink: OK_LINK,
          },
        }),
      );
    });
    await settle();

    // Ctrl+B inside contenteditable / rich-text editor does NOT leave Import.
    const blocked1 = await dispatchWinKey({ key: 'b', ctrlKey: true, target: richTextEl });
    expect(blocked1.defaultPrevented).toBe(false);
    expect(find('topbar-mode-ingest')!.getAttribute('aria-current')).toBe('page');

    const blocked2 = await dispatchWinKey({ key: 'b', ctrlKey: true, target: markedRichTextEl });
    expect(blocked2.defaultPrevented).toBe(false);
    expect(find('topbar-mode-ingest')!.getAttribute('aria-current')).toBe('page');

    // Esc never leaves Import mode.
    await dispatchWinKey({ key: 'Escape' });
    expect(find('topbar-mode-ingest')!.getAttribute('aria-current')).toBe('page');

    // Alt+1..9 is reserved and ignored.
    const alt1 = await dispatchWinKey({ key: '1', altKey: true });
    expect(alt1.defaultPrevented).toBe(false);
    expect(find('topbar-mode-ingest')!.getAttribute('aria-current')).toBe('page');

    // Ctrl+Tab is NOT intercepted in Import.
    const tabInImport = await dispatchWinKey({ key: 'Tab', ctrlKey: true });
    expect(tabInImport.defaultPrevented).toBe(false);
    expect(find('topbar-mode-ingest')!.getAttribute('aria-current')).toBe('page');

    // Ctrl+3 from Import opens Browse -> Venues.
    await dispatchWinKey({ key: '3', ctrlKey: true });
    expect(find('topbar-mode-browse')!.getAttribute('aria-current')).toBe('page');
    expect(find('view-tab-venues')!.getAttribute('aria-selected')).toBe('true');

    // Ctrl+I enters Import; Ctrl+B from plain input switches back to Browse.
    await dispatchWinKey({ key: 'i', ctrlKey: true });
    expect(find('topbar-mode-ingest')!.getAttribute('aria-current')).toBe('page');
    await dispatchWinKey({ key: 'b', ctrlKey: true, target: plainInput });
    expect(find('topbar-mode-browse')!.getAttribute('aria-current')).toBe('page');

    // Esc never leaves Browse mode.
    await dispatchWinKey({ key: 'Escape' });
    expect(find('topbar-mode-browse')!.getAttribute('aria-current')).toBe('page');
  });

  it('flushes dirty DetailsPanel edits on Home, resets on success, and stays put showing the error on failure', async () => {
    const stack = makeStack();
    let flusher: (() => Promise<boolean>) | null = null;
    const saveResult = { ok: false, code: 'HISTORY_CONFLICT', message: 'Disk is full.', nextSteps: 'Free space and retry.' };
    const onSaveMetadataCommand = vi.fn(async () => saveResult);

    installAppTekaMock({
      checkStackExternalConflict: async () => ({ hasConflict: false, files: [] }),
      previewArtworkPropagation: async () => ({ artworkInvNo: 'TK-26-0001', referencingFiles: [] }),
    });

    const ctxValue = {
      status: detailsMod.EMPTY_METADATA_HISTORY_STATUS,
      busy: false,
      refusal: null,
      dirtyDraftNotice: null,
      rehydrateSeq: 0,
      onDismissRefusal: vi.fn(),
      onDismissDirtyNotice: vi.fn(),
      onDirtyChange: vi.fn(),
      drafts: detailsMod.createDetailsDrafts(),
      onSaveMetadataCommand,
      onUndoMetadataSave: vi.fn(async () => null),
      onRedoMetadataSave: vi.fn(async () => null),
      onRetireMetadataHistoryCommand: vi.fn(async () => null),
      registerPendingSaveFlusher: (fn: (() => Promise<boolean>) | null) => {
        flusher = fn;
      },
    };

    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(
          detailsMod.MetadataHistoryContext.Provider,
          { value: ctxValue },
          React.createElement(detailsMod.DetailsPanel, {
            summary: SUMMARY,
            selectedStacks: [stack],
            allArtworks: [],
            disagreements: [],
            onSaveStackMetadata: vi.fn(async () => undefined),
            onBatchSaveMetadata: vi.fn(async () => undefined),
            onRescan: vi.fn(async () => undefined),
          }),
        ),
      );
    });
    await settle();
    expect(flusher).not.toBeNull();

    // Edit the title field so the draft becomes dirty.
    const titleInput = dom.container
      .querySelectorAll('input')
      .find((el) => el.value === 'Mussel Pot')!;
    expect(titleInput).toBeDefined();
    await typeInto(titleInput, 'Mussel Pot Revised');

    // Failing save -> flusher returns false so Home stays put.
    let ok = true;
    await act(async () => {
      ok = await flusher!();
    });
    expect(ok).toBe(false);
    expect(onSaveMetadataCommand).toHaveBeenCalledTimes(1);

    // Succeeding save -> flusher returns true so Home proceeds to reset.
    onSaveMetadataCommand.mockResolvedValueOnce({
      ok: true,
      data: { txId: 'tx-ok', updatedFiles: 1 },
    } as unknown as typeof saveResult);
    await act(async () => {
      ok = await flusher!();
    });
    expect(ok).toBe(true);
    expect(onSaveMetadataCommand).toHaveBeenCalledTimes(2);
  });

  it('flushes dirty EventPanel edits and stays put with the existing error when saving fails', async () => {
    let flusher: (() => Promise<boolean>) | null = null;
    const onSave = vi.fn(async () => ({
      ok: false as const,
      message: 'Could not save event.',
      files: ['a.tif'],
    }));
    installAppTekaMock({
      getEventFields: async () => makeEventFields('Autumn Show'),
    });

    const ctxValue = {
      status: detailsMod.EMPTY_METADATA_HISTORY_STATUS,
      busy: false,
      refusal: null,
      dirtyDraftNotice: null,
      rehydrateSeq: 0,
      onDismissRefusal: vi.fn(),
      onDismissDirtyNotice: vi.fn(),
      onDirtyChange: vi.fn(),
      onSaveMetadataCommand: vi.fn(async () => ({ ok: true, data: { txId: 't', updatedFiles: 1 } })),
      onUndoMetadataSave: vi.fn(async () => null),
      onRedoMetadataSave: vi.fn(async () => null),
      onRetireMetadataHistoryCommand: vi.fn(async () => null),
      registerPendingSaveFlusher: (fn: (() => Promise<boolean>) | null) => {
        flusher = fn;
      },
    };

    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(
          detailsMod.MetadataHistoryContext.Provider,
          { value: ctxValue },
          React.createElement(eventMod.EventPanel, {
            eventId: 'ev-1',
            drafts: new draftStoreMod.DraftStore(),
            draftKey: 'hash-t1:ev-1',
            onSave,
          }),
        ),
      );
    });
    await settle();
    expect(flusher).not.toBeNull();

    const titleInput = find('event-edit-title') as FakeDomElement;
    await typeInto(titleInput, 'Winter Show');

    let ok = true;
    await act(async () => {
      ok = await flusher!();
    });
    expect(ok).toBe(false);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(dom.container.textContent).toContain('Could not save event.');
  });
});
