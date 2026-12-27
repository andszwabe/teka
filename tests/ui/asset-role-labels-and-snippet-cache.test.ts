import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSET_ROLE_LABELS,
  ASSET_ROLE_ORDER,
  formatAssetRoleLabel,
  getAssetRoleBadgeLabel,
} from '../../src/shared/asset-roles';
import type {
  AppStage,
  ArchiveSummary,
  ArtworkFilter,
  ArtworkSummary,
  AssetRole,
  BatchMetadataPatch,
  DualLayerMetadata,
  EventFilter,
  FileRecord,
  ImageStack,
  PersonFilter,
  VenueFilter,
  ViewMode,
} from '../../src/shared/types';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface DetailsPanelModule {
  DetailsPanel: React.FC<{
    summary: ArchiveSummary | null;
    selectedStacks: ImageStack[];
    allArtworks: ArtworkSummary[];
    onSaveStackMetadata: (shotKey: string, metadata: DualLayerMetadata) => Promise<void>;
    onBatchSaveMetadata: (shotKeys: string[], patch: BatchMetadataPatch) => Promise<void>;
  }>;
}

interface TopBarProps {
  stage: AppStage;
  onStageChange: (stage: AppStage) => void;
  viewMode: ViewMode;
  summary: ArchiveSummary | null;
  search: string;
  onSearchChange: (val: string) => void;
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
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  loading: boolean;
}

interface TopBarModule {
  TopBar: React.FC<TopBarProps>;
}

interface ImageStackModule {
  ImageStack: React.FC<{
    stack: ImageStack;
    selected: boolean;
    textPreview?: string | null;
    onSelect: (e: React.MouseEvent) => void;
    onOpenLoupe: () => void;
  }>;
  clearTextSnippetCache: () => void;
  getTextSnippetCacheSize: () => number;
  buildTextSnippetCacheKey: (
    file: Pick<FileRecord, 'fileId' | 'stMtimeMs' | 'stSize'>,
  ) => string;
  loadCardTextSnippet: (
    file: Pick<FileRecord, 'fileId' | 'stMtimeMs' | 'stSize'>,
    readSnippet: (fileId: string) => Promise<{ content: string | null } | null | undefined>,
  ) => Promise<string | null>;
}

interface DescribeStageModule {
  DescribeStage: React.FC<{
    summary: ArchiveSummary | null;
    stacks: ImageStack[];
    selectedShotKeys: string[];
    onSelectShotKey: (shotKey: string) => void;
    allArtworks: ArtworkSummary[];
    hasActiveBrowseFilters: boolean;
    onClearBrowseFilters: () => void;
    onSaveStackMetadata: (shotKey: string, metadata: DualLayerMetadata) => Promise<void>;
    onBatchSaveMetadata: (shotKeys: string[], patch: BatchMetadataPatch) => Promise<void>;
    onRescan: () => Promise<void>;
    onRefresh: () => Promise<void>;
    onRevealFolder: (folderPathNfc: string) => void;
    onOpenArchive: () => void;
  }>;
}

interface AppModule {
  resetVaultRenderCaches: (clearSnippetCache?: () => void) => void;
  performArchiveRescan: (
    rescanArchive: () => Promise<ArchiveSummary | null>,
    onSummary: (nextSummary: ArchiveSummary) => Promise<void>,
    clearSnippetCache?: () => void,
  ) => Promise<ArchiveSummary | null>;
}

function makeSummary(): ArchiveSummary {
  return {
    archiveRootNfc: '/vaults/studio',
    archiveHash: 'hash-studio-1',
    totalFiles: 12,
    totalStacks: 6,
    unclassifiedCount: 1,
    cloudOnlyCount: 0,
    missingJpegCount: 0,
    years: ['2025'],
    mediums: ['oil on canvas'],
    eventKinds: ['gallery'],
    artworkTypes: ['painting'],
    indexedAt: 1_700_000_000_000,
  };
}

function makeFileRecord(overrides: Partial<FileRecord> = {}): FileRecord {
  const shotKey = overrides.shotKey ?? '/vault/2026/26_alpha/26_alpha_web';
  const ext = overrides.extension ?? '.jpg';
  const fileNameNfc = overrides.fileNameNfc ?? `26_alpha_web${ext}`;
  return {
    fileId: overrides.fileId ?? 'file-1',
    rawFsPath: `${shotKey}${ext}`,
    canonicalNfcPath: `${shotKey}${ext}`,
    relativeNfcPath: overrides.relativeNfcPath ?? `2026/26_alpha/${fileNameNfc}`,
    parentDirNfc: '/vault/2026/26_alpha',
    logicalParentDirNfc: '/vault/2026/26_alpha',
    fileNameNfc,
    extension: ext,
    shotKey,
    assetRole: overrides.assetRole ?? 'work_stack',
    imageRole: overrides.imageRole ?? 'web',
    stDev: 1,
    stIno: 1,
    stSize: overrides.stSize ?? 2048,
    stMtimeMs: overrides.stMtimeMs ?? 1_700_000_000_000,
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

function makeStackForRole(
  assetRole: AssetRole,
  options: { previewFile?: FileRecord | null; extension?: string; baseName?: string } = {},
): ImageStack {
  const baseName = options.baseName ?? `item_${assetRole}`;
  const shotKey = `/vault/2026/${baseName}`;
  const extension = options.extension ?? (assetRole === 'accompanying_text' ? '.pdf' : '.jpg');
  const file = makeFileRecord({
    fileId: `file-${baseName}`,
    shotKey,
    assetRole,
    imageRole: assetRole === 'accompanying_text' ? 'other' : 'web',
    extension,
    fileNameNfc: `${baseName}${extension}`,
    relativeNfcPath: `2026/${baseName}${extension}`,
  });
  const previewFile =
    options.previewFile !== undefined
      ? options.previewFile
      : assetRole === 'accompanying_text'
        ? null
        : file;
  return {
    shotKey,
    baseName,
    displayTitle: `Title ${assetRole}`,
    logicalParentDirNfc: '/vault/2026',
    relativeFolderNfc: '2026',
    year: '2026',
    assetRole,
    files: [file],
    previewFile,
    hasJpeg: extension === '.jpg',
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    totalSizeBytes: 2048,
    latestMtimeMs: 1_700_000_000_000,
    parsed: {
      year: '2026',
      title: `Title ${assetRole}`,
      dimensionsRaw: null,
      shotVariant: null,
      venue: null,
    },
    metadata: null,
  };
}

describe('REL-1: canonical asset-role labels and text snippet cache invalidation', () => {
  const globalWithWindow = globalThis as { window?: unknown };
  let previousWindow: unknown;
  let server: ViteDevServer | undefined;
  let detailsPanelMod: DetailsPanelModule;
  let topBarMod: TopBarModule;
  let imageStackMod: ImageStackModule;
  let describeStageMod: DescribeStageModule;
  let appMod: AppModule;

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
    topBarMod = (await server.ssrLoadModule(
      '/src/renderer/components/TopBar.tsx',
    )) as unknown as TopBarModule;
    imageStackMod = (await server.ssrLoadModule(
      '/src/renderer/components/ImageStack.tsx',
    )) as unknown as ImageStackModule;
    describeStageMod = (await server.ssrLoadModule(
      '/src/renderer/components/DescribeStage.tsx',
    )) as unknown as DescribeStageModule;
    appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as AppModule;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    previousWindow = globalWithWindow.window;
    globalWithWindow.window = {};
    imageStackMod.clearTextSnippetCache();
  });

  afterEach(() => {
    imageStackMod.clearTextSnippetCache();
    if (previousWindow === undefined) {
      delete globalWithWindow.window;
    } else {
      globalWithWindow.window = previousWindow;
    }
  });

  describe('canonical asset-role label map', () => {
    it('defines short and long labels for every AssetRole and defaults formatAssetRoleLabel to long', () => {
      expect(ASSET_ROLE_ORDER).toEqual([
        'work_stack',
        'exhibition_view',
        'other',
        'unclassified_media',
        'accompanying_text',
        'sync_conflict',
      ]);
      expect(ASSET_ROLE_LABELS).toEqual({
        work_stack: { short: 'Artwork', long: 'Artwork' },
        exhibition_view: { short: 'Event View', long: 'Event View' },
        other: { short: 'Other', long: 'Other' },
        unclassified_media: { short: 'Unclassified', long: 'Unclassified' },
        accompanying_text: { short: 'Text', long: 'Accompanying Text' },
        sync_conflict: { short: 'Conflict copy', long: 'Conflict copy' },
      });
      for (const role of ASSET_ROLE_ORDER) {
        expect(formatAssetRoleLabel(role)).toBe(ASSET_ROLE_LABELS[role].long);
        expect(formatAssetRoleLabel(role, 'short')).toBe(ASSET_ROLE_LABELS[role].short);
      }
      expect(getAssetRoleBadgeLabel('work_stack')).toBeNull();
      expect(getAssetRoleBadgeLabel('exhibition_view')).toBeNull();
      expect(getAssetRoleBadgeLabel('other')).toBe('Other');
      expect(getAssetRoleBadgeLabel('unclassified_media')).toBe('Unclassified');
      expect(getAssetRoleBadgeLabel('accompanying_text')).toBe('Text');
      expect(getAssetRoleBadgeLabel('sync_conflict')).toBe('Conflict copy');
    });
  });

  describe('all four UI consumers render canonical labels', () => {
    it('DetailsPanel renders the canonical long label for every AssetRole', () => {
      const summary = makeSummary();
      for (const role of ASSET_ROLE_ORDER) {
        const html = renderToStaticMarkup(
          React.createElement(detailsPanelMod.DetailsPanel, {
            summary,
            selectedStacks: [makeStackForRole(role)],
            allArtworks: [],
            onSaveStackMetadata: async () => {},
            onBatchSaveMetadata: async () => {},
          }),
        );
        expect(html).toContain(formatAssetRoleLabel(role, 'long'));
      }
    });

    it('TopBar renders the canonical short label for every AssetRole in the type filter', () => {
      const html = renderToStaticMarkup(
        React.createElement(topBarMod.TopBar, {
          stage: 'browse',
          onStageChange: () => {},
          viewMode: 'folders',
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
        }),
      );
      const selectMatch = html.match(/<select[^>]*aria-label="Filter by type"[^>]*>([\s\S]*?)<\/select>/);
      expect(selectMatch).not.toBeNull();
      const selectBody = selectMatch?.[1] ?? '';
      expect(selectBody).toMatch(/<option value="all"[^>]*>All Types<\/option>/);
      for (const role of ASSET_ROLE_ORDER) {
        expect(selectBody).toContain(
          `<option value="${role}">${formatAssetRoleLabel(role, 'short')}</option>`,
        );
      }
    });

    it('ImageStack renders canonical short badges and Accompanying Text fallback', () => {
      for (const role of ASSET_ROLE_ORDER) {
        const html = renderToStaticMarkup(
          React.createElement(imageStackMod.ImageStack, {
            stack: makeStackForRole(role),
            selected: false,
            onSelect: () => {},
            onOpenLoupe: () => {},
          }),
        );
        const badge = getAssetRoleBadgeLabel(role);
        if (badge) {
          expect(html).toContain(`>${badge}<`);
        } else {
          expect(html).not.toContain(`>${ASSET_ROLE_LABELS[role].short}<`);
        }
      }

      const pdfHtml = renderToStaticMarkup(
        React.createElement(imageStackMod.ImageStack, {
          stack: makeStackForRole('accompanying_text', { previewFile: null, extension: '.pdf' }),
          selected: false,
          onSelect: () => {},
          onOpenLoupe: () => {},
        }),
      );
      expect(pdfHtml).toContain(`>${formatAssetRoleLabel('accompanying_text', 'long')}<`);
      expect(pdfHtml).not.toContain('>Document<');
    });

    it('DescribeStage renders canonical Accompanying Text label for previewless text documents', () => {
      const stack = makeStackForRole('accompanying_text', {
        previewFile: null,
        extension: '.pdf',
      });
      const html = renderToStaticMarkup(
        React.createElement(describeStageMod.DescribeStage, {
          summary: makeSummary(),
          stacks: [stack],
          selectedShotKeys: [stack.shotKey],
          onSelectShotKey: () => {},
          allArtworks: [],
          hasActiveBrowseFilters: false,
          onClearBrowseFilters: () => {},
          onSaveStackMetadata: async () => {},
          onBatchSaveMetadata: async () => {},
          onRescan: async () => {},
          onRefresh: async () => {},
          onRevealFolder: () => {},
          onOpenArchive: () => {},
        }),
      );
      expect(html).toContain(`>${formatAssetRoleLabel('accompanying_text', 'long')}<`);
      expect(html).not.toContain('Accompanying Text Document');
    });
  });

  describe('text snippet cache invalidation and App lifecycle wiring', () => {
    it('caches snippets on first load and re-reads updated content after clearTextSnippetCache()', async () => {
      const file = makeFileRecord({
        fileId: 'txt-1',
        extension: '.txt',
        assetRole: 'accompanying_text',
        imageRole: 'other',
        stMtimeMs: 1_700_000_000_000,
        stSize: 42,
      });
      const readSnippet = vi
        .fn<(fileId: string) => Promise<{ content: string | null }>>()
        .mockResolvedValueOnce({ content: 'First vault note' })
        .mockResolvedValueOnce({ content: 'Second vault note' });

      expect(imageStackMod.getTextSnippetCacheSize()).toBe(0);
      await expect(imageStackMod.loadCardTextSnippet(file, readSnippet)).resolves.toBe(
        'First vault note',
      );
      expect(imageStackMod.getTextSnippetCacheSize()).toBe(1);
      expect(readSnippet).toHaveBeenCalledTimes(1);

      // Cached hit does not invoke IPC again.
      await expect(imageStackMod.loadCardTextSnippet(file, readSnippet)).resolves.toBe(
        'First vault note',
      );
      expect(readSnippet).toHaveBeenCalledTimes(1);

      imageStackMod.clearTextSnippetCache();
      expect(imageStackMod.getTextSnippetCacheSize()).toBe(0);

      await expect(imageStackMod.loadCardTextSnippet(file, readSnippet)).resolves.toBe(
        'Second vault note',
      );
      expect(readSnippet).toHaveBeenCalledTimes(2);
    });

    it('drops in-flight snippet responses if clearTextSnippetCache() runs before read resolves', async () => {
      const file = makeFileRecord({
        fileId: 'txt-race',
        extension: '.md',
        assetRole: 'accompanying_text',
        imageRole: 'other',
      });
      let resolvePending!: (value: { content: string | null }) => void;
      const pending = new Promise<{ content: string | null }>((resolve) => {
        resolvePending = resolve;
      });
      const readSnippet = vi
        .fn<(fileId: string) => Promise<{ content: string | null }>>()
        .mockReturnValueOnce(pending)
        .mockResolvedValueOnce({ content: 'Fresh after clear' });

      const inFlightPromise = imageStackMod.loadCardTextSnippet(file, readSnippet);
      imageStackMod.clearTextSnippetCache();
      resolvePending({ content: 'Stale before switch' });

      await expect(inFlightPromise).resolves.toBe('Stale before switch');
      expect(imageStackMod.getTextSnippetCacheSize()).toBe(0);

      await expect(imageStackMod.loadCardTextSnippet(file, readSnippet)).resolves.toBe(
        'Fresh after clear',
      );
      expect(readSnippet).toHaveBeenCalledTimes(2);
    });

    it('App.resetVaultRenderCaches clears ImageStack textSnippetCache for vault open/switch/remove', async () => {
      const file = makeFileRecord({
        fileId: 'txt-vault',
        extension: '.txt',
        assetRole: 'accompanying_text',
        imageRole: 'other',
      });
      const readSnippet = vi
        .fn<(fileId: string) => Promise<{ content: string | null }>>()
        .mockResolvedValueOnce({ content: 'Vault A snippet' })
        .mockResolvedValueOnce({ content: 'Vault B snippet' });

      await expect(imageStackMod.loadCardTextSnippet(file, readSnippet)).resolves.toBe(
        'Vault A snippet',
      );
      expect(imageStackMod.getTextSnippetCacheSize()).toBe(1);

      appMod.resetVaultRenderCaches();
      expect(imageStackMod.getTextSnippetCacheSize()).toBe(0);

      await expect(imageStackMod.loadCardTextSnippet(file, readSnippet)).resolves.toBe(
        'Vault B snippet',
      );
      expect(readSnippet).toHaveBeenCalledTimes(2);
    });

    it('App.performArchiveRescan clears ImageStack textSnippetCache before refreshing views when rescan returns a summary', async () => {
      const file = makeFileRecord({
        fileId: 'txt-rescan',
        extension: '.txt',
        assetRole: 'accompanying_text',
        imageRole: 'other',
      });
      const readSnippet = vi
        .fn<(fileId: string) => Promise<{ content: string | null }>>()
        .mockResolvedValue({ content: 'Cached before rescan' });

      await imageStackMod.loadCardTextSnippet(file, readSnippet);
      expect(imageStackMod.getTextSnippetCacheSize()).toBe(1);

      // No-op rescan (null summary) keeps cache untouched and does not invoke onSummary.
      const onSummaryNull = vi.fn(async () => {});
      await expect(
        appMod.performArchiveRescan(async () => null, onSummaryNull),
      ).resolves.toBeNull();
      expect(onSummaryNull).not.toHaveBeenCalled();
      expect(imageStackMod.getTextSnippetCacheSize()).toBe(1);

      // Completed rescan clears cache BEFORE onSummary runs.
      const nextSummary = makeSummary();
      let cacheSizeDuringRefresh = -1;
      const onSummary = vi.fn(async () => {
        cacheSizeDuringRefresh = imageStackMod.getTextSnippetCacheSize();
      });

      await expect(
        appMod.performArchiveRescan(async () => nextSummary, onSummary),
      ).resolves.toEqual(nextSummary);
      expect(onSummary).toHaveBeenCalledWith(nextSummary);
      expect(cacheSizeDuringRefresh).toBe(0);
      expect(imageStackMod.getTextSnippetCacheSize()).toBe(0);
    });
  });
});
