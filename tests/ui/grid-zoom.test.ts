import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { VaultIdentityStatus } from '../../src/shared/profile';
import type {
  AppSettings,
  AppStage,
  ArchiveSummary,
  ArtworkFilter,
  ArtworkSummary,
  AssetRole,
  ArtistProfile,
  EventFilter,
  PersonFilter,
  UserProfile,
  VaultState,
  VenueFilter,
  ViewMode,
} from '../../src/shared/types';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface ArtworksViewProps {
  artworks: ArtworkSummary[];
  detail: null;
  selectedShotKeys: string[];
  onSelectArtwork: (invNo: string | null) => void;
  onOpenEvent: (eventId: string) => void;
  onSelectStack: (shotKey: string) => void;
  onOpenLoupe: (shotKey: string) => void;
  gridColumns: number;
  onAdjustGridColumns: (delta: number) => void;
  headingTitle: string;
  headingSubtitle: string;
}

interface ArtworksViewModule {
  ArtworksView: React.FC<ArtworksViewProps>;
}

interface GridDensityControlsProps {
  gridColumns: number;
  onAdjustGridColumns: (delta: number) => void;
}

interface GridDensityControlsModule {
  GridDensityControls: React.FC<GridDensityControlsProps>;
}

interface TopBarProps {
  stage: AppStage;
  onStageChange: (stage: AppStage) => void;
  viewMode: ViewMode;
  displayName?: string;
  summary: ArchiveSummary | null;
  search: string;
  onSearchChange: (val: string) => void;
  canBack?: boolean;
  canForward?: boolean;
  onNavigateBack?: () => void;
  onNavigateForward?: () => void;
  onSearchBlur?: () => void;
  onClearSearch?: () => void;
  onArtworkFilterBlur?: () => void;
  artworkFilter: ArtworkFilter;
  onArtworkFilterChange: (patch: Partial<ArtworkFilter>, coalesceKey?: string) => void;
  eventFilter: EventFilter;
  onEventFilterChange: (patch: Partial<EventFilter>) => void;
  venueFilter?: VenueFilter;
  onVenueFilterChange?: (patch: Partial<VenueFilter>) => void;
  personFilter?: PersonFilter;
  onPersonFilterChange?: (patch: Partial<PersonFilter>) => void;
  year: string | null;
  onYearChange: (val: string | null) => void;
  assetRole: AssetRole | 'all';
  onAssetRoleChange: (val: AssetRole | 'all') => void;
  missingJpegOnly: boolean;
  onToggleMissingJpeg: () => void;
  cloudOnly: boolean;
  onToggleCloudOnly: () => void;
  onRescan: () => void;
  onOpenExport?: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  loading: boolean;
  onOpenSettings?: () => void;
  shortcutsDisabled?: boolean;
}

interface TopBarModule {
  TopBar: React.FC<TopBarProps>;
}

interface SettingsDrawerInitialData {
  userProfile: UserProfile;
  profile: ArtistProfile;
  settings: AppSettings;
  prefsPath?: string;
}

interface SettingsDrawerModule {
  SettingsDrawer: React.FC<{
    onClose: () => void;
    onSettingsSaved: (settings: AppSettings) => void;
    vaultState: VaultState;
    onAddVault: () => void;
    onSwitchVault: (vaultId: string) => void;
    onUpdateVault: (
      vaultId: string,
      patch: { label?: string; artistName?: string | null },
    ) => Promise<void>;
    onRemoveVault: (vaultId: string) => Promise<void>;
    initialData?: SettingsDrawerInitialData;
    identityLocked?: boolean;
    onRescan?: () => void | Promise<void>;
  }>;
}

interface GridZoomShortcutKeyboardEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target?: unknown;
  preventDefault: () => void;
}

interface GridZoomShortcutWindowLike {
  addEventListener: (
    type: 'keydown',
    listener: (e: GridZoomShortcutKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
  removeEventListener: (
    type: 'keydown',
    listener: (e: GridZoomShortcutKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
}

interface GridZoomShortcutListenerOptions {
  getModalOpen: () => boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
  doc?: { activeElement?: unknown } | null;
}

interface GridZoomShortcutInput {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  modalOpen: boolean;
  editableFocus: boolean;
}

interface AppModule {
  App: React.FC<{ initialState?: { summary?: ArchiveSummary | null; vaultState?: VaultState; userProfile?: UserProfile; vaultIdentityStatus?: VaultIdentityStatus | null; stage?: AppStage } }>;
  resolveGridZoomShortcutAction: (input: GridZoomShortcutInput) => 'in' | 'out' | 'reset' | null;
  attachGridZoomShortcutListener: (
    win: GridZoomShortcutWindowLike | null | undefined,
    options: GridZoomShortcutListenerOptions,
  ) => () => void;
}

function makeSummary(overrides: Partial<ArchiveSummary> = {}): ArchiveSummary {
  return {
    archiveRootNfc: '/vaults/studio-vault',
    archiveHash: 'hash-studio-1',
    totalFiles: 0,
    totalStacks: 0,
    unclassifiedCount: 0,
    cloudOnlyCount: 0,
    missingJpegCount: 0,
    years: [],
    mediums: [],
    eventKinds: [],
    indexedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeVaultState(): VaultState {
  return {
    vaults: [
      {
        id: 'vault-1',
        path: '/vaults/studio-vault',
        label: 'Studio Vault',
        artistName: 'Katarzyna Kobro',
      },
    ],
    activeVaultId: 'vault-1',
  };
}

function makeCompletedIdentity(): VaultIdentityStatus {
  return {
    vaultRoot: '/vaults/studio-vault',
    hasVaultProfile: true,
    isEmptyVault: false,
    needsFirstRunIdentity: false,
    profile: { displayName: 'Katarzyna Kobro', role: 'artist' },
  };
}

function makeSettingsInitialData(): SettingsDrawerInitialData {
  return {
    userProfile: { displayName: 'Katarzyna Kobro', role: 'artist' },
    profile: {
      artistName: 'Katarzyna Kobro',
      defaultMedium: '',
      defaultMedia: [],
      defaultTypes: [],
      defaultCreditTemplate: '© {artist}',
      defaultCopyright: '',
      defaultCity: '',
      defaultCountry: '',
    },
    settings: {
      artworkFilenameTemplate: '',
      exhibitionFilenameTemplate: '',
      folderStructurePreset: 'default_yy',
      showStackIndicators: true,
      jpegLongEdge: 2400,
      enableTpdfDither: true,
      gridColumns: 4,
      exportPacks: [],
      requiredFields: ['title', 'year'],
    },
    prefsPath: '/home/test/.config/teka/preferences.json',
  };
}

function makeTopBarProps(overrides: Partial<TopBarProps> = {}): TopBarProps {
  return {
    stage: 'browse',
    onStageChange: () => {},
    viewMode: 'artworks',
    summary: makeSummary(),
    search: '',
    onSearchChange: () => {},
    artworkFilter: {},
    onArtworkFilterChange: () => {},
    eventFilter: {},
    onEventFilterChange: () => {},
    year: null,
    onYearChange: () => {},
    assetRole: 'all',
    onAssetRoleChange: () => {},
    missingJpegOnly: false,
    onToggleMissingJpeg: () => {},
    cloudOnly: false,
    onToggleCloudOnly: () => {},
    onRescan: () => {},
    theme: 'light',
    onToggleTheme: () => {},
    loading: false,
    ...overrides,
  };
}

function makeArtwork(): ArtworkSummary {
  return {
    artworkInvNo: 'TK-26-A001',
    title: 'Lake',
    creator: 'Katarzyna Kobro',
    year: '2026',
    dimensionsRaw: '100 × 120 cm',
    heightCm: 100,
    widthCm: 120,
    depthCm: null,
    medium: 'oil on canvas',
    copyright: '© Katarzyna Kobro',
    stackCount: 1,
    folderPathNfc: '/vault/2026/lake',
    thumbnailFile: null,
    thumbnailVariant: null,
  };
}

function findElementByTestId(
  node: React.ReactNode,
  testId: string,
): React.ReactElement<Record<string, unknown>> | null {
  if (!React.isValidElement(node)) return null;
  const element = node as React.ReactElement<Record<string, unknown>>;
  if (element.props['data-testid'] === testId) return element;
  const children = element.props.children;
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    const found = findElementByTestId(child as React.ReactNode, testId);
    if (found) return found;
  }
  return null;
}

function createFakeZoomWindow() {
  const listeners: Array<{
    listener: (e: GridZoomShortcutKeyboardEventLike) => void;
    capture: boolean | undefined;
  }> = [];
  const win: GridZoomShortcutWindowLike = {
    addEventListener: vi.fn((type, listener, options) => {
      if (type === 'keydown') listeners.push({ listener, capture: options });
    }),
    removeEventListener: vi.fn((type, listener, options) => {
      if (type === 'keydown') {
        const idx = listeners.findIndex(
          (entry) => entry.listener === listener && entry.capture === options,
        );
        if (idx >= 0) listeners.splice(idx, 1);
      }
    }),
  };
  return {
    win,
    listeners,
    dispatch(e: GridZoomShortcutKeyboardEventLike) {
      for (const entry of [...listeners]) entry.listener(e);
    },
  };
}

function createKeyEvent(
  overrides: Partial<GridZoomShortcutKeyboardEventLike> & { key: string },
): GridZoomShortcutKeyboardEventLike & { preventDefault: ReturnType<typeof vi.fn<() => void>> } {
  return {
    key: overrides.key,
    metaKey: overrides.metaKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    altKey: overrides.altKey ?? false,
    shiftKey: overrides.shiftKey ?? false,
    target: overrides.target,
    preventDefault: vi.fn<() => void>(),
  };
}

describe('S11a grid zoom and toolbar actions', () => {
  let server: ViteDevServer;
  let artworksViewMod: ArtworksViewModule;
  let controlsMod: GridDensityControlsModule;
  let topBarMod: TopBarModule;
  let settingsMod: SettingsDrawerModule;
  let appMod: AppModule;

  const globalWithWindow = globalThis as unknown as { window?: unknown };
  const hadOwnWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const originalWindow = globalWithWindow.window;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    artworksViewMod = (await server.ssrLoadModule(
      '/src/renderer/components/ArtworksView.tsx',
    )) as unknown as ArtworksViewModule;
    controlsMod = (await server.ssrLoadModule(
      '/src/renderer/components/GridDensityControls.tsx',
    )) as unknown as GridDensityControlsModule;
    topBarMod = (await server.ssrLoadModule(
      '/src/renderer/components/TopBar.tsx',
    )) as unknown as TopBarModule;
    settingsMod = (await server.ssrLoadModule(
      '/src/renderer/components/SettingsDrawer.tsx',
    )) as unknown as SettingsDrawerModule;
    appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as AppModule;
  });

  afterAll(async () => {
    await server?.close();
  });

  describe('the + and − buttons', () => {
    it('calls the density handler with −1 for + and +1 for −', () => {
      const onAdjustGridColumns = vi.fn();
      const tree = controlsMod.GridDensityControls({
        gridColumns: 4,
        onAdjustGridColumns,
      }) as React.ReactElement;

      const plus = findElementByTestId(tree, 'grid-density-increase');
      const minus = findElementByTestId(tree, 'grid-density-decrease');
      expect(plus).not.toBeNull();
      expect(minus).not.toBeNull();
      expect(plus?.props['data-zoom-direction']).toBe('in');
      expect(minus?.props['data-zoom-direction']).toBe('out');

      (plus?.props.onClick as () => void)();
      expect(onAdjustGridColumns).toHaveBeenLastCalledWith(-1);
      (minus?.props.onClick as () => void)();
      expect(onAdjustGridColumns).toHaveBeenLastCalledWith(1);
    });

    it('stops at the 2 and 8 column bounds', () => {
      const atMin = controlsMod.GridDensityControls({
        gridColumns: 2,
        onAdjustGridColumns: () => {},
      }) as React.ReactElement;
      expect(findElementByTestId(atMin, 'grid-density-increase')?.props.disabled).toBe(true);
      expect(findElementByTestId(atMin, 'grid-density-decrease')?.props.disabled).toBe(false);

      const atMax = controlsMod.GridDensityControls({
        gridColumns: 8,
        onAdjustGridColumns: () => {},
      }) as React.ReactElement;
      expect(findElementByTestId(atMax, 'grid-density-increase')?.props.disabled).toBe(false);
      expect(findElementByTestId(atMax, 'grid-density-decrease')?.props.disabled).toBe(true);
    });

    it('renders + as zoom in and − as zoom out with the column count in the tooltip', () => {
      const html = renderToStaticMarkup(
        React.createElement(artworksViewMod.ArtworksView, {
          artworks: [makeArtwork()],
          detail: null,
          selectedShotKeys: [],
          onSelectArtwork: () => {},
          onOpenEvent: () => {},
          onSelectStack: () => {},
          onOpenLoupe: () => {},
          gridColumns: 4,
          onAdjustGridColumns: () => {},
          headingTitle: 'Artworks',
          headingSubtitle: 'Studio',
        }),
      );

      const plusTag =
        html.match(/<button[^>]*data-testid="grid-density-increase"[^>]*>/)?.[0] ?? '';
      const minusTag =
        html.match(/<button[^>]*data-testid="grid-density-decrease"[^>]*>/)?.[0] ?? '';
      expect(plusTag).toContain('aria-label="Zoom in"');
      expect(plusTag).toContain('Zoom in — bigger pictures (4 per row)');
      expect(minusTag).toContain('aria-label="Zoom out"');
      expect(minusTag).toContain('Zoom out — smaller pictures (4 per row)');
      expect(html).toContain('grid-template-columns:repeat(4, minmax(0, 1fr))');
    });
  });

  describe('Cmd/Ctrl zoom shortcuts', () => {
    it('turns Ctrl+= and Ctrl+- into zoom, and Ctrl+0 into the default density', () => {
      const fake = createFakeZoomWindow();
      const onZoomIn = vi.fn();
      const onZoomOut = vi.fn();
      const onReset = vi.fn();
      const detach = appMod.attachGridZoomShortcutListener(fake.win, {
        getModalOpen: () => false,
        onZoomIn,
        onZoomOut,
        onReset,
        doc: null,
      });

      expect(fake.win.addEventListener).toHaveBeenCalledWith('keydown', expect.any(Function), true);

      const equals = createKeyEvent({ key: '=', ctrlKey: true });
      const shiftedEquals = createKeyEvent({ key: '=', ctrlKey: true, shiftKey: true });
      const plus = createKeyEvent({ key: '+', metaKey: true });
      const minus = createKeyEvent({ key: '-', ctrlKey: true });
      const unicodeMinus = createKeyEvent({ key: '−', metaKey: true });
      const zero = createKeyEvent({ key: '0', ctrlKey: true });

      for (const event of [equals, shiftedEquals, plus]) {
        fake.dispatch(event);
        expect(event.preventDefault).toHaveBeenCalledTimes(1);
      }
      expect(onZoomIn).toHaveBeenCalledTimes(3);

      for (const event of [minus, unicodeMinus]) {
        fake.dispatch(event);
        expect(event.preventDefault).toHaveBeenCalledTimes(1);
      }
      expect(onZoomOut).toHaveBeenCalledTimes(2);

      fake.dispatch(zero);
      expect(zero.preventDefault).toHaveBeenCalledTimes(1);
      expect(onReset).toHaveBeenCalledTimes(1);

      detach();
      expect(fake.listeners).toHaveLength(0);
    });

    it('does not zoom while a text field has focus or a modal is open', () => {
      const fake = createFakeZoomWindow();
      const onZoomIn = vi.fn();
      const onZoomOut = vi.fn();
      const onReset = vi.fn();
      const detach = appMod.attachGridZoomShortcutListener(fake.win, {
        getModalOpen: () => false,
        onZoomIn,
        onZoomOut,
        onReset,
        doc: null,
      });

      const typed = createKeyEvent({
        key: '=',
        ctrlKey: true,
        target: { tagName: 'INPUT', type: 'text' },
      });
      fake.dispatch(typed);
      expect(typed.preventDefault).not.toHaveBeenCalled();
      expect(onZoomIn).not.toHaveBeenCalled();

      const activeDocTyped = createKeyEvent({ key: '=', metaKey: true });
      const withActiveInput = createFakeZoomWindow();
      const onZoomInWithDoc = vi.fn();
      const detachDoc = appMod.attachGridZoomShortcutListener(withActiveInput.win, {
        getModalOpen: () => false,
        onZoomIn: onZoomInWithDoc,
        onZoomOut,
        onReset,
        doc: { activeElement: { tagName: 'INPUT', type: 'text' } },
      });
      withActiveInput.dispatch(activeDocTyped);
      expect(onZoomInWithDoc).not.toHaveBeenCalled();
      detachDoc();

      detach();
    });

    it('ignores stray modifiers and stays quiet once a modal is open', () => {
      const fake = createFakeZoomWindow();
      let modalOpen = false;
      const onZoomIn = vi.fn();
      const detach = appMod.attachGridZoomShortcutListener(fake.win, {
        getModalOpen: () => modalOpen,
        onZoomIn,
        onZoomOut: vi.fn(),
        onReset: vi.fn(),
        doc: null,
      });

      const altEquals = createKeyEvent({ key: '=', ctrlKey: true, altKey: true });
      const plainEquals = createKeyEvent({ key: '=' });
      fake.dispatch(altEquals);
      fake.dispatch(plainEquals);
      expect(onZoomIn).not.toHaveBeenCalled();

      modalOpen = true;
      fake.dispatch(createKeyEvent({ key: '=', ctrlKey: true }));
      expect(onZoomIn).not.toHaveBeenCalled();

      detach();
    });

    it('resolves the shortcut actions directly', () => {
      const base = {
        metaKey: false,
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
        modalOpen: false,
        editableFocus: false,
      };
      expect(appMod.resolveGridZoomShortcutAction({ ...base, key: '=' })).toBe('in');
      expect(appMod.resolveGridZoomShortcutAction({ ...base, key: '+', shiftKey: true })).toBe(
        'in',
      );
      expect(appMod.resolveGridZoomShortcutAction({ ...base, key: '-' })).toBe('out');
      expect(appMod.resolveGridZoomShortcutAction({ ...base, key: '0' })).toBe('reset');
      expect(appMod.resolveGridZoomShortcutAction({ ...base, key: '0', shiftKey: true })).toBeNull();
      expect(
        appMod.resolveGridZoomShortcutAction({ ...base, key: '=', editableFocus: true }),
      ).toBeNull();
      expect(appMod.resolveGridZoomShortcutAction({ ...base, key: '=', modalOpen: true })).toBeNull();
      expect(appMod.resolveGridZoomShortcutAction({ ...base, key: '=', altKey: true })).toBeNull();
    });
  });

  describe('toolbar actions and centred modes', () => {
    it('renders Import and Browse in centred <nav aria-label="Modes"> with aria-current="page" and keeps Export in right actions', () => {
      const browseHtml = renderToStaticMarkup(
        React.createElement(topBarMod.TopBar, makeTopBarProps({ stage: 'browse' })),
      );
      expect(browseHtml).toContain('<nav aria-label="Modes"');
      const importTag =
        browseHtml.match(/<button[^>]*data-testid="topbar-mode-ingest"[^>]*>/)?.[0] ?? '';
      const browseTag =
        browseHtml.match(/<button[^>]*data-testid="topbar-mode-browse"[^>]*>/)?.[0] ?? '';
      expect(importTag).toContain('data-stage="ingest"');
      expect(importTag).not.toContain('aria-current="page"');
      expect(browseTag).toContain('data-stage="browse"');
      expect(browseTag).toContain('aria-current="page"');
      expect(browseHtml).toContain('data-testid="topbar-export-btn"');
      expect(browseHtml).not.toContain('data-testid="topbar-import-btn"');

      const ingestHtml = renderToStaticMarkup(
        React.createElement(topBarMod.TopBar, makeTopBarProps({ stage: 'ingest' })),
      );
      const ingestImportTag =
        ingestHtml.match(/<button[^>]*data-testid="topbar-mode-ingest"[^>]*>/)?.[0] ?? '';
      const ingestBrowseTag =
        ingestHtml.match(/<button[^>]*data-testid="topbar-mode-browse"[^>]*>/)?.[0] ?? '';
      expect(ingestImportTag).toContain('aria-current="page"');
      expect(ingestImportTag).toContain('data-stage="ingest"');
      expect(ingestBrowseTag).not.toContain('aria-current="page"');
    });

    it('uses the plain-text mode switcher instead of the legacy stage switcher or Import button', () => {
      const html = renderToStaticMarkup(
        React.createElement(topBarMod.TopBar, makeTopBarProps({ stage: 'browse' })),
      );
      expect(html).not.toContain('data-testid="stage-switcher"');
      expect(html).not.toContain('data-testid="stage-tab-');
      expect(html).not.toContain('data-testid="topbar-import-btn"');
      expect(html).toContain('data-testid="topbar-mode-ingest"');
      expect(html).toContain('data-testid="topbar-mode-browse"');
    });

    it('removes Open Vault from the top bar while the empty state keeps it', () => {
      const topBarHtml = renderToStaticMarkup(
        React.createElement(topBarMod.TopBar, makeTopBarProps({ stage: 'browse' })),
      );
      expect(topBarHtml).not.toContain('Open Vault');

      globalWithWindow.window = { teka: {} };
      try {
        const appHtml = renderToStaticMarkup(
          React.createElement(appMod.App, {
            initialState: {
              summary: null,
              vaultState: makeVaultState(),
              userProfile: makeCompletedIdentity().profile,
              vaultIdentityStatus: makeCompletedIdentity(),
              stage: 'browse',
            },
          }),
        );
        const header = appHtml.match(/<header\b[\s\S]*?<\/header>/i)?.[0] ?? '';
        expect(header).not.toContain('Open Vault');
        expect(appHtml).toContain('>Open Vault<');
      } finally {
        if (hadOwnWindow) globalWithWindow.window = originalWindow;
        else delete globalWithWindow.window;
      }
    });
  });

  describe('Rescan placement', () => {
    it('offers Rescan only in the degraded-watcher banner, not in the ordinary toolbar', () => {
      const healthy = renderToStaticMarkup(
        React.createElement(topBarMod.TopBar, makeTopBarProps({ stage: 'browse' })),
      );
      expect(healthy).not.toContain('data-testid="watch-degraded-notice"');
      expect(healthy).not.toContain('>Rescan<');

      const degraded = renderToStaticMarkup(
        React.createElement(
          topBarMod.TopBar,
          makeTopBarProps({
            stage: 'browse',
            summary: makeSummary({
              watch: { degraded: true, reason: 'too-many-open-files' },
            }),
          }),
        ),
      );
      expect(degraded).toContain('data-testid="watch-degraded-notice"');
      expect(degraded).toContain('May be out of date — read again');
    });

    it('adds Rescan to Settings → Diagnostics', () => {
      globalWithWindow.window = { teka: {} };
      try {
        const html = renderToStaticMarkup(
          React.createElement(settingsMod.SettingsDrawer, {
            onClose: () => {},
            onSettingsSaved: () => {},
            vaultState: makeVaultState(),
            onAddVault: () => {},
            onSwitchVault: () => {},
            onUpdateVault: async () => {},
            onRemoveVault: async () => {},
            initialData: makeSettingsInitialData(),
            onRescan: () => {},
          }),
        );
        expect(html).toContain('data-testid="settings-diagnostics-section"');
        expect(html).toContain('data-testid="settings-rescan-btn"');
      } finally {
        if (hadOwnWindow) globalWithWindow.window = originalWindow;
        else delete globalWithWindow.window;
      }
    });
  });
});
