import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { normalizeCreatorList, resolveCreators } from '../../src/shared/creators';
import type { EventParticipant } from '../../src/shared/event-participants';
import type { MediumPart } from '../../src/shared/medium-parts';
import type { TitleCandidate } from '../../src/shared/title-matcher';
import type {
  ArchiveSummary,
  ArtworkDetail,
  ArtworkSummary,
  BatchMetadataPatch,
  DualLayerMetadata,
  EventKind,
  FileRecord,
  ImageStack,
  RoutingDestination,
  ShowKind,
} from '../../src/shared/types';
import { buildDetailsMetadata } from '../../src/shared/work-draft';

interface ComboboxOptionLike {
  key?: string;
  value: string;
  label?: string;
  detail?: string;
  badge?: string;
  payload?: unknown;
}

interface DetailsSingleDraftSnapshotLike {
  assetType: 'artwork' | 'view';
  title: string;
  creators: string[];
  year: string;
  heightStr: string;
  widthStr: string;
  depthStr: string;
  mediumParts: MediumPart[];
  artworkTypesList: string[];
  shotVariant: string;
  eventTitle: string;
  openingDate: string;
  closingDate: string;
  eventKind: EventKind | null;
  showKind: ShowKind | null;
  eventParticipants: EventParticipant[];
  participantsEdited: boolean;
  venue: string;
  city: string;
  country: string;
  countryCode: string | null;
  curator: string[];
  exhibitionTextAuthor: string[];
  photographer: string;
  credit: string;
  copyright: string;
  destinations: RoutingDestination[];
  captionExtra: string;
  visibleWorks: DualLayerMetadata['artworks'];
}

interface DetailsPanelModule {
  DetailsPanel: React.FC<{
    testId?: string;
    summary: ArchiveSummary | null;
    selectedStacks: ImageStack[];
    allArtworks: ArtworkSummary[];
    requiredFields?: readonly string[];
    onSaveStackMetadata: (shotKey: string, metadata: DualLayerMetadata) => Promise<void>;
    onBatchSaveMetadata: (shotKeys: string[], patch: BatchMetadataPatch) => Promise<void>;
    onRescan?: () => Promise<void>;
    onRefresh?: () => Promise<void>;
    onRevealFolder?: (folderPathNfc: string) => void;
  }>;
  addCreatorToList: (current: readonly string[], rawName: string) => string[];
  removeCreatorFromList: (current: readonly string[], index: number) => string[];
  moveCreatorInList: (current: readonly string[], fromIndex: number, toIndex: number) => string[];
  buildArtistSuggestionOptions: (input: {
    archivePeople?: readonly string[];
    artworks?: readonly ArtworkSummary[];
    selfNames?: readonly string[];
  }) => ComboboxOptionLike[];
  mergeArtistSuggestionOptions: (
    unified: readonly ComboboxOptionLike[],
    fallback: readonly ComboboxOptionLike[],
    query: string,
    limit?: number,
  ) => ComboboxOptionLike[];
  buildInitialSingleDraft: (stack: ImageStack) => DetailsSingleDraftSnapshotLike;
}

interface ArtworkTitleFieldModule {
  ArtworkTitleField: React.FC<{
    value: string;
    candidates: readonly TitleCandidate[];
    onChange: (nextValue: string, meta?: { fromSuggestion?: boolean }) => void;
    onAcceptCandidate: (candidate: TitleCandidate) => void;
    onCreateWork: (cleanTitle: string) => void;
    placeholder?: string;
    inputTestId?: string;
    className?: string;
    autofilled?: boolean;
    requiredEmpty?: boolean;
  }>;
  formatTitleCandidateDetail: (candidate: TitleCandidate) => string | undefined;
}

interface AppModule {
  toggleJointEffortFilter: (prev: unknown) => unknown;
}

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
    headingTitle: string;
    headingSubtitle: string;
  }>;
}

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeFileRecord(overrides: Partial<FileRecord> = {}): FileRecord {
  return {
    fileId: 'file-1',
    rawFsPath: '/vault/2024/Untitled_master.tif',
    canonicalNfcPath: '/vault/2024/Untitled_master.tif',
    relativeNfcPath: '2024/Untitled_master.tif',
    parentDirNfc: '/vault/2024',
    logicalParentDirNfc: '/vault/2024',
    fileNameNfc: 'Untitled_master.tif',
    extension: '.tif',
    shotKey: 'shot-1',
    assetRole: 'work_stack',
    imageRole: 'master',
    stDev: 1,
    stIno: 1,
    stSize: 1024,
    stMtimeMs: 1700000000000,
    isDataless: false,
    imageDataHash: 'hash-1',
    pdq: null,
    headTailHash: null,
    xmpDocId: null,
    xmpInstanceId: null,
    metadataJson: null,
    indexedAt: 1700000000000,
    ...overrides,
  };
}

function makeArtworkStack(creators: string[]): ImageStack {
  const metadata: DualLayerMetadata = {
    assetType: 'artwork',
    shotVariant: 'crop',
    artworks: [
      {
        invNo: 'INV-001',
        title: 'Shared Horizon',
        creator: creators[0] ?? null,
        creators,
        year: '2024',
        medium: 'oil on canvas',
        heightCm: 100,
        widthCm: 80,
        depthCm: null,
        dimensionsRaw: '100 × 80 cm',
        copyright: null,
      },
    ],
    eventTitle: null,
    eventKind: null,
    showKind: null,
    venue: null,
    city: null,
    country: null,
    curator: null,
    photographer: null,
    credit: null,
    copyright: null,
    destinations: [],
    autoGeneratedJpeg: false,
    captionExtra: null,
    documentId: 'doc-1',
    instanceId: 'inst-1',
  };

  return {
    shotKey: 'shot-1',
    baseName: '2024-shared-horizon',
    displayTitle: 'Shared Horizon',
    logicalParentDirNfc: '/vault/2024/2024-shared-horizon',
    relativeFolderNfc: '2024/2024-shared-horizon',
    year: '2024',
    assetRole: 'work_stack',
    files: [makeFileRecord()],
    previewFile: null,
    hasJpeg: false,
    hasMaster: true,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    totalSizeBytes: 1024,
    latestMtimeMs: 1700000000000,
    parsed: {
      year: '2024',
      title: 'Shared Horizon',
      dimensionsRaw: '100 × 80 cm',
      shotVariant: 'crop',
      venue: null,
    },
    metadata,
  };
}

function makeArtworkSummary(
  invNo: string,
  title: string,
  creators: string[],
): ArtworkSummary {
  return {
    artworkInvNo: invNo,
    title,
    creators,
    creator: creators[0] ?? null,
    year: '2024',
    dimensionsRaw: null,
    heightCm: null,
    widthCm: null,
    depthCm: null,
    medium: null,
    copyright: null,
    stackCount: 1,
    folderPathNfc: `/vault/2024/${invNo}`,
  };
}

describe('Multi-artist field, suggestions, round-trip, and UI rendering', () => {
  let server: ViteDevServer;
  let detailsPanelMod: DetailsPanelModule;
  let artworkTitleFieldMod: ArtworkTitleFieldModule;
  let artworksViewMod: ArtworksViewModule;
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
    detailsPanelMod = (await server.ssrLoadModule(
      '/src/renderer/components/DetailsPanel.tsx',
    )) as unknown as DetailsPanelModule;
    artworkTitleFieldMod = (await server.ssrLoadModule(
      '/src/renderer/components/ArtworkTitleField.tsx',
    )) as unknown as ArtworkTitleFieldModule;
    artworksViewMod = (await server.ssrLoadModule(
      '/src/renderer/components/ArtworksView.tsx',
    )) as unknown as ArtworksViewModule;
    appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as AppModule;
  });

  afterEach(() => {
    if (hadOwnWindow) {
      globalWithWindow.window = originalWindow;
    } else {
      delete globalWithWindow.window;
    }
  });

  afterAll(async () => {
    await server?.close();
  });

  it('pure creator list helpers normalize, preserve insertion order, never split on commas/semicolons, reorder, and remove', () => {
    const { addCreatorToList, removeCreatorFromList, moveCreatorInList } = detailsPanelMod;

    let list: string[] = [];
    list = addCreatorToList(list, '  Kowalski, Jan  ');
    list = addCreatorToList(list, 'Nowak; Ewa');
    list = addCreatorToList(list, '   ');
    // NFD decomposed 'Jo\u0301zef' should NFC-normalize and deduplicate case-insensitively with first occurrence kept.
    list = addCreatorToList(list, 'Jo\u0301zef Kaczmarek');
    list = addCreatorToList(list, 'józef kaczmarek');
    list = addCreatorToList(list, 'kowalski, jan');

    expect(list).toEqual(['Kowalski, Jan', 'Nowak; Ewa', 'Józef Kaczmarek']);
    expect(list[2]).toBe('Józef Kaczmarek'.normalize('NFC'));

    expect(normalizeCreatorList(['  Anna Kowalska ', '', 'ANNA KOWALSKA', 'Kowalski, Jan'])).toEqual([
      'Anna Kowalska',
      'Kowalski, Jan',
    ]);
    expect(resolveCreators({ creators: ['Anna Kowalska', 'Ugo Nowak'], creator: 'Ignored' })).toEqual([
      'Anna Kowalska',
      'Ugo Nowak',
    ]);

    const abc = ['A', 'B', 'C'];
    expect(moveCreatorInList(abc, 2, 0)).toEqual(['C', 'A', 'B']);
    expect(abc).toEqual(['A', 'B', 'C']);

    const outOfBoundsNeg = moveCreatorInList(abc, -1, 0);
    expect(outOfBoundsNeg).toEqual(['A', 'B', 'C']);
    expect(outOfBoundsNeg).not.toBe(abc);

    const outOfBoundsHigh = moveCreatorInList(abc, 0, 3);
    expect(outOfBoundsHigh).toEqual(['A', 'B', 'C']);
    expect(outOfBoundsHigh).not.toBe(abc);

    const sameIndex = moveCreatorInList(abc, 1, 1);
    expect(sameIndex).toEqual(['A', 'B', 'C']);
    expect(sameIndex).not.toBe(abc);

    expect(removeCreatorFromList(['A', 'B', 'C'], 1)).toEqual(['A', 'C']);
    expect(removeCreatorFromList(['A', 'B', 'C'], 0)).toEqual(['B', 'C']);
  });

  it('buildArtistSuggestionOptions and mergeArtistSuggestionOptions collect all creators and merge with unified IPC options', () => {
    const { buildArtistSuggestionOptions, mergeArtistSuggestionOptions } = detailsPanelMod;

    const fallback = buildArtistSuggestionOptions({
      selfNames: ['Anna Kowalska'],
      artworks: [
        makeArtworkSummary('INV-1', 'Work 1', ['anna kowalska', 'Ugo Nowak', 'Ewa Zielinska']),
        makeArtworkSummary('INV-2', 'Work 2', ['Ugo Nowak', 'Marek Lis']),
      ],
      archivePeople: ['Ewa Zielinska', 'Zofia Maj'],
    });

    expect(fallback.map((o) => o.value)).toEqual([
      'Anna Kowalska',
      'Ugo Nowak',
      'Ewa Zielinska',
      'Marek Lis',
      'Zofia Maj',
    ]);

    const unified: ComboboxOptionLike[] = [
      { key: 'session-Ugo Nowak', value: 'Ugo Nowak', label: 'Ugo Nowak', badge: 'Session' },
      { key: 'vault-Janina Bak', value: 'Janina Bak', label: 'Janina Bak', badge: 'Vault' },
    ];

    const mergedFiltered = mergeArtistSuggestionOptions(unified, fallback, 'a', 4);
    expect(mergedFiltered).toEqual([
      unified[0],
      unified[1],
      { key: 'artist-Anna Kowalska', value: 'Anna Kowalska', label: 'Anna Kowalska' },
      { key: 'artist-Ewa Zielinska', value: 'Ewa Zielinska', label: 'Ewa Zielinska' },
    ]);
    expect(mergedFiltered).toHaveLength(4);
    expect(mergedFiltered[0].badge).toBe('Session');
    expect(mergedFiltered[1].badge).toBe('Vault');
  });

  it('hydrates a 2-artist stack preserving order and round-trips reordered creators through buildDetailsMetadata', () => {
    const { buildInitialSingleDraft, moveCreatorInList } = detailsPanelMod;
    const stack = makeArtworkStack(['Ugo Nowak', 'Anna Kowalska']);

    const draft = buildInitialSingleDraft(stack);
    expect(draft.creators).toEqual(['Ugo Nowak', 'Anna Kowalska']);

    const reorderedCreators = moveCreatorInList(draft.creators, 1, 0);
    expect(reorderedCreators).toEqual(['Anna Kowalska', 'Ugo Nowak']);

    const saved = buildDetailsMetadata(
      {
        assetType: draft.assetType,
        title: draft.title,
        creators: reorderedCreators,
        year: draft.year,
        heightStr: draft.heightStr,
        widthStr: draft.widthStr,
        depthStr: draft.depthStr,
        mediumParts: draft.mediumParts,
        artworkTypesList: draft.artworkTypesList,
        shotVariant: draft.shotVariant,
        visibleWorks: draft.visibleWorks,
        eventTitle: draft.eventTitle,
        openingDate: draft.openingDate,
        closingDate: draft.closingDate,
        eventKind: draft.eventKind ?? 'gallery',
        eventParticipants: draft.eventParticipants,
        participantsEdited: draft.participantsEdited,
        venue: draft.venue,
        city: draft.city,
        country: draft.country,
        countryCode: draft.countryCode,
        curator: draft.curator,
        photographer: draft.photographer,
        credit: draft.credit,
        copyright: draft.copyright,
        destinations: draft.destinations,
        captionExtra: draft.captionExtra,
      },
      {
        metadata: stack.metadata,
        dimensionsRawFallback: stack.parsed.dimensionsRaw,
      },
    );

    expect(saved.artworks[0]?.creators).toEqual(['Anna Kowalska', 'Ugo Nowak']);
    expect(saved.artworks[0]?.creator).toBe('Anna Kowalska');
  });

  it('renders DetailsPanel via SSR with multi-artist chips and order controls without hierarchical labels', () => {
    globalWithWindow.window = { teka: {} };

    const twoArtistStack = makeArtworkStack(['Anna Kowalska', 'Ugo Nowak']);
    const twoArtistHtml = renderToStaticMarkup(
      React.createElement(detailsPanelMod.DetailsPanel, {
        summary: null,
        selectedStacks: [twoArtistStack],
        allArtworks: [],
        onSaveStackMetadata: async () => {},
        onBatchSaveMetadata: async () => {},
      }),
    );

    expect(twoArtistHtml).toContain('Artist');
    expect(twoArtistHtml).toContain('data-testid="details-creator-chips"');
    expect(twoArtistHtml).toContain('data-testid="details-creator-input"');

    const chipMatches = twoArtistHtml.match(
      /<span\b[^>]*data-testid="details-creator-chip"[^>]*>[\s\S]*?<\/button><\/span>/gi,
    );
    expect(chipMatches).not.toBeNull();
    expect(chipMatches).toHaveLength(2);
    expect(chipMatches![0]).toContain('Anna Kowalska');
    expect(chipMatches![1]).toContain('Ugo Nowak');

    expect(twoArtistHtml).toContain('data-testid="details-creator-order-controls"');

    const earlier0Match = twoArtistHtml.match(
      /<button\b[^>]*data-testid="details-creator-move-earlier-0"[^>]*>/i,
    );
    expect(earlier0Match).not.toBeNull();
    expect(earlier0Match![0]).toMatch(/\bdisabled(?:=""|\b)/i);

    expect(twoArtistHtml).toContain('data-testid="details-creator-move-later-0"');
    expect(twoArtistHtml).toContain('data-testid="details-creator-move-earlier-1"');

    const later1Match = twoArtistHtml.match(
      /<button\b[^>]*data-testid="details-creator-move-later-1"[^>]*>/i,
    );
    expect(later1Match).not.toBeNull();
    expect(later1Match![0]).toMatch(/\bdisabled(?:=""|\b)/i);

    expect(twoArtistHtml).not.toMatch(/main artist/i);
    expect(twoArtistHtml).not.toMatch(/primary artist/i);
    expect(twoArtistHtml).not.toMatch(/additional artists?/i);

    const oneArtistStack = makeArtworkStack(['Anna Kowalska']);
    const oneArtistHtml = renderToStaticMarkup(
      React.createElement(detailsPanelMod.DetailsPanel, {
        summary: null,
        selectedStacks: [oneArtistStack],
        allArtworks: [],
        onSaveStackMetadata: async () => {},
        onBatchSaveMetadata: async () => {},
      }),
    );

    expect((oneArtistHtml.match(/data-testid="details-creator-chip"/g) ?? []).length).toBe(1);
    expect(oneArtistHtml).toContain('Anna Kowalska');
    expect(oneArtistHtml).not.toContain('details-creator-order-controls');
  });

  it('ArtworkTitleField formats multi-artist candidates with all creators in order and renders an input', () => {
    const { ArtworkTitleField, formatTitleCandidateDetail } = artworkTitleFieldMod;
    const candidate: TitleCandidate = {
      source: 'archive',
      invNo: 'INV-10',
      title: 'Shared Horizon',
      creator: 'Anna Kowalska',
      creators: ['Anna Kowalska', 'Ugo Nowak'],
      year: '2024',
      medium: 'oil on canvas',
      heightCm: null,
      widthCm: null,
      depthCm: null,
      dimensionsRaw: null,
      copyright: null,
    };

    expect(formatTitleCandidateDetail(candidate)).toBe(
      'Anna Kowalska, Ugo Nowak · 2024 · oil on canvas',
    );

    const html = renderToStaticMarkup(
      React.createElement(ArtworkTitleField, {
        value: 'Shared Horizon',
        candidates: [candidate],
        onChange: () => {},
        onAcceptCandidate: () => {},
        onCreateWork: () => {},
      }),
    );

    expect(html).toContain('<input');
  });

  it('TopBar and App.tsx expose joint-effort filter controls without introducing a group-work artwork type', () => {
    expect(typeof appMod.toggleJointEffortFilter).toBe('function');
    const appSource = fs.readFileSync(path.join(REPO_ROOT, 'src/renderer/App.tsx'), 'utf8');
    const topBarSource = fs.readFileSync(
      path.join(REPO_ROOT, 'src/renderer/components/TopBar.tsx'),
      'utf8',
    );
    expect(topBarSource).toContain('data-testid="filter-joint-effort-btn"');
    expect(appSource).toContain('onToggleJointEffort');
    expect(appSource).toContain('toggleJointEffortFilter');
    expect(appSource).not.toMatch(/['"`]group[_-]?work['"`]/i);
  });

  it('ArtworksView detail header shows every ordered creator formatted via resolveCreators', () => {
    const { ArtworksView } = artworksViewMod;
    const renderDetailHeader = (artworkOverrides: Partial<ArtworkSummary>): string => {
      const detail: ArtworkDetail = {
        artwork: {
          ...makeArtworkSummary('TK-26-010', 'Shared Horizon', []),
          year: '2026',
          dimensionsRaw: '100 × 120 cm',
          medium: 'oil on canvas',
          artworkType: 'painting',
          ...artworkOverrides,
        },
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
        eventImages: [],
        events: [],
        hasNoEvents: true,
      };
      return renderToStaticMarkup(
        React.createElement(ArtworksView, {
          artworks: [],
          detail,
          selectedShotKeys: [],
          onSelectArtwork: () => {},
          onOpenEvent: () => {},
          onSelectStack: () => {},
          onOpenLoupe: () => {},
          gridColumns: 4,
          onAdjustGridColumns: () => {},
          headingTitle: 'Artworks',
          headingSubtitle: '',
        }),
      );
    };

    const multiHtml = renderDetailHeader({
      creators: ['Ugo Nowak', 'Anna Kowalska', 'Zofia Świątek'],
      creator: 'Ugo Nowak',
    });
    expect(multiHtml).toContain(
      'Ugo Nowak, Anna Kowalska, Zofia Świątek · 2026 · 100 × 120 cm · oil on canvas · Painting',
    );

    const normalizedHtml = renderDetailHeader({
      creators: ['  Zofia S\u0301wia\u0328tek  ', '', 'zofia świątek', '  Anna Nowak '],
      creator: 'Zofia Świątek',
    });
    expect(normalizedHtml).toContain(
      'Zofia Świątek, Anna Nowak · 2026 · 100 × 120 cm · oil on canvas · Painting',
    );

    const legacyMirrorHtml = renderDetailHeader({
      creators: undefined,
      creator: '  Anna S\u0301wia\u0328tek  ',
    });
    expect(legacyMirrorHtml).toContain(
      'Anna Świątek · 2026 · 100 × 120 cm · oil on canvas · Painting',
    );

    const noCreatorHtml = renderDetailHeader({
      creators: [],
      creator: null,
    });
    expect(noCreatorHtml).toContain('2026 · 100 × 120 cm · oil on canvas · Painting');
    expect(noCreatorHtml).not.toContain('· 2026');
  });
});
