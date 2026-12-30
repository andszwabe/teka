import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TekaApi } from '../../src/shared/ipc';
import type {
  ArtworkDetail,
  ArtworkSummary,
  AssetRole,
  DualLayerMetadata,
  FileRecord,
  ImageStack as ImageStackModel,
} from '../../src/shared/types';

declare const window: { teka: TekaApi };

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
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { registerIpcHandlers } from '../../src/electron/ipc-handlers';
import '../../src/electron/preload';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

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
    onReorderShots?: (orderedShotKeys: string[]) => Promise<void>;
    gridColumns: number;
    onAdjustGridColumns: (delta: number) => void;
    showStackIndicators?: boolean;
    headingTitle: string;
    headingSubtitle: string;
  }>;
  computeReorderedShotKeys: (
    currentKeys: readonly string[],
    sourceKey: string,
    targetKey: string,
  ) => string[] | null;
  applyShotOrder: (
    stacks: readonly ImageStackModel[],
    orderedKeys: readonly string[] | null,
  ) => ImageStackModel[];
}

function makeFileRecord(overrides: Partial<FileRecord> = {}): FileRecord {
  const fileNameNfc = overrides.fileNameNfc ?? '2026_nocturne_crop.jpg';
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
    baseName: overrides.baseName ?? '2026_nocturne',
    displayTitle: overrides.displayTitle ?? 'Nocturne',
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
      title: 'Nocturne',
      dimensionsRaw: null,
      shotVariant: null,
      venue: null,
    },
    metadata: null,
    ...overrides,
  };
}

function makeArtworkSummary(
  overrides: Partial<ArtworkSummary> = {},
  thumbnailFile: FileRecord | null = null,
): ArtworkSummary {
  return {
    artworkInvNo: 'TK-26-D001',
    title: 'Nocturne',
    creator: 'Katarzyna Kobro',
    year: '2026',
    dimensionsRaw: '100 × 120 cm',
    heightCm: 100,
    widthCm: 120,
    depthCm: null,
    medium: 'oil on canvas',
    copyright: '© Katarzyna Kobro',
    stackCount: 2,
    folderPathNfc: '/vault/2026/nocturne',
    thumbnailFile,
    thumbnailVariant: 'crop',
    ...overrides,
  };
}

describe('P6-2 drag-to-reorder artwork shots', () => {
  let server: ViteDevServer;
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;
  const openedServices: ArchiveService[] = [];
  let artworksViewMod: ArtworksViewModule;

  beforeAll(async () => {
    tmpRoot = createTempDir('teka-p6-2-stack-order-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
    expect(electronMock.exposed.has('teka')).toBe(true);
    expect(window.teka).toBe(electronMock.exposed.get('teka'));

    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    artworksViewMod = (await server.ssrLoadModule(
      '/src/renderer/components/ArtworksView.tsx',
    )) as unknown as ArtworksViewModule;
  });

  afterEach(async () => {
    electronMock.handlers.clear();
    for (const svc of openedServices.splice(0)) {
      await svc.close();
    }
  });

  afterAll(async () => {
    await server?.close();
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('computes and applies shot reordering cleanly via pure helpers', () => {
    const { computeReorderedShotKeys, applyShotOrder } = artworksViewMod;

    // Move forward and backward across 3 items
    expect(computeReorderedShotKeys(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a']);
    expect(computeReorderedShotKeys(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);

    // Swap 2 items in both directions
    expect(computeReorderedShotKeys(['a', 'b'], 'a', 'b')).toEqual(['b', 'a']);
    expect(computeReorderedShotKeys(['a', 'b'], 'b', 'a')).toEqual(['b', 'a']);

    // Self-drop and missing keys return null
    expect(computeReorderedShotKeys(['a', 'b', 'c'], 'b', 'b')).toBeNull();
    expect(computeReorderedShotKeys(['a', 'b', 'c'], 'missing', 'a')).toBeNull();
    expect(computeReorderedShotKeys(['a', 'b', 'c'], 'a', 'missing')).toBeNull();

    // applyShotOrder orders known keys, ignores unknown keys, appends unreferenced stacks
    const stackA = makeStack({ shotKey: 'a', displayTitle: 'A' });
    const stackB = makeStack({ shotKey: 'b', displayTitle: 'B' });
    const stackC = makeStack({ shotKey: 'c', displayTitle: 'C' });
    const input = [stackA, stackB, stackC];

    const reordered = applyShotOrder(input, ['c', 'unknown', 'a', 'c']);
    expect(reordered.map((s) => s.shotKey)).toEqual(['c', 'a', 'b']);

    // Returns a shallow copy when orderedKeys is null
    const unchanged = applyShotOrder(input, null);
    expect(unchanged).not.toBe(input);
    expect(unchanged).toEqual(input);
  });

  it('renders drag attributes on artwork shots only when reorderable (>1 shot + callback)', () => {
    const { ArtworksView } = artworksViewMod;

    const cropFile = makeFileRecord({
      fileId: 'file-crop',
      fileNameNfc: '26_nocturne_100x120cm_crop.jpg',
      shotKey: 'shot-crop',
    });
    const wallFile = makeFileRecord({
      fileId: 'file-wall',
      fileNameNfc: '26_nocturne_100x120cm_wall.jpg',
      shotKey: 'shot-wall',
    });
    const eventFile = makeFileRecord({
      fileId: 'file-event',
      fileNameNfc: '26_exhibition_view_01.jpg',
      shotKey: 'shot-event',
      assetRole: 'exhibition_view',
    });

    const shotCrop = makeStack({
      shotKey: 'shot-crop',
      displayTitle: 'Nocturne (Crop)',
      stackOrder: 1,
      files: [cropFile],
      previewFile: cropFile,
    });
    const shotWall = makeStack({
      shotKey: 'shot-wall',
      displayTitle: 'Nocturne (Wall)',
      stackOrder: 2,
      files: [wallFile],
      previewFile: wallFile,
    });
    const shotEvent = makeStack({
      shotKey: 'shot-event',
      displayTitle: 'Exhibition View 01',
      assetRole: 'exhibition_view',
      files: [eventFile],
      previewFile: eventFile,
    });

    const artwork = makeArtworkSummary({ stackCount: 2 }, cropFile);
    const detail: ArtworkDetail = {
      artwork,
      shotsByVariant: {
        crop: [shotCrop],
        wall: [shotWall],
        view: [],
        detail: [],
        angle: [],
        verso: [],
        other: [],
      },
      artworkShots: [shotCrop, shotWall],
      eventImages: [shotEvent],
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
        onReorderShots: async () => {},
        gridColumns: 4,
        onAdjustGridColumns: () => {},
        headingTitle: 'Artworks',
        headingSubtitle: 'Studio',
      }),
    );

    const shotsSection =
      html.match(/<section[^>]*data-testid="artwork-detail-shots"[\s\S]*?<\/section>/)?.[0] ?? '';
    const eventSection =
      html.match(
        /<section[^>]*data-testid="artwork-detail-event-images"[\s\S]*?<\/section>/,
      )?.[0] ?? '';

    expect(shotsSection).not.toBe('');
    expect(shotsSection).toMatch(/<h2[^>]*>Images<\/h2>/);
    expect(shotsSection).toContain('data-testid="artwork-reorder-hint"');
    expect(shotsSection).toContain('Drag to reorder');
    expect(shotsSection.match(/draggable="true"/g)).toHaveLength(2);
    expect(shotsSection).toContain('data-shot-key="shot-crop"');
    expect(shotsSection).toContain('data-stack-order="1"');
    expect(shotsSection).toContain('data-shot-key="shot-wall"');
    expect(shotsSection).toContain('data-stack-order="2"');
    expect(shotsSection.match(/data-testid="stack-drag-handle"/g)).toHaveLength(2);
    expect(shotsSection).toMatch(/<img[^>]*draggable="false"/);
    expect(shotsSection).toContain('border-0');
    expect(shotsSection).toContain('overflow-visible');
    expect(shotsSection).toContain('max-w-full max-h-full object-contain');
    expect(shotsSection).toContain('var(--thumb-radius)');
    expect(shotsSection).toContain('var(--thumb-shadow)');
    const dragHandleMatch = shotsSection.match(/<span\b[^>]*data-testid="stack-drag-handle"[^>]*>/i);
    expect(dragHandleMatch).not.toBeNull();
    expect(dragHandleMatch![0]).toContain('group-hover:opacity-100');
    expect(dragHandleMatch![0]).toContain('group-focus:opacity-100');
    expect(dragHandleMatch![0]).toContain('group-focus-within:opacity-100');

    // Event images section must NOT be draggable or show drag handles
    expect(eventSection).not.toBe('');
    expect(eventSection).toContain('data-shot-key="shot-event"');
    expect(eventSection).not.toContain('draggable="true"');
    expect(eventSection).not.toContain('data-testid="stack-drag-handle"');

    // Guard 1: Only 1 artwork shot with onReorderShots -> not draggable, no hint
    const singleShotDetail: ArtworkDetail = {
      ...detail,
      artwork: makeArtworkSummary({ stackCount: 1 }, cropFile),
      shotsByVariant: {
        ...detail.shotsByVariant,
        wall: [],
      },
      artworkShots: [shotCrop],
      eventImages: [],
    };
    const singleShotHtml = renderToStaticMarkup(
      React.createElement(ArtworksView, {
        artworks: [singleShotDetail.artwork],
        detail: singleShotDetail,
        selectedShotKeys: [],
        onSelectArtwork: () => {},
        onOpenEvent: () => {},
        onSelectStack: () => {},
        onOpenLoupe: () => {},
        onReorderShots: async () => {},
        gridColumns: 4,
        onAdjustGridColumns: () => {},
        headingTitle: 'Artworks',
        headingSubtitle: 'Studio',
      }),
    );
    expect(singleShotHtml).not.toContain('draggable="true"');
    expect(singleShotHtml).not.toContain('data-testid="artwork-reorder-hint"');
    expect(singleShotHtml).not.toContain('data-testid="stack-drag-handle"');

    // Guard 2: 2 artwork shots without onReorderShots -> not draggable, no hint
    const noCallbackHtml = renderToStaticMarkup(
      React.createElement(ArtworksView, {
        artworks: [artwork],
        detail: { ...detail, eventImages: [] },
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
    expect(noCallbackHtml).not.toContain('draggable="true"');
    expect(noCallbackHtml).not.toContain('data-testid="artwork-reorder-hint"');
    expect(noCallbackHtml).not.toContain('data-testid="stack-drag-handle"');
  });

  it(
    'persists reorderStacks over IPC across cache wipes without writing to any photo',
    async () => {
      const archiveDir = path.join(tmpRoot, 'e2e-archive');
      const cacheDir = path.join(tmpRoot, 'e2e-cache');
      const configDir = path.join(tmpRoot, 'e2e-config');
      const workDir = path.join(archiveDir, '2026', '26_nocturne_100x120cm');
      fs.mkdirSync(workDir, { recursive: true });

      const cropPath = path.join(workDir, '26_nocturne_100x120cm_crop.jpg');
      const wallPath = path.join(workDir, '26_nocturne_100x120cm_wall.jpg');
      const detailPath = path.join(workDir, '26_nocturne_100x120cm_detail_01.jpg');

      fs.writeFileSync(cropPath, await makeJpegBuffer(120, 90, { r: 180, g: 60, b: 45 }));
      fs.writeFileSync(wallPath, await makeJpegBuffer(120, 90, { r: 50, g: 135, b: 95 }));
      fs.writeFileSync(detailPath, await makeJpegBuffer(120, 90, { r: 45, g: 85, b: 175 }));

      const svc = new ArchiveService(
        createDefaultPlatformAdapter({
          cacheBaseDirOverride: cacheDir,
          configBaseDirOverride: configDir,
        }),
        engine,
      );
      openedServices.push(svc);
      registerIpcHandlers(svc, () => null);

      await svc.openArchive(archiveDir);

      const stacks = svc.listStacks({});
      const crop = stacks.find((s) => s.baseName === '26_nocturne_100x120cm_crop')!;
      const wall = stacks.find((s) => s.baseName === '26_nocturne_100x120cm_wall')!;
      const detail = stacks.find((s) => s.baseName === '26_nocturne_100x120cm_detail_01')!;
      expect(crop).toBeDefined();
      expect(wall).toBeDefined();
      expect(detail).toBeDefined();

      const baseMeta: Omit<DualLayerMetadata, 'shotVariant'> = {
        assetType: 'artwork',
        artworks: [
          {
            invNo: 'TK-26-D001',
            title: 'Nocturne',
            creator: 'Katarzyna Kobro',
            year: '2026',
            medium: 'oil on canvas',
            heightCm: 100,
            widthCm: 120,
            depthCm: null,
            dimensionsRaw: '100 × 120 cm',
            copyright: '© Katarzyna Kobro',
          },
        ],
        eventTitle: null,
        venue: null,
        city: null,
        country: null,
        curator: null,
        photographer: null,
        credit: null,
        copyright: '© Katarzyna Kobro',
        destinations: [],
        autoGeneratedJpeg: false,
        captionExtra: null,
        documentId: null,
        instanceId: null,
      };

      await svc.saveStackMetadata(crop.shotKey, { ...baseMeta, shotVariant: 'crop' });
      await svc.saveStackMetadata(wall.shotKey, { ...baseMeta, shotVariant: 'wall' });
      await svc.saveStackMetadata(detail.shotKey, { ...baseMeta, shotVariant: 'detail' });

      const photoState = () =>
        [cropPath, wallPath, detailPath].map((filePath) => {
          const { mtimeMs, ino } = fs.statSync(filePath);
          return { bytes: fs.readFileSync(filePath).toString('base64'), mtimeMs, ino };
        });
      const photosBefore = photoState();

      const initialDetail = await window.teka.listArtworkDetail('TK-26-D001');
      expect(initialDetail).not.toBeNull();
      expect(initialDetail!.artworkShots.map((s) => s.files[0].fileNameNfc)).toEqual([
        '26_nocturne_100x120cm_crop.jpg',
        '26_nocturne_100x120cm_wall.jpg',
        '26_nocturne_100x120cm_detail_01.jpg',
      ]);

      await window.teka.reorderStacks([detail.shotKey, crop.shotKey, wall.shotKey]);

      const reorderedDetail = await window.teka.listArtworkDetail('TK-26-D001');
      expect(reorderedDetail).not.toBeNull();
      expect(reorderedDetail!.artworkShots.map((s) => s.files[0].fileNameNfc)).toEqual([
        '26_nocturne_100x120cm_detail_01.jpg',
        '26_nocturne_100x120cm_crop.jpg',
        '26_nocturne_100x120cm_wall.jpg',
      ]);
      expect(reorderedDetail!.artworkShots.map((s) => s.stackOrder)).toEqual([1, 2, 3]);

      const artworksAfter = await window.teka.listArtworks();
      expect(
        artworksAfter.find((a) => a.artworkInvNo === 'TK-26-D001')?.thumbnailFile?.fileNameNfc,
      ).toBe('26_nocturne_100x120cm_detail_01.jpg');

      expect(photoState()).toEqual(photosBefore);
      expect(fs.readdirSync(workDir).filter((f) => f.toLowerCase().endsWith('.xmp'))).toEqual([]);

      // Wipe SQLite cache completely and reopen: order must come back from .teka/presentation.json
      await svc.close();
      openedServices.pop();
      fs.rmSync(cacheDir, { recursive: true, force: true });

      const svc2 = new ArchiveService(
        createDefaultPlatformAdapter({
          cacheBaseDirOverride: cacheDir,
          configBaseDirOverride: configDir,
        }),
        engine,
      );
      openedServices.push(svc2);
      electronMock.handlers.clear();
      registerIpcHandlers(svc2, () => null);
      await svc2.openArchive(archiveDir);

      const rebuiltDetail = await window.teka.listArtworkDetail('TK-26-D001');
      expect(rebuiltDetail).not.toBeNull();
      expect(rebuiltDetail!.artworkShots.map((s) => s.files[0].fileNameNfc)).toEqual([
        '26_nocturne_100x120cm_detail_01.jpg',
        '26_nocturne_100x120cm_crop.jpg',
        '26_nocturne_100x120cm_wall.jpg',
      ]);
      expect(rebuiltDetail!.artworkShots.map((s) => s.stackOrder)).toEqual([1, 2, 3]);
    },
    30_000,
  );

  it(
    'does not expose dead teka:setStackOrder IPC and validates reorderStacks IPC arguments',
    async () => {
      const archiveDir = path.join(tmpRoot, 'validation-archive');
      const cacheDir = path.join(tmpRoot, 'validation-cache');
      const configDir = path.join(tmpRoot, 'validation-config');
      const workDir = path.join(archiveDir, '2026', '26_solstice_80x100cm');
      fs.mkdirSync(workDir, { recursive: true });

      const wallPath = path.join(workDir, '26_solstice_80x100cm_wall.jpg');
      fs.writeFileSync(wallPath, await makeJpegBuffer(80, 60));

      const svc = new ArchiveService(
        createDefaultPlatformAdapter({
          cacheBaseDirOverride: cacheDir,
          configBaseDirOverride: configDir,
        }),
        engine,
      );
      openedServices.push(svc);
      registerIpcHandlers(svc, () => null);

      expect('setStackOrder' in window.teka).toBe(false);
      expect(electronMock.handlers.has('teka:setStackOrder')).toBe(false);

      await svc.openArchive(archiveDir);
      const wall = (await window.teka.listStacks({})).find((s) =>
        s.baseName.endsWith('_wall'),
      )!;
      expect(wall).toBeDefined();

      const updated = await svc.setStackOrder(wall.shotKey, 1);
      expect(updated?.stackOrder).toBe(1);

      const cleared = await svc.setStackOrder(wall.shotKey, null);
      expect(cleared?.stackOrder).toBeNull();

      // IPC argument validation checks
      await expect(
        window.teka.reorderStacks('not-an-array' as unknown as string[]),
      ).rejects.toThrow();
      await expect(window.teka.reorderStacks([''])).rejects.toThrow();
    },
    30_000,
  );
});
