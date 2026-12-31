import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { NavigationLocation } from '../../src/shared/history';
import { formatAssetRoleLabel } from '../../src/shared/asset-roles';
import type {
  ArchiveSummary,
  ArtworkDetail,
  ArtworkSummary,
  AssetRole,
  EventSummary,
  FileRecord,
  ImageStack as ImageStackModel,
  PersonFilter,
  PersonRole,
  PersonSummary,
  VenueSummary,
} from '../../src/shared/types';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface ArtworksViewModule {
  ArtworksView: React.FC<{
    artworks: ArtworkSummary[];
    detail: ArtworkDetail | null;
    selectedShotKeys: string[];
    onSelectArtwork: (invNo: string | null) => void;
    onOpenEvent: (eventId: string) => void;
    onSelectStack: (shotKey: string, additive: boolean) => void;
    onOpenLoupe: (shotKey: string) => void;
    gridColumns: number;
    onAdjustGridColumns: (delta: number) => void;
    showStackIndicators?: boolean;
    headingTitle: string;
    headingSubtitle: string;
  }>;
}

interface EventsViewModule {
  EventsView: React.FC<{
    events: EventSummary[];
    detail: null;
    selectedShotKeys: string[];
    onSelectEvent: (eventId: string | null) => void;
    onOpenArtwork: (invNo: string) => void;
    onSelectStack: (shotKey: string, additive: boolean) => void;
    onOpenLoupe: (shotKey: string) => void;
    headingTitle: string;
    headingSubtitle: string;
  }>;
}

interface VenuesViewModule {
  VenuesView: React.FC<{
    venues: VenueSummary[];
    selectedVenueKey: string | null;
    onSelectVenue: (venueKey: string | null) => void;
    onOpenEvent: (eventId: string) => void;
    headingTitle: string;
    headingSubtitle: string;
  }>;
}

interface PeopleViewModule {
  PeopleView: React.FC<{
    people: PersonSummary[];
    artworks: ArtworkSummary[];
    events: EventSummary[];
    selectedPersonKey: string | null;
    selectedRole: PersonRole | null;
    onSelectPerson: (personKey: string | null) => void;
    onSelectRole: (role: PersonRole | null) => void;
    onOpenArtwork: (invNo: string) => void;
    onOpenEvent: (eventId: string) => void;
    headingTitle: string;
    headingSubtitle: string;
  }>;
}

interface AppHelpersModule {
  normalizeNavigationLocation: (location: NavigationLocation) => NavigationLocation;
  applyPersonFilterChange: (
    prev: NavigationLocation,
    patch: Partial<PersonFilter>,
  ) => NavigationLocation;
}

interface LeftSidebarModule {
  LeftSidebar: React.FC<{
    summary: ArchiveSummary;
    viewMode: 'people';
    onViewModeChange: (mode: string) => void;
    folderTree: never[];
    selectedFolderNfc: string | null;
    onSelectFolder: (pathNfc: string | null) => void;
    selectedYear: string | null;
    onSelectYear: (year: string | null) => void;
    artworks: ArtworkSummary[];
    selectedArtworkInvNo: string | null;
    onSelectArtwork: (invNo: string | null) => void;
    events: EventSummary[];
    selectedEventId: string | null;
    onSelectEvent: (eventId: string | null) => void;
    venues: never[];
    people: PersonSummary[];
    selectedPersonKey: string | null;
    onSelectPerson: (personKey: string | null) => void;
    vaultState: { vaults: never[]; activeVaultId: null };
    userRole: 'artist';
    onSwitchVault: (vaultId: string) => void;
    onAddVault: () => void;
  }>;
}

interface ImageStackModule {
  ImageStack: React.FC<{
    stack: ImageStackModel;
    selected: boolean;
    compact?: boolean;
    showStackIndicators?: boolean;
    textPreview?: string | null;
    onSelect: (e: React.MouseEvent) => void;
    onToggleSelect?: () => void;
    onOpenLoupe: () => void;
  }>;
  findPreviewableTextFile: (stack: ImageStackModel) => FileRecord | null;
  formatCardTextPreview: (raw: string | null | undefined, maxChars?: number) => string | null;
}

function makeFileRecord(overrides: Partial<FileRecord> = {}): FileRecord {
  const fileNameNfc = overrides.fileNameNfc ?? '2026_study_web.jpg';
  const extension = overrides.extension ?? path.extname(fileNameNfc).toLowerCase();
  const assetRole: AssetRole = overrides.assetRole ?? 'work_stack';
  return {
    fileId: overrides.fileId ?? 'file-1',
    rawFsPath: overrides.rawFsPath ?? `/vault/2026/${fileNameNfc}`,
    canonicalNfcPath: overrides.canonicalNfcPath ?? `/vault/2026/${fileNameNfc}`,
    relativeNfcPath: overrides.relativeNfcPath ?? `2026/${fileNameNfc}`,
    parentDirNfc: overrides.parentDirNfc ?? '/vault/2026',
    logicalParentDirNfc: overrides.logicalParentDirNfc ?? '/vault/2026',
    fileNameNfc,
    extension,
    shotKey: overrides.shotKey ?? 'shot-1',
    assetRole,
    imageRole: overrides.imageRole ?? 'web',
    stDev: 1,
    stIno: 100,
    stSize: 1024,
    stMtimeMs: 1_700_000_000_000,
    isDataless: false,
    imageDataHash: null,
    pdq: null,
    headTailHash: null,
    xmpDocId: null,
    xmpInstanceId: null,
    metadataJson: null,
    indexedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeStack(overrides: Partial<ImageStackModel> = {}): ImageStackModel {
  const defaultFile = makeFileRecord();
  const files = overrides.files ?? [defaultFile];
  return {
    shotKey: overrides.shotKey ?? files[0]?.shotKey ?? 'shot-1',
    baseName: overrides.baseName ?? '2026_study',
    displayTitle: overrides.displayTitle ?? 'Study',
    logicalParentDirNfc: '/vault/2026',
    relativeFolderNfc: '2026',
    year: '2026',
    assetRole: overrides.assetRole ?? 'work_stack',
    files,
    previewFile: overrides.previewFile !== undefined ? overrides.previewFile : files[0] ?? null,
    hasJpeg: true,
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: files.some((f) => f.isDataless),
    totalSizeBytes: files.reduce((acc, f) => acc + f.stSize, 0),
    latestMtimeMs: 1_700_000_000_000,
    parsed: {
      year: '2026',
      title: 'Study',
      dimensionsRaw: null,
      shotVariant: null,
      venue: null,
    },
    metadata: null,
    ...overrides,
  };
}

function makeLocation(overrides: Partial<NavigationLocation> = {}): NavigationLocation {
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
      artwork: {},
      event: {},
      venue: {},
      person: {},
      ...overrides.filters,
    },
  };
}

describe('P6-1 browse clarity UI & core snippet reader', () => {
  let server: ViteDevServer;
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;
  const openedServices: ArchiveService[] = [];

  let artworksViewMod: ArtworksViewModule;
  let eventsViewMod: EventsViewModule;
  let venuesViewMod: VenuesViewModule;
  let peopleViewMod: PeopleViewModule;
  let appHelpersMod: AppHelpersModule;
  let imageStackMod: ImageStackModule;
  let leftSidebarMod: LeftSidebarModule;

  beforeAll(async () => {
    tmpRoot = createTempDir('teka-p6-1-browse-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    artworksViewMod = (await server.ssrLoadModule(
      '/src/renderer/components/ArtworksView.tsx',
    )) as unknown as ArtworksViewModule;
    eventsViewMod = (await server.ssrLoadModule(
      '/src/renderer/components/EventsView.tsx',
    )) as unknown as EventsViewModule;
    venuesViewMod = (await server.ssrLoadModule(
      '/src/renderer/components/VenuesView.tsx',
    )) as unknown as VenuesViewModule;
    peopleViewMod = (await server.ssrLoadModule(
      '/src/renderer/components/PeopleView.tsx',
    )) as unknown as PeopleViewModule;
    appHelpersMod = (await server.ssrLoadModule(
      '/src/renderer/App.tsx',
    )) as unknown as AppHelpersModule;
    imageStackMod = (await server.ssrLoadModule(
      '/src/renderer/components/ImageStack.tsx',
    )) as unknown as ImageStackModule;
    leftSidebarMod = (await server.ssrLoadModule(
      '/src/renderer/components/LeftSidebar.tsx',
    )) as unknown as LeftSidebarModule;
  });

  afterEach(async () => {
    for (const svc of openedServices.splice(0)) {
      await svc.close();
    }
  });

  afterAll(async () => {
    await server?.close();
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('N-14: renders a single unified Images section in ArtworkDetail with no Thumbnail section', () => {
    const { ArtworksView } = artworksViewMod;
    const thumbFile = makeFileRecord({
      fileId: 'file-thumb',
      fileNameNfc: '2026_lake_crop_web.jpg',
      shotKey: 'shot-crop',
    });
    const shot1 = makeStack({
      shotKey: 'shot-crop',
      displayTitle: 'Lake (Crop)',
      files: [thumbFile],
      previewFile: thumbFile,
    });
    const shot2 = makeStack({
      shotKey: 'shot-detail',
      displayTitle: 'Lake (Detail)',
      files: [
        makeFileRecord({
          fileId: 'file-detail',
          fileNameNfc: '2026_lake_detail_web.jpg',
          shotKey: 'shot-detail',
        }),
      ],
    });
    const artwork: ArtworkSummary = {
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
      stackCount: 2,
      folderPathNfc: '/vault/2026/lake',
      thumbnailFile: thumbFile,
      thumbnailVariant: 'crop',
    };
    const detail: ArtworkDetail = {
      artwork,
      shotsByVariant: {
        crop: [shot1],
        wall: [],
        view: [],
        detail: [shot2],
        angle: [],
        verso: [],
        other: [],
      },
      artworkShots: [shot1, shot2],
      eventImages: [],
      events: [],
      hasNoEvents: true,
    };

    const html = renderToStaticMarkup(
      React.createElement(ArtworksView, {
        artworks: [artwork],
        detail,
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

    expect(html).not.toContain('data-testid="artwork-detail-thumbnail"');
    expect(html).not.toContain('>Thumbnail<');
    expect(html).not.toContain('>Artwork shots<');
    expect(html).toContain('data-testid="artwork-detail-shots"');
    expect(html).toContain('>Images<');
    expect(html.match(/data-testid="stack-card"/g)).toHaveLength(2);

    const emptyDetail: ArtworkDetail = {
      ...detail,
      shotsByVariant: {
        crop: [],
        wall: [],
        view: [],
        detail: [],
        angle: [],
        verso: [],
        other: [],
      },
      artworkShots: [],
    };
    const emptyHtml = renderToStaticMarkup(
      React.createElement(ArtworksView, {
        artworks: [artwork],
        detail: emptyDetail,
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

    expect(emptyHtml).not.toContain('data-testid="artwork-detail-thumbnail"');
    expect(emptyHtml).toContain('data-testid="artwork-detail-shots"');
    expect(emptyHtml).toContain('No images for this artwork');
  });

  it('S11a: the artwork grid zoom buttons say zoom and + makes pictures bigger', () => {
    const { ArtworksView } = artworksViewMod;
    const artwork: ArtworkSummary = {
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
    const render = (gridColumns: number) =>
      renderToStaticMarkup(
        React.createElement(ArtworksView, {
          artworks: [artwork],
          detail: null,
          selectedShotKeys: [],
          onSelectArtwork: () => {},
          onOpenEvent: () => {},
          onSelectStack: () => {},
          onOpenLoupe: () => {},
          gridColumns,
          onAdjustGridColumns: () => {},
          headingTitle: 'Artworks',
          headingSubtitle: 'Studio',
        }),
      );

    const html = render(4);
    const plusMatch = html.match(
      /<button[^>]*data-testid="grid-density-increase"[^>]*>([\s\S]*?)<\/button>/,
    );
    expect(plusMatch).not.toBeNull();
    const plusTag = plusMatch?.[0] ?? '';
    expect(plusTag).toContain('aria-label="Zoom in"');
    expect(plusTag).toContain('data-zoom-direction="in"');
    expect(plusTag).toContain('Zoom in');
    expect(plusMatch?.[1]).toContain('+');

    const minusMatch = html.match(
      /<button[^>]*data-testid="grid-density-decrease"[^>]*>([\s\S]*?)<\/button>/,
    );
    expect(minusMatch).not.toBeNull();
    const minusTag = minusMatch?.[0] ?? '';
    expect(minusTag).toContain('aria-label="Zoom out"');
    expect(minusTag).toContain('data-zoom-direction="out"');
    expect(minusTag).toContain('Zoom out');
    expect(minusMatch?.[1]).toContain('−');

    expect(html).toContain('grid-template-columns:repeat(4, minmax(0, 1fr))');
    const atMin = render(2);
    expect(
      atMin.match(/<button[^>]*data-testid="grid-density-increase"[^>]*>/)?.[0] ?? '',
    ).toContain('disabled');
    const atMax = render(8);
    expect(
      atMax.match(/<button[^>]*data-testid="grid-density-decrease"[^>]*>/)?.[0] ?? '',
    ).toContain('disabled');
  });

  it('N-17: renders plain passive ROLES labels without button/border/uppercase styling', () => {
    const { PeopleView } = peopleViewMod;
    const person: PersonSummary = {
      personKey: 'p:katarzyna',
      name: 'Katarzyna Kobro',
      roles: ['artist', 'curator', 'text_author'],
      isSelf: true,
      artworkCount: 4,
      eventCount: 2,
      artworkInvNos: [],
      eventIds: [],
    };

    const html = renderToStaticMarkup(
      React.createElement(PeopleView, {
        people: [person],
        artworks: [],
        events: [],
        selectedPersonKey: null,
        selectedRole: null,
        onSelectPerson: () => {},
        onSelectRole: () => {},
        onOpenArtwork: () => {},
        onOpenEvent: () => {},
        headingTitle: 'People',
        headingSubtitle: 'Artists, curators, and authors',
      }),
    );

    for (const testId of [
      'people-role-all',
      'people-role-artist',
      'people-role-curator',
      'people-role-text_author',
    ]) {
      const btnMatch = html.match(new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`));
      expect(btnMatch, `Expected filter button ${testId}`).not.toBeNull();
      expect(btnMatch?.[0]).toContain('aria-pressed=');
    }

    const rolesMatch = html.match(/<div data-testid="person-roles"[^>]*>([\s\S]*?)<\/div>/);
    expect(rolesMatch).not.toBeNull();
    const rolesInner = rolesMatch?.[1] ?? '';
    expect(rolesInner).toContain('Artist');
    expect(rolesInner).toContain('Curator');
    expect(rolesInner).toContain('Text author');
    expect(rolesInner).not.toContain('<button');

    const roleLabelMatches = [
      ...html.matchAll(/<span[^>]*data-testid="person-role-label"[^>]*>/g),
    ];
    expect(roleLabelMatches).toHaveLength(3);
    for (const match of roleLabelMatches) {
      const classMatch = match[0].match(/class="([^"]*)"/);
      const cls = classMatch?.[1] ?? '';
      expect(cls).not.toContain('border');
      expect(cls).not.toContain('uppercase');
    }

    const selfLabelMatch = html.match(
      /<span[^>]*data-testid="person-self-label"[^>]*>([\s\S]*?)<\/span>/,
    );
    expect(selfLabelMatch).not.toBeNull();
    expect(selfLabelMatch?.[1]).toContain('Me');
    const selfClass = selfLabelMatch?.[0].match(/class="([^"]*)"/)?.[1] ?? '';
    expect(selfClass).not.toContain('border');
    expect(selfClass).not.toContain('uppercase');
  });

  it('D-142: shows the Me badge on the vault artist row in the sidebar', () => {
    const { LeftSidebar } = leftSidebarMod;
    const person: PersonSummary = {
      personKey: 'p:katarzyna',
      name: 'Katarzyna Kobro',
      roles: ['artist'],
      isSelf: true,
      artworkCount: 0,
      eventCount: 0,
      artworkInvNos: [],
      eventIds: [],
    };

    const html = renderToStaticMarkup(
      React.createElement(LeftSidebar, {
        summary: {
          archiveRootNfc: '/vault',
          archiveHash: 'hash',
          totalFiles: 0,
          totalStacks: 0,
          unclassifiedCount: 0,
          cloudOnlyCount: 0,
          missingJpegCount: 0,
          years: [],
          mediums: [],
          eventKinds: [],
          indexedAt: 0,
        },
        viewMode: 'people',
        onViewModeChange: () => {},
        folderTree: [],
        selectedFolderNfc: null,
        onSelectFolder: () => {},
        selectedYear: null,
        onSelectYear: () => {},
        artworks: [],
        selectedArtworkInvNo: null,
        onSelectArtwork: () => {},
        events: [],
        selectedEventId: null,
        onSelectEvent: () => {},
        venues: [],
        people: [person],
        selectedPersonKey: null,
        onSelectPerson: () => {},
        vaultState: { vaults: [], activeVaultId: null },
        userRole: 'artist',
        onSwitchVault: () => {},
        onAddVault: () => {},
      }),
    );

    const selfLabelMatch = html.match(
      /<span[^>]*data-testid="sidebar-person-self-label"[^>]*>([\s\S]*?)<\/span>/,
    );
    expect(selfLabelMatch).not.toBeNull();
    expect(selfLabelMatch?.[1]).toContain('Me');
  });

  it('R5: formats sidebar person role labels consistently with PeopleView', () => {
    const { LeftSidebar } = leftSidebarMod;
    const person: PersonSummary = {
      personKey: 'p:marcel',
      name: 'Marcel Broodthaers',
      roles: ['artist', 'curator', 'text_author'],
      isSelf: false,
      artworkCount: 2,
      eventCount: 1,
      artworkInvNos: [],
      eventIds: [],
    };

    const html = renderToStaticMarkup(
      React.createElement(LeftSidebar, {
        summary: {
          archiveRootNfc: '/vault',
          archiveHash: 'hash',
          totalFiles: 0,
          totalStacks: 0,
          unclassifiedCount: 0,
          cloudOnlyCount: 0,
          missingJpegCount: 0,
          years: [],
          mediums: [],
          eventKinds: [],
          indexedAt: 0,
        },
        viewMode: 'people',
        onViewModeChange: () => {},
        folderTree: [],
        selectedFolderNfc: null,
        onSelectFolder: () => {},
        selectedYear: null,
        onSelectYear: () => {},
        artworks: [],
        selectedArtworkInvNo: null,
        onSelectArtwork: () => {},
        events: [],
        selectedEventId: null,
        onSelectEvent: () => {},
        venues: [],
        people: [person],
        selectedPersonKey: null,
        onSelectPerson: () => {},
        vaultState: { vaults: [], activeVaultId: null },
        userRole: 'artist',
        onSwitchVault: () => {},
        onAddVault: () => {},
      }),
    );

    const rolesMatch = html.match(
      /<div[^>]*data-testid="sidebar-person-roles"[^>]*>([\s\S]*?)<\/div>/,
    );
    expect(rolesMatch).not.toBeNull();
    expect(rolesMatch?.[1]).toBe('Artist · Curator · Text author');
  });

  it('N-16: clears person filter and selection outside People browse view and syncs role selection', () => {
    const { normalizeNavigationLocation, applyPersonFilterChange } = appHelpersMod;
    const { PeopleView } = peopleViewMod;

    const inPeople = makeLocation({
      stage: 'browse',
      viewMode: 'people',
      selection: {
        folderPathNfc: null,
        artworkInvNo: null,
        eventId: null,
        venueKey: null,
        personKey: 'p:katarzyna',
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
        person: { role: 'curator' },
      },
    });

    const stayedInPeople = normalizeNavigationLocation(inPeople);
    expect(stayedInPeople.selection.personKey).toBe('p:katarzyna');
    expect(stayedInPeople.filters.person).toEqual({ role: 'curator' });

    for (const viewMode of ['artworks', 'events', 'venues', 'folders'] as const) {
      const switched = normalizeNavigationLocation({ ...inPeople, viewMode });
      expect(switched.filters.person).toEqual({});
      expect(switched.selection.personKey).toBeNull();
    }

    for (const stage of ['ingest'] as const) {
      const switched = normalizeNavigationLocation({ ...inPeople, stage });
      expect(switched.filters.person).toEqual({});
      expect(switched.selection.personKey).toBeNull();
    }

    const locCurator = applyPersonFilterChange(inPeople, { role: 'curator' });
    expect(locCurator.stage).toBe('browse');
    expect(locCurator.viewMode).toBe('people');
    expect(locCurator.filters.person).toEqual({ role: 'curator' });
    expect(locCurator.selection.personKey).toBeNull();

    const locAll = applyPersonFilterChange(locCurator, { role: null });
    expect(locAll.filters.person).toEqual({});
    expect(locAll.selection.personKey).toBeNull();

    const html = renderToStaticMarkup(
      React.createElement(PeopleView, {
        people: [],
        artworks: [],
        events: [],
        selectedPersonKey: null,
        selectedRole: 'curator',
        onSelectPerson: () => {},
        onSelectRole: () => {},
        onOpenArtwork: () => {},
        onOpenEvent: () => {},
        headingTitle: 'People',
        headingSubtitle: 'Curators',
      }),
    );

    const curatorBtn = html.match(/<button[^>]*data-testid="people-role-curator"[^>]*>/);
    expect(curatorBtn).not.toBeNull();
    expect(curatorBtn?.[0]).toContain('aria-pressed="true"');
  });

  describe('N-19: .txt/.md preview in cards and ArchiveService.readTextSnippet', () => {
    it('findPreviewableTextFile and formatCardTextPreview handle text, markdown, pdf, raster, and normalization', () => {
      const { findPreviewableTextFile, formatCardTextPreview } = imageStackMod;

      const txtFile = makeFileRecord({
        fileId: 'f-txt',
        fileNameNfc: 'note.txt',
        extension: '.txt',
        assetRole: 'accompanying_text',
        imageRole: 'other',
      });
      const mdFile = makeFileRecord({
        fileId: 'f-md',
        fileNameNfc: 'statement.md',
        extension: '.md',
        assetRole: 'accompanying_text',
        imageRole: 'other',
      });
      const pdfFile = makeFileRecord({
        fileId: 'f-pdf',
        fileNameNfc: 'catalogue.pdf',
        extension: '.pdf',
        assetRole: 'accompanying_text',
        imageRole: 'other',
      });
      const rasterFile = makeFileRecord({
        fileId: 'f-jpg',
        fileNameNfc: 'painting.jpg',
        extension: '.jpg',
      });

      expect(
        findPreviewableTextFile(
          makeStack({ files: [txtFile], previewFile: null, assetRole: 'accompanying_text' }),
        ),
      ).toEqual(txtFile);
      expect(
        findPreviewableTextFile(
          makeStack({ files: [mdFile], previewFile: null, assetRole: 'accompanying_text' }),
        ),
      ).toEqual(mdFile);
      expect(
        findPreviewableTextFile(
          makeStack({ files: [pdfFile], previewFile: null, assetRole: 'accompanying_text' }),
        ),
      ).toBeNull();
      expect(
        findPreviewableTextFile(makeStack({ files: [rasterFile], previewFile: rasterFile })),
      ).toBeNull();

      expect(formatCardTextPreview('First line   \r\nSecond line\t \r\n')).toBe(
        'First line\nSecond line',
      );
      expect(formatCardTextPreview('   \r\n \t  ')).toBeNull();
      expect(formatCardTextPreview('abcdefghij', 5)).toBe('abcde…');
    });

    it('renders ImageStack text previews, PDF Accompanying Text fallback, and Only in Google Drive placeholders', () => {
      const { ImageStack } = imageStackMod;

      const txtFile = makeFileRecord({
        fileId: 'f-txt',
        fileNameNfc: 'press-note.txt',
        extension: '.txt',
        assetRole: 'accompanying_text',
        imageRole: 'other',
      });
      const txtHtml = renderToStaticMarkup(
        React.createElement(ImageStack, {
          stack: makeStack({
            shotKey: 'shot-txt',
            displayTitle: 'Press Note',
            assetRole: 'accompanying_text',
            files: [txtFile],
            previewFile: null,
          }),
          selected: false,
          textPreview: 'First line\nSecond line',
          onSelect: () => {},
          onOpenLoupe: () => {},
        }),
      );
      expect(txtHtml).toContain('data-testid="stack-text-preview"');
      expect(txtHtml).toContain('First line');
      expect(txtHtml).toContain('TXT');

      const mdFile = makeFileRecord({
        fileId: 'f-md',
        fileNameNfc: 'statement.md',
        extension: '.md',
        assetRole: 'accompanying_text',
        imageRole: 'other',
      });
      const mdHtml = renderToStaticMarkup(
        React.createElement(ImageStack, {
          stack: makeStack({
            shotKey: 'shot-md',
            displayTitle: 'Statement',
            assetRole: 'accompanying_text',
            files: [mdFile],
            previewFile: null,
          }),
          selected: false,
          textPreview: '# Heading\nBody',
          onSelect: () => {},
          onOpenLoupe: () => {},
        }),
      );
      expect(mdHtml).toContain('data-testid="stack-text-preview"');
      expect(mdHtml).toContain('# Heading');
      expect(mdHtml).toContain('MD');

      const pdfFile = makeFileRecord({
        fileId: 'f-pdf',
        fileNameNfc: 'catalogue.pdf',
        extension: '.pdf',
        assetRole: 'accompanying_text',
        imageRole: 'other',
      });
      const pdfHtml = renderToStaticMarkup(
        React.createElement(ImageStack, {
          stack: makeStack({
            shotKey: 'shot-pdf',
            displayTitle: 'Catalogue',
            assetRole: 'accompanying_text',
            files: [pdfFile],
            previewFile: null,
          }),
          selected: false,
          onSelect: () => {},
          onOpenLoupe: () => {},
        }),
      );
      expect(pdfHtml).toContain('PDF');
      expect(pdfHtml).toContain(formatAssetRoleLabel('accompanying_text', 'long'));
      expect(pdfHtml).not.toContain('data-testid="stack-text-preview"');

      const cloudTxtFile = makeFileRecord({
        fileId: 'f-cloud-txt',
        fileNameNfc: 'cloud-note.txt',
        extension: '.txt',
        assetRole: 'accompanying_text',
        imageRole: 'other',
        isDataless: true,
      });
      const cloudHtml = renderToStaticMarkup(
        React.createElement(ImageStack, {
          stack: makeStack({
            shotKey: 'shot-cloud-txt',
            displayTitle: 'Cloud Note',
            assetRole: 'accompanying_text',
            files: [cloudTxtFile],
            previewFile: null,
          }),
          selected: false,
          textPreview: 'Should not show',
          onSelect: () => {},
          onOpenLoupe: () => {},
        }),
      );
      expect(cloudHtml).toContain('Only in Google Drive');
      // The tooltip says what to do about it.
      expect(cloudHtml).toContain('make it available offline in Google Drive');
      expect(cloudHtml).not.toContain('data-testid="stack-text-preview"');
    });

    it('ArchiveService.readTextSnippet reads UTF-8/BOM .txt and .md, truncates long files, flags binary documents, and respects is_dataless', async () => {
      const caseRoot = path.join(tmpRoot, 'snippet-vault');
      const vaultDir = path.join(caseRoot, 'vault');
      const cacheDir = path.join(caseRoot, 'cache');
      const configDir = path.join(caseRoot, 'config');
      fs.mkdirSync(vaultDir, { recursive: true });

      const longBody = 'a'.repeat(5_200);
      fs.writeFileSync(
        path.join(vaultDir, 'press-note.txt'),
        Buffer.from('\uFEFFŚwiatło nad wodą', 'utf8'),
      );
      fs.writeFileSync(
        path.join(vaultDir, 'statement.md'),
        '# Statement\nOil on linen.',
        'utf8',
      );
      fs.writeFileSync(path.join(vaultDir, 'long.txt'), longBody, 'utf8');
      fs.writeFileSync(
        path.join(vaultDir, 'catalogue.pdf'),
        Buffer.from('%PDF-1.4\n%dummy\n', 'utf8'),
      );
      fs.writeFileSync(
        path.join(vaultDir, 'cloud-note.txt'),
        'Should not be read',
        'utf8',
      );

      const platform = createDefaultPlatformAdapter({
        cacheBaseDirOverride: cacheDir,
        configBaseDirOverride: configDir,
      });
      const svc = new ArchiveService(platform, engine);
      openedServices.push(svc);

      await svc.openArchive(vaultDir);

      const stacks = svc.listStacks({
        viewMode: 'folders',
        folderPathNfc: null,
        artworkInvNo: null,
        eventId: null,
        search: '',
        year: null,
        assetRole: 'all',
        missingJpegOnly: false,
        cloudOnly: false,
      });
      const fileByName = new Map<string, FileRecord>();
      for (const stack of stacks) {
        for (const f of stack.files) {
          fileByName.set(f.fileNameNfc, f);
        }
      }

      const pressNote = fileByName.get('press-note.txt');
      const statement = fileByName.get('statement.md');
      const longFile = fileByName.get('long.txt');
      const cataloguePdf = fileByName.get('catalogue.pdf');
      const cloudNote = fileByName.get('cloud-note.txt');

      expect(pressNote).toBeDefined();
      expect(statement).toBeDefined();
      expect(longFile).toBeDefined();
      expect(cataloguePdf).toBeDefined();
      expect(cloudNote).toBeDefined();

      const txtSnippet = await svc.readTextSnippet(pressNote!.fileId);
      expect(txtSnippet).toEqual({
        fileId: pressNote!.fileId,
        fileName: 'press-note.txt',
        content: 'Światło nad wodą',
        truncated: false,
        isBinaryDocument: false,
      });

      const mdSnippet = await svc.readTextSnippet(statement!.fileId);
      expect(mdSnippet).toEqual({
        fileId: statement!.fileId,
        fileName: 'statement.md',
        content: '# Statement\nOil on linen.',
        truncated: false,
        isBinaryDocument: false,
      });

      const longDefault = await svc.readTextSnippet(longFile!.fileId);
      expect(longDefault).not.toBeNull();
      expect(longDefault?.truncated).toBe(true);
      expect(longDefault?.content?.length).toBe(4000);
      expect(longDefault?.isBinaryDocument).toBe(false);

      const longCustom = await svc.readTextSnippet(longFile!.fileId, 120);
      expect(longCustom).not.toBeNull();
      expect(longCustom?.truncated).toBe(true);
      expect(longCustom?.content?.length).toBe(120);
      expect(longCustom?.isBinaryDocument).toBe(false);

      const pdfSnippet = await svc.readTextSnippet(cataloguePdf!.fileId);
      expect(pdfSnippet).toEqual({
        fileId: cataloguePdf!.fileId,
        fileName: 'catalogue.pdf',
        content: null,
        truncated: false,
        isBinaryDocument: true,
      });

      const { dbPath } = svc.getDatabaseDiagnostics();
      const rawDb = new Database(dbPath);
      try {
        rawDb
          .prepare('UPDATE files SET is_dataless = 1 WHERE file_id = ?')
          .run(cloudNote!.fileId);
      } finally {
        rawDb.close();
      }

      const cloudSnippet = await svc.readTextSnippet(cloudNote!.fileId);
      expect(cloudSnippet).toBeNull();
    });
  });

  it('plan 93: hides category headings as sr-only, drops vault subtitle, and removes sidebar Browse modes and Artworks (N)', () => {
    const artworksHtml = renderToStaticMarkup(
      React.createElement(artworksViewMod.ArtworksView, {
        artworks: [],
        detail: null,
        selectedShotKeys: [],
        onSelectArtwork: () => {},
        onOpenEvent: () => {},
        onSelectStack: () => {},
        onOpenLoupe: () => {},
        gridColumns: 4,
        onAdjustGridColumns: () => {},
        headingTitle: 'Artworks',
        headingSubtitle: 'Studio Vault Subtitle',
      }),
    );
    expect(artworksHtml).toContain('<h1 class="sr-only">Artworks</h1>');
    expect(artworksHtml).not.toContain('Studio Vault Subtitle');

    const eventsHtml = renderToStaticMarkup(
      React.createElement(eventsViewMod.EventsView, {
        events: [],
        detail: null,
        selectedShotKeys: [],
        onSelectEvent: () => {},
        onOpenArtwork: () => {},
        onSelectStack: () => {},
        onOpenLoupe: () => {},
        headingTitle: 'Events',
        headingSubtitle: 'Exhibitions Subtitle',
      }),
    );
    expect(eventsHtml).toContain('<h1 class="sr-only">Events</h1>');
    expect(eventsHtml).not.toContain('Exhibitions Subtitle');

    const sidebarHtml = renderToStaticMarkup(
      React.createElement(leftSidebarMod.LeftSidebar, {
        summary: {
          archiveRootNfc: '/vault',
          archiveHash: 'hash',
          totalFiles: 0,
          totalStacks: 0,
          unclassifiedCount: 0,
          cloudOnlyCount: 0,
          missingJpegCount: 0,
          years: [],
          mediums: [],
          eventKinds: [],
          indexedAt: 0,
        },
        viewMode: 'artworks' as unknown as 'people',
        onViewModeChange: () => {},
        folderTree: [],
        selectedFolderNfc: null,
        onSelectFolder: () => {},
        selectedYear: null,
        onSelectYear: () => {},
        artworks: [],
        selectedArtworkInvNo: null,
        onSelectArtwork: () => {},
        events: [],
        selectedEventId: null,
        onSelectEvent: () => {},
        venues: [],
        people: [],
        selectedPersonKey: null,
        onSelectPerson: () => {},
        vaultState: { vaults: [], activeVaultId: null },
        userRole: 'artist',
        onSwitchVault: () => {},
        onAddVault: () => {},
      }),
    );
    expect(sidebarHtml).not.toContain('aria-label="Browse modes"');
    expect(sidebarHtml).not.toContain('data-testid="view-tab-artworks"');
    expect(sidebarHtml).not.toContain('Artworks (0)');
    expect(sidebarHtml).toContain('data-testid="view-tab-folders"');
    expect(sidebarHtml).toContain('All Artworks');
  });

  it('plan 93 s3: hides Venues and People headings as sr-only, drops vault subtitle, and keeps selected names visible', () => {
    const venueWithLocation: VenueSummary = {
      venueKey: 'v:example-gallery',
      name: 'Example Gallery',
      city: 'Warsaw',
      country: 'Poland',
      eventCount: 1,
      artworkCount: 2,
      years: ['2026'],
      events: [],
    };
    const venueWithoutLocation: VenueSummary = {
      venueKey: 'v:untitled-space',
      name: 'Untitled Space',
      city: null,
      country: null,
      eventCount: 0,
      artworkCount: 0,
      years: [],
      events: [],
    };
    const person: PersonSummary = {
      personKey: 'p:marcel-broodthaers',
      name: 'Marcel Broodthaers',
      roles: ['artist', 'curator'],
      isSelf: false,
      artworkCount: 2,
      eventCount: 1,
      artworkInvNos: [],
      eventIds: [],
    };

    const venuesListHtml = renderToStaticMarkup(
      React.createElement(venuesViewMod.VenuesView, {
        venues: [venueWithLocation, venueWithoutLocation],
        selectedVenueKey: null,
        onSelectVenue: () => {},
        onOpenEvent: () => {},
        headingTitle: 'Venues',
        headingSubtitle: 'Vault Subtitle',
      }),
    );
    expect(venuesListHtml).toContain('<h1 class="sr-only">Venues</h1>');
    expect(venuesListHtml).not.toContain('Vault Subtitle');
    expect(venuesListHtml).not.toContain('data-testid="venue-detail-back"');

    const venueDetailHtml = renderToStaticMarkup(
      React.createElement(venuesViewMod.VenuesView, {
        venues: [venueWithLocation, venueWithoutLocation],
        selectedVenueKey: venueWithLocation.venueKey,
        onSelectVenue: () => {},
        onOpenEvent: () => {},
        headingTitle: 'Venues',
        headingSubtitle: 'Vault Subtitle',
      }),
    );
    const venueHeading = venueDetailHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
    expect(venueHeading?.[0]).not.toContain('sr-only');
    expect(venueHeading?.[1]).toContain('Example Gallery');
    expect(venueDetailHtml).toContain('data-testid="venue-detail-back"');
    expect(venueDetailHtml).toContain('Warsaw, Poland');
    expect(venueDetailHtml).not.toContain('Vault Subtitle');

    const venueNoLocationHtml = renderToStaticMarkup(
      React.createElement(venuesViewMod.VenuesView, {
        venues: [venueWithLocation, venueWithoutLocation],
        selectedVenueKey: venueWithoutLocation.venueKey,
        onSelectVenue: () => {},
        onOpenEvent: () => {},
        headingTitle: 'Venues',
        headingSubtitle: 'Vault Subtitle',
      }),
    );
    const noLocHeading = venueNoLocationHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
    expect(noLocHeading?.[0]).not.toContain('sr-only');
    expect(noLocHeading?.[1]).toContain('Untitled Space');
    expect(venueNoLocationHtml).not.toContain('Vault Subtitle');

    const peopleListHtml = renderToStaticMarkup(
      React.createElement(peopleViewMod.PeopleView, {
        people: [person],
        artworks: [],
        events: [],
        selectedPersonKey: null,
        selectedRole: null,
        onSelectPerson: () => {},
        onSelectRole: () => {},
        onOpenArtwork: () => {},
        onOpenEvent: () => {},
        headingTitle: 'People',
        headingSubtitle: 'Vault Subtitle',
      }),
    );
    expect(peopleListHtml).toContain('<h1 class="sr-only">People</h1>');
    expect(peopleListHtml).not.toContain('Vault Subtitle');
    expect(peopleListHtml).toContain('data-testid="people-role-all"');
    expect(peopleListHtml).not.toContain('data-testid="person-detail-back"');

    const personDetailHtml = renderToStaticMarkup(
      React.createElement(peopleViewMod.PeopleView, {
        people: [person],
        artworks: [],
        events: [],
        selectedPersonKey: person.personKey,
        selectedRole: null,
        onSelectPerson: () => {},
        onSelectRole: () => {},
        onOpenArtwork: () => {},
        onOpenEvent: () => {},
        headingTitle: 'People',
        headingSubtitle: 'Vault Subtitle',
      }),
    );
    const personHeading = personDetailHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
    expect(personHeading?.[0]).not.toContain('sr-only');
    expect(personHeading?.[1]).toContain('Marcel Broodthaers');
    expect(personDetailHtml).toContain('data-testid="person-detail-back"');
    expect(personDetailHtml).toContain('Artist · Curator');
    expect(personDetailHtml).not.toContain('Vault Subtitle');
  });

  it('plan 94 s3: strips LeftSidebar row borders/left bars and flattens GridDensityControls', () => {
    const artwork: ArtworkSummary = {
      artworkInvNo: 'TK-26-A001',
      title: 'Composition',
      creator: 'Katarzyna Kobro',
      year: '2026',
      dimensionsRaw: '50 × 60 cm',
      heightCm: 50,
      widthCm: 60,
      depthCm: null,
      medium: 'oil on canvas',
      copyright: '© Katarzyna Kobro',
      stackCount: 2,
      folderPathNfc: '/vault/2026/composition',
      thumbnailFile: null,
      thumbnailVariant: null,
    };
    const summary: ArchiveSummary = {
      archiveRootNfc: '/vault',
      archiveHash: 'hash',
      totalFiles: 2,
      totalStacks: 2,
      unclassifiedCount: 0,
      cloudOnlyCount: 0,
      missingJpegCount: 0,
      years: ['2026'],
      mediums: ['oil on canvas'],
      eventKinds: [],
      indexedAt: 0,
    };

    const artworksSidebarHtml = renderToStaticMarkup(
      React.createElement(leftSidebarMod.LeftSidebar, {
        summary,
        viewMode: 'artworks' as unknown as 'people',
        onViewModeChange: () => {},
        folderTree: [],
        selectedFolderNfc: null,
        onSelectFolder: () => {},
        selectedYear: null,
        onSelectYear: () => {},
        artworks: [artwork],
        selectedArtworkInvNo: artwork.artworkInvNo,
        onSelectArtwork: () => {},
        events: [],
        selectedEventId: null,
        onSelectEvent: () => {},
        venues: [],
        people: [],
        selectedPersonKey: null,
        onSelectPerson: () => {},
        vaultState: { vaults: [], activeVaultId: null },
        userRole: 'artist',
        onSwitchVault: () => {},
        onAddVault: () => {},
      }),
    );

    expect(artworksSidebarHtml).toMatch(/<aside[^>]*class="[^"]*\bborder-r\b[^"]*"/);
    expect(artworksSidebarHtml).toMatch(/<div[^>]*class="[^"]*\bborder-t\b[^"]*shrink-0"/);
    expect(artworksSidebarHtml).not.toContain('border-l-2');

    const foldersBtnRest =
      artworksSidebarHtml.match(/<button[^>]*data-testid="view-tab-folders"[^>]*>/)?.[0] ?? '';
    expect(foldersBtnRest).toContain('border-0');
    expect(foldersBtnRest).not.toContain('background-color:transparent');

    const allArtworksBtn =
      artworksSidebarHtml.match(/<button[^>]*>[\s\S]*?All Artworks[\s\S]*?<\/button>/)?.[0] ?? '';
    expect(allArtworksBtn).not.toContain('border-l-2');
    expect(allArtworksBtn).not.toContain('background-color:transparent');

    const selectedArtworkBtn =
      artworksSidebarHtml.match(/<button[^>]*>[\s\S]*?Composition[\s\S]*?<\/button>/)?.[0] ?? '';
    expect(selectedArtworkBtn).toContain('border-0');
    expect(selectedArtworkBtn).not.toContain('border-b');
    expect(selectedArtworkBtn).toContain('var(--state-selected)');

    const foldersSidebarHtml = renderToStaticMarkup(
      React.createElement(leftSidebarMod.LeftSidebar, {
        summary,
        viewMode: 'folders' as unknown as 'people',
        onViewModeChange: () => {},
        folderTree: [],
        selectedFolderNfc: null,
        onSelectFolder: () => {},
        selectedYear: null,
        onSelectYear: () => {},
        artworks: [],
        selectedArtworkInvNo: null,
        onSelectArtwork: () => {},
        events: [],
        selectedEventId: null,
        onSelectEvent: () => {},
        venues: [],
        people: [],
        selectedPersonKey: null,
        onSelectPerson: () => {},
        vaultState: { vaults: [], activeVaultId: null },
        userRole: 'artist',
        onSwitchVault: () => {},
        onAddVault: () => {},
      }),
    );
    const foldersBtnActive =
      foldersSidebarHtml.match(/<button[^>]*data-testid="view-tab-folders"[^>]*>/)?.[0] ?? '';
    expect(foldersBtnActive).toContain('border-0');
    expect(foldersBtnActive).toContain('var(--state-selected)');

    const gridHtml = renderToStaticMarkup(
      React.createElement(artworksViewMod.ArtworksView, {
        artworks: [artwork],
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
    for (const testId of ['grid-density-increase', 'grid-density-decrease']) {
      const btnTag =
        gridHtml.match(new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`))?.[0] ?? '';
      expect(btnTag).toContain('border-0');
      expect(btnTag).toContain('hover:bg-[var(--state-hover)]');
      expect(btnTag).toContain('active:bg-[var(--state-selected)]');
      expect(btnTag).not.toContain('border-[var(--border-hairline)]');
    }
  });

  it('plan 94 s4: renders Venues and People lists with one header line, flat rows, borderless filters/links, and wrapping long names', () => {
    const longVenueName = 'Contemporary Art Center for Experimental Printmaking and Sculpture';
    const longPersonName = 'Aleksandra Konstancja Maria-Magdalena Kowalska-Zielińska';
    const linkedEvent: EventSummary = {
      eventId: 'ev-1',
      title: 'Autumn Print Survey',
      kind: 'gallery',
      composition: 'group',
      year: '2026',
      openingDate: null,
      closingDate: null,
      venue: longVenueName,
      city: 'Warsaw',
      country: 'Poland',
      curators: [longPersonName],
      defaultFolderPath: '/vault/2026/ev-1',
      artworkCount: 1,
      viewCount: 1,
      fileCount: 1,
      stackCount: 1,
      previewFile: null,
    };
    const linkedArtwork: ArtworkSummary = {
      artworkInvNo: 'TK-26-A001',
      title: 'Spatial Composition',
      creator: longPersonName,
      year: '2026',
      dimensionsRaw: '50 × 60 cm',
      heightCm: 50,
      widthCm: 60,
      depthCm: null,
      medium: 'oil on canvas',
      copyright: null,
      stackCount: 1,
      folderPathNfc: '/vault/2026/work',
      thumbnailFile: null,
      thumbnailVariant: null,
    };
    const venue: VenueSummary = {
      venueKey: 'v:long',
      name: longVenueName,
      city: 'Warsaw',
      country: 'Poland',
      years: ['2026'],
      eventCount: 1,
      artworkCount: 1,
      events: [linkedEvent],
    };
    const person: PersonSummary = {
      personKey: 'p:long',
      name: longPersonName,
      roles: ['artist', 'curator'],
      isSelf: false,
      artworkCount: 1,
      eventCount: 1,
      artworkInvNos: [linkedArtwork.artworkInvNo],
      eventIds: [linkedEvent.eventId],
    };

    const venuesListHtml = renderToStaticMarkup(
      React.createElement(venuesViewMod.VenuesView, {
        venues: [venue],
        selectedVenueKey: null,
        onSelectVenue: () => {},
        onOpenEvent: () => {},
        headingTitle: 'Venues',
        headingSubtitle: 'Spaces',
      }),
    );
    const venuesListOpen = venuesListHtml.match(/<div[^>]*data-testid="venues-list"[^>]*>/)?.[0] ?? '';
    expect(venuesListOpen).not.toMatch(/\bborder(?:-[trblxy])?\b/);
    expect(venuesListOpen).not.toContain('surface-panel');
    const venuesHeader =
      venuesListHtml.match(/<div[^>]*data-testid="venues-list-header"[^>]*>[\s\S]*?<\/div>/)?.[0] ??
      '';
    expect(venuesHeader).toContain('border-b');
    expect(venuesHeader).not.toContain('background-color:');
    for (const col of ['Venue', 'Location', 'Years', 'Counts']) {
      expect(venuesHeader).toContain(col);
    }
    const venueRow =
      venuesListHtml.match(/<button[^>]*data-testid="venue-row"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '';
    const venueRowOpen = venueRow.slice(0, venueRow.indexOf('>') + 1);
    expect(venueRowOpen).toContain('border-0');
    expect(venueRowOpen).toContain('hover:bg-[var(--state-hover)]');
    const venueNameEl =
      venueRow.match(new RegExp(`<div[^>]*>${longVenueName}</div>`))?.[0] ?? '';
    expect(venueNameEl).toContain('break-words');
    expect(venueNameEl).not.toContain('truncate');

    const venueSelectedHtml = renderToStaticMarkup(
      React.createElement(venuesViewMod.VenuesView, {
        venues: [venue],
        selectedVenueKey: venue.venueKey,
        onSelectVenue: () => {},
        onOpenEvent: () => {},
        headingTitle: 'Venues',
        headingSubtitle: 'Spaces',
      }),
    );
    const venueBack =
      venueSelectedHtml.match(/<button[^>]*data-testid="venue-detail-back"[^>]*>/)?.[0] ?? '';
    expect(venueBack).toContain('border-0');
    const venueHeading = venueSelectedHtml.match(/<h1[^>]*>[\s\S]*?<\/h1>/)?.[0] ?? '';
    expect(venueHeading).not.toContain('sr-only');
    expect(venueHeading).not.toContain('truncate');
    expect(venueHeading).toContain('break-words');
    const venueEventsOpen =
      venueSelectedHtml.match(/<div[^>]*data-testid="venue-events"[^>]*>/)?.[0] ?? '';
    expect(venueEventsOpen).not.toContain('border-t');
    const venueEventLink =
      venueSelectedHtml.match(/<button[^>]*data-testid="venue-event-link"[^>]*>/)?.[0] ?? '';
    expect(venueEventLink).toContain('border-0');

    const peopleListHtml = renderToStaticMarkup(
      React.createElement(peopleViewMod.PeopleView, {
        people: [person],
        artworks: [linkedArtwork],
        events: [linkedEvent],
        selectedPersonKey: null,
        selectedRole: 'curator',
        onSelectPerson: () => {},
        onSelectRole: () => {},
        onOpenArtwork: () => {},
        onOpenEvent: () => {},
        headingTitle: 'People',
        headingSubtitle: 'People',
      }),
    );
    const peopleListOpen = peopleListHtml.match(/<div[^>]*data-testid="people-list"[^>]*>/)?.[0] ?? '';
    expect(peopleListOpen).not.toMatch(/\bborder(?:-[trblxy])?\b/);
    expect(peopleListOpen).not.toContain('surface-panel');
    const peopleHeader =
      peopleListHtml.match(/<div[^>]*data-testid="people-list-header"[^>]*>[\s\S]*?<\/div>/)?.[0] ??
      '';
    expect(peopleHeader).toContain('border-b');
    expect(peopleHeader).not.toContain('background-color:');
    for (const col of ['Name', 'Roles', 'In your vault']) {
      expect(peopleHeader).toContain(col);
    }
    const curatorBtn =
      peopleListHtml.match(/<button[^>]*data-testid="people-role-curator"[^>]*>/)?.[0] ?? '';
    expect(curatorBtn).toContain('border-0');
    expect(curatorBtn).toContain('var(--state-selected)');
    expect(curatorBtn).not.toContain('var(--accent-bg)');
    const allRoleBtn =
      peopleListHtml.match(/<button[^>]*data-testid="people-role-all"[^>]*>/)?.[0] ?? '';
    expect(allRoleBtn).toContain('border-0');
    expect(allRoleBtn).toContain('hover:bg-[var(--state-hover)]');
    const personRow =
      peopleListHtml.match(/<button[^>]*data-testid="person-row"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '';
    const personRowOpen = personRow.slice(0, personRow.indexOf('>') + 1);
    expect(personRowOpen).toContain('border-0');
    expect(personRowOpen).toContain('hover:bg-[var(--state-hover)]');
    const personNameEl =
      personRow.match(new RegExp(`<span[^>]*>${longPersonName}</span>`))?.[0] ?? '';
    expect(personNameEl).toContain('break-words');
    expect(personNameEl).not.toContain('truncate');

    const personSelectedHtml = renderToStaticMarkup(
      React.createElement(peopleViewMod.PeopleView, {
        people: [person],
        artworks: [linkedArtwork],
        events: [linkedEvent],
        selectedPersonKey: person.personKey,
        selectedRole: null,
        onSelectPerson: () => {},
        onSelectRole: () => {},
        onOpenArtwork: () => {},
        onOpenEvent: () => {},
        headingTitle: 'People',
        headingSubtitle: 'People',
      }),
    );
    const personBack =
      personSelectedHtml.match(/<button[^>]*data-testid="person-detail-back"[^>]*>/)?.[0] ?? '';
    expect(personBack).toContain('border-0');
    const personHeading = personSelectedHtml.match(/<h1[^>]*>[\s\S]*?<\/h1>/)?.[0] ?? '';
    expect(personHeading).not.toContain('sr-only');
    expect(personHeading).not.toContain('truncate');
    expect(personHeading).toContain('break-words');
    const personRelationsOpen =
      personSelectedHtml.match(/<div[^>]*data-testid="person-relations"[^>]*>/)?.[0] ?? '';
    expect(personRelationsOpen).not.toContain('border-t');
    const personEventLink =
      personSelectedHtml.match(/<button[^>]*data-testid="person-event-link"[^>]*>/)?.[0] ?? '';
    expect(personEventLink).toContain('border-0');
    const personArtworkLink =
      personSelectedHtml.match(/<button[^>]*data-testid="person-artwork-link"[^>]*>/)?.[0] ?? '';
    expect(personArtworkLink).toContain('border-0');
  });
});
