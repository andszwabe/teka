import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  MetadataHistoryRefusal,
  MetadataHistoryResult,
  MetadataHistoryStatus,
  MetadataRetirementReason,
  MetadataSaveCommandInput,
} from '../../src/shared/history';
import type {
  ArchiveSummary,
  ArtworkSummary,
  BatchMetadataPatch,
  DualLayerMetadata,
  FileRecord,
  ImageStack,
} from '../../src/shared/types';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface MetadataHistoryUiContext {
  status: MetadataHistoryStatus;
  busy: boolean;
  refusal: MetadataHistoryRefusal | null;
  dirtyDraftNotice: string | null;
  rehydrateSeq: number;
  onDismissRefusal: () => void;
  onDismissDirtyNotice: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onSaveMetadataCommand: (
    input: MetadataSaveCommandInput,
  ) => Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number }>>;
  onUndoMetadataSave: () => Promise<MetadataHistoryResult<{ txId: string }> | null>;
  onRedoMetadataSave: () => Promise<MetadataHistoryResult<{ txId: string }> | null>;
  onRetireMetadataHistoryCommand: (
    targetTxId: string,
    reason: MetadataRetirementReason,
  ) => Promise<MetadataHistoryResult<{ retirementId: string; targetTxId: string }> | null>;
}

interface DetailsPanelModule {
  DetailsPanel: React.FC<{
    testId?: string;
    summary: ArchiveSummary | null;
    selectedStacks: ImageStack[];
    allArtworks: ArtworkSummary[];
    onSaveStackMetadata: (shotKey: string, metadata: DualLayerMetadata) => Promise<void>;
    onBatchSaveMetadata: (shotKeys: string[], patch: BatchMetadataPatch) => Promise<void>;
  }>;
  MetadataHistoryContext: React.Context<MetadataHistoryUiContext | null>;
}

function makeSummary(): ArchiveSummary {
  return {
    archiveRootNfc: '/vault',
    archiveHash: 'hash-vault-1',
    totalFiles: 3,
    totalStacks: 3,
    unclassifiedCount: 0,
    cloudOnlyCount: 0,
    missingJpegCount: 0,
    years: ['2026'],
    mediums: [],
    eventKinds: [],
    indexedAt: 1_700_000_000_000,
  };
}

function makeHistoryContext(
  overrides: Partial<MetadataHistoryUiContext> = {},
): MetadataHistoryUiContext {
  const defaultStatus: MetadataHistoryStatus = {
    historySessionId: 'session-1',
    canUndo: true,
    canRedo: true,
    undoLabel: 'Undo: Save Alpha',
    redoLabel: 'Redo: Save Beta',
    undoCommand: null,
    redoCommand: null,
    undoDepth: 1,
    redoDepth: 1,
    undoFileOps: 0,
    blockedReason: null,
    blockedMessage: null,
    nextSteps: null,
  };

  return {
    status: overrides.status ?? defaultStatus,
    busy: overrides.busy ?? false,
    refusal: overrides.refusal ?? null,
    dirtyDraftNotice: overrides.dirtyDraftNotice ?? null,
    rehydrateSeq: overrides.rehydrateSeq ?? 0,
    onDismissRefusal: overrides.onDismissRefusal ?? (() => {}),
    onDismissDirtyNotice: overrides.onDismissDirtyNotice ?? (() => {}),
    onDirtyChange: overrides.onDirtyChange ?? (() => {}),
    onSaveMetadataCommand:
      overrides.onSaveMetadataCommand ??
      (async () => ({ ok: true, data: { txId: 'tx-save', updatedFiles: 1 } })),
    onUndoMetadataSave:
      overrides.onUndoMetadataSave ??
      (async () => ({ ok: true, data: { txId: 'tx-undo' } })),
    onRedoMetadataSave:
      overrides.onRedoMetadataSave ??
      (async () => ({ ok: true, data: { txId: 'tx-redo' } })),
    onRetireMetadataHistoryCommand:
      overrides.onRetireMetadataHistoryCommand ??
      (async () => ({
        ok: true,
        data: { retirementId: 'ret-1', targetTxId: 'tx-conflict-1' },
      })),
  };
}

function makeFileRecord(overrides: Partial<FileRecord> = {}): FileRecord {
  const shotKey = overrides.shotKey ?? '/vault/2026/26_alpha/26_alpha_web';
  const ext = overrides.extension ?? '.jpg';
  const fileNameNfc = overrides.fileNameNfc ?? `26_alpha_web${ext}`;
  const relativeNfcPath = overrides.relativeNfcPath ?? `2026/26_alpha/${fileNameNfc}`;
  return {
    fileId: overrides.fileId ?? 'file-1',
    rawFsPath: `${shotKey}${ext}`,
    canonicalNfcPath: `${shotKey}${ext}`,
    relativeNfcPath,
    parentDirNfc: '/vault/2026/26_alpha',
    logicalParentDirNfc: '/vault/2026/26_alpha',
    fileNameNfc,
    extension: ext,
    shotKey,
    assetRole: overrides.assetRole ?? 'work_stack',
    imageRole: overrides.imageRole ?? 'web',
    stDev: 1,
    stIno: 1,
    stSize: 2048,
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
    ...overrides,
  };
}

function makeEditableStack(shotKey = '/vault/2026/26_alpha/26_alpha_web'): ImageStack {
  const file = makeFileRecord({
    fileId: `file-${shotKey}`,
    shotKey,
    assetRole: 'work_stack',
    imageRole: 'web',
    extension: '.jpg',
    fileNameNfc: `${path.basename(shotKey)}.jpg`,
    relativeNfcPath: `2026/26_alpha/${path.basename(shotKey)}.jpg`,
  });
  return {
    shotKey,
    baseName: path.basename(shotKey),
    displayTitle: 'Alpha',
    logicalParentDirNfc: '/vault/2026/26_alpha',
    relativeFolderNfc: '2026/26_alpha',
    year: '2026',
    assetRole: 'work_stack',
    files: [file],
    previewFile: file,
    hasJpeg: true,
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    totalSizeBytes: 2048,
    latestMtimeMs: 1_700_000_000_000,
    parsed: {
      year: '2026',
      title: 'Alpha',
      dimensionsRaw: null,
      shotVariant: 'crop',
      venue: null,
    },
    metadata: null,
  };
}

function makeAccompanyingTextStack(): ImageStack {
  const shotKey = '/vault/2026/26_alpha/press_release';
  const file = makeFileRecord({
    fileId: 'file-txt-1',
    shotKey,
    assetRole: 'accompanying_text',
    imageRole: 'other',
    extension: '.txt',
    fileNameNfc: 'press_release.txt',
    relativeNfcPath: '2026/26_alpha/press_release.txt',
  });
  return {
    shotKey,
    baseName: 'press_release',
    displayTitle: 'Press Release',
    logicalParentDirNfc: '/vault/2026/26_alpha',
    relativeFolderNfc: '2026/26_alpha',
    year: '2026',
    assetRole: 'accompanying_text',
    files: [file],
    previewFile: null,
    hasJpeg: false,
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    totalSizeBytes: 2048,
    latestMtimeMs: 1_700_000_000_000,
    parsed: {
      year: '2026',
      title: 'Press Release',
      dimensionsRaw: null,
      shotVariant: null,
      venue: null,
    },
    metadata: null,
  };
}

function makeRawOnlyStack(): ImageStack {
  const shotKey = '/vault/2026/26_alpha/DSC_0042';
  const file = makeFileRecord({
    fileId: 'file-raw-1',
    shotKey,
    assetRole: 'work_stack',
    imageRole: 'raw',
    extension: '.cr3',
    fileNameNfc: 'DSC_0042.cr3',
    relativeNfcPath: '2026/26_alpha/DSC_0042.cr3',
  });
  return {
    shotKey,
    baseName: 'DSC_0042',
    displayTitle: 'DSC_0042',
    logicalParentDirNfc: '/vault/2026/26_alpha',
    relativeFolderNfc: '2026/26_alpha',
    year: '2026',
    assetRole: 'work_stack',
    files: [file],
    previewFile: null,
    hasJpeg: false,
    hasMaster: false,
    hasRaw: true,
    hasCloudOnlyFiles: false,
    totalSizeBytes: 2048,
    latestMtimeMs: 1_700_000_000_000,
    parsed: {
      year: '2026',
      title: 'DSC_0042',
      dimensionsRaw: null,
      shotVariant: null,
      venue: null,
    },
    metadata: null,
  };
}

describe('FIX-7: DetailsPanel history controls in !canEditSingle branch', () => {
  const globalWithWindow = globalThis as { window?: unknown };
  let previousWindow: unknown;
  let server: ViteDevServer | undefined;
  let detailsPanelMod: DetailsPanelModule;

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

  function renderDetailsPanel(
    selectedStacks: ImageStack[],
    historyCtx: MetadataHistoryUiContext,
    summary: ArchiveSummary | null = makeSummary(),
  ): string {
    return renderToStaticMarkup(
      React.createElement(
        detailsPanelMod.MetadataHistoryContext.Provider,
        { value: historyCtx },
        React.createElement(detailsPanelMod.DetailsPanel, {
          summary,
          selectedStacks,
          allArtworks: [],
          onSaveStackMetadata: async () => {},
          onBatchSaveMetadata: async () => {},
        }),
      ),
    );
  }

  it('renders Undo/Redo history controls for accompanying_text stacks (!canEditSingle)', () => {
    const html = renderDetailsPanel([makeAccompanyingTextStack()], makeHistoryContext());

    expect(html).not.toContain('data-testid="details-save-btn"');
    expect(html).toContain('Folder');
    expect(html).toContain('Total Size');
    expect(html).toContain('data-testid="details-history-controls"');
    expect(html).toContain('data-testid="metadata-undo-btn"');
    expect(html).toContain('Undo: Save Alpha');
    expect(html).toContain('data-testid="metadata-redo-btn"');
    expect(html).toContain('Redo: Save Beta');
  });

  it('renders Undo/Redo history controls for RAW-only stacks (!canEditSingle)', () => {
    const html = renderDetailsPanel([makeRawOnlyStack()], makeHistoryContext());

    expect(html).not.toContain('data-testid="details-save-btn"');
    expect(html).toContain('Folder');
    expect(html).toContain('Total Size');
    expect(html).toContain('data-testid="details-history-controls"');
    expect(html).toContain('data-testid="metadata-undo-btn"');
    expect(html).toContain('Undo: Save Alpha');
    expect(html).toContain('data-testid="metadata-redo-btn"');
    expect(html).toContain('Redo: Save Beta');
  });

  it('renders refusal and retire controls in !canEditSingle for both accompanying_text and RAW-only stacks', () => {
    const historyCtx = makeHistoryContext({
      refusal: {
        ok: false,
        code: 'HISTORY_CONFLICT',
        message: 'File modified externally',
        nextSteps: 'Retire entry to continue',
        commandTxId: 'tx-conflict-1',
        affectedPaths: ['2026/work/work_web.jpg'],
      },
    });

    for (const stack of [makeAccompanyingTextStack(), makeRawOnlyStack()]) {
      const html = renderDetailsPanel([stack], historyCtx);
      expect(html).toContain('data-testid="metadata-history-refusal"');
      expect(html).not.toContain('HISTORY_CONFLICT');
      expect(html).toContain('File modified externally');
      expect(html).toContain('Retire entry to continue');
      expect(html).toContain('data-testid="metadata-refusal-paths"');
      expect(html).toContain('2026/work/work_web.jpg');
      expect(html).toContain('data-testid="metadata-retire-conflict-btn"');
      expect(html).toContain('Skip this change');
      expect(html).toContain('data-testid="metadata-refusal-dismiss-btn"');
    }
  });

  it('renders blocked status alert and disables Undo/Redo buttons in !canEditSingle when blockedReason is set', () => {
    const historyCtx = makeHistoryContext({
      status: {
        historySessionId: 'session-1',
        canUndo: true,
        canRedo: true,
        undoLabel: 'Undo: Save Alpha',
        redoLabel: 'Redo: Save Beta',
        undoCommand: null,
        redoCommand: null,
        undoDepth: 1,
        redoDepth: 1,
        undoFileOps: 0,
        blockedReason: 'HISTORY_CORRUPT',
        blockedMessage: 'Journal corrupt',
        nextSteps: 'Inspect journal files',
      },
    });

    const html = renderDetailsPanel([makeRawOnlyStack()], historyCtx);
    expect(html).toContain('data-testid="metadata-history-refusal"');
    expect(html).not.toContain('HISTORY_CORRUPT');
    expect(html).toContain('Journal corrupt');
    expect(html).toMatch(/data-testid="metadata-undo-btn"[^>]*disabled=""/);
    expect(html).toMatch(/data-testid="metadata-redo-btn"[^>]*disabled=""/);
  });

  it('maintains history control parity across empty, single-edit, multi-edit, and !canEditSingle branches and omits when summary is null', () => {
    const ctx = makeHistoryContext();
    const editable1 = makeEditableStack('/vault/2026/26_alpha/26_alpha_web');
    const editable2 = makeEditableStack('/vault/2026/26_alpha/26_alpha_detail');

    const branches: ImageStack[][] = [
      [],
      [editable1],
      [editable1, editable2],
      [makeAccompanyingTextStack()],
      [makeRawOnlyStack()],
    ];

    for (const stacks of branches) {
      const html = renderDetailsPanel(stacks, ctx, makeSummary());
      expect(html).toContain('data-testid="details-history-controls"');
    }

    const noSummaryTextHtml = renderDetailsPanel([makeAccompanyingTextStack()], ctx, null);
    expect(noSummaryTextHtml).not.toContain('data-testid="details-history-controls"');

    const noSummaryRawHtml = renderDetailsPanel([makeRawOnlyStack()], ctx, null);
    expect(noSummaryRawHtml).not.toContain('data-testid="details-history-controls"');
  });
});
