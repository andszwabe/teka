import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NavigationLocation } from '../../src/shared/history';
import type {
  AppStage,
  ArchiveSummary,
  ArtworkFilter,
  AssetRole,
  EventFilter,
  PersonFilter,
  VenueFilter,
  ViewMode,
} from '../../src/shared/types';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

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
  onOpenArchive: () => void;
  onRescan: () => void;
  onOpenExport?: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  loading: boolean;
  onOpenSettings?: () => void;
  categoryTabs?: React.ReactNode;
  onToggleJointEffort?: () => void;
}

interface TopBarModule {
  TopBar: React.FC<TopBarProps>;
  hasActiveArtworkFilters: (artworkFilter: ArtworkFilter) => boolean;
  buildClearArtworksFilterPatch: () => Partial<ArtworkFilter>;
}

interface AppModule {
  applyArtworkFilterChange: (
    prev: NavigationLocation,
    patch: Partial<ArtworkFilter>,
  ) => NavigationLocation;
}

function makeSummary(): ArchiveSummary {
  return {
    archiveRootNfc: '/vaults/studio',
    archiveHash: 'hash-studio-1',
    totalFiles: 12,
    totalStacks: 6,
    unclassifiedCount: 0,
    cloudOnlyCount: 0,
    missingJpegCount: 0,
    years: ['2024', '2025'],
    mediums: ['oil on canvas'],
    eventKinds: ['gallery'],
    artworkTypes: ['painting'],
    indexedAt: 1_700_000_000_000,
  };
}

function makeNavigationLocation(artworkFilter: ArtworkFilter): NavigationLocation {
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
      search: '',
      year: null,
      assetRole: 'all',
      missingJpegOnly: false,
      cloudOnly: false,
      artwork: artworkFilter,
      event: {},
      venue: {},
      person: {},
    },
  };
}

function makeTopBarProps(
  overrides: Partial<TopBarProps> = {},
): TopBarProps {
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
    onOpenArchive: () => {},
    onRescan: () => {},
    theme: 'light',
    onToggleTheme: () => {},
    loading: false,
    ...overrides,
  };
}

describe('FIX-5: TopBar Clear clears jointEffortOnly artwork filter', () => {
  let server: ViteDevServer;
  let topBarMod: TopBarModule;
  let appMod: AppModule;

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
    appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as AppModule;
  });

  afterAll(async () => {
    await server?.close();
  });

  function renderTopBar(
    artworkFilter: ArtworkFilter,
    viewMode: ViewMode = 'artworks',
  ): string {
    return renderToStaticMarkup(
      React.createElement(
        topBarMod.TopBar,
        makeTopBarProps({ artworkFilter, viewMode }),
      ),
    );
  }

  it('hasActiveArtworkFilters reflects jointEffortOnly and existing top-bar filter fields', () => {
    const { hasActiveArtworkFilters } = topBarMod;

    expect(hasActiveArtworkFilters({})).toBe(false);
    expect(hasActiveArtworkFilters({ jointEffortOnly: false })).toBe(false);
    expect(hasActiveArtworkFilters({ jointEffortOnly: undefined })).toBe(false);
    expect(hasActiveArtworkFilters({ jointEffortOnly: true })).toBe(true);

    expect(hasActiveArtworkFilters({ medium: 'oil on canvas' })).toBe(true);
    expect(hasActiveArtworkFilters({ year: '2025' })).toBe(true);
    expect(hasActiveArtworkFilters({ artworkType: 'painting' })).toBe(true);
    expect(hasActiveArtworkFilters({ minHeightCm: 0 })).toBe(true);
    expect(hasActiveArtworkFilters({ maxHeightCm: 0 })).toBe(true);
    expect(hasActiveArtworkFilters({ minWidthCm: 0 })).toBe(true);
    expect(hasActiveArtworkFilters({ maxWidthCm: 0 })).toBe(true);
  });

  it('renders Clear button in artworks view when jointEffortOnly is active and hides it when inactive or in other views', () => {
    expect(renderTopBar({})).not.toContain('data-testid="clear-artworks-filters"');
    expect(renderTopBar({ jointEffortOnly: false })).not.toContain(
      'data-testid="clear-artworks-filters"',
    );
    expect(renderTopBar({ jointEffortOnly: true })).toContain(
      'data-testid="clear-artworks-filters"',
    );
    expect(
      renderTopBar({ medium: 'oil on canvas', jointEffortOnly: true }),
    ).toContain('data-testid="clear-artworks-filters"');
    expect(renderTopBar({ jointEffortOnly: true }, 'events')).not.toContain(
      'data-testid="clear-artworks-filters"',
    );
  });

  it('buildClearArtworksFilterPatch explicitly sets jointEffortOnly to undefined and clears via applyArtworkFilterChange', () => {
    const { buildClearArtworksFilterPatch, hasActiveArtworkFilters } = topBarMod;
    const { applyArtworkFilterChange } = appMod;

    const patch = buildClearArtworksFilterPatch();
    expect(Object.prototype.hasOwnProperty.call(patch, 'jointEffortOnly')).toBe(true);
    expect(patch.jointEffortOnly).toBeUndefined();
    expect(patch).toEqual({
      medium: null,
      year: null,
      artworkType: null,
      minHeightCm: null,
      maxHeightCm: null,
      minWidthCm: null,
      maxWidthCm: null,
      jointEffortOnly: undefined,
    });

    const onlyJointPrev = makeNavigationLocation({ jointEffortOnly: true });
    const onlyJointNext = applyArtworkFilterChange(onlyJointPrev, patch);
    expect(onlyJointNext.filters.artwork.jointEffortOnly).toBeUndefined();
    expect('jointEffortOnly' in onlyJointNext.filters.artwork).toBe(false);
    expect(hasActiveArtworkFilters(onlyJointNext.filters.artwork)).toBe(false);
    expect(renderTopBar(onlyJointNext.filters.artwork)).not.toContain(
      'data-testid="clear-artworks-filters"',
    );

    const allFiltersPrev = makeNavigationLocation({
      medium: 'oil on canvas',
      year: '2025',
      artworkType: 'painting',
      minHeightCm: 10,
      maxHeightCm: 200,
      minWidthCm: 20,
      maxWidthCm: 300,
      jointEffortOnly: true,
      withoutEventsOnly: true,
    });
    const allFiltersNext = applyArtworkFilterChange(allFiltersPrev, patch);
    expect(allFiltersNext.filters.artwork).toEqual({ withoutEventsOnly: true });
    expect(allFiltersNext.filters.artwork.jointEffortOnly).toBeUndefined();
    expect(hasActiveArtworkFilters(allFiltersNext.filters.artwork)).toBe(false);
    expect(renderTopBar(allFiltersNext.filters.artwork)).not.toContain(
      'data-testid="clear-artworks-filters"',
    );
  });

  it('renders categoryTabs slot, seamless filter bar, and borderless Joint effort toggle in artworks view only', () => {
    const withTabs = renderToStaticMarkup(
      React.createElement(
        topBarMod.TopBar,
        makeTopBarProps({
          categoryTabs: React.createElement(
            'div',
            { 'data-testid': 'test-category-tabs' },
            'Tabs',
          ),
        }),
      ),
    );
    expect(withTabs).toContain('data-testid="test-category-tabs"');
    expect(withTabs.indexOf('data-testid="test-category-tabs"')).toBeLessThan(
      withTabs.indexOf('data-testid="browse-filter-bar"'),
    );

    const filterBarMatch = withTabs.match(/<div[^>]*data-testid="browse-filter-bar"[^>]*>/);
    expect(filterBarMatch).not.toBeNull();
    expect(filterBarMatch![0]).not.toContain('border-t');
    expect(filterBarMatch![0]).toContain('var(--surface-panel)');

    const inactiveJoint = renderTopBar({});
    const inactiveBtn = inactiveJoint.match(
      /<button[^>]*data-testid="filter-joint-effort-btn"[^>]*>/,
    );
    expect(inactiveBtn).not.toBeNull();
    expect(inactiveBtn![0]).toContain('aria-pressed="false"');
    expect(inactiveBtn![0]).toContain('border-0');

    const activeJoint = renderTopBar({ jointEffortOnly: true });
    const activeBtn = activeJoint.match(
      /<button[^>]*data-testid="filter-joint-effort-btn"[^>]*>/,
    );
    expect(activeBtn).not.toBeNull();
    expect(activeBtn![0]).toContain('aria-pressed="true"');

    for (const mode of ['events', 'venues', 'people', 'folders'] as const) {
      expect(renderTopBar({}, mode)).not.toContain('data-testid="filter-joint-effort-btn"');
    }
  });
});
