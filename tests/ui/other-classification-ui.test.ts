import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  cardDraftClassification,
  cardDraftFromSession,
  cardDraftToDescribePatch,
  hydrateDraftsFromSession,
} from '../../src/shared/card-draft-session';
import type {
  ImportCommitResult,
  ImportPlanHandle,
  ImportShotView,
} from '../../src/shared/import-session';
import {
  createDefaultBatchDefaults,
  createInitialCardDraft,
  describeGroupLabel,
  type CardDraft,
} from '../../src/shared/ingest-draft';
import type {
  ArchiveSummary,
  ArtworkSummary,
  BatchIngestDefaults,
  BatchMetadataPatch,
  DualLayerMetadata,
  FileRecord,
  ImageStack,
  IngestCard,
  IngestClassification,
} from '../../src/shared/types';
import { buildDetailsMetadata } from '../../src/shared/work-draft';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface ClassifyStageProps {
  cards: readonly IngestCard[];
  drafts: Record<string, CardDraft>;
  activeCardIdx: number;
  captureType: BatchIngestDefaults['captureType'];
  masterNotice: string | null;
  showKeyMap: boolean;
  splitOpen: boolean;
  onSelect: (idx: number) => void;
  onClassify: (cardId: string, classification: IngestClassification) => void;
  onPickMaster: (cardId: string, fsPath: string) => void;
  onToggleKeyMap: () => void;
  onToggleSplit: () => void;
  onCloseSplit: () => void;
  onSplit: (cardId: string, fsPaths: string[]) => void | Promise<void>;
}

interface ClassifyStageModule {
  ClassifyStage: React.FC<ClassifyStageProps>;
}

interface CardRailModule {
  CardRail: React.FC<{
    cards: readonly IngestCard[];
    drafts: Record<string, CardDraft>;
    order: readonly number[];
    activeCardIdx: number;
    captureType: BatchIngestDefaults['captureType'];
    onSelect: (idx: number) => void;
    onBranchChange: (cardId: string, branch: 'exhibition' | 'studio') => void;
  }>;
}

interface IngestWizardModule {
  classifyShortcutDecision: (
    key: string,
    captureType: BatchIngestDefaults['captureType'],
  ) => IngestClassification | null;
  ImportReviewContent: React.FC<{
    plan: ImportPlanHandle;
    drafts: Readonly<Record<string, CardDraft>>;
    targetArchiveRoot: string;
    commitResult: ImportCommitResult | null;
    editedCopiesSummary: { fileCount: number; totalBytes: number };
    busy: boolean;
    onKeepCopies: () => void;
    onDeleteCopies: () => void;
  }>;
}

interface DetailsPanelModule {
  DetailsPanel: React.FC<{
    summary: ArchiveSummary | null;
    selectedStacks: ImageStack[];
    allArtworks: ArtworkSummary[];
    onSaveStackMetadata: (shotKey: string, metadata: DualLayerMetadata) => Promise<void>;
    onBatchSaveMetadata: (shotKeys: string[], patch: BatchMetadataPatch) => Promise<void>;
  }>;
  buildInitialSingleDraft: (stack: ImageStack) => {
    assetType: DualLayerMetadata['assetType'];
    shotVariant: string;
    eventTitle: string;
    shotNote: string;
  };
}

function makeCard(cardId: string, baseName: string): IngestCard {
  return {
    cardId,
    baseName,
    seq: 1,
    seriesTemplate: baseName,
    files: [
      {
        rawFsPath: `/incoming/${baseName}.jpg`,
        fileNameNfc: `${baseName}.jpg`,
        extension: '.jpg',
        imageRole: 'master',
        mediaFamily: 'raster',
        pixelWidth: 2400,
        pixelHeight: 1600,
        stSize: 1_000_000,
        isDataless: false,
        verdict: 'verified',
        qualityHint: 'high',
        reducedCopy: false,
        variantLabel: null,
        flags: [],
      },
    ],
    previewFsPath: `/incoming/${baseName}.jpg`,
    hasJpeg: true,
    hasDerivative: false,
    hasMaster: true,
    hasRaw: false,
    flags: [],
  };
}

function makeSummary(): ArchiveSummary {
  return {
    archiveRootNfc: '/vaults/studio',
    archiveHash: 'hash-other-ui',
    totalFiles: 1,
    totalStacks: 1,
    unclassifiedCount: 0,
    cloudOnlyCount: 0,
    missingJpegCount: 0,
    years: ['2026'],
    mediums: [],
    eventKinds: ['gallery'],
    artworkTypes: [],
    indexedAt: 1_700_000_000_000,
  };
}

function makeOtherStack(overrides: Partial<DualLayerMetadata> = {}): ImageStack {
  const shotKey = '/vault/2026/other/2026_other_01';
  const file: FileRecord = {
    fileId: 'file-other-1',
    rawFsPath: `${shotKey}.jpg`,
    canonicalNfcPath: `${shotKey}.jpg`,
    relativeNfcPath: '2026/other/2026_other_01.jpg',
    parentDirNfc: '/vault/2026/other',
    logicalParentDirNfc: '/vault/2026/other',
    fileNameNfc: '2026_other_01.jpg',
    extension: '.jpg',
    shotKey,
    assetRole: 'other',
    imageRole: 'master',
    stDev: 1,
    stIno: 1,
    stSize: 4096,
    stMtimeMs: 1_700_000_000_000,
    isDataless: false,
    imageDataHash: null,
    pdq: null,
    headTailHash: null,
    xmpDocId: null,
    xmpInstanceId: null,
    stackOrder: 1,
    metadataJson: null,
    indexedAt: 1_700_000_000_000,
  };
  const metadata: DualLayerMetadata = {
    assetType: 'other',
    shotVariant: null,
    shotNote: 'Opening dinner snapshot',
    artworks: [],
    eventTitle: 'Quiet Room',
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
    documentId: null,
    instanceId: null,
    ...overrides,
  };
  return {
    shotKey,
    baseName: '2026_other_01',
    displayTitle: '2026_other_01',
    logicalParentDirNfc: '/vault/2026/other',
    relativeFolderNfc: '2026/other',
    year: '2026',
    assetRole: 'other',
    files: [file],
    previewFile: file,
    hasJpeg: true,
    hasMaster: true,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    totalSizeBytes: 4096,
    latestMtimeMs: 1_700_000_000_000,
    parsed: {
      year: '2026',
      title: '2026_other_01',
      dimensionsRaw: null,
      shotVariant: null,
      venue: null,
    },
    metadata,
  };
}

function buttonTag(html: string, testId: string): string {
  const match = html.match(new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`));
  return match?.[0] ?? '';
}

describe('Other classification UI (S6-7b)', () => {
  const globalWithWindow = globalThis as { window?: unknown };
  let previousWindow: unknown;
  let server: ViteDevServer | undefined;
  let classifyMod: ClassifyStageModule;
  let cardRailMod: CardRailModule;
  let wizardMod: IngestWizardModule;
  let detailsMod: DetailsPanelModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    classifyMod = (await server.ssrLoadModule(
      '/src/renderer/components/ingest/ClassifyStage.tsx',
    )) as unknown as ClassifyStageModule;
    cardRailMod = (await server.ssrLoadModule(
      '/src/renderer/components/ingest/CardRail.tsx',
    )) as unknown as CardRailModule;
    wizardMod = (await server.ssrLoadModule(
      '/src/renderer/components/IngestWizard.tsx',
    )) as unknown as IngestWizardModule;
    detailsMod = (await server.ssrLoadModule(
      '/src/renderer/components/DetailsPanel.tsx',
    )) as unknown as DetailsPanelModule;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    previousWindow = globalWithWindow.window;
    globalWithWindow.window = {};
  });

  afterEach(() => {
    if (previousWindow === undefined) {
      delete globalWithWindow.window;
    } else {
      globalWithWindow.window = previousWindow;
    }
  });

  it('renders the Other button with key 3 in event and studio imports and maps key 3 to other', () => {
    const card = makeCard('card-other', 'shot_001');
    const defaults = createDefaultBatchDefaults();
    const draft = createInitialCardDraft(defaults, card);
    draft.classification = 'other';

    const renderClassify = (captureType: BatchIngestDefaults['captureType']) =>
      renderToStaticMarkup(
        React.createElement(classifyMod.ClassifyStage, {
          cards: [card],
          drafts: { [card.cardId]: draft },
          activeCardIdx: 0,
          captureType,
          masterNotice: null,
          showKeyMap: true,
          splitOpen: false,
          onSelect: () => {},
          onClassify: () => {},
          onPickMaster: () => {},
          onToggleKeyMap: () => {},
          onToggleSplit: () => {},
          onCloseSplit: () => {},
          onSplit: () => {},
        }),
      );

    const eventHtml = renderClassify('exhibition');
    expect(buttonTag(eventHtml, 'classify-other')).toContain('aria-pressed="true"');
    expect(eventHtml).toContain('3</span>Other</button>');
    expect(eventHtml).toContain('3 — this shot is Other');

    const studioHtml = renderClassify('studio');
    expect(buttonTag(studioHtml, 'classify-other')).toContain('aria-pressed="true"');
    expect(buttonTag(studioHtml, 'classify-view')).toBe('');
    expect(studioHtml).toContain('3 — this shot is Other');
    expect(studioHtml).toContain(
      'Studio import — every shot is an artwork, other, or rejected; there are no views.',
    );

    expect(wizardMod.classifyShortcutDecision('3', 'exhibition')).toBe('other');
    expect(wizardMod.classifyShortcutDecision('3', 'studio')).toBe('other');
    expect(wizardMod.classifyShortcutDecision('3', 'mixed')).toBe('other');
    expect(wizardMod.classifyShortcutDecision('2', 'studio')).toBeNull();
  });

  it('preserves Other across a session draft round-trip', () => {
    const card = makeCard('card-other', 'shot_001');
    const defaults = createDefaultBatchDefaults();
    const draft = createInitialCardDraft(defaults, card);
    draft.classification = 'other';
    draft.shotNote = 'Back room snapshot';

    expect(cardDraftClassification('other')).toBe('other');
    const describe = cardDraftToDescribePatch(draft);
    const restored = cardDraftFromSession(
      defaults,
      { classification: 'other', describe },
      card,
    );
    expect(restored.classification).toBe('other');
    expect(restored.shotNote).toBe('Back room snapshot');

    const shot: ImportShotView = {
      classification: 'other',
      masterPickFsPath: null,
      excludedFsPaths: [],
      describe,
      updatedAt: '2026-12-27T21:00:00.000Z',
    };
    const hydrated = hydrateDraftsFromSession([card], defaults, { [card.cardId]: shot });
    expect(hydrated[card.cardId]?.classification).toBe('other');
  });

  it('labels Other cards as Other in CardRail and describeGroupLabel', () => {
    const card = makeCard('card-other', 'shot_001');
    const defaults = createDefaultBatchDefaults();
    const draft = createInitialCardDraft(defaults, card);
    draft.classification = 'other';

    expect(describeGroupLabel('other')).toBe('Other');

    const html = renderToStaticMarkup(
      React.createElement(cardRailMod.CardRail, {
        cards: [card],
        drafts: { [card.cardId]: draft },
        order: [0],
        activeCardIdx: 0,
        captureType: 'exhibition',
        onSelect: () => {},
        onBranchChange: () => {},
      }),
    );
    expect(html).toContain('>Other<');
    expect(html).not.toContain('>Unassigned<');
  });

  it('shows the others count in the review summary line', () => {
    const renderReview = (others: number) =>
      renderToStaticMarkup(
        React.createElement(wizardMod.ImportReviewContent, {
          plan: {
            planId: 'plan-other',
            summary: {
              artworks: 1,
              views: 1,
              others,
              rejected: 1,
              willWrite: 2 + others,
              kept: [],
              outlierLines: [],
              missingMetadata: [],
              validationValid: true,
              validationErrors: [],
            },
          },
          drafts: {},
          targetArchiveRoot: '/vaults/studio',
          commitResult: null,
          editedCopiesSummary: { fileCount: 0, totalBytes: 0 },
          busy: false,
          onKeepCopies: () => {},
          onDeleteCopies: () => {},
        }),
      );

    expect(renderReview(2)).toContain('1 artwork · 1 view · 2 others · 1 rejected');
    expect(renderReview(1)).toContain('1 artwork · 1 view · 1 other · 1 rejected');
  });

  it('renders Details with Other selected and optional note/event fields, and saving keeps type Other', () => {
    const stack = makeOtherStack();
    const html = renderToStaticMarkup(
      React.createElement(detailsMod.DetailsPanel, {
        summary: makeSummary(),
        selectedStacks: [stack],
        allArtworks: [],
        onSaveStackMetadata: async () => {},
        onBatchSaveMetadata: async () => {},
      }),
    );

    // SSR markup renders before the hydration effect fills the form state, so the
    // type toggle is asserted here and the hydrated Other form below.
    expect(buttonTag(html, 'details-type-artwork')).toBeDefined();
    expect(buttonTag(html, 'details-type-view')).toBeDefined();
    expect(buttonTag(html, 'details-type-other')).toBeDefined();
    expect(html).not.toContain('data-testid="details-view-kind-input"');
    expect(html).toContain('2026/other');

    const initial = detailsMod.buildInitialSingleDraft(stack);
    expect(initial.assetType).toBe('other');
    expect(initial.shotVariant).toBe('');
    expect(initial.shotNote).toBe('Opening dinner snapshot');
    expect(initial.eventTitle).toBe('Quiet Room');

    const saved = buildDetailsMetadata(
      {
        assetType: 'other',
        title: 'Ignored title label',
        creators: [],
        year: '2026',
        heightStr: '',
        widthStr: '',
        depthStr: '',
        mediumParts: [],
        artworkTypesList: [],
        shotVariant: '',
        visibleWorks: [],
        eventTitle: 'Quiet Room',
        openingDate: '',
        closingDate: '',
        eventKind: null,
        eventParticipants: [],
        participantsEdited: false,
        venue: '',
        city: '',
        country: '',
        countryCode: null,
        curator: [],
        photographer: '',
        credit: '',
        copyright: '',
        destinations: [],
        captionExtra: '',
        shotNote: 'Opening dinner snapshot',
      },
      { metadata: stack.metadata, dimensionsRawFallback: null },
    );
    expect(saved.assetType).toBe('other');
    expect(saved.shotVariant).toBeNull();
    expect(saved.artworks).toEqual([]);
    expect(saved.eventTitle).toBe('Quiet Room');
    expect(saved.shotNote).toBe('Opening dinner snapshot');
  });
});
