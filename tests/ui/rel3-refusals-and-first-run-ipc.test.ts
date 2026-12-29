import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HISTORY_CORRUPT_SAVE_MESSAGE } from '../../src/shared/history';
import { HISTORY_UNREADABLE_NEXT_STEP } from '../../src/shared/plain-words';
import type {
  MetadataHistoryRefusal,
  MetadataHistoryResult,
  MetadataHistoryStatus,
  MetadataRetirementReason,
  MetadataSaveCommandInput,
} from '../../src/shared/history';
import type {
  CompleteFirstRunIdentityInput,
  CompleteFirstRunIdentityResult,
  TekaApi,
} from '../../src/shared/ipc';
import type { VaultIdentityStatus } from '../../src/shared/profile';
import type {
  ArchiveSummary,
  ArtworkSummary,
  BatchMetadataPatch,
  DualLayerMetadata,
  FileRecord,
  ImageStack,
  UserRole,
} from '../../src/shared/types';

declare const window: { teka: TekaApi };

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const electronMock = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const exposed = new Map<string, unknown>();

  return {
    handlers,
    exposed,
    ipcMain: {
      handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
        handlers.set(channel, fn);
      },
    },
    ipcRenderer: {
      invoke: async (channel: string, ...args: unknown[]) => {
        const handler = handlers.get(channel);
        if (!handler) {
          throw new Error(`No IPC handler registered for channel: ${channel}`);
        }
        return await handler({}, ...args);
      },
      on: () => {},
      removeListener: () => {},
    },
    contextBridge: {
      exposeInMainWorld: (key: string, api: unknown) => {
        exposed.set(key, api);
        const globalWithWindow = globalThis as unknown as {
          window?: Record<string, unknown>;
        };
        globalWithWindow.window ??= {};
        globalWithWindow.window[key] = api;
      },
    },
    dialog: {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => ({ canceled: true, filePath: '' }),
    },
    shell: {
      openPath: async () => '',
      showItemInFolder: () => {},
    },
  };
});

vi.mock('electron', () => ({
  ipcMain: electronMock.ipcMain,
  ipcRenderer: electronMock.ipcRenderer,
  contextBridge: electronMock.contextBridge,
  dialog: electronMock.dialog,
  shell: electronMock.shell,
}));

import { ArchiveService } from '../../src/core/archive-service';
import { OpsDb } from '../../src/core/db/ops-db';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { registerIpcHandlers } from '../../src/electron/ipc-handlers';
import '../../src/electron/preload';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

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
  onBatchSaveStackMetadata?: (
    shotKeys: string[],
    patch: BatchMetadataPatch,
  ) => Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number; updatedStacks: number }>>;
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
  executeBatchSaveSubmit: (
    shotKeys: string[],
    patch: BatchMetadataPatch,
    deps: {
      historyBatchSave?: (
        shotKeys: string[],
        patch: BatchMetadataPatch,
      ) => Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number; updatedStacks: number }>>;
      directBatchSave?: (
        shotKeys: string[],
        patch: BatchMetadataPatch,
      ) => Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number; updatedStacks: number }>>;
      fallbackBatchSave: (shotKeys: string[], patch: BatchMetadataPatch) => Promise<void>;
      onRefresh?: () => Promise<void>;
      resetForm: () => void;
      setStatusNote: (note: string | null) => void;
    },
  ) => Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number; updatedStacks: number }> | null>;
}

interface AppModule {
  submitFirstRunIdentity: (
    profile: CompleteFirstRunIdentityInput,
    completeFirstRunIdentity: (
      input: CompleteFirstRunIdentityInput,
    ) => Promise<CompleteFirstRunIdentityResult>,
  ) => Promise<VaultIdentityStatus>;
  runBatchMetadataSaveCommand: (
    shotKeys: string[],
    patch: BatchMetadataPatch,
    deps: {
      batchSaveStackMetadata: (
        shotKeys: string[],
        patch: BatchMetadataPatch,
      ) => Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number; updatedStacks: number }>>;
      setHistoryRefusal: (refusal: MetadataHistoryRefusal | null) => void;
      clearDirtyDraft: () => void;
      refreshArchiveViews: () => Promise<void>;
      refreshStacks: () => Promise<void>;
      refreshMetadataHistoryStatus: () => Promise<void>;
      bumpRehydrateSeq: () => void;
    },
  ) => Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number; updatedStacks: number }>>;
}

function makeSummary(): ArchiveSummary {
  return {
    archiveRootNfc: '/vault',
    archiveHash: 'hash-vault-1',
    totalFiles: 2,
    totalStacks: 2,
    unclassifiedCount: 0,
    cloudOnlyCount: 0,
    missingJpegCount: 0,
    years: ['2026'],
    mediums: [],
    eventKinds: [],
    indexedAt: 1_700_000_000_000,
  };
}

function makeFileRecord(shotKey: string, title: string): FileRecord {
  const fileNameNfc = `${path.basename(shotKey)}.jpg`;
  return {
    fileId: `file-${shotKey}`,
    rawFsPath: `${shotKey}.jpg`,
    canonicalNfcPath: `${shotKey}.jpg`,
    relativeNfcPath: `2026/${title}/${fileNameNfc}`,
    parentDirNfc: `/vault/2026/${title}`,
    logicalParentDirNfc: `/vault/2026/${title}`,
    fileNameNfc,
    extension: '.jpg',
    shotKey,
    assetRole: 'work_stack',
    imageRole: 'web',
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
  };
}

function makeEditableStack(shotKey: string, title: string): ImageStack {
  const file = makeFileRecord(shotKey, title);
  return {
    shotKey,
    baseName: path.basename(shotKey),
    displayTitle: title,
    logicalParentDirNfc: `/vault/2026/${title}`,
    relativeFolderNfc: `2026/${title}`,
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
      title,
      dimensionsRaw: null,
      shotVariant: 'crop',
      venue: null,
    },
    metadata: null,
  };
}

function makeHistoryContext(
  overrides: Partial<MetadataHistoryUiContext> = {},
): MetadataHistoryUiContext {
  const defaultStatus: MetadataHistoryStatus = {
    historySessionId: 'session-1',
    canUndo: false,
    canRedo: false,
    undoLabel: null,
    redoLabel: null,
    undoCommand: null,
    redoCommand: null,
    undoDepth: 0,
    redoDepth: 0,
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
    onBatchSaveStackMetadata:
      overrides.onBatchSaveStackMetadata ??
      (async () => ({ ok: true, data: { txId: 'tx-batch', updatedFiles: 2, updatedStacks: 2 } })),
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

describe('REL-3: batch save refusals and completeFirstRunIdentity IPC', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;
  let svc: ArchiveService;
  let caseCounter = 0;

  let viteServer: ViteDevServer;
  let detailsPanelMod: DetailsPanelModule;
  let appMod: AppModule;

  beforeAll(async () => {
    tmpRoot = createTempDir('teka-rel3-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
    expect(electronMock.exposed.has('teka')).toBe(true);
    expect(window.teka).toBe(electronMock.exposed.get('teka'));

    viteServer = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    detailsPanelMod = (await viteServer.ssrLoadModule(
      '/src/renderer/components/DetailsPanel.tsx',
    )) as unknown as DetailsPanelModule;
    appMod = (await viteServer.ssrLoadModule('/src/renderer/App.tsx')) as unknown as AppModule;
  });

  beforeEach(() => {
    caseCounter += 1;
    const caseDir = path.join(tmpRoot, `case-${caseCounter}`);
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(caseDir, 'cache'),
      configBaseDirOverride: path.join(caseDir, 'config'),
    });
    svc = new ArchiveService(platform, engine);
    electronMock.handlers.clear();
    registerIpcHandlers(svc, () => null);
  });

  afterEach(async () => {
    await svc.close();
  });

  afterAll(async () => {
    await viteServer?.close();
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  async function seedTwoWorkVault(name: string): Promise<{
    vaultDir: string;
    jpgA: string;
    jpgB: string;
  }> {
    const vaultDir = path.join(tmpRoot, `vault-${caseCounter}-${name}`);
    const dirA = path.join(vaultDir, '2026', '26_batch_a_80x100cm');
    const dirB = path.join(vaultDir, '2026', '26_batch_b_80x100cm');
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });

    const jpgA = path.join(dirA, '26_batch_a_80x100cm_master_crop.jpg');
    const jpgB = path.join(dirB, '26_batch_b_80x100cm_master_crop.jpg');
    fs.writeFileSync(jpgA, await makeJpegBuffer(80, 60));
    fs.writeFileSync(jpgB, await makeJpegBuffer(80, 60));
    return { vaultDir, jpgA, jpgB };
  }

  it('returns MetadataHistoryResult on IPC batchSaveStackMetadata for success, HISTORY_CORRUPT, HISTORY_FILE_MISSING, and HISTORY_UNSUPPORTED', async () => {
    const { vaultDir, jpgA } = await seedTwoWorkVault('batch-refusals');
    await window.teka.openArchive(vaultDir, { historyMode: 'reset' });

    const stacks = await window.teka.listStacks({});
    expect(stacks).toHaveLength(2);
    const shotKeys = stacks.map((s) => s.shotKey);

    // 1. Success returns typed MetadataHistorySuccess and pushes one undoable command.
    const okRes = await window.teka.batchSaveStackMetadata(shotKeys, {
      venue: 'Galeria A',
      city: 'Warszawa',
    });
    expect(okRes.ok).toBe(true);
    if (!okRes.ok) throw new Error(okRes.message);
    expect(okRes.data.updatedStacks).toBe(2);
    expect(okRes.data.updatedFiles).toBe(2);
    expect(okRes.data.txId.length).toBeGreaterThan(0);

    const statusAfterSave = await window.teka.getMetadataHistoryStatus();
    expect(statusAfterSave.canUndo).toBe(true);
    expect(statusAfterSave.undoLabel).toBe('Undo: Save 2 shots');

    // 2. Unmatched shotKeys returns HISTORY_UNSUPPORTED (does not throw).
    const emptyRes = await window.teka.batchSaveStackMetadata(['nonexistent-shot-key'], {
      venue: 'Galeria B',
    });
    expect(emptyRes).toMatchObject({
      ok: false,
      code: 'HISTORY_UNSUPPORTED',
    });

    // 3. Missing file on disk returns HISTORY_FILE_MISSING with affectedPaths (does not throw).
    fs.unlinkSync(jpgA);
    const missingRes = await window.teka.batchSaveStackMetadata(shotKeys, {
      venue: 'Galeria C',
    });
    expect(missingRes.ok).toBe(false);
    if (missingRes.ok) throw new Error('Expected HISTORY_FILE_MISSING refusal');
    expect(missingRes.code).toBe('HISTORY_FILE_MISSING');
    expect(missingRes.affectedPaths).toEqual([jpgA]);

    // 4. Corrupt journal row in ops.sqlite resolves (does not reject) with HISTORY_CORRUPT.
    const opsDbPath = path.join(path.dirname(svc.getDatabaseDiagnostics().dbPath), 'ops.sqlite');
    const ops = new OpsDb(opsDbPath);
    try {
      ops.db
        .prepare(
          `INSERT INTO journal_entries (
             schema_version, record_type, record_key, history_session_id,
             tx_id, document_id, timestamp, payload_json, self_digest
           ) VALUES (2, 'file', 'corrupt-key', NULL, NULL, NULL, '2026-12-03T10:00:00.000Z', '{not-valid-json', NULL)`,
        )
        .run();
    } finally {
      ops.close();
    }
    const corruptRes = await window.teka.batchSaveStackMetadata(shotKeys, {
      venue: 'Galeria D',
    });
    expect(corruptRes).toMatchObject({
      ok: false,
      code: 'HISTORY_CORRUPT',
      message: HISTORY_CORRUPT_SAVE_MESSAGE,
    });
    expect(corruptRes.ok ? '' : corruptRes.nextSteps.length).toBeGreaterThan(0);
  });

  it('feeds batch refusals into setHistoryRefusal and renders refusal + A2 retire UI in multi-select DetailsPanel', async () => {
    const refusal: MetadataHistoryRefusal = {
      ok: false,
      code: 'HISTORY_CORRUPT',
      message: HISTORY_CORRUPT_SAVE_MESSAGE,
      nextSteps: HISTORY_UNREADABLE_NEXT_STEP,
    };

    let capturedRefusal: MetadataHistoryRefusal | null = null;
    let dirtyCleared = 0;
    let viewsRefreshed = 0;
    let stacksRefreshed = 0;
    let historyStatusRefreshed = 0;
    let rehydrated = 0;

    const failedResult = await appMod.runBatchMetadataSaveCommand(
      ['shot-1', 'shot-2'],
      { venue: 'Galeria Test' },
      {
        batchSaveStackMetadata: async () => refusal,
        setHistoryRefusal: (r) => {
          capturedRefusal = r;
        },
        clearDirtyDraft: () => {
          dirtyCleared += 1;
        },
        refreshArchiveViews: async () => {
          viewsRefreshed += 1;
        },
        refreshStacks: async () => {
          stacksRefreshed += 1;
        },
        refreshMetadataHistoryStatus: async () => {
          historyStatusRefreshed += 1;
        },
        bumpRehydrateSeq: () => {
          rehydrated += 1;
        },
      },
    );

    expect(failedResult).toEqual(refusal);
    expect(capturedRefusal).toEqual(refusal);
    expect(historyStatusRefreshed).toBe(1);
    expect(dirtyCleared).toBe(0);
    expect(viewsRefreshed).toBe(0);
    expect(stacksRefreshed).toBe(0);
    expect(rehydrated).toBe(0);

    // A subsequent successful batch save clears refusal and refreshes views/stacks/history.
    const successResult = await appMod.runBatchMetadataSaveCommand(
      ['shot-1', 'shot-2'],
      { venue: 'Galeria OK' },
      {
        batchSaveStackMetadata: async () => ({
          ok: true,
          data: { txId: 'tx-ok', updatedFiles: 2, updatedStacks: 2 },
        }),
        setHistoryRefusal: (r) => {
          capturedRefusal = r;
        },
        clearDirtyDraft: () => {
          dirtyCleared += 1;
        },
        refreshArchiveViews: async () => {
          viewsRefreshed += 1;
        },
        refreshStacks: async () => {
          stacksRefreshed += 1;
        },
        refreshMetadataHistoryStatus: async () => {
          historyStatusRefreshed += 1;
        },
        bumpRehydrateSeq: () => {
          rehydrated += 1;
        },
      },
    );

    expect(successResult.ok).toBe(true);
    expect(capturedRefusal).toBeNull();
    expect(dirtyCleared).toBe(1);
    expect(viewsRefreshed).toBe(1);
    expect(stacksRefreshed).toBe(1);
    expect(historyStatusRefreshed).toBe(2);
    expect(rehydrated).toBe(1);

    // executeBatchSaveSubmit keeps batch inputs intact on refusal and clears on success.
    let resetCalls = 0;
    let statusNote: string | null = 'initial';
    const submitRefused = await detailsPanelMod.executeBatchSaveSubmit(
      ['shot-1', 'shot-2'],
      { venue: 'Galeria Refused' },
      {
        historyBatchSave: async () => refusal,
        fallbackBatchSave: async () => {
          throw new Error('Should not fall back when historyBatchSave exists');
        },
        resetForm: () => {
          resetCalls += 1;
        },
        setStatusNote: (note) => {
          statusNote = note;
        },
      },
    );
    expect(submitRefused).toEqual(refusal);
    expect(resetCalls).toBe(0);
    expect(statusNote).toBeNull();

    const submitOk = await detailsPanelMod.executeBatchSaveSubmit(
      ['shot-1', 'shot-2'],
      { venue: 'Galeria OK' },
      {
        historyBatchSave: async () => ({
          ok: true,
          data: { txId: 'tx-ok', updatedFiles: 2, updatedStacks: 2 },
        }),
        fallbackBatchSave: async () => {
          throw new Error('Should not fall back');
        },
        resetForm: () => {
          resetCalls += 1;
        },
        setStatusNote: (note) => {
          statusNote = note;
        },
      },
    );
    expect(submitOk?.ok).toBe(true);
    expect(resetCalls).toBe(1);
    expect(statusNote).toBe('Updated 2 stacks.');

    // Multi-select DetailsPanel SSR renders refusal banner and A2 retire button.
    const multiStacks = [
      makeEditableStack('/vault/2026/26_alpha/26_alpha_web', 'Alpha'),
      makeEditableStack('/vault/2026/26_beta/26_beta_web', 'Beta'),
    ];

    const corruptHtml = renderToStaticMarkup(
      React.createElement(
        detailsPanelMod.MetadataHistoryContext.Provider,
        { value: makeHistoryContext({ refusal }) },
        React.createElement(detailsPanelMod.DetailsPanel, {
          summary: makeSummary(),
          selectedStacks: multiStacks,
          allArtworks: [],
          onSaveStackMetadata: async () => {},
          onBatchSaveMetadata: async () => {},
        }),
      ),
    );
    expect(corruptHtml).toContain('2 Stacks Selected');
    expect(corruptHtml).toContain('data-testid="metadata-history-refusal"');
    expect(corruptHtml).not.toContain('HISTORY_CORRUPT');
    expect(corruptHtml).toContain(HISTORY_CORRUPT_SAVE_MESSAGE);

    const retirableRefusal: MetadataHistoryRefusal = {
      ok: false,
      code: 'HISTORY_CONFLICT',
      message: 'Target file changed outside TEKA.',
      nextSteps: 'Retire the conflicted entry to resume history.',
      commandTxId: 'tx-conflict-batch-1',
      affectedPaths: ['/vault/2026/26_alpha/26_alpha_web.jpg'],
    };
    const retireHtml = renderToStaticMarkup(
      React.createElement(
        detailsPanelMod.MetadataHistoryContext.Provider,
        { value: makeHistoryContext({ refusal: retirableRefusal }) },
        React.createElement(detailsPanelMod.DetailsPanel, {
          summary: makeSummary(),
          selectedStacks: multiStacks,
          allArtworks: [],
          onSaveStackMetadata: async () => {},
          onBatchSaveMetadata: async () => {},
        }),
      ),
    );
    expect(retireHtml).toContain('data-testid="metadata-history-refusal"');
    expect(retireHtml).toContain('data-testid="metadata-refusal-paths"');
    expect(retireHtml).toContain('/vault/2026/26_alpha/26_alpha_web.jpg');
    expect(retireHtml).toContain('data-testid="metadata-retire-conflict-btn"');
    expect(retireHtml).toContain('Skip this change');
  });

  it('validates and persists first-run identity via teka:completeFirstRunIdentity and surfaces exact errors via submitFirstRunIdentity', async () => {
    // 1. No vault open returns typed error without throwing over IPC.
    const noVaultRes = await window.teka.completeFirstRunIdentity({
      displayName: 'Katarzyna Kobro',
      role: 'artist',
    });
    expect(noVaultRes).toEqual({
      ok: false,
      error: 'Open a vault before setting its identity.',
    });

    // 2. Open an empty vault where first-run identity is required.
    const emptyVault = path.join(tmpRoot, `empty-vault-${caseCounter}`);
    fs.mkdirSync(emptyVault, { recursive: true });
    const added = await window.teka.addVault({ path: emptyVault, label: 'Studio Vault' });
    expect(added.identityStatus?.needsFirstRunIdentity).toBe(true);

    const profileJsonPath = path.join(emptyVault, '.teka', 'profile.json');
    expect(fs.existsSync(profileJsonPath)).toBe(false);

    // 3. Invalid role fails validation cleanly; .teka/profile.json stays absent.
    const badRoleRes = await window.teka.completeFirstRunIdentity({
      displayName: 'Katarzyna Kobro',
      role: 'admin' as unknown as UserRole,
    });
    expect(badRoleRes).toEqual({
      ok: false,
      error: 'Choose Artist, Curator or Gallerist.',
    });
    expect(fs.existsSync(profileJsonPath)).toBe(false);

    // 4. Renderer submitFirstRunIdentity surfaces the exact role error (no IPC wrapper noise)
    //    and leaves the fresh vault uninitialized.
    await expect(
      appMod.submitFirstRunIdentity(
        { displayName: 'Katarzyna Kobro', role: 'admin' as unknown as UserRole },
        (input) => window.teka.completeFirstRunIdentity(input),
      ),
    ).rejects.toThrow(/^Choose Artist, Curator or Gallerist\.$/);
    expect(fs.existsSync(profileJsonPath)).toBe(false);

    // 5. First valid submission via submitFirstRunIdentity -> IPC persists .teka/profile.json.
    const completedStatus = await appMod.submitFirstRunIdentity(
      { displayName: '  Katarzyna Kobro  ', role: 'artist' },
      (input) => window.teka.completeFirstRunIdentity(input),
    );
    expect(completedStatus).toMatchObject({
      hasVaultProfile: true,
      isEmptyVault: true,
      needsFirstRunIdentity: false,
      profile: { displayName: 'Katarzyna Kobro', role: 'artist' },
    });
    expect(fs.existsSync(profileJsonPath)).toBe(true);

    // First run never renames the artist: the stored artistName stays empty rather than
    // being seeded with the display name.
    const storedProfile = JSON.parse(fs.readFileSync(profileJsonPath, 'utf8')) as {
      artistProfile: { artistName: string };
    };
    expect(storedProfile.artistProfile.artistName).toBe('');
  });

  it('persists the TEKA placeholder for blank displayName on fresh vaults via IPC and submitFirstRunIdentity without seeding artistName', async () => {
    const emptyVaultIpc = path.join(tmpRoot, `empty-vault-blank-ipc-${caseCounter}`);
    fs.mkdirSync(emptyVaultIpc, { recursive: true });
    const addedIpc = await window.teka.addVault({ path: emptyVaultIpc, label: 'Blank IPC Vault' });
    expect(addedIpc.identityStatus?.needsFirstRunIdentity).toBe(true);

    const profileJsonIpc = path.join(emptyVaultIpc, '.teka', 'profile.json');
    expect(fs.existsSync(profileJsonIpc)).toBe(false);

    const blankRes = await window.teka.completeFirstRunIdentity({
      displayName: '   ',
      role: 'artist',
    });
    expect(blankRes).toMatchObject({
      ok: true,
      status: {
        hasVaultProfile: true,
        isEmptyVault: true,
        needsFirstRunIdentity: false,
        profile: { displayName: 'TEKA', role: 'artist' },
      },
    });
    expect(fs.existsSync(profileJsonIpc)).toBe(true);
    const storedIpc = JSON.parse(fs.readFileSync(profileJsonIpc, 'utf8')) as {
      artistProfile: { artistName: string };
    };
    expect(storedIpc.artistProfile.artistName).toBe('');

    const emptyVaultSubmit = path.join(tmpRoot, `empty-vault-blank-submit-${caseCounter}`);
    fs.mkdirSync(emptyVaultSubmit, { recursive: true });
    const addedSubmit = await window.teka.addVault({
      path: emptyVaultSubmit,
      label: 'Blank Submit Vault',
    });
    expect(addedSubmit.identityStatus?.needsFirstRunIdentity).toBe(true);

    const profileJsonSubmit = path.join(emptyVaultSubmit, '.teka', 'profile.json');
    expect(fs.existsSync(profileJsonSubmit)).toBe(false);

    const blankStatus = await appMod.submitFirstRunIdentity(
      { displayName: '   ', role: 'artist' },
      (input) => window.teka.completeFirstRunIdentity(input),
    );
    expect(blankStatus).toMatchObject({
      hasVaultProfile: true,
      isEmptyVault: true,
      needsFirstRunIdentity: false,
      profile: { displayName: 'TEKA', role: 'artist' },
    });
    expect(fs.existsSync(profileJsonSubmit)).toBe(true);
    const storedSubmit = JSON.parse(fs.readFileSync(profileJsonSubmit, 'utf8')) as {
      artistProfile: { artistName: string };
    };
    expect(storedSubmit.artistProfile.artistName).toBe('');
  });

  it('persists optional Q3 archive defaults and normalized representedGalleries via completeFirstRunIdentity without displayName', async () => {
    const vaultDir = path.join(tmpRoot, `empty-vault-q3-defaults-${caseCounter}`);
    fs.mkdirSync(vaultDir, { recursive: true });
    const added = await window.teka.addVault({ path: vaultDir, label: 'Q3 Defaults Vault' });
    expect(added.identityStatus?.needsFirstRunIdentity).toBe(true);

    const profileJsonPath = path.join(vaultDir, '.teka', 'profile.json');
    expect(fs.existsSync(profileJsonPath)).toBe(false);

    const res = await window.teka.completeFirstRunIdentity({
      role: 'artist',
      artistName: '  Katarzyna Kobro  ',
      defaultTypes: ['  Painting ', 'sculpture', 'painting'],
      defaultMedia: ['  oil on canvas  ', 'Oil on Canvas'],
      defaultCity: '  Warsaw  ',
      defaultCountry: '  Poland  ',
      defaultCopyright: '  © Katarzyna Kobro  ',
      defaultCreditLine: '  Photo: Studio Kobro  ',
      defaultPhotographer: '  Jan Kowalski  ',
      representedGalleries: [
        '  Iolas   Gallery ',
        'iolas gallery',
        '   ',
        'Alfred Schmela',
        'ALFRED SCHMELA',
      ],
    });

    expect(res).toMatchObject({
      ok: true,
      status: {
        hasVaultProfile: true,
        isEmptyVault: true,
        needsFirstRunIdentity: false,
        profile: { displayName: 'TEKA', role: 'artist' },
      },
    });

    const artistProfile = await window.teka.getArtistProfile();
    expect(artistProfile).toMatchObject({
      artistName: 'Katarzyna Kobro',
      defaultTypes: ['painting', 'sculpture'],
      defaultMedia: ['oil on canvas'],
      defaultMedium: 'oil on canvas',
      defaultCity: 'Warsaw',
      defaultCountry: 'Poland',
      defaultCopyright: '© Katarzyna Kobro',
      defaultCreditLine: 'Photo: Studio Kobro',
      defaultPhotographer: 'Jan Kowalski',
      representedGalleries: ['Iolas Gallery', 'Alfred Schmela'],
    });

    const ingestDefaults = await window.teka.getIngestDefaults();
    expect(ingestDefaults).toMatchObject({
      defaultTypes: ['painting', 'sculpture'],
      defaultMedia: ['oil on canvas'],
      defaultCreditLine: 'Photo: Studio Kobro',
      creditTemplate: 'Photo: Studio Kobro',
      defaultPhotographer: 'Jan Kowalski',
    });

    expect(fs.existsSync(profileJsonPath)).toBe(true);
    const stored = JSON.parse(fs.readFileSync(profileJsonPath, 'utf8')) as {
      displayName: string;
      role: string;
      artistProfile: Record<string, unknown>;
    };
    expect(stored.displayName).toBe('TEKA');
    expect(stored.role).toBe('artist');
    expect(stored.artistProfile).toMatchObject({
      artistName: 'Katarzyna Kobro',
      defaultTypes: ['painting', 'sculpture'],
      defaultMedia: ['oil on canvas'],
      defaultMedium: 'oil on canvas',
      defaultCity: 'Warsaw',
      defaultCountry: 'Poland',
      defaultCopyright: '© Katarzyna Kobro',
      defaultCreditLine: 'Photo: Studio Kobro',
      defaultPhotographer: 'Jan Kowalski',
      representedGalleries: ['Iolas Gallery', 'Alfred Schmela'],
    });
  });

  it('forwards optional Q3 archive defaults and representedGalleries via submitFirstRunIdentity and ignores malformed non-array representedGalleries', async () => {
    const validVault = path.join(tmpRoot, `empty-vault-submit-q3-${caseCounter}`);
    fs.mkdirSync(validVault, { recursive: true });
    const addedValid = await window.teka.addVault({ path: validVault, label: 'Submit Q3 Vault' });
    expect(addedValid.identityStatus?.needsFirstRunIdentity).toBe(true);

    const status = await appMod.submitFirstRunIdentity(
      {
        displayName: 'Studio',
        role: 'gallerist',
        artistName: '  Ada Nowak  ',
        defaultTypes: ['Installation', '  installation '],
        defaultMedia: ['  oil on canvas ', 'Oil on Canvas'],
        defaultCity: '  Kraków  ',
        defaultCountry: '  Poland  ',
        defaultCopyright: '  © Ada Nowak  ',
        defaultCreditLine: '  Courtesy of the artist  ',
        defaultPhotographer: '  Marek Lis  ',
        representedGalleries: ['  Dwan   Gallery  ', 'dwan gallery', 'Piktogram'],
      },
      (input) => window.teka.completeFirstRunIdentity(input),
    );
    expect(status).toMatchObject({
      hasVaultProfile: true,
      isEmptyVault: true,
      needsFirstRunIdentity: false,
      profile: { displayName: 'Studio', role: 'gallerist' },
    });

    const profile = await window.teka.getArtistProfile();
    expect(profile).toMatchObject({
      artistName: 'Ada Nowak',
      defaultTypes: ['installation'],
      defaultMedia: ['oil on canvas'],
      defaultMedium: 'oil on canvas',
      defaultCity: 'Kraków',
      defaultCountry: 'Poland',
      defaultCopyright: '© Ada Nowak',
      defaultCreditLine: 'Courtesy of the artist',
      defaultPhotographer: 'Marek Lis',
      representedGalleries: ['Dwan Gallery', 'Piktogram'],
    });
    expect(await window.teka.getIngestDefaults()).toMatchObject({
      defaultTypes: ['installation'],
      defaultMedia: ['oil on canvas'],
      defaultCreditLine: 'Courtesy of the artist',
      defaultPhotographer: 'Marek Lis',
    });

    // Malformed non-array representedGalleries passed over IPC is safely ignored without throwing.
    const malformedVault = path.join(tmpRoot, `empty-vault-malformed-galleries-${caseCounter}`);
    fs.mkdirSync(malformedVault, { recursive: true });
    await window.teka.addVault({ path: malformedVault, label: 'Malformed Galleries Vault' });

    const malformedStatus = await appMod.submitFirstRunIdentity(
      {
        role: 'artist',
        artistName: '  Ada Nowak  ',
        representedGalleries: 'Iolas Gallery' as unknown as string[],
      },
      (input) => window.teka.completeFirstRunIdentity(input),
    );
    expect(malformedStatus).toMatchObject({
      hasVaultProfile: true,
      isEmptyVault: true,
      needsFirstRunIdentity: false,
      profile: { displayName: 'TEKA', role: 'artist' },
    });

    const malformedProfile = await window.teka.getArtistProfile();
    expect(malformedProfile.artistName).toBe('Ada Nowak');
    expect(malformedProfile.representedGalleries).toEqual([]);

    const malformedStored = JSON.parse(
      fs.readFileSync(path.join(malformedVault, '.teka', 'profile.json'), 'utf8'),
    ) as { artistProfile: { artistName: string; representedGalleries: string[] } };
    expect(malformedStored.artistProfile.artistName).toBe('Ada Nowak');
    expect(malformedStored.artistProfile.representedGalleries).toEqual([]);
  });

  it('persists updated representedGalleries via saveArtistProfile over IPC and reads them back via getArtistProfile', async () => {
    const vaultDir = path.join(tmpRoot, `empty-vault-save-galleries-${caseCounter}`);
    fs.mkdirSync(vaultDir, { recursive: true });
    await window.teka.addVault({ path: vaultDir, label: 'Save Galleries Vault' });

    const initRes = await window.teka.completeFirstRunIdentity({
      role: 'artist',
      representedGalleries: ['Initial Gallery'],
    });
    expect(initRes.ok).toBe(true);

    const current = await window.teka.getArtistProfile();
    expect(current.representedGalleries).toEqual(['Initial Gallery']);

    const saved = await window.teka.saveArtistProfile({
      ...current,
      representedGalleries: ['  Gallery   One ', 'gallery one', '', 'Gallery Two'],
    });
    expect(saved.representedGalleries).toEqual(['Gallery One', 'Gallery Two']);

    const readBack = await window.teka.getArtistProfile();
    expect(readBack.representedGalleries).toEqual(['Gallery One', 'Gallery Two']);

    const stored = JSON.parse(
      fs.readFileSync(path.join(vaultDir, '.teka', 'profile.json'), 'utf8'),
    ) as { artistProfile: { representedGalleries: string[] } };
    expect(stored.artistProfile.representedGalleries).toEqual(['Gallery One', 'Gallery Two']);
  });
});
