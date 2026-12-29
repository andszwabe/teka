import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import sharp from 'sharp';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { confirmImport } from '../../src/core/import-session/copy';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { planImport } from '../../src/core/import-session/plan';
import {
  createSession,
  decideShot,
  describeShot,
  getSession,
  setSource,
  setStage,
} from '../../src/core/import-session/service';
import type {
  BatchIngestDefaults,
  IngestCard,
  IngestCardFile,
  IngestClassification,
} from '../../src/shared/types';
import { hydrateDraftsFromSession } from '../../src/shared/card-draft-session';
import { emptyImportContext } from '../../src/shared/import-context';
import type {
  ImportCommitResult,
  ImportPlanHandle,
  ImportShotView,
  PlanSummary,
  ResumableSummary,
} from '../../src/shared/import-session';
import { summarizeResumableShots } from '../../src/shared/import-wizard-rules';
import {
  canEditShot,
  createDefaultBatchDefaults,
  createInitialCardDraft,
  findFirstUncommittedCardIndex,
  orderCardsForDescribe,
  type CardDraft,
} from '../../src/shared/ingest-draft';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface ImportReviewContentProps {
  plan: ImportPlanHandle;
  drafts: Readonly<Record<string, CardDraft>>;
  targetArchiveRoot: string;
  importSessionName?: string | null;
  commitResult: ImportCommitResult | null;
  editedCopiesSummary: { fileCount: number; totalBytes: number };
  busy: boolean;
  onKeepCopies: () => void;
  onDeleteCopies: () => void;
  onReturnToDescribe?: () => void;
  onDoneAfterPartial?: () => void;
}

interface ImportCommitButtonProps {
  summary: PlanSummary;
  busy: boolean;
  onCommit: () => void;
}

interface IngestWizardModule {
  ImportReviewContent: React.FC<ImportReviewContentProps>;
  ImportCommitButton: React.FC<ImportCommitButtonProps>;
  countResumableWizardShots: (
    cards: readonly IngestCard[],
    drafts: Readonly<Record<string, CardDraft | undefined>>,
  ) => { committedCount: number; remainingCount: number; totalArchivableCount: number };
}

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
    captureType: 'exhibition' | 'studio' | 'mixed';
    onSelect: (idx: number) => void;
    onBranchChange: (cardId: string, branch: 'exhibition' | 'studio') => void;
  }>;
}

interface DescribeStageModule {
  DescribeStage: React.FC<Record<string, unknown>>;
}

interface ResumeBannerModule {
  ResumeBanner: React.FC<{
    sessions: ResumableSummary[];
    onResume: (id: string) => void;
  }>;
}

function makeCard(cardId: string, baseName: string): IngestCard {
  return {
    cardId,
    baseName,
    seq: null,
    seriesTemplate: baseName,
    files: [],
    previewFsPath: null,
    hasJpeg: false,
    hasDerivative: false,
    hasMaster: true,
    hasRaw: false,
    flags: [],
  };
}

function makeSummary(overrides: Partial<PlanSummary> = {}): PlanSummary {
  return {
    artworks: 6,
    views: 0,
    others: 0,
    rejected: 0,
    willWrite: 12,
    kept: [],
    outlierLines: [],
    missingMetadata: [],
    validationValid: true,
    validationErrors: [],
    failedCards: [],
    alreadyCommitted: 0,
    ...overrides,
  };
}

function buttonTag(html: string, testId: string): string {
  const pattern = new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`);
  return html.match(pattern)?.[0] ?? '';
}

function isDisabled(tag: string): boolean {
  return /\sdisabled(?:="")?(?=\s|>)/.test(tag);
}

function elementText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeDescribeStageProps(
  cards: readonly IngestCard[],
  activeCardIdx: number,
  activeDraft: CardDraft,
): Record<string, unknown> {
  return {
    cards,
    activeCardIdx,
    activeCard: cards[activeCardIdx],
    activeDraft,
    batchDefaults: createDefaultBatchDefaults(),
    allCandidates: [],
    archiveSuggestions: {
      people: [],
      venues: [],
      cities: [],
      countries: [],
      curators: [],
      photographers: [],
      credits: [],
      eventNames: [],
      mediums: [],
    },
    sessionWorks: [],
    setSessionWorks: () => {},
    creditTemplate: '',
    userDisplayName: '',
    curatorOptions: [],
    inputClass: '',
    mediumOptions: [],
    artworkTypeOptions: [],
    viewKindOptions: [],
    loadUnifiedOptions: async () => [],
    isReq: () => false,
    patchActiveDraft: () => {},
    flushNow: () => {},
    recordSessionValue: () => {},
    handleAcceptTitleCandidate: () => {},
    handleCreateOrLinkTitle: () => {},
    onNextShot: () => {},
    nextShotDisabled: activeCardIdx >= cards.length - 1,
  };
}

describe('S4-14: partial-import Review, CardRail archived state, and Resume banner', () => {
  let server: ViteDevServer;
  let wizardMod: IngestWizardModule;
  let cardRailMod: CardRailModule;
  let classifyStageMod: ClassifyStageModule;
  let describeStageMod: DescribeStageModule;
  let resumeBannerMod: ResumeBannerModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    wizardMod = (await server.ssrLoadModule(
      '/src/renderer/components/IngestWizard.tsx',
    )) as unknown as IngestWizardModule;
    cardRailMod = (await server.ssrLoadModule(
      '/src/renderer/components/ingest/CardRail.tsx',
    )) as unknown as CardRailModule;
    classifyStageMod = (await server.ssrLoadModule(
      '/src/renderer/components/ingest/ClassifyStage.tsx',
    )) as unknown as ClassifyStageModule;
    describeStageMod = (await server.ssrLoadModule(
      '/src/renderer/components/ingest/DescribeStage.tsx',
    )) as unknown as DescribeStageModule;
    resumeBannerMod = (await server.ssrLoadModule(
      '/src/renderer/components/import/ResumeBanner.tsx',
    )) as unknown as ResumeBannerModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  it('shows failedCards persistently with title/baseName and reason, and enables Commit with the mixed label', () => {
    const defaults = createDefaultBatchDefaults();
    const summary = makeSummary({
      artworks: 6,
      views: 0,
      willWrite: 12,
      failedCards: [
        {
          cardId: 'card-7',
          baseName: 'shot_007',
          reason: 'Path collision for the generated web file for "shot_007": "shared-piece_web_wall.jpg" is already reserved.',
        },
      ],
    });
    const titledDraft: CardDraft = {
      ...createInitialCardDraft(defaults),
      classification: 'artwork',
      workTitle: 'Shared Piece',
    };
    const untitledDraft: CardDraft = {
      ...createInitialCardDraft(defaults),
      classification: 'artwork',
      workTitle: '',
    };

    const reviewTitledHtml = renderToStaticMarkup(
      React.createElement(wizardMod.ImportReviewContent, {
        plan: { planId: 'plan-1', summary },
        drafts: { 'card-7': titledDraft },
        targetArchiveRoot: '/tmp/vault',
        importSessionName: '2026-12-06_show',
        commitResult: null,
        editedCopiesSummary: { fileCount: 14, totalBytes: 28 * 1024 * 1024 },
        busy: false,
        onKeepCopies: () => undefined,
        onDeleteCopies: () => undefined,
      }),
    );

    expect(reviewTitledHtml).toContain('Ready to add to your vault');
    expect(reviewTitledHtml).toContain('12 image files will be added to your vault: /tmp/vault');
    expect(reviewTitledHtml).toContain(
      'Your originals are not deleted or changed. They stay where they are.',
    );
    expect(reviewTitledHtml).toContain('data-testid="import-failed-cards"');
    expect(reviewTitledHtml).toContain('Cannot be added yet — left for Resume');
    expect(reviewTitledHtml).not.toMatch(/<details[^>]*data-testid="import-failed-cards"/);
    expect(reviewTitledHtml).toContain('Shared Piece');
    expect(reviewTitledHtml).toContain('shared-piece_web_wall.jpg');

    const reviewUntitledHtml = renderToStaticMarkup(
      React.createElement(wizardMod.ImportReviewContent, {
        plan: { planId: 'plan-1', summary },
        drafts: { 'card-7': untitledDraft },
        targetArchiveRoot: '/tmp/vault',
        importSessionName: '2026-12-06_show',
        commitResult: null,
        editedCopiesSummary: { fileCount: 14, totalBytes: 28 * 1024 * 1024 },
        busy: false,
        onKeepCopies: () => undefined,
        onDeleteCopies: () => undefined,
      }),
    );
    expect(reviewUntitledHtml).toContain('shot_007');
    expect(reviewUntitledHtml).toContain('shared-piece_web_wall.jpg');

    const commitBtnHtml = renderToStaticMarkup(
      React.createElement(wizardMod.ImportCommitButton, {
        summary,
        busy: false,
        onCommit: () => undefined,
      }),
    );
    const btnTag = buttonTag(commitBtnHtml, 'import-commit');
    expect(btnTag).toContain('data-testid="import-commit"');
    expect(isDisabled(btnTag)).toBe(false);
    expect(elementText(commitBtnHtml)).toBe('Add 6 shots to vault · 1 left for Resume');

    const singularBtnHtml = renderToStaticMarkup(
      React.createElement(wizardMod.ImportCommitButton, {
        summary: makeSummary({
          artworks: 1,
          views: 0,
          willWrite: 2,
          failedCards: summary.failedCards,
        }),
        busy: false,
        onCommit: () => undefined,
      }),
    );
    expect(elementText(singularBtnHtml)).toBe('Add 1 shot to vault · 1 left for Resume');

    const cleanBtnHtml = renderToStaticMarkup(
      React.createElement(wizardMod.ImportCommitButton, {
        summary: makeSummary({ failedCards: [] }),
        busy: false,
        onCommit: () => undefined,
      }),
    );
    expect(elementText(cleanBtnHtml)).toBe('Add to vault');
  });

  it('disables Commit and explains nothing can be committed yet when zero shots are planned', () => {
    const summary = makeSummary({
      artworks: 0,
      views: 0,
      rejected: 0,
      willWrite: 0,
      validationValid: true,
      failedCards: [
        {
          cardId: 'card-1',
          baseName: 'shot_001',
          reason: 'Two master files cannot share the same card.',
        },
      ],
    });

    const reviewHtml = renderToStaticMarkup(
      React.createElement(wizardMod.ImportReviewContent, {
        plan: { planId: 'plan-empty', summary },
        drafts: {},
        targetArchiveRoot: '/tmp/vault',
        importSessionName: '2026-12-06_show',
        commitResult: null,
        editedCopiesSummary: { fileCount: 2, totalBytes: 4 * 1024 * 1024 },
        busy: false,
        onKeepCopies: () => undefined,
        onDeleteCopies: () => undefined,
      }),
    );
    expect(reviewHtml).toContain('data-testid="import-nothing-to-commit"');
    expect(reviewHtml).toContain('Nothing can be added yet');

    const zeroCleanHtml = renderToStaticMarkup(
      React.createElement(wizardMod.ImportReviewContent, {
        plan: { planId: 'plan-zero-clean', summary: makeSummary({ artworks: 0, views: 0, willWrite: 0 }) },
        drafts: {},
        targetArchiveRoot: '/tmp/vault',
        importSessionName: '2026-12-06_show',
        commitResult: null,
        editedCopiesSummary: { fileCount: 0, totalBytes: 0 },
        busy: false,
        onKeepCopies: () => undefined,
        onDeleteCopies: () => undefined,
      }),
    );
    expect(zeroCleanHtml).toContain('Nothing can be added yet');

    const commitBtnHtml = renderToStaticMarkup(
      React.createElement(wizardMod.ImportCommitButton, {
        summary,
        busy: false,
        onCommit: () => undefined,
      }),
    );
    expect(isDisabled(buttonTag(commitBtnHtml, 'import-commit'))).toBe(true);
    expect(elementText(commitBtnHtml)).toBe('Add to vault');
  });

  it('shows the partial commit result with archived and remaining counts and no cleanup prompt', () => {
    const failed = [
      {
        cardId: 'card-7',
        baseName: 'shot_007',
        reason: 'Path collision for shared-piece_web_wall.jpg.',
      },
    ];
    const summary = makeSummary({
      artworks: 6,
      views: 0,
      willWrite: 12,
      failedCards: failed,
    });
    const partialResult: ImportCommitResult = {
      filesWritten: 12,
      reportPath: '/tmp/vault/imports/2026-12-06_show/import-report.json',
      summary,
      failedCards: failed,
      committedShots: 6,
      remainingShots: 1,
      partial: true,
    };

    const partialHtml = renderToStaticMarkup(
      React.createElement(wizardMod.ImportReviewContent, {
        plan: { planId: 'plan-1', summary },
        drafts: {},
        targetArchiveRoot: '/tmp/vault',
        importSessionName: '2026-12-06_show',
        commitResult: partialResult,
        editedCopiesSummary: { fileCount: 14, totalBytes: 28 * 1024 * 1024 },
        busy: false,
        onKeepCopies: () => undefined,
        onDeleteCopies: () => undefined,
        onReturnToDescribe: () => undefined,
        onDoneAfterPartial: () => undefined,
      }),
    );

    expect(partialHtml).toContain('data-testid="import-partial-committed"');
    expect(partialHtml).toContain('Partly done — 6 shots added to your vault · 1 not yet');
    expect(partialHtml).toContain('6 shots were added to your vault. 1 shot remains in this import session.');
    expect(partialHtml).toContain('Resume');
    expect(partialHtml).not.toContain('data-testid="import-committed"');
    expect(partialHtml).not.toContain('data-testid="import-keep-copies"');
    expect(partialHtml).not.toContain('data-testid="import-delete-copies"');

    const fullResult: ImportCommitResult = {
      filesWritten: 12,
      reportPath: '/tmp/vault/imports/2026-12-06_show/import-report.json',
      summary: makeSummary({ failedCards: [] }),
      committedShots: 6,
      remainingShots: 0,
      partial: false,
    };
    const fullHtml = renderToStaticMarkup(
      React.createElement(wizardMod.ImportReviewContent, {
        plan: { planId: 'plan-2', summary: fullResult.summary },
        drafts: {},
        targetArchiveRoot: '/tmp/vault',
        importSessionName: '2026-12-06_show',
        commitResult: fullResult,
        editedCopiesSummary: { fileCount: 12, totalBytes: 24 * 1024 * 1024 },
        busy: false,
        onKeepCopies: () => undefined,
        onDeleteCopies: () => undefined,
      }),
    );
    expect(fullHtml).toContain('data-testid="import-committed"');
    expect(fullHtml).toContain('Done — 12 image files were added to your vault');
    expect(fullHtml).toContain('Vault folder: /tmp/vault');
    // Once it is done, the screen no longer says what will happen.
    expect(fullHtml).not.toContain('will be added');
    expect(fullHtml).not.toContain('data-testid="import-partial-committed"');
  });

  it('lands on the first uncommitted shot, marks 2 of 3 as in your vault and read-only, counts remaining, and shows remaining shots in ResumeBanner', () => {
    const cards: IngestCard[] = [
      makeCard('card-1', 'shot_001'),
      makeCard('card-2', 'shot_002'),
      makeCard('card-3', 'shot_003'),
    ];
    const shots: Record<string, ImportShotView> = {
      'card-1': {
        classification: 'artwork',
        masterPickFsPath: null,
        excludedFsPaths: [],
        describe: { workTitle: 'First Work' },
        updatedAt: '2026-12-06T10:00:00.000Z',
        committedAt: '2026-12-06T10:05:00.000Z',
      },
      'card-2': {
        classification: 'artwork',
        masterPickFsPath: null,
        excludedFsPaths: [],
        describe: { workTitle: 'Second Work' },
        updatedAt: '2026-12-06T10:00:00.000Z',
        committedAt: '2026-12-06T10:05:00.000Z',
      },
      'card-3': {
        classification: 'artwork',
        masterPickFsPath: null,
        excludedFsPaths: [],
        describe: { workTitle: 'Leftover Work' },
        updatedAt: '2026-12-06T10:00:00.000Z',
      },
    };

    const defaults = createDefaultBatchDefaults();
    const drafts = hydrateDraftsFromSession(cards, defaults, shots);
    const order = orderCardsForDescribe(cards, drafts);
    const landingIdx = findFirstUncommittedCardIndex(cards, drafts, order);
    expect(landingIdx).toBe(2);
    expect(canEditShot(drafts['card-1'])).toBe(false);
    expect(canEditShot(drafts['card-2'])).toBe(false);
    expect(canEditShot(drafts['card-3'])).toBe(true);

    const railHtml = renderToStaticMarkup(
      React.createElement(cardRailMod.CardRail, {
        cards,
        drafts,
        order,
        activeCardIdx: landingIdx,
        captureType: 'mixed',
        onSelect: () => undefined,
        onBranchChange: () => undefined,
      }),
    );

    expect(railHtml).toMatch(/<span[^>]*data-testid="ingest-rail-count"[^>]*>1<\/span>/);

    const rowMatches = [
      ...railHtml.matchAll(/<div[^>]*data-testid="ingest-card-row"[^>]*>[\s\S]*?(?=<div[^>]*data-testid="ingest-card-row"|<\/div>\s*<\/aside>)/g),
    ];
    expect(rowMatches).toHaveLength(3);
    expect(rowMatches[0][0]).toContain('data-card-id="card-1"');
    expect(rowMatches[0][0]).toContain('data-archived="true"');
    expect(rowMatches[0][0]).toContain('opacity-60');
    expect(rowMatches[0][0]).toContain('data-testid="ingest-card-archived-badge"');
    expect(rowMatches[0][0]).toContain('In your vault');
    expect(rowMatches[0][0]).toMatch(/<button[^>]*disabled(?:="")?/);

    expect(rowMatches[1][0]).toContain('data-card-id="card-2"');
    expect(rowMatches[1][0]).toContain('data-archived="true"');
    expect(rowMatches[1][0]).toContain('data-testid="ingest-card-archived-badge"');
    expect(rowMatches[1][0]).toMatch(/<button[^>]*disabled(?:="")?/);

    expect(rowMatches[2][0]).toContain('data-card-id="card-3"');
    expect(rowMatches[2][0]).toContain('aria-selected="true"');
    expect(rowMatches[2][0]).not.toContain('data-archived="true"');
    expect(rowMatches[2][0]).not.toContain('data-testid="ingest-card-archived-badge"');
    expect(rowMatches[2][0]).not.toMatch(/<button[^>]*disabled(?:="")?/);

    const archivedInspectorHtml = renderToStaticMarkup(
      React.createElement(
        describeStageMod.DescribeStage,
        makeDescribeStageProps(cards, 0, drafts['card-1']),
      ),
    );
    expect(archivedInspectorHtml).toContain('data-testid="ingest-shot-archived-notice"');
    const archivedFieldsetTag =
      archivedInspectorHtml.match(
        /<fieldset[^>]*data-testid="ingest-inspector-fields"[^>]*>/,
      )?.[0] ?? '';
    expect(archivedFieldsetTag).not.toBe('');
    expect(isDisabled(archivedFieldsetTag)).toBe(true);
    expect(archivedInspectorHtml).not.toContain('data-testid="ingest-next-shot"');
    expect(isDisabled(buttonTag(archivedInspectorHtml, 'viewer-next-shot'))).toBe(false);

    const editableInspectorHtml = renderToStaticMarkup(
      React.createElement(
        describeStageMod.DescribeStage,
        makeDescribeStageProps(cards, landingIdx, drafts['card-3']),
      ),
    );
    expect(editableInspectorHtml).not.toContain('data-testid="ingest-shot-archived-notice"');
    const editableFieldsetTag =
      editableInspectorHtml.match(
        /<fieldset[^>]*data-testid="ingest-inspector-fields"[^>]*>/,
      )?.[0] ?? '';
    expect(editableFieldsetTag).not.toBe('');
    expect(isDisabled(editableFieldsetTag)).toBe(false);

    const shotCounts = summarizeResumableShots(shots);
    expect(shotCounts).toEqual({ committedShots: 2, totalShots: 3 });

    const banner3Html = renderToStaticMarkup(
      React.createElement(resumeBannerMod.ResumeBanner, {
        sessions: [
          {
            id: 'ses-3',
            name: '2026-12-06_three-shots',
            stage: 'describe',
            progress: 'description in progress',
            createdAt: '2026-12-06T10:00:00.000Z',
            updatedAt: '2026-12-06T10:05:00.000Z',
            sourcePath: null,
            ...shotCounts!,
          },
        ],
        onResume: () => undefined,
      }),
    );
    expect(banner3Html).toContain('1 of 3 shots left');
    expect(banner3Html).not.toContain('description in progress');

    const banner7Html = renderToStaticMarkup(
      React.createElement(resumeBannerMod.ResumeBanner, {
        sessions: [
          {
            id: 'ses-7',
            name: '2026-12-06_seven-shots',
            stage: 'describe',
            progress: 'description in progress',
            createdAt: '2026-12-06T10:00:00.000Z',
            updatedAt: '2026-12-06T10:05:00.000Z',
            sourcePath: null,
            committedShots: 6,
            totalShots: 7,
          },
        ],
        onResume: () => undefined,
      }),
    );
    expect(banner7Html).toContain('1 of 7 shots left');
  });

  it('renders ClassifyStage archived shots as read-only while keeping editable shots interactive', () => {
    const makeCandidateFile = (
      fileName: string,
      imageRole: IngestCardFile['imageRole'],
    ): IngestCardFile => ({
      rawFsPath: `/tmp/session/edited/${fileName}`,
      fileNameNfc: fileName,
      extension: path.extname(fileName),
      imageRole,
      mediaFamily: 'raster',
      pixelWidth: 1000,
      pixelHeight: 800,
      stSize: 1024,
      isDataless: false,
      verdict: 'verified',
      qualityHint: null,
      reducedCopy: false,
      variantLabel: null,
      flags: [],
    });

    const cards: IngestCard[] = [
      {
        ...makeCard('card-archived', 'shot_001'),
        seq: 1,
        hasJpeg: true,
        files: [
          makeCandidateFile('shot_001.tif', 'master'),
          makeCandidateFile('shot_001.jpg', 'other'),
        ],
      },
      {
        ...makeCard('card-editable', 'shot_002'),
        seq: 2,
        hasJpeg: true,
        files: [
          makeCandidateFile('shot_002.tif', 'master'),
          makeCandidateFile('shot_002.jpg', 'other'),
        ],
      },
    ];

    const shots: Record<string, ImportShotView> = {
      'card-archived': {
        classification: 'artwork',
        masterPickFsPath: null,
        excludedFsPaths: [],
        describe: { workTitle: 'Archived Work' },
        updatedAt: '2026-12-06T10:00:00.000Z',
        committedAt: '2026-12-06T10:05:00.000Z',
      },
      'card-editable': {
        classification: 'artwork',
        masterPickFsPath: null,
        excludedFsPaths: [],
        describe: { workTitle: 'Editable Work' },
        updatedAt: '2026-12-06T10:00:00.000Z',
      },
    };

    const drafts = hydrateDraftsFromSession(cards, createDefaultBatchDefaults(), shots);

    const renderClassify = (activeCardIdx: number, splitOpen: boolean): string =>
      renderToStaticMarkup(
        React.createElement(classifyStageMod.ClassifyStage, {
          cards,
          drafts,
          activeCardIdx,
          captureType: 'exhibition',
          masterNotice: null,
          showKeyMap: false,
          splitOpen,
          onSelect: () => undefined,
          onClassify: () => undefined,
          onPickMaster: () => undefined,
          onToggleKeyMap: () => undefined,
          onToggleSplit: () => undefined,
          onCloseSplit: () => undefined,
          onSplit: () => undefined,
        }),
      );

    const archivedHtml = renderClassify(0, false);
    const archivedCardBtn =
      archivedHtml.match(/<button[^>]*data-card-id="card-archived"[^>]*>[\s\S]*?<\/button>/)?.[0] ??
      '';
    const editableCardBtn =
      archivedHtml.match(/<button[^>]*data-card-id="card-editable"[^>]*>[\s\S]*?<\/button>/)?.[0] ??
      '';

    expect(archivedCardBtn).not.toBe('');
    expect(archivedCardBtn).toContain('data-testid="classify-card"');
    expect(archivedCardBtn).toContain('data-archived="true"');
    expect(archivedCardBtn).toContain('opacity-60');
    expect(archivedCardBtn).toContain('data-testid="classify-card-archived-badge"');
    expect(archivedCardBtn).toContain('In your vault');
    expect(isDisabled(archivedCardBtn)).toBe(false);

    expect(editableCardBtn).not.toBe('');
    expect(editableCardBtn).toContain('data-testid="classify-card"');
    expect(editableCardBtn).not.toContain('data-archived="true"');
    expect(editableCardBtn).not.toContain('data-testid="classify-card-archived-badge"');

    expect(archivedHtml).toContain('data-testid="classify-shot-archived-notice"');
    expect(isDisabled(buttonTag(archivedHtml, 'classify-artwork'))).toBe(true);
    expect(isDisabled(buttonTag(archivedHtml, 'classify-view'))).toBe(true);
    expect(isDisabled(buttonTag(archivedHtml, 'classify-other'))).toBe(true);
    expect(isDisabled(buttonTag(archivedHtml, 'classify-exclude'))).toBe(true);
    expect(isDisabled(buttonTag(archivedHtml, 'classify-next-master'))).toBe(true);
    expect(isDisabled(buttonTag(archivedHtml, 'classify-split-toggle'))).toBe(true);

    const splitHtml = renderClassify(0, true);
    expect(isDisabled(buttonTag(splitHtml, 'classify-split-confirm'))).toBe(true);
    const splitCheckboxes = [
      ...splitHtml.matchAll(/<input[^>]*data-testid="classify-split-check"[^>]*>/g),
    ].map((match) => match[0]);
    expect(splitCheckboxes.length).toBe(2);
    for (const checkboxTag of splitCheckboxes) {
      expect(isDisabled(checkboxTag)).toBe(true);
    }

    const editableHtml = renderClassify(1, false);
    expect(editableHtml).not.toContain('data-testid="classify-shot-archived-notice"');
    expect(isDisabled(buttonTag(editableHtml, 'classify-artwork'))).toBe(false);
    expect(isDisabled(buttonTag(editableHtml, 'classify-view'))).toBe(false);
    expect(isDisabled(buttonTag(editableHtml, 'classify-other'))).toBe(false);
    expect(isDisabled(buttonTag(editableHtml, 'classify-exclude'))).toBe(false);
    expect(isDisabled(buttonTag(editableHtml, 'classify-next-master'))).toBe(false);
    expect(isDisabled(buttonTag(editableHtml, 'classify-split-toggle'))).toBe(false);
  });

  it('excludes rejected shots from remaining-shot counts across ResumeBanner, CardRail, and countResumableWizardShots', () => {
    const cards: IngestCard[] = [
      makeCard('card-1', 'shot_001'),
      makeCard('card-2', 'shot_002'),
      makeCard('card-3', 'shot_003'),
      makeCard('card-4', 'shot_004'),
    ];
    const shots: Record<string, ImportShotView> = {
      'card-1': {
        classification: 'artwork',
        masterPickFsPath: null,
        excludedFsPaths: [],
        describe: { workTitle: 'First Work' },
        updatedAt: '2026-12-06T10:00:00.000Z',
        committedAt: '2026-12-06T10:05:00.000Z',
      },
      'card-2': {
        classification: 'artwork',
        masterPickFsPath: null,
        excludedFsPaths: [],
        describe: { workTitle: 'Second Work' },
        updatedAt: '2026-12-06T10:00:00.000Z',
        committedAt: '2026-12-06T10:05:00.000Z',
      },
      'card-3': {
        classification: 'artwork',
        masterPickFsPath: null,
        excludedFsPaths: [],
        describe: { workTitle: 'Remaining Work' },
        updatedAt: '2026-12-06T10:00:00.000Z',
      },
      'card-4': {
        classification: 'reject',
        masterPickFsPath: null,
        excludedFsPaths: [],
        describe: {},
        updatedAt: '2026-12-06T10:00:00.000Z',
      },
    };

    const drafts = hydrateDraftsFromSession(cards, createDefaultBatchDefaults(), shots);
    const order = orderCardsForDescribe(cards, drafts);

    const shotCounts = summarizeResumableShots(shots);
    expect(shotCounts).toEqual({ committedShots: 2, totalShots: 3 });

    const bannerHtml = renderToStaticMarkup(
      React.createElement(resumeBannerMod.ResumeBanner, {
        sessions: [
          {
            id: 'ses-4',
            name: '2026-12-06_four-shots',
            stage: 'describe',
            progress: 'description in progress',
            createdAt: '2026-12-06T10:00:00.000Z',
            updatedAt: '2026-12-06T10:05:00.000Z',
            sourcePath: null,
            ...shotCounts!,
          },
        ],
        onResume: () => undefined,
      }),
    );
    expect(bannerHtml).toContain('1 of 3 shots left');

    const railHtml = renderToStaticMarkup(
      React.createElement(cardRailMod.CardRail, {
        cards,
        drafts,
        order,
        activeCardIdx: 2,
        captureType: 'mixed',
        onSelect: () => undefined,
        onBranchChange: () => undefined,
      }),
    );
    expect(railHtml).toMatch(/<span[^>]*data-testid="ingest-rail-count"[^>]*>1<\/span>/);
    expect(railHtml).not.toMatch(/<span[^>]*data-testid="ingest-rail-count"[^>]*>2<\/span>/);

    expect(wizardMod.countResumableWizardShots(cards, drafts)).toEqual({
      committedCount: 2,
      remainingCount: 1,
      totalArchivableCount: 3,
    });
  });

  it('renders real planImport zero-write output in ImportReviewContent and disables ImportCommitButton', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-ui-zerowrite-'));
    try {
      const deliveryDir = path.join(tmpRoot, 'delivery');
      const vaultDir = path.join(tmpRoot, 'vault');
      fs.mkdirSync(deliveryDir, { recursive: true });
      fs.mkdirSync(vaultDir, { recursive: true });

      await sharp({
        create: {
          width: 200,
          height: 150,
          channels: 3,
          background: { r: 120, g: 120, b: 120 },
        },
      })
        .tiff()
        .toFile(path.join(deliveryDir, 'shot_001.tif'));

      const record = createSession({
        vault: vaultDir,
        branch: 'studio',
        context: { ...emptyImportContext(), year: '2026' },
        dateIso: '2026-12-06T10:00:00.000Z',
      });
      const importsRoot = path.join(vaultDir, 'imports');
      const id = record.id;

      setStage(importsRoot, id, 'context');
      setStage(importsRoot, id, 'source');
      setSource(importsRoot, id, deliveryDir, 'folder');
      setStage(importsRoot, id, 'summary');
      setStage(importsRoot, id, 'copy');
      await confirmImport(importsRoot, id);
      setStage(importsRoot, id, 'classify');

      const cards = await deriveSessionCards(importsRoot, id);
      expect(cards).toHaveLength(1);
      decideShot(importsRoot, id, cards[0].cardId, 'artwork');
      describeShot(importsRoot, id, cards[0].cardId, {
        workTitle: 'Blocked Only',
        shotVariant: 'wall',
      });
      setStage(importsRoot, id, 'describe');

      const blockedDir = path.join(vaultDir, '2026', 'blocked-only');
      fs.mkdirSync(blockedDir, { recursive: true });
      fs.writeFileSync(path.join(blockedDir, 'blocked-only_web_wall.jpg'), '');
      for (let seq = 1; seq <= 998; seq += 1) {
        const suffix = String(seq).padStart(2, '0');
        fs.writeFileSync(path.join(blockedDir, `blocked-only_web_wall_${suffix}.jpg`), '');
      }

      const planned = await planImport(importsRoot, id);
      expect(planned.summary.willWrite).toBe(0);
      expect(planned.summary.failedCards).toHaveLength(1);

      const session = getSession(importsRoot, id);
      const drafts = hydrateDraftsFromSession(
        cards,
        createDefaultBatchDefaults(),
        session.shots,
      );

      const reviewHtml = renderToStaticMarkup(
        React.createElement(wizardMod.ImportReviewContent, {
          plan: { planId: planned.planId, summary: planned.summary },
          drafts,
          targetArchiveRoot: vaultDir,
          importSessionName: session.folderName,
          commitResult: null,
          editedCopiesSummary: { fileCount: 1, totalBytes: 1024 },
          busy: false,
          onKeepCopies: () => undefined,
          onDeleteCopies: () => undefined,
          onReturnToDescribe: () => undefined,
        }),
      );

      expect(reviewHtml).toContain('data-testid="import-failed-cards"');
      expect(reviewHtml).toContain('Blocked Only');
      expect(reviewHtml).toContain(planned.summary.failedCards![0].reason);
      expect(reviewHtml).toContain('data-testid="import-nothing-to-commit"');
      expect(reviewHtml).toContain(
        'Nothing can be added yet — fix the shots listed above in Describe, then review again.',
      );

      const btnHtml = renderToStaticMarkup(
        React.createElement(wizardMod.ImportCommitButton, {
          summary: planned.summary,
          busy: false,
          onCommit: () => undefined,
        }),
      );
      expect(isDisabled(buttonTag(btnHtml, 'import-commit'))).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
