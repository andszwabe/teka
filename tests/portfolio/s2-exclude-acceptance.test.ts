import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import sharp from 'sharp';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const electronMock = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  return {
    handlers,
    app: {
      isPackaged: false,
      getAppPath: () => process.cwd(),
      getSystemLocale: () => 'en-US',
    },
    ipcMain: {
      handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
        handlers.set(channel, fn);
      },
    },
    ipcRenderer: {
      invoke: async (channel: string, ...args: unknown[]) => {
        const handler = handlers.get(channel);
        if (!handler) throw new Error(`No IPC handler registered for channel: ${channel}`);
        return await handler({}, ...args);
      },
      on: () => {},
      removeListener: () => {},
    },
    contextBridge: {
      exposeInMainWorld: vi.fn(),
    },
    dialog: {},
    shell: {
      showItemInFolder: vi.fn(),
      openPath: vi.fn(async () => ''),
    },
    protocol: {
      registerSchemesAsPrivileged: vi.fn(),
      handle: vi.fn(),
    },
    BrowserWindow: class {},
    session: { fromPartition: vi.fn() },
  };
});

vi.mock('electron', () => electronMock);

import type { ArchiveService } from '../../src/core/archive-service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { deriveShotId } from '../../src/core/portfolio/ids';
import {
  createVersion,
  loadMaster,
  loadVersion,
  portfolioMasterPath,
  saveMaster,
} from '../../src/core/portfolio/store';
import type { Master, Version } from '../../src/core/portfolio/types';
import { websiteKitPath } from '../../src/core/website/write';
import {
  PortfolioImageRegistry,
  PortfolioService,
  registerPortfolioIpcHandlers,
  type PortfolioElectronRenderer,
} from '../../src/electron/portfolio';
import { registerWebsiteIpcHandlers } from '../../src/electron/website/ipc';
import { WebsiteService } from '../../src/electron/website/service';
import type {
  ArtworkSummary,
  DualLayerMetadata,
  EventSummary,
  FileRecord,
  ImageStack,
  RoutingDestination,
} from '../../src/shared/types';
import { createFakeDom } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface WebsiteCatalogueJson {
  format: string;
  version: number;
  artist: { name: string };
  works: Array<{
    id: string;
    page: string;
    title: string;
    description: string | null;
    eventIds: string[];
    images: Array<{
      file: string;
      width: number;
      height: number;
      caption: string | null;
      description: string | null;
    }>;
  }>;
  events: Array<{
    id: string;
    title: string;
    description: string | null;
    workIds: string[];
  }>;
}

const CANARY_EXIF_ARTIST = 'CANARY_S2_EXIF_ARTIST_PRIVATE';

async function writePatternJpeg(
  filePath: string,
  seed: number,
  options: { width?: number; height?: number; exifCanary?: boolean } = {},
): Promise<void> {
  const width = options.width ?? 256;
  const height = options.height ?? 256;
  const cells = 8;
  const cw = width / cells;
  const ch = height / cells;
  let state = seed >>> 0;
  const rand = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
  const grid: number[] = [];
  for (let i = 0; i < cells * cells * 3; i += 1) {
    grid.push(25 + Math.floor(rand() * 205));
  }
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const gx = Math.min(cells - 1, Math.floor(x / cw));
      const gy = Math.min(cells - 1, Math.floor(y / ch));
      const g = (gy * cells + gx) * 3;
      const idx = (y * width + x) * 3;
      raw[idx] = grid[g];
      raw[idx + 1] = grid[g + 1];
      raw[idx + 2] = grid[g + 2];
    }
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let pipe = sharp(raw, { raw: { width, height, channels: 3 } });
  if (options.exifCanary) {
    pipe = pipe.withExif({
      IFD0: { Artist: CANARY_EXIF_ARTIST },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '51/1 45/1 33/1',
        GPSLongitudeRef: 'E',
        GPSLongitude: '19/1 27/1 21/1',
      },
    });
  }
  await pipe.jpeg({ quality: 95 }).toFile(filePath);
}

function makeFileRecord(
  fileId: string,
  fsPath: string,
  vaultRoot: string,
  overrides: Partial<FileRecord> = {},
): FileRecord {
  const exists = fs.existsSync(fsPath);
  const stat = exists ? fs.statSync(fsPath) : { size: 1024, mtimeMs: 1_700_000_000_000 };
  const fileName = overrides.fileNameNfc ?? path.basename(fsPath);
  const parentDir = path.dirname(fsPath);
  return {
    fileId,
    shotKey: overrides.shotKey ?? fileId,
    rawFsPath: fsPath,
    canonicalNfcPath: fsPath,
    relativeNfcPath: path.relative(vaultRoot, fsPath).replace(/\\/g, '/'),
    parentDirNfc: parentDir,
    logicalParentDirNfc: parentDir,
    fileNameNfc: fileName,
    extension: path.extname(fileName),
    assetRole: 'work_stack',
    imageRole: 'web',
    mediaFamily: 'raster',
    pixelWidth: 256,
    pixelHeight: 256,
    stDev: 1,
    stIno: 1,
    stSize: stat.size,
    stMtimeMs: stat.mtimeMs,
    isDataless: false,
    imageDataHash: `hash-${fileId}`,
    pdq: null,
    headTailHash: null,
    xmpDocId: null,
    xmpInstanceId: null,
    stackOrder: null,
    metadataJson: null,
    indexedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeArtwork(
  invNo: string,
  title: string,
  folderPath: string,
  events: EventSummary[] = [],
  year = '2025',
): ArtworkSummary {
  return {
    artworkInvNo: invNo,
    title,
    creator: 'Marcel Broodthaers',
    year,
    dimensionsRaw: '60 × 40 cm',
    heightCm: 60,
    widthCm: 40,
    depthCm: null,
    medium: 'oil on linen',
    media: ['oil on linen'],
    copyright: null,
    stackCount: 1,
    folderPathNfc: folderPath,
    thumbnailFile: null,
    thumbnailVariant: null,
    events: events.map((ev) => ({
      eventId: ev.eventId,
      title: ev.title,
      year: ev.year,
      openingDate: ev.openingDate,
      closingDate: ev.closingDate,
      venue: ev.venue,
      city: ev.city,
      country: ev.country,
    })),
  } as unknown as ArtworkSummary;
}

function makeEvent(eventId: string, title: string, folderPath: string, year = '2025'): EventSummary {
  return {
    eventId,
    title,
    year,
    openingDate: `${year}-03-01`,
    closingDate: `${year}-04-15`,
    venue: 'Example Gallery',
    city: 'Brussels',
    country: 'Belgium',
    defaultFolderPath: folderPath,
  } as unknown as EventSummary;
}

function makePhotoStack(params: {
  shotKey: string;
  invNo: string;
  files: FileRecord[];
  destinations: RoutingDestination[];
  captionExtra?: string | null;
  shotDescription?: string | null;
  shotNote?: string | null;
  photographer?: string | null;
  credit?: string | null;
  copyright?: string | null;
  keywords?: string[];
  originalDocumentId?: string | null;
  eventId?: string | null;
}): ImageStack {
  const folder = params.files[0].logicalParentDirNfc;
  const meta: Record<string, unknown> = {
    assetType: 'artwork',
    artworks: [{ invNo: params.invNo }],
    destinations: params.destinations,
    captionExtra: params.captionExtra ?? null,
    shotDescription: params.shotDescription ?? null,
    shotNote: params.shotNote ?? null,
    photographer: params.photographer ?? null,
    credit: params.credit ?? null,
    copyright: params.copyright ?? null,
    keywords: params.keywords ?? [],
    eventId: params.eventId ?? null,
  };
  if (params.originalDocumentId) {
    meta.derivedFrom = { originalDocumentId: params.originalDocumentId };
  }
  return {
    shotKey: params.shotKey,
    baseName: params.shotKey,
    displayTitle: params.shotKey,
    logicalParentDirNfc: folder,
    relativeFolderNfc: path.basename(folder),
    year: '2025',
    assetRole: 'work_stack',
    files: params.files.map((f) => ({ ...f, shotKey: params.shotKey })),
    previewFile: params.files[0],
    hasJpeg: params.files.some((f) => f.imageRole === 'web'),
    hasMaster: params.files.some((f) => f.imageRole === 'master'),
    hasRaw: false,
    hasCloudOnlyFiles: params.files.some((f) => f.isDataless),
    totalSizeBytes: params.files.reduce((sum, f) => sum + f.stSize, 0),
    latestMtimeMs: Math.max(...params.files.map((f) => f.stMtimeMs)),
    parsed: {
      year: '2025',
      title: params.shotKey,
      dimensionsRaw: null,
      shotVariant: null,
      venue: null,
    },
    metadata: meta as unknown as DualLayerMetadata,
    stackOrder: null,
  };
}

function makeTextStack(file: FileRecord): ImageStack {
  return {
    shotKey: file.fileId,
    baseName: file.fileNameNfc,
    displayTitle: file.fileNameNfc,
    logicalParentDirNfc: file.parentDirNfc,
    relativeFolderNfc: path.basename(file.parentDirNfc),
    year: null,
    assetRole: 'accompanying_text',
    files: [file],
    previewFile: file,
    hasJpeg: false,
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    totalSizeBytes: file.stSize,
    latestMtimeMs: file.stMtimeMs,
    parsed: {
      year: null,
      title: file.fileNameNfc,
      dimensionsRaw: null,
      shotVariant: null,
      venue: null,
    },
    metadata: null,
    stackOrder: null,
  };
}

function readKit(vaultRoot: string): Map<string, Buffer> {
  const dir = websiteKitPath(vaultRoot);
  if (!fs.existsSync(dir)) return new Map();
  const files = fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => fs.statSync(path.join(dir, name)).isFile())
    .sort();
  return new Map(files.map((name) => [name, fs.readFileSync(path.join(dir, name))]));
}

function listFilesRecursive(dir: string, suffix = ''): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((entry) => path.join(dir, entry))
    .filter((full) => fs.statSync(full).isFile() && (!suffix || full.endsWith(suffix)))
    .sort();
}

function makeTekaBridge() {
  return {
    portfolioLoad: () => electronMock.ipcRenderer.invoke('teka:portfolioLoad'),
    portfolioSaveMaster: (m: Master, o?: { expectedRevision?: string }) =>
      electronMock.ipcRenderer.invoke('teka:portfolioSaveMaster', m, o),
    portfolioSaveVersion: (v: Version, o?: { expectedRevision?: string }) =>
      electronMock.ipcRenderer.invoke('teka:portfolioSaveVersion', v, o),
    portfolioCreateVersion: (input: { name: string; id?: string }) =>
      electronMock.ipcRenderer.invoke('teka:portfolioCreateVersion', input),
    portfolioDuplicateVersion: (sourceId: string, name: string, newId?: string) =>
      electronMock.ipcRenderer.invoke('teka:portfolioDuplicateVersion', sourceId, name, newId),
    portfolioDeleteVersion: (id: string) =>
      electronMock.ipcRenderer.invoke('teka:portfolioDeleteVersion', id),
    portfolioPreview: (input?: Record<string, unknown>) =>
      electronMock.ipcRenderer.invoke('teka:portfolioPreview', input),
    portfolioExportPdf: (input: { versionId: string }) =>
      electronMock.ipcRenderer.invoke('teka:portfolioExportPdf', input),
    portfolioShowExportedPdf: (filePath: string) =>
      electronMock.ipcRenderer.invoke('teka:portfolioShowExportedPdf', filePath),
    portfolioListLayouts: () => electronMock.ipcRenderer.invoke('teka:portfolioListLayouts'),
    portfolioCustomizeLayout: (input: Record<string, unknown>) =>
      electronMock.ipcRenderer.invoke('teka:portfolioCustomizeLayout', input),
    portfolioShowLayoutFolder: (layoutId: string) =>
      electronMock.ipcRenderer.invoke('teka:portfolioShowLayoutFolder', layoutId),
    websiteExportKit: () => electronMock.ipcRenderer.invoke('teka:websiteExportKit'),
    websiteShowExportedFolder: () => electronMock.ipcRenderer.invoke('teka:websiteShowExportedFolder'),
    listStacks: async () => [],
  };
}

function makeRecordingRenderer(captured: string[]): PortfolioElectronRenderer {
  const minimalPdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n', 'ascii');
  return {
    measureOverflow: async (html) => {
      captured.push(html);
      return [];
    },
    renderPdf: async (html) => {
      captured.push(html);
      return minimalPdf;
    },
    getBlockedRequests: () => [],
    dispose: async () => undefined,
  };
}

function makeArchiveStub(params: {
  vaultRoot: string;
  cacheDir: string;
  dataDir: string;
  getArtworks: () => ArtworkSummary[];
  getEvents: () => EventSummary[];
  getStacks: () => ImageStack[];
  getTexts: () => Map<string, string>;
  artistProfile?: Record<string, unknown>;
}): ArchiveService {
  const platform = createDefaultPlatformAdapter({
    cacheBaseDirOverride: params.cacheDir,
    configBaseDirOverride: params.dataDir,
  });
  return {
    getOpenVaultRoot: () => params.vaultRoot,
    getPlatform: () => platform,
    assertVaultWritable: async () => undefined,
    getExifTool: () => undefined,
    listArtworks: () => params.getArtworks(),
    listEvents: () => params.getEvents(),
    listStacks: () => params.getStacks(),
    getArtistProfile: () =>
      params.artistProfile ?? { artistName: 'Marcel Broodthaers' },
    getUserProfile: () => ({ displayName: 'Marcel Broodthaers' }),
    readTextSnippet: async (fileId: string) => {
      const content = params.getTexts().get(fileId);
      return content !== undefined ? { content } : null;
    },
  } as unknown as ArchiveService;
}

describe('S2 end-to-end acceptance tests (exclude model, PDF, website kit)', () => {
  let server: ViteDevServer;
  let PortfolioShell: React.FC<Record<string, unknown>>;
  let dom: ReturnType<typeof createFakeDom> | null = null;
  let root: Root | null = null;
  let tmp: string;
  let vaultRoot: string;
  let cacheDir: string;
  let dataDir: string;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    PortfolioShell = (
      (await server.ssrLoadModule('/src/renderer/portfolio/shell/PortfolioShell.tsx')) as {
        PortfolioShell: React.FC<Record<string, unknown>>;
      }
    ).PortfolioShell;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    electronMock.handlers.clear();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-s2-portfolio-'));
    vaultRoot = path.join(tmp, 'vault');
    cacheDir = path.join(tmp, 'cache');
    dataDir = path.join(tmp, 'data');
    fs.mkdirSync(vaultRoot, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
  });

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount());
      root = null;
    }
    if (dom) {
      dom.cleanup();
      dom = null;
    }
    vi.unstubAllGlobals();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function waitFor(predicate: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    }
    expect(predicate(), `Timed out waiting for: ${label}`).toBe(true);
  }

  async function mountShell(saveMetadata: ReturnType<typeof vi.fn>, initialTab = 'master') {
    dom = createFakeDom();
    (dom.win as unknown as { teka: object }).teka = makeTekaBridge();
    const activeDom = dom;
    const Harness: React.FC = () => {
      const [modeState, setModeState] = React.useState<Record<string, unknown>>({ tab: initialTab });
      return React.createElement(PortfolioShell, {
        summary: null,
        activeVaultRawPath: vaultRoot,
        vaultLinked: true,
        setMode: () => undefined,
        openArtworkInBrowse: () => undefined,
        modeState,
        setModeState,
        saveMetadata,
        undoMetadataSave: vi.fn(),
      });
    };
    await act(async () => {
      root = createRoot(activeDom.container as unknown as Element);
      root.render(React.createElement(Harness));
    });
    return {
      find: (testId: string) => activeDom.container.querySelector(`[data-testid="${testId}"]`),
      text: (testId: string) =>
        activeDom.container.querySelector(`[data-testid="${testId}"]`)?.textContent ?? '',
      click: async (testId: string, checked?: boolean) => {
        await waitFor(
          () => activeDom.container.querySelector(`[data-testid="${testId}"]`) !== null,
          `element ${testId}`,
        );
        const el = activeDom.container.querySelector(`[data-testid="${testId}"]`)!;
        if (checked !== undefined) {
          (el as unknown as { checked: boolean }).checked = checked;
        }
        await act(async () => {
          el.click();
        });
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 25));
        });
      },
    };
  }

  it('walks automatic inclusion -> leave out photo & work -> version hide -> PDF & website kit -> include again via UI and real IPC', async () => {
    const sharedEventDir = path.join(vaultRoot, 'events', 'shared-show');
    const betaEventDir = path.join(vaultRoot, 'events', 'beta-only-show');
    const sharedEvent = makeEvent('ev_shared', 'Shared Exhibition', sharedEventDir);
    const betaOnlyEvent = makeEvent('ev_beta_only', 'Beta Only Exhibition', betaEventDir);

    const alphaDir = path.join(vaultRoot, 'works', 'alpha');
    const betaDir = path.join(vaultRoot, 'works', 'beta');
    const gammaDir = path.join(vaultRoot, 'works', 'gamma');
    const deltaDir = path.join(vaultRoot, 'works', 'delta');

    const filesToCreate: Array<[string, number]> = [
      [path.join(alphaDir, 'alpha-a.jpg'), 11],
      [path.join(alphaDir, 'alpha-b.jpg'), 22],
      [path.join(alphaDir, 'alpha-c.jpg'), 33],
      [path.join(betaDir, 'beta-a.jpg'), 44],
      [path.join(betaDir, 'beta-b.jpg'), 55],
      [path.join(gammaDir, 'gamma-a.jpg'), 66],
      [path.join(gammaDir, 'gamma-b.jpg'), 77],
      [path.join(deltaDir, 'delta-a.jpg'), 88],
    ];
    for (const [fsPath, seed] of filesToCreate) {
      await writePatternJpeg(fsPath, seed);
    }

    const fileStatsBefore = new Map(
      filesToCreate.map(([fsPath]) => {
        const st = fs.statSync(fsPath);
        return [fsPath, { size: st.size, mtimeMs: st.mtimeMs }];
      }),
    );

    const works = [
      makeArtwork('INV-2025-001', 'Study Alpha', alphaDir, [sharedEvent], '2025'),
      makeArtwork('INV-2025-002', 'Study Beta', betaDir, [sharedEvent, betaOnlyEvent], '2025'),
      makeArtwork('INV-2025-003', 'Study Gamma', gammaDir, [], '2025'),
      makeArtwork('INV-2024-004', 'Study Delta', deltaDir, [], '2024'),
    ];
    const events = [sharedEvent, betaOnlyEvent];
    const texts = new Map<string, string>();
    const textStacks: ImageStack[] = [];
    const sharedEventOpisPath = path.join(sharedEventDir, 'opis.txt');
    fs.mkdirSync(sharedEventDir, { recursive: true });
    fs.writeFileSync(sharedEventOpisPath, 'Shared Exhibition public description.', 'utf8');
    const sharedEventOpisFile = makeFileRecord('txt-ev-shared', sharedEventOpisPath, vaultRoot, {
      fileNameNfc: 'opis.txt',
      assetRole: 'accompanying_text',
      imageRole: 'other',
    });
    texts.set(sharedEventOpisFile.fileId, 'Shared Exhibition public description.');
    textStacks.push(makeTextStack(sharedEventOpisFile));
    const stacks = [
      makePhotoStack({
        shotKey: 'sk-alpha-a',
        invNo: 'INV-2025-001',
        files: [makeFileRecord('alpha-a', filesToCreate[0][0], vaultRoot, { imageDataHash: 'h-alpha-a' })],
        destinations: ['website'],
        captionExtra: 'CAPTION_ALPHA_A',
        eventId: 'ev_shared',
      }),
      makePhotoStack({
        shotKey: 'sk-alpha-b',
        invNo: 'INV-2025-001',
        files: [makeFileRecord('alpha-b', filesToCreate[1][0], vaultRoot, { imageDataHash: 'h-alpha-b' })],
        destinations: ['website'],
        captionExtra: 'CAPTION_ALPHA_B',
      }),
      makePhotoStack({
        shotKey: 'sk-alpha-c',
        invNo: 'INV-2025-001',
        files: [makeFileRecord('alpha-c', filesToCreate[2][0], vaultRoot, { imageDataHash: 'h-alpha-c' })],
        destinations: [],
        captionExtra: 'CAPTION_ALPHA_C',
      }),
      makePhotoStack({
        shotKey: 'sk-beta-a',
        invNo: 'INV-2025-002',
        files: [makeFileRecord('beta-a', filesToCreate[3][0], vaultRoot, { imageDataHash: 'h-beta-a' })],
        destinations: ['website'],
        captionExtra: 'CAPTION_BETA_A',
        eventId: 'ev_beta_only',
      }),
      makePhotoStack({
        shotKey: 'sk-beta-b',
        invNo: 'INV-2025-002',
        files: [makeFileRecord('beta-b', filesToCreate[4][0], vaultRoot, { imageDataHash: 'h-beta-b' })],
        destinations: ['portfolio'],
        captionExtra: 'CAPTION_BETA_B',
      }),
      makePhotoStack({
        shotKey: 'sk-gamma-a',
        invNo: 'INV-2025-003',
        files: [makeFileRecord('gamma-a', filesToCreate[5][0], vaultRoot, { imageDataHash: 'h-gamma-a' })],
        destinations: ['website'],
        captionExtra: 'CAPTION_GAMMA_A',
      }),
      makePhotoStack({
        shotKey: 'sk-gamma-b',
        invNo: 'INV-2025-003',
        files: [makeFileRecord('gamma-b', filesToCreate[6][0], vaultRoot, { imageDataHash: 'h-gamma-b' })],
        destinations: [],
        captionExtra: 'CAPTION_GAMMA_B',
      }),
      makePhotoStack({
        shotKey: 'sk-delta-a',
        invNo: 'INV-2024-004',
        files: [makeFileRecord('delta-a', filesToCreate[7][0], vaultRoot, { imageDataHash: 'h-delta-a' })],
        destinations: [],
        captionExtra: 'CAPTION_DELTA_A',
      }),
      ...textStacks,
    ];

    const shotIdAlphaA = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-alpha-a' }])!;
    const shotIdAlphaB = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-alpha-b' }])!;
    const shotIdBetaA = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-beta-a' }])!;
    const shotIdGammaA = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-gamma-a' }])!;

    const capturedPdfHtml: string[] = [];
    const archive = makeArchiveStub({
      vaultRoot,
      cacheDir,
      dataDir,
      getArtworks: () => works,
      getEvents: () => events,
      getStacks: () => stacks,
      getTexts: () => texts,
    });
    const portfolioService = new PortfolioService(archive, {
      imageRegistry: new PortfolioImageRegistry(),
      rendererFactory: () => makeRecordingRenderer(capturedPdfHtml),
    });
    const websiteService = new WebsiteService(archive);
    registerPortfolioIpcHandlers(portfolioService);
    registerWebsiteIpcHandlers(websiteService);

    // Seed a second Portfolio version so we can verify version-scoped hides.
    const initialLoad = await portfolioService.load();
    expect(initialLoad.ok).toBe(true);
    if (!initialLoad.ok) return;
    const alphaShotIds = initialLoad.data.snapshot.works
      .find((w) => w.id === 'INV-2025-001')!
      .shots.map((s) => s.id);
    expect(alphaShotIds).toContain(shotIdAlphaA);
    expect(alphaShotIds).toContain(shotIdAlphaB);

    createVersion(vaultRoot, { id: 'gallery-cut', name: 'Gallery Cut' });

    const saveMetadata = vi.fn();
    const ui = await mountShell(saveMetadata, 'master');

    const latestPdfHtml = () => capturedPdfHtml[capturedPdfHtml.length - 1] ?? '';
    const exportPdfFromUi = async (): Promise<string> => {
      capturedPdfHtml.length = 0;
      await ui.click('portfolio-export-pdf');
      await waitFor(
        () => ui.find('portfolio-export-success') !== null && capturedPdfHtml.length > 0,
        'PDF export success',
      );
      const html = latestPdfHtml();
      await ui.click('portfolio-export-close');
      return html;
    };
    const exportKitFromUi = async (): Promise<WebsiteCatalogueJson> => {
      await ui.click('website-export-kit');
      await waitFor(() => ui.find('website-export-success') !== null, 'website export success');
      await ui.click('website-export-close');
      const kit = readKit(vaultRoot);
      return JSON.parse(kit.get('catalogue.json')!.toString('utf8')) as WebsiteCatalogueJson;
    };

    // Phase A: automatic inclusion (all 4 works including unmarked Delta).
    await waitFor(() => ui.text('portfolio-works-filter-all') === 'All (4)', 'All (4) filter');
    expect(ui.text('portfolio-works-filter-included')).toBe('Included (4)');
    expect(ui.text('portfolio-works-filter-left-out')).toBe('Left out (0)');

    await ui.click('portfolio-tab-full-portfolio');
    const pdfA = await exportPdfFromUi();
    expect(
      fs.existsSync(path.join(vaultRoot, '_exports', 'portfolio', 'full-portfolio', 'full-portfolio.pdf')),
    ).toBe(true);
    for (const expected of [
      'Study Alpha',
      'Study Beta',
      'Study Gamma',
      'Study Delta',
      'Shared Exhibition',
      'CAPTION_ALPHA_A',
      'CAPTION_ALPHA_B',
      'CAPTION_ALPHA_C',
      'CAPTION_BETA_A',
      'CAPTION_BETA_B',
      'CAPTION_GAMMA_A',
      'CAPTION_GAMMA_B',
      'CAPTION_DELTA_A',
    ]) {
      expect(pdfA, `Phase A PDF missing ${expected}`).toContain(expected);
    }

    const catA = await exportKitFromUi();
    expect(catA.works.map((w) => w.id)).toEqual(['INV-2025-001', 'INV-2025-002', 'INV-2025-003']);
    expect(catA.works.flatMap((w) => w.images.map((i) => i.file)).sort()).toEqual(
      [
        `images/${shotIdAlphaA}.jpg`,
        `images/${shotIdAlphaB}.jpg`,
        `images/${shotIdBetaA}.jpg`,
        `images/${shotIdGammaA}.jpg`,
      ].sort(),
    );
    expect(catA.events.map((e) => e.id).sort()).toEqual(['ev_beta_only', 'ev_shared']);
    const kitAStr = Buffer.concat([...readKit(vaultRoot).values()]).toString('utf8');
    for (const excluded of ['Study Delta', 'CAPTION_ALPHA_C', 'CAPTION_BETA_B', 'CAPTION_GAMMA_B', 'CAPTION_DELTA_A']) {
      expect(kitAStr).not.toContain(excluded);
    }

    // Phase B: leave out photo alpha-a and work INV-2025-002 from Master UI.
    await ui.click('portfolio-tab-master');
    await ui.click('portfolio-photos-INV-2025-001');
    await ui.click(`portfolio-photo-${shotIdAlphaA}`, false);
    await ui.click('portfolio-work-toggle-INV-2025-002');

    await waitFor(() => {
      const m = loadMaster(vaultRoot)?.data;
      return Boolean(
        m?.excludedShots.includes(shotIdAlphaA) && m?.excludedWorks?.includes('INV-2025-002'),
      );
    }, 'Master exclusions saved to disk');

    expect(ui.text('portfolio-work-status-INV-2025-002')).toBe('Left out');
    expect(ui.text('portfolio-works-filter-included')).toBe('Included (3)');
    expect(ui.text('portfolio-works-filter-left-out')).toBe('Left out (1)');
    expect(loadMaster(vaultRoot)?.data.shotRefs?.[shotIdAlphaA]).toBeDefined();
    expect(saveMetadata).not.toHaveBeenCalled();

    for (const [fsPath, before] of fileStatsBefore) {
      const after = fs.statSync(fsPath);
      expect({ size: after.size, mtimeMs: after.mtimeMs }).toEqual(before);
    }

    await ui.click('portfolio-tab-full-portfolio');
    const pdfB = await exportPdfFromUi();
    expect(pdfB).not.toContain('Study Beta');
    expect(pdfB).not.toContain('Shared Exhibition');
    expect(pdfB).not.toContain('CAPTION_ALPHA_A');
    expect(pdfB).not.toContain('CAPTION_BETA_A');
    expect(pdfB).not.toContain('CAPTION_BETA_B');
    for (const kept of ['Study Alpha', 'Study Gamma', 'Study Delta', 'CAPTION_ALPHA_B', 'CAPTION_ALPHA_C']) {
      expect(pdfB).toContain(kept);
    }

    const catB = await exportKitFromUi();
    expect(catB.works.map((w) => w.id)).toEqual(['INV-2025-001', 'INV-2025-003']);
    expect(catB.works.flatMap((w) => w.images.map((i) => i.file)).sort()).toEqual(
      [`images/${shotIdAlphaB}.jpg`, `images/${shotIdGammaA}.jpg`].sort(),
    );
    expect(catB.events.map((e) => e.id)).toEqual(['ev_shared']);
    expect(readKit(vaultRoot).has('works/INV-2025-002.md')).toBe(false);
    expect(readKit(vaultRoot).has(`images/${shotIdAlphaA}.jpg`)).toBe(false);
    expect(readKit(vaultRoot).has(`images/${shotIdBetaA}.jpg`)).toBe(false);

    // Phase C: version hides shot alpha-b in full-portfolio via UI.
    await ui.click('portfolio-version-photos-INV-2025-001');
    await ui.click(`portfolio-version-photo-${shotIdAlphaB}`, false);
    await waitFor(
      () => loadVersion(vaultRoot, 'full-portfolio')?.data.hiddenShots.includes(shotIdAlphaB) ?? false,
      'Version hiddenShots saved to disk',
    );
    expect(loadMaster(vaultRoot)?.data.shotRefs?.[shotIdAlphaB]).toBeDefined();

    const pdfC = await exportPdfFromUi();
    expect(pdfC).not.toContain('CAPTION_ALPHA_A');
    expect(pdfC).not.toContain('CAPTION_ALPHA_B');
    expect(pdfC).toContain('CAPTION_ALPHA_C');

    // gallery-cut still shows alpha-b (and alpha-c), while keeping Master-excluded alpha-a & Beta out.
    const galleryPreview = await portfolioService.preview({ versionId: 'gallery-cut' });
    expect(galleryPreview.ok).toBe(true);
    if (!galleryPreview.ok) return;
    expect(galleryPreview.data.html).toContain('CAPTION_ALPHA_B');
    expect(galleryPreview.data.html).toContain('CAPTION_ALPHA_C');
    expect(galleryPreview.data.html).not.toContain('CAPTION_ALPHA_A');
    expect(galleryPreview.data.html).not.toContain('Study Beta');

    // Default website kit unions all versions: Alpha now has zero publishable photos left -> omitted.
    const catC = await exportKitFromUi();
    expect(catC.works.map((w) => w.id)).toEqual(['INV-2025-003']);
    expect(catC.works.flatMap((w) => w.images.map((i) => i.file))).toEqual([`images/${shotIdGammaA}.jpg`]);
    expect(readKit(vaultRoot).has('works/INV-2025-001.md')).toBe(false);
    expect(readKit(vaultRoot).has(`images/${shotIdAlphaB}.jpg`)).toBe(false);

    // Explicit versionId: 'gallery-cut' keeps alpha-b for INV-2025-001.
    await websiteService.export({ versionId: 'gallery-cut' });
    const catCGallery = JSON.parse(readKit(vaultRoot).get('catalogue.json')!.toString('utf8')) as WebsiteCatalogueJson;
    expect(catCGallery.works.map((w) => w.id)).toEqual(['INV-2025-001', 'INV-2025-003']);
    expect(catCGallery.works[0].images.map((i) => i.file)).toEqual([`images/${shotIdAlphaB}.jpg`]);

    // Phase D: include everything again via UI.
    await ui.click(`portfolio-version-photo-${shotIdAlphaB}`, true);
    await ui.click('portfolio-tab-master');
    await ui.click('portfolio-photos-INV-2025-001');
    await ui.click(`portfolio-photo-${shotIdAlphaA}`, true);
    await ui.click('portfolio-work-toggle-INV-2025-002');

    await waitFor(() => {
      const m = loadMaster(vaultRoot)?.data;
      const v = loadVersion(vaultRoot, 'full-portfolio')?.data;
      return Boolean(
        m?.excludedShots.length === 0 &&
          m?.excludedWorks?.length === 0 &&
          v?.hiddenShots.length === 0,
      );
    }, 'All exclusions cleared on disk');

    await ui.click('portfolio-tab-full-portfolio');
    const pdfD = await exportPdfFromUi();
    for (const restored of [
      'Study Alpha',
      'Study Beta',
      'Study Gamma',
      'Study Delta',
      'Shared Exhibition',
      'CAPTION_ALPHA_A',
      'CAPTION_ALPHA_B',
      'CAPTION_BETA_A',
    ]) {
      expect(pdfD, `Phase D PDF missing ${restored}`).toContain(restored);
    }

    const catD = await exportKitFromUi();
    expect(catD.works.map((w) => w.id)).toEqual(['INV-2025-001', 'INV-2025-002', 'INV-2025-003']);
    expect(catD.works.flatMap((w) => w.images.map((i) => i.file)).sort()).toEqual(
      [
        `images/${shotIdAlphaA}.jpg`,
        `images/${shotIdAlphaB}.jpg`,
        `images/${shotIdBetaA}.jpg`,
        `images/${shotIdGammaA}.jpg`,
      ].sort(),
    );
    expect(catD.events.map((e) => e.id).sort()).toEqual(['ev_beta_only', 'ev_shared']);
    expect(saveMetadata).not.toHaveBeenCalled();
  });

  it('keeps private-text and EXIF canaries out of Portfolio preview, PDF, cached images, and Website kit', async () => {
    const workIncludedDir = path.join(vaultRoot, 'works', 'included');
    const workIncluded2Dir = path.join(vaultRoot, 'works', 'included-2');
    const workLeftOutDir = path.join(vaultRoot, 'works', 'left-out');
    const sharedDir = path.join(vaultRoot, 'works', 'shared');
    const eventIncludedDir = path.join(vaultRoot, 'events', 'included-show');
    const eventLeftOutDir = path.join(vaultRoot, 'events', 'left-out-show');

    const imgVisible = path.join(workIncludedDir, 'visible.jpg');
    const imgVisible2 = path.join(workIncluded2Dir, 'visible2.jpg');
    const imgExcluded = path.join(workIncludedDir, 'excluded.jpg');
    const imgHidden = path.join(workIncludedDir, 'hidden.jpg');
    const imgUnmarked = path.join(workIncludedDir, 'unmarked.jpg');
    const imgLeftOut = path.join(workLeftOutDir, 'leftout.jpg');
    const imgShared1 = path.join(sharedDir, 'shared1.jpg');
    const imgShared2 = path.join(sharedDir, 'shared2.jpg');

    for (const [i, p] of [
      imgVisible,
      imgVisible2,
      imgExcluded,
      imgHidden,
      imgUnmarked,
      imgLeftOut,
      imgShared1,
      imgShared2,
    ].entries()) {
      await writePatternJpeg(p, 500 + i * 77, { exifCanary: true });
    }

    const evIncluded = makeEvent('ev_inc', 'Public Exhibition', eventIncludedDir);
    const evLeftOut = makeEvent('ev_out', 'CANARY_LEFT_OUT_EVENT_TITLE', eventLeftOutDir);

    const texts = new Map<string, string>();
    const textStacks: ImageStack[] = [];
    const addText = (folder: string, name: string, content: string): void => {
      const fsPath = path.join(folder, name);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(fsPath, content, 'utf8');
      const file = makeFileRecord(`txt-${texts.size}`, fsPath, vaultRoot, {
        fileNameNfc: name,
        assetRole: 'accompanying_text',
        imageRole: 'other',
      });
      texts.set(file.fileId, content);
      textStacks.push(makeTextStack(file));
    };

    // Allowed public texts
    addText(workIncluded2Dir, 'opis.txt', 'PUBLIC_WORK_DESCRIPTION_S2');
    addText(eventIncludedDir, 'Opis.md', 'PUBLIC_EVENT_DESCRIPTION_S2');
    // Left-out work and event public texts (must not appear after exclusion)
    addText(workLeftOutDir, 'opis.txt', 'CANARY_LEFT_OUT_WORK_OPIS');
    addText(eventLeftOutDir, 'opis.txt', 'CANARY_LEFT_OUT_EVENT_OPIS');
    // Disallowed private texts
    addText(workIncludedDir, 'contract.txt', 'CANARY_WORK_CONTRACT');
    addText(workIncludedDir, 'notes.md', 'CANARY_WORK_NOTES_MD');
    addText(workIncludedDir, 'description-contract.txt', 'CANARY_WORK_DESC_LOOKALIKE');
    addText(path.join(workIncludedDir, 'notes'), 'description.txt', 'CANARY_WORK_NESTED_DESC');
    addText(sharedDir, 'opis.txt', 'CANARY_SHARED_FOLDER_OPIS');
    addText(eventIncludedDir, 'agreement.md', 'CANARY_EVENT_AGREEMENT');
    addText(path.join(eventIncludedDir, 'texts'), 'opis.txt', 'CANARY_EVENT_NESTED_OPIS');

    const works = [
      makeArtwork('W-INC', 'Public Work Title', workIncludedDir, [evIncluded]),
      makeArtwork('W-INC-2', 'Public Work Two', workIncluded2Dir, [evIncluded]),
      makeArtwork('W-OUT', 'CANARY_LEFT_OUT_WORK_TITLE', workLeftOutDir, [evLeftOut]),
      makeArtwork('W-SH1', 'Shared Work 1', sharedDir, []),
      makeArtwork('W-SH2', 'Shared Work 2', sharedDir, []),
    ];

    const stacks: ImageStack[] = [
      makePhotoStack({
        shotKey: 'CANARY_INTERNAL_SHOTKEY_VIS',
        invNo: 'W-INC',
        files: [makeFileRecord('CANARY_INTERNAL_FILEID_VIS', imgVisible, vaultRoot, { imageDataHash: 'h-vis' })],
        destinations: ['website', 'portfolio'],
        captionExtra: 'PUBLIC_VISIBLE_CAPTION',
        shotDescription: 'PUBLIC_VISIBLE_SHOT_DESC',
        shotNote: 'CANARY_SHOT_NOTE_PRIVATE',
        photographer: 'CANARY_PHOTOGRAPHER',
        credit: 'CANARY_CREDIT',
        copyright: 'CANARY_COPYRIGHT',
        keywords: ['CANARY_KEYWORD'],
        eventId: 'ev_inc',
      }),
      makePhotoStack({
        shotKey: 'sk-vis-2',
        invNo: 'W-INC-2',
        files: [makeFileRecord('f-vis-2', imgVisible2, vaultRoot, { imageDataHash: 'h-vis-2' })],
        destinations: ['website', 'portfolio'],
        eventId: 'ev_inc',
      }),
      makePhotoStack({
        shotKey: 'sk-exc',
        invNo: 'W-INC',
        files: [makeFileRecord('f-exc', imgExcluded, vaultRoot, { imageDataHash: 'h-exc' })],
        destinations: ['website', 'portfolio'],
        captionExtra: 'CANARY_EXCLUDED_PHOTO_CAPTION',
        shotDescription: 'CANARY_EXCLUDED_PHOTO_DESC',
        shotNote: 'CANARY_SHOT_NOTE_EXC',
      }),
      makePhotoStack({
        shotKey: 'sk-hid',
        invNo: 'W-INC',
        files: [makeFileRecord('f-hid', imgHidden, vaultRoot, { imageDataHash: 'h-hid' })],
        destinations: ['website', 'portfolio'],
        captionExtra: 'CANARY_HIDDEN_PHOTO_CAPTION',
        shotDescription: 'CANARY_HIDDEN_PHOTO_DESC',
      }),
      makePhotoStack({
        shotKey: 'sk-unm',
        invNo: 'W-INC',
        files: [makeFileRecord('f-unm', imgUnmarked, vaultRoot, { imageDataHash: 'h-unm' })],
        destinations: ['portfolio'],
        captionExtra: 'CANARY_UNMARKED_WEBSITE_CAPTION',
        shotDescription: 'CANARY_UNMARKED_WEBSITE_DESC',
      }),
      makePhotoStack({
        shotKey: 'sk-out',
        invNo: 'W-OUT',
        files: [makeFileRecord('f-out', imgLeftOut, vaultRoot, { imageDataHash: 'h-out' })],
        destinations: ['website', 'portfolio'],
        captionExtra: 'CANARY_LEFT_OUT_WORK_CAPTION',
        shotDescription: 'CANARY_LEFT_OUT_WORK_SHOT_DESC',
      }),
      makePhotoStack({
        shotKey: 'sk-sh1',
        invNo: 'W-SH1',
        files: [makeFileRecord('f-sh1', imgShared1, vaultRoot, { imageDataHash: 'h-sh1' })],
        destinations: ['website'],
      }),
      makePhotoStack({
        shotKey: 'sk-sh2',
        invNo: 'W-SH2',
        files: [makeFileRecord('f-sh2', imgShared2, vaultRoot, { imageDataHash: 'h-sh2' })],
        destinations: ['website'],
      }),
      ...textStacks,
    ];

    const shotIdExc = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-exc' }])!;
    const shotIdHid = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-hid' }])!;

    const capturedPdfHtml: string[] = [];
    const archive = makeArchiveStub({
      vaultRoot,
      cacheDir,
      dataDir,
      getArtworks: () => works,
      getEvents: () => [evIncluded, evLeftOut],
      getStacks: () => stacks,
      getTexts: () => texts,
      artistProfile: {
        artistName: 'Marcel Broodthaers',
        email: 'CANARY_ARTIST_EMAIL@example.invalid',
        representedGallery: 'CANARY_REPRESENTED_GALLERY',
        birthDate: 'CANARY_BIRTH_DATE',
        privateNotes: 'CANARY_PROFILE_PRIVATE_NOTES',
        whereabouts: 'CANARY_WHEREABOUTS',
      },
    });
    const portfolioService = new PortfolioService(archive, {
      imageRegistry: new PortfolioImageRegistry(),
      rendererFactory: () => makeRecordingRenderer(capturedPdfHtml),
    });
    const websiteService = new WebsiteService(archive);

    const loaded = await portfolioService.load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const savedMaster = await portfolioService.saveMaster({
      ...loaded.data.master.data,
      excludedShots: [shotIdExc],
      excludedWorks: ['W-OUT'],
    });
    expect(savedMaster.ok).toBe(true);
    const savedVersion = await portfolioService.saveVersion({
      ...loaded.data.versions[0].data,
      hiddenShots: [shotIdHid],
    });
    expect(savedVersion.ok).toBe(true);

    const preview = await portfolioService.preview({ versionId: 'full-portfolio' });
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    const exported = await portfolioService.exportPdf({ versionId: 'full-portfolio' });
    expect(exported.ok).toBe(true);
    await websiteService.export();

    const kit = readKit(vaultRoot);
    const kitAllBytes = Buffer.concat([...kit.values()]).toString('latin1');
    const portfolioAll = [
      preview.data.html,
      JSON.stringify(preview.data.deck),
      ...capturedPdfHtml,
    ].join('\n');

    const sharedCanaries = [
      'CANARY_WORK_CONTRACT',
      'CANARY_WORK_NOTES_MD',
      'CANARY_WORK_DESC_LOOKALIKE',
      'CANARY_WORK_NESTED_DESC',
      'CANARY_SHARED_FOLDER_OPIS',
      'CANARY_EVENT_AGREEMENT',
      'CANARY_EVENT_NESTED_OPIS',
      'CANARY_LEFT_OUT_WORK_TITLE',
      'CANARY_LEFT_OUT_WORK_OPIS',
      'CANARY_LEFT_OUT_WORK_CAPTION',
      'CANARY_LEFT_OUT_WORK_SHOT_DESC',
      'CANARY_LEFT_OUT_EVENT_TITLE',
      'CANARY_LEFT_OUT_EVENT_OPIS',
      'CANARY_EXCLUDED_PHOTO_CAPTION',
      'CANARY_EXCLUDED_PHOTO_DESC',
      'CANARY_HIDDEN_PHOTO_CAPTION',
      'CANARY_HIDDEN_PHOTO_DESC',
      'CANARY_SHOT_NOTE_PRIVATE',
      'CANARY_SHOT_NOTE_EXC',
      'CANARY_PHOTOGRAPHER',
      'CANARY_CREDIT',
      'CANARY_COPYRIGHT',
      'CANARY_KEYWORD',
      'CANARY_ARTIST_EMAIL',
      'CANARY_REPRESENTED_GALLERY',
      'CANARY_BIRTH_DATE',
      'CANARY_PROFILE_PRIVATE_NOTES',
      'CANARY_WHEREABOUTS',
      'CANARY_INTERNAL_FILEID_VIS',
      'CANARY_INTERNAL_SHOTKEY_VIS',
      CANARY_EXIF_ARTIST,
      tmp,
    ];
    for (const canary of sharedCanaries) {
      expect(portfolioAll, `Portfolio leaked canary: ${canary}`).not.toContain(canary);
      expect(kitAllBytes, `Website kit leaked canary: ${canary}`).not.toContain(canary);
    }
    for (const webOnlyCanary of [
      'CANARY_UNMARKED_WEBSITE_CAPTION',
      'CANARY_UNMARKED_WEBSITE_DESC',
    ]) {
      expect(kitAllBytes, `Website kit leaked unmarked photo text: ${webOnlyCanary}`).not.toContain(
        webOnlyCanary,
      );
    }

    // Positive sanity checks: public content of included work/event/photo is present.
    for (const expected of [
      'PUBLIC_WORK_DESCRIPTION_S2',
      'PUBLIC_EVENT_DESCRIPTION_S2',
      'PUBLIC_VISIBLE_CAPTION',
      'PUBLIC_VISIBLE_SHOT_DESC',
    ]) {
      expect(preview.data.html).toContain(expected);
      expect(kitAllBytes).toContain(expected);
    }

    // Exported website images and cached Portfolio images must carry no EXIF or XMP metadata.
    const kitImages = [...kit.entries()].filter(([name]) => name.startsWith('images/'));
    expect(kitImages.length).toBeGreaterThanOrEqual(3);
    for (const [name, buf] of kitImages) {
      const meta = await sharp(buf).metadata();
      expect(meta.exif, `Website image ${name} kept EXIF`).toBeUndefined();
      expect(meta.xmp, `Website image ${name} kept XMP`).toBeUndefined();
    }
    const cachedPortfolioJpegs = listFilesRecursive(cacheDir, '.jpg');
    expect(cachedPortfolioJpegs.length).toBeGreaterThan(0);
    for (const cachedPath of cachedPortfolioJpegs) {
      const meta = await sharp(fs.readFileSync(cachedPath)).metadata();
      expect(meta.exif, `Cached image ${path.basename(cachedPath)} kept EXIF`).toBeUndefined();
      expect(meta.xmp, `Cached image ${path.basename(cachedPath)} kept XMP`).toBeUndefined();
    }
  });

  it('keeps left-out and hidden no-ID photos out after pixel edits, rename, and move in both PDF and Website kit', async () => {
    const mediaDir = path.join(vaultRoot, 'works', 'w1');
    const movedDir = path.join(vaultRoot, 'moved', 'renames');
    const w2Dir = path.join(vaultRoot, 'works', 'w2');

    const masterOutPath = path.join(mediaDir, 'master_out.jpg');
    const versionHidePath = path.join(mediaDir, 'version_hide.jpg');
    const visiblePath = path.join(mediaDir, 'visible.jpg');
    const gainsMasterWebPath = path.join(mediaDir, 'gains_master_web.jpg');
    const gainsMasterTifPath = path.join(mediaDir, 'gains_master.jpg');
    const w2OrigPath = path.join(w2Dir, 'w2_orig.jpg');
    const w2NewPath = path.join(w2Dir, 'w2_new.jpg');

    await writePatternJpeg(masterOutPath, 101);
    await writePatternJpeg(versionHidePath, 20202);
    await writePatternJpeg(visiblePath, 303030);
    await writePatternJpeg(gainsMasterWebPath, 404040);
    await writePatternJpeg(gainsMasterTifPath, 505050);
    await writePatternJpeg(w2OrigPath, 606060);
    await writePatternJpeg(w2NewPath, 707070);

    let works = [
      makeArtwork('INV-2025-001', 'Primary Work', mediaDir),
      makeArtwork('INV-2025-002', 'Left-out Work', w2Dir),
    ];
    let stacks: ImageStack[] = [
      makePhotoStack({
        shotKey: 'sk-master-out',
        invNo: 'INV-2025-001',
        files: [makeFileRecord('f-mo-1', masterOutPath, vaultRoot, { imageDataHash: 'h-mo-v1', xmpDocId: null, pdq: null })],
        destinations: ['website', 'portfolio'],
        captionExtra: 'CAP_MASTER_OUT',
      }),
      makePhotoStack({
        shotKey: 'sk-version-hide',
        invNo: 'INV-2025-001',
        files: [makeFileRecord('f-vh-1', versionHidePath, vaultRoot, { imageDataHash: 'h-vh-v1', xmpDocId: null, pdq: null })],
        destinations: ['website', 'portfolio'],
        captionExtra: 'CAP_VERSION_HIDE',
      }),
      makePhotoStack({
        shotKey: 'sk-visible',
        invNo: 'INV-2025-001',
        files: [makeFileRecord('f-vis-1', visiblePath, vaultRoot, { imageDataHash: 'h-vis-v1', xmpDocId: null, pdq: null })],
        destinations: ['website', 'portfolio'],
        captionExtra: 'CAP_VISIBLE',
      }),
      makePhotoStack({
        shotKey: 'sk-gains-master',
        invNo: 'INV-2025-001',
        files: [
          makeFileRecord('f-gm-web', gainsMasterWebPath, vaultRoot, {
            imageDataHash: 'h-gm-web',
            xmpDocId: 'xmp.did:web-only-s2',
          }),
        ],
        destinations: ['website', 'portfolio'],
        captionExtra: 'CAP_GAINS_MASTER',
      }),
      makePhotoStack({
        shotKey: 'sk-w2-orig',
        invNo: 'INV-2025-002',
        files: [makeFileRecord('f-w2-1', w2OrigPath, vaultRoot, { imageDataHash: 'h-w2-1' })],
        destinations: ['website', 'portfolio'],
        captionExtra: 'CAP_W2_ORIG',
      }),
    ];

    const idMasterOut = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-mo-v1' }])!;
    const idVersionHide = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-vh-v1' }])!;
    const idVisible = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-vis-v1' }])!;
    const idGainsMaster = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-gm-web' }])!;

    const capturedPdfHtml: string[] = [];
    const archive = makeArchiveStub({
      vaultRoot,
      cacheDir,
      dataDir,
      getArtworks: () => works,
      getEvents: () => [],
      getStacks: () => stacks,
      getTexts: () => new Map(),
    });
    const portfolioService = new PortfolioService(archive, {
      imageRegistry: new PortfolioImageRegistry(),
      rendererFactory: () => makeRecordingRenderer(capturedPdfHtml),
    });
    const websiteService = new WebsiteService(archive);

    const loaded = await portfolioService.load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const savedMaster = await portfolioService.saveMaster({
      ...loaded.data.master.data,
      excludedShots: [idMasterOut, idGainsMaster],
      excludedWorks: ['INV-2025-002'],
    });
    expect(savedMaster.ok).toBe(true);
    const savedVersion = await portfolioService.saveVersion({
      ...loaded.data.versions[0].data,
      hiddenShots: [idVersionHide],
    });
    expect(savedVersion.ok).toBe(true);

    const refs = loadMaster(vaultRoot)?.data.shotRefs ?? {};
    expect(refs[idMasterOut]?.pdqHashes).toHaveLength(1);
    expect(refs[idVersionHide]?.pdqHashes).toHaveLength(1);
    expect(JSON.stringify(refs)).not.toContain(tmp);

    // Edit pixels, rename, and move the two no-ID photos; keep xmpDocId and pdq null.
    fs.mkdirSync(movedDir, { recursive: true });
    const masterOutEdited = path.join(movedDir, 'renamed_mo_edit.jpg');
    const versionHideEdited = path.join(movedDir, 'renamed_vh_edit.jpg');
    await sharp(masterOutPath)
      .modulate({ brightness: 1.07, saturation: 1.14 })
      .jpeg({ quality: 82 })
      .toFile(masterOutEdited);
    await sharp(versionHidePath)
      .modulate({ brightness: 0.94, saturation: 1.12 })
      .jpeg({ quality: 80 })
      .toFile(versionHideEdited);

    works = [...works];
    stacks = [
      makePhotoStack({
        shotKey: 'sk-master-out-moved',
        invNo: 'INV-2025-001',
        files: [makeFileRecord('f-mo-2', masterOutEdited, vaultRoot, { imageDataHash: 'h-mo-v2', xmpDocId: null, pdq: null })],
        destinations: ['website', 'portfolio'],
        captionExtra: 'CAP_MASTER_OUT',
      }),
      makePhotoStack({
        shotKey: 'sk-version-hide-moved',
        invNo: 'INV-2025-001',
        files: [makeFileRecord('f-vh-2', versionHideEdited, vaultRoot, { imageDataHash: 'h-vh-v2', xmpDocId: null, pdq: null })],
        destinations: ['website', 'portfolio'],
        captionExtra: 'CAP_VERSION_HIDE',
      }),
      makePhotoStack({
        shotKey: 'sk-visible',
        invNo: 'INV-2025-001',
        files: [makeFileRecord('f-vis-1', visiblePath, vaultRoot, { imageDataHash: 'h-vis-v1', xmpDocId: null, pdq: null })],
        destinations: ['website', 'portfolio'],
        captionExtra: 'CAP_VISIBLE',
      }),
      makePhotoStack({
        shotKey: 'sk-gains-master',
        invNo: 'INV-2025-001',
        files: [
          makeFileRecord('f-gm-web', gainsMasterWebPath, vaultRoot, {
            imageDataHash: 'h-gm-web',
            xmpDocId: 'xmp.did:web-only-s2',
          }),
          makeFileRecord('f-gm-master', gainsMasterTifPath, vaultRoot, {
            imageRole: 'master',
            imageDataHash: 'h-gm-master',
            xmpDocId: 'xmp.did:master-added-s2',
          }),
        ],
        destinations: ['website', 'portfolio'],
        captionExtra: 'CAP_GAINS_MASTER',
      }),
      makePhotoStack({
        shotKey: 'sk-w2-orig',
        invNo: 'INV-2025-002',
        files: [makeFileRecord('f-w2-1', w2OrigPath, vaultRoot, { imageDataHash: 'h-w2-1' })],
        destinations: ['website', 'portfolio'],
        captionExtra: 'CAP_W2_ORIG',
      }),
      makePhotoStack({
        shotKey: 'sk-w2-new',
        invNo: 'INV-2025-002',
        files: [makeFileRecord('f-w2-2', w2NewPath, vaultRoot, { imageDataHash: 'h-w2-2' })],
        destinations: ['website', 'portfolio'],
        captionExtra: 'CAP_W2_NEW',
      }),
    ];

    const reloaded = await portfolioService.load();
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) return;
    const w1Ids = reloaded.data.snapshot.works.find((w) => w.id === 'INV-2025-001')!.shots.map((s) => s.id);
    expect(w1Ids.sort()).toEqual([idMasterOut, idVersionHide, idVisible, idGainsMaster].sort());

    capturedPdfHtml.length = 0;
    const preview = await portfolioService.preview({ versionId: 'full-portfolio' });
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    const exported = await portfolioService.exportPdf({ versionId: 'full-portfolio' });
    expect(exported.ok).toBe(true);

    const pdfHtml = capturedPdfHtml[capturedPdfHtml.length - 1] ?? '';
    expect(preview.data.deck.slides.flatMap((s) => s.images.map((i) => i.shotId))).toEqual([idVisible]);
    for (const keptOut of ['CAP_MASTER_OUT', 'CAP_VERSION_HIDE', 'CAP_GAINS_MASTER', 'CAP_W2_ORIG', 'CAP_W2_NEW', 'Left-out Work']) {
      expect(pdfHtml).not.toContain(keptOut);
    }
    expect(pdfHtml).toContain('CAP_VISIBLE');

    const kitResult = await websiteService.export();
    expect(kitResult).toMatchObject({ workCount: 1, imageCount: 1 });
    const kit = readKit(vaultRoot);
    const cat = JSON.parse(kit.get('catalogue.json')!.toString('utf8')) as WebsiteCatalogueJson;
    expect(cat.works.map((w) => w.id)).toEqual(['INV-2025-001']);
    expect(cat.works[0].images.map((i) => i.file)).toEqual([`images/${idVisible}.jpg`]);
    expect(kit.has('works/INV-2025-002.md')).toBe(false);

    // Include everything again -> edited photos and INV-2025-002 (with its new photo) return.
    const latestMaster = loadMaster(vaultRoot)!;
    const latestVersion = loadVersion(vaultRoot, 'full-portfolio')!;
    expect(
      (await portfolioService.saveMaster({ ...latestMaster.data, excludedShots: [], excludedWorks: [] })).ok,
    ).toBe(true);
    expect((await portfolioService.saveVersion({ ...latestVersion.data, hiddenShots: [] })).ok).toBe(true);

    capturedPdfHtml.length = 0;
    expect((await portfolioService.exportPdf({ versionId: 'full-portfolio' })).ok).toBe(true);
    const restoredPdf = capturedPdfHtml[capturedPdfHtml.length - 1] ?? '';
    for (const cap of ['CAP_MASTER_OUT', 'CAP_VERSION_HIDE', 'CAP_VISIBLE', 'CAP_GAINS_MASTER', 'CAP_W2_ORIG', 'CAP_W2_NEW']) {
      expect(restoredPdf).toContain(cap);
    }

    const restoredKit = await websiteService.export();
    expect(restoredKit).toMatchObject({ workCount: 2, imageCount: 6 });
  });

  it('preserves legacy master.json without excludedWorks until works are modified, keeping unknown keys', async () => {
    const dir = path.join(vaultRoot, 'works', 'legacy');
    const p1 = path.join(dir, 'one.jpg');
    const p2 = path.join(dir, 'two.jpg');
    await writePatternJpeg(p1, 901);
    await writePatternJpeg(p2, 902);

    const shotIdOne = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-leg-1' }])!;
    const shotIdTwo = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-leg-2' }])!;

    const legacyRaw = {
      schema: 1,
      order: ['W-1', 'W-2'],
      excludedShots: [shotIdOne],
      intro: { heading: 'Marcel Broodthaers', body: '', contact: '', futureIntro: 'keep-me' },
      settings: { background: '#FFFFFF', futureSetting: 42 },
      futureTop: { keep: true },
    };
    const masterFile = portfolioMasterPath(vaultRoot);
    fs.mkdirSync(path.dirname(masterFile), { recursive: true });
    const legacyText = `${JSON.stringify(legacyRaw, null, 2)}\n`;
    fs.writeFileSync(masterFile, legacyText, 'utf8');

    const works = [makeArtwork('W-1', 'Legacy One', dir), makeArtwork('W-2', 'Legacy Two', dir)];
    const stacks = [
      makePhotoStack({
        shotKey: 'sk-leg-1',
        invNo: 'W-1',
        files: [makeFileRecord('f-leg-1', p1, vaultRoot, { imageDataHash: 'h-leg-1' })],
        destinations: ['website'],
      }),
      makePhotoStack({
        shotKey: 'sk-leg-2',
        invNo: 'W-2',
        files: [makeFileRecord('f-leg-2', p2, vaultRoot, { imageDataHash: 'h-leg-2' })],
        destinations: ['website'],
      }),
    ];
    const archive = makeArchiveStub({
      vaultRoot,
      cacheDir,
      dataDir,
      getArtworks: () => works,
      getEvents: () => [],
      getStacks: () => stacks,
      getTexts: () => new Map(),
    });
    const portfolioService = new PortfolioService(archive, {
      imageRegistry: new PortfolioImageRegistry(),
      rendererFactory: () => makeRecordingRenderer([]),
    });
    const websiteService = new WebsiteService(archive);

    const loaded = await portfolioService.load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.data.snapshot.works.map((w) => w.id)).toEqual(['W-1', 'W-2']);
    expect(fs.readFileSync(masterFile, 'utf8')).toBe(legacyText);

    const kitResult = await websiteService.export();
    expect(kitResult).toMatchObject({ workCount: 1, imageCount: 1 });
    expect(fs.readFileSync(masterFile, 'utf8')).toBe(legacyText);

    // Saving version hiddenShots adds shotRefs without injecting excludedWorks.
    const verSave = await portfolioService.saveVersion({
      ...loaded.data.versions[0].data,
      hiddenShots: [shotIdTwo],
    });
    expect(verSave.ok).toBe(true);
    const afterVerOnDisk = JSON.parse(fs.readFileSync(masterFile, 'utf8')) as Record<string, unknown>;
    expect('excludedWorks' in afterVerOnDisk).toBe(false);
    expect(afterVerOnDisk.shotRefs).toBeDefined();

    // Saving works excluded and then re-including keeps excludedWorks: [] distinct from absent.
    const m1 = loadMaster(vaultRoot)!;
    expect((await portfolioService.saveMaster({ ...m1.data, excludedWorks: ['W-2'] })).ok).toBe(true);
    const m2 = loadMaster(vaultRoot)!;
    expect((await portfolioService.saveMaster({ ...m2.data, excludedWorks: [] })).ok).toBe(true);
    const finalOnDisk = JSON.parse(fs.readFileSync(masterFile, 'utf8')) as {
      excludedWorks?: string[];
      intro: { futureIntro?: string };
      settings: { futureSetting?: number };
      futureTop?: { keep?: boolean };
    };
    expect(finalOnDisk.excludedWorks).toEqual([]);
    expect(finalOnDisk.intro.futureIntro).toBe('keep-me');
    expect(finalOnDisk.settings.futureSetting).toBe(42);
    expect(finalOnDisk.futureTop).toEqual({ keep: true });
  });

  it('passes a 100-slide performance smoke with excluded works, excluded shots, and hidden shots', async () => {
    const sharedDir = path.join(vaultRoot, 'works', 'bulk');
    const sourceJpg = path.join(sharedDir, 'sample.jpg');
    await writePatternJpeg(sourceJpg, 1234, { width: 128, height: 96 });

    const works: ArtworkSummary[] = [];
    const stacks: ImageStack[] = [];
    const excludedWorks: string[] = [];
    const excludedShots: string[] = [];
    const hiddenShots: string[] = [];

    for (let i = 1; i <= 120; i += 1) {
      const id = `INV-2025-${String(i).padStart(3, '0')}`;
      works.push(makeArtwork(id, `Smoke Work ${i}`, path.join(sharedDir, id)));
      for (let p = 1; p <= 2; p += 1) {
        const hash = `smoke-h-${i}-${p}`;
        const shotId = deriveShotId([{ imageRole: 'web', imageDataHash: hash }])!;
        stacks.push(
          makePhotoStack({
            shotKey: `smoke-sk-${i}-${p}`,
            invNo: id,
            files: [
              makeFileRecord(`smoke-f-${i}-${p}`, sourceJpg, vaultRoot, {
                pixelWidth: 128,
                pixelHeight: 96,
                imageDataHash: hash,
              }),
            ],
            destinations: ['portfolio'],
            captionExtra: `SMOKE_${i}_${p}`,
          }),
        );
        if (i <= 10 && p === 1) excludedShots.push(shotId);
        if (i > 10 && i <= 20 && p === 2) hiddenShots.push(shotId);
      }
      if (i > 100) excludedWorks.push(id);
    }

    const archive = makeArchiveStub({
      vaultRoot,
      cacheDir,
      dataDir,
      getArtworks: () => works,
      getEvents: () => [],
      getStacks: () => stacks,
      getTexts: () => new Map(),
    });
    const service = new PortfolioService(archive, {
      imageRegistry: new PortfolioImageRegistry(),
    });

    const master = { ...saveMaster(vaultRoot, { ...loadMaster(vaultRoot, { createIfMissing: true })!.data, excludedWorks, excludedShots }).data };
    const loaded = await service.load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const verSave = await service.saveVersion({ ...loaded.data.versions[0].data, hiddenShots });
    expect(verSave.ok).toBe(true);

    const start = performance.now();
    const preview = await service.preview({ versionId: 'full-portfolio', runFitCheck: false });
    const elapsedMs = performance.now() - start;

    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(elapsedMs).toBeLessThan(10_000);
    expect(preview.data.deck.slides.length).toBeGreaterThanOrEqual(100);

    const shownWorkIds = new Set(
      preview.data.deck.slides.flatMap((s) => s.images.map((img) => img.workId)).filter(Boolean),
    );
    const shownShotIds = new Set(
      preview.data.deck.slides.flatMap((s) => s.images.map((img) => img.shotId)),
    );
    for (const wId of excludedWorks) {
      expect(shownWorkIds.has(wId)).toBe(false);
    }
    for (const sId of [...excludedShots, ...hiddenShots]) {
      expect(shownShotIds.has(sId)).toBe(false);
    }
    expect(master.excludedWorks).toHaveLength(20);
  });
});
