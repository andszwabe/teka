import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TekaApi } from '../../src/shared/ipc';

declare const window: { teka: TekaApi };

const electronMock = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  return {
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
      exposeInMainWorld: (key: string, api: unknown) => {
        const globalWithWindow = globalThis as unknown as { window?: Record<string, unknown> };
        globalWithWindow.window ??= {};
        globalWithWindow.window[key] = api;
      },
    },
    dialog: {},
    shell: {
      showItemInFolder: vi.fn(),
    },
    protocol: {
      registerSchemesAsPrivileged: vi.fn(),
      handle: vi.fn(),
    },
    BrowserWindow: class {},
    session: {
      fromPartition: vi.fn(),
    },
  };
});

vi.mock('electron', () => electronMock);

import type { ArchiveService } from '../../src/core/archive-service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  portfolioMasterPath,
  portfolioVersionPath,
  type Master,
  type Snapshot,
  type Version,
} from '../../src/core/portfolio';
import {
  MISSING_IMAGE_PLACEHOLDER_DATA_URI,
  PORTFOLIO_EXPORT_MAX_EDGE,
  PortfolioImageRegistry,
  PortfolioService,
  buildPrintToPdfOptions,
  exportPortfolioDeckToPdf,
  isSafePortfolioImageKey,
  prepareMetadataFreeWebImage,
  registerPortfolioIpcHandlers,
  resolvePortfolioExportPath,
  resolvePortfolioLayoutsDir,
  runFitCheck,
  writePdfAtomic,
  type PortfolioElectronRenderer,
} from '../../src/electron/portfolio';
import '../../src/electron/preload';
import { VaultLinkError } from '../../src/core/vault/root-guard';
import type { FileRecord } from '../../src/shared/types';
import {
  PORTFOLIO_FIXTURE_CANARY_VALUES,
  createPortfolioFixtureSnapshot,
  createPortfolioFixtureState,
} from '../fixtures/portfolio';
import { syntheticTtf } from '../fixtures/fonts/synthetic';

function makeStubFile(overrides: Partial<FileRecord> & { fileId: string; rawFsPath: string }): FileRecord {
  const fileName = path.basename(overrides.rawFsPath);
  return {
    shotKey: `shot-${overrides.fileId}`,
    canonicalNfcPath: overrides.rawFsPath,
    relativeNfcPath: `2025/${fileName}`,
    parentDirNfc: path.dirname(overrides.rawFsPath),
    logicalParentDirNfc: path.dirname(overrides.rawFsPath),
    fileNameNfc: fileName,
    extension: path.extname(fileName).toLowerCase() || '.jpg',
    assetRole: 'work_stack',
    imageRole: 'web',
    mediaFamily: 'raster',
    pixelWidth: 3200,
    pixelHeight: 2400,
    stDev: 1,
    stIno: 1,
    stSize: 12345,
    stMtimeMs: 1_700_000_000_000,
    isDataless: false,
    imageDataHash: `hash-${overrides.fileId}`,
    pdq: null,
    headTailHash: null,
    xmpDocId: `xmp.did:${overrides.fileId}`,
    xmpInstanceId: null,
    stackOrder: null,
    metadataJson: null,
    indexedAt: 1_700_000_000_000,
    ...overrides,
  };
}

async function createLargeJpegWithExif(filePath: string, width: number, height: number): Promise<void> {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 64, g: 120, b: 140 },
    },
  })
    .withExif({
      IFD0: {
        Artist: 'CANARY_EXIF_ARTIST',
        Copyright: 'CANARY_EXIF_COPYRIGHT',
      },
      IFD2: {
        DateTimeOriginal: '2025:01:02 03:04:05',
      },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '51/1 45/1 33/1',
        GPSLongitudeRef: 'E',
        GPSLongitude: '19/1 27/1 21/1',
      },
    })
    .jpeg({ quality: 92 })
    .toFile(filePath);
}

describe('P6 PortfolioService, IPC roundtrips, image safety, fit-check and atomic PDF export', () => {
  let tmpRoot: string;
  let vaultRoot: string;
  let cacheDir: string;
  let dataDir: string;
  let snapshot: Snapshot;
  let imageRegistry: PortfolioImageRegistry;
  let service: PortfolioService;
  let showSpy: ReturnType<typeof vi.fn<(filePath: string) => void>>;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-p6-test-'));
    vaultRoot = path.join(tmpRoot, 'vault');
    cacheDir = path.join(tmpRoot, 'cache');
    dataDir = path.join(tmpRoot, 'data');
    fs.mkdirSync(vaultRoot, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: dataDir,
    });
    const fakeArchiveService = {
      getOpenVaultRoot: () => vaultRoot,
      getPlatform: () => platform,
      assertVaultWritable: async () => undefined,
      getExifTool: () => undefined,
      listStacks: () => [],
    } as unknown as ArchiveService;

    snapshot = createPortfolioFixtureSnapshot();
    imageRegistry = new PortfolioImageRegistry();
    showSpy = vi.fn<(filePath: string) => void>();
    service = new PortfolioService(fakeArchiveService, {
      imageRegistry,
      showItemInFolder: showSpy,
      snapshotOverride: () => snapshot,
    });
    registerPortfolioIpcHandlers(service);
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('adds a font from a file and from the computer, and uses it in preview and PDF', async () => {
    const source = path.join(tmpRoot, 'Example.ttf');
    fs.writeFileSync(source, syntheticTtf());
    let pickedFiles: string[] = [];
    Object.assign(electronMock.dialog, {
      showOpenDialog: async () => ({ canceled: pickedFiles.length === 0, filePaths: pickedFiles }),
    });
    Object.assign(electronMock.BrowserWindow, { fromWebContents: () => null });

    expect(await window.teka.portfolioAddFontFiles()).toEqual({ ok: true, data: null });
    pickedFiles = [source];
    const added = await window.teka.portfolioAddFontFiles();
    expect(added.ok && added.data?.added).toEqual(['Example Grotesk']);

    const loaded = await window.teka.portfolioLoad();
    if (!loaded.ok) throw new Error(loaded.message);
    expect(loaded.data.addedFonts).toMatchObject([{ id: 'added-example-grotesk', missing: false }]);
    expect(fs.existsSync(path.join(dataDir, 'fonts', 'index.json'))).toBe(true);
    expect(fs.readdirSync(vaultRoot, { recursive: true }).join()).not.toMatch(/\.ttf|fonts/);

    const state = createPortfolioFixtureState();
    state.master.settings = { ...state.master.settings, titleFont: 'added-example-grotesk' };
    const preview = await window.teka.portfolioPreview({
      masterOverride: state.master,
      versionOverride: state.versions[0],
    });
    if (!preview.ok) throw new Error(preview.message);
    expect(preview.data.html).toContain("font-family: 'teka-added-example-grotesk'");

    let printed = '';
    const withFakePrinter = new PortfolioService(
      {
        getOpenVaultRoot: () => vaultRoot,
        getPlatform: () => createDefaultPlatformAdapter({ configBaseDirOverride: dataDir, cacheBaseDirOverride: cacheDir }),
        assertVaultWritable: async () => undefined,
        getExifTool: () => undefined,
        listStacks: () => [],
      } as unknown as ArchiveService,
      {
        imageRegistry,
        snapshotOverride: () => snapshot,
        computerFonts: async () => [{ family: 'Installed Serif', files: [path.join(tmpRoot, 'i.ttf')] }],
        rendererFactory: () => ({
          measureOverflow: async () => [],
          renderPdf: async (html: string) => {
            printed = html;
            return Buffer.from('%PDF-1.7\n%%EOF\n');
          },
          getBlockedRequests: () => [],
          dispose: async () => undefined,
        }),
      },
    );
    fs.writeFileSync(path.join(tmpRoot, 'i.ttf'), syntheticTtf({ family: 'Installed Serif' }));
    expect(await withFakePrinter.listComputerFonts()).toEqual({ ok: true, data: ['Installed Serif'] });
    const installed = await withFakePrinter.addComputerFont('Installed Serif');
    expect(installed.ok && installed.data.added).toEqual(['Installed Serif']);

    const master = loaded.data.master.data;
    const saved = await withFakePrinter.saveMaster({
      ...master,
      settings: { ...master.settings, bodyFont: 'added-installed-serif' },
    });
    expect(saved.ok ? '' : `${saved.code}: ${saved.message}`).toBe('');
    const exported = await withFakePrinter.exportPdf({ versionId: 'full-portfolio' });
    expect(exported).toMatchObject({ ok: true, data: { warnings: expect.any(Array) } });
    expect([...printed.matchAll(/font-family: '([^']+)'/g)].map((m) => m[1])).toContain(
      'teka-added-installed-serif',
    );

    const removed = await window.teka.portfolioRemoveFont('added-example-grotesk');
    expect(removed).toEqual({ ok: true, data: { removed: true } });
  });

  it('auto-creates Master + Full portfolio and roundtrips saves through preload IPC', async () => {
    const loaded = await window.teka.portfolioLoad();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    expect(loaded.data.master.created).toBe(true);
    expect(loaded.data.versions).toHaveLength(1);
    expect(loaded.data.versions[0].data.id).toBe('full-portfolio');
    expect(loaded.data.versions[0].data.name).toBe('Full portfolio');
    expect(loaded.data.layouts.map((l) => l.id).sort()).toEqual(['opener', 'pair', 'wide']);

    const updatedMaster: Master = {
      ...loaded.data.master.data,
      intro: {
        heading: 'Marcel Broodthaers',
        body: 'Selected works 2022–2025.',
        contact: 'studio@example.invalid',
      },
    };
    const savedMaster = await window.teka.portfolioSaveMaster(updatedMaster, {
      expectedRevision: loaded.data.master.revision,
    });
    expect(savedMaster.ok).toBe(true);
    if (!savedMaster.ok) return;
    expect(savedMaster.data.revision).not.toBe(loaded.data.master.revision);

    // Stale expectedRevision returns a typed CONFLICT and leaves disk unchanged.
    const conflict = await window.teka.portfolioSaveMaster(
      { ...updatedMaster, intro: { ...updatedMaster.intro, heading: 'Should fail' } },
      { expectedRevision: loaded.data.master.revision },
    );
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) {
      expect(conflict.code).toBe('CONFLICT');
    }

    const created = await window.teka.portfolioCreateVersion({
      name: 'Example Gallery 2025',
      settings: { background: '#F7F6F3', pageFormat: 'a4-landscape' },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const savedVer = await window.teka.portfolioSaveVersion(
      { ...created.data.data, name: 'Example Gallery — Final' },
      { expectedRevision: created.data.revision },
    );
    expect(savedVer.ok).toBe(true);

    const verConflict = await window.teka.portfolioSaveVersion(
      { ...created.data.data, name: 'Stale write' },
      { expectedRevision: created.data.revision },
    );
    expect(verConflict.ok).toBe(false);
    if (!verConflict.ok) {
      expect(verConflict.code).toBe('CONFLICT');
    }

    const dup = await window.teka.portfolioDuplicateVersion(
      created.data.data.id,
      'Gallery Copy',
    );
    expect(dup.ok).toBe(true);
    if (!dup.ok) return;

    const del = await window.teka.portfolioDeleteVersion(dup.data.data.id);
    expect(del.ok).toBe(true);
    if (del.ok) expect(del.data.deleted).toBe(true);
  });

  it('reports corrupt files with backup and opens newer schemas read-only without overwriting', async () => {
    const masterPath = portfolioMasterPath(vaultRoot);
    fs.mkdirSync(path.dirname(masterPath), { recursive: true });
    fs.writeFileSync(masterPath, '{not valid json', 'utf8');

    const corruptLoad = await window.teka.portfolioLoad();
    expect(corruptLoad.ok).toBe(false);
    if (!corruptLoad.ok) {
      expect(corruptLoad.code).toBe('CORRUPT_FILE');
      expect(corruptLoad.backupPath).toBeTruthy();
      expect(fs.existsSync(corruptLoad.backupPath!)).toBe(true);
    }
    expect(fs.readFileSync(masterPath, 'utf8')).toBe('{not valid json');

    // Corrupt version file is reported in corruptVersions while valid versions still load.
    const validMaster = createPortfolioFixtureState().master;
    fs.writeFileSync(masterPath, JSON.stringify({ ...validMaster, schema: 1 }, null, 2), 'utf8');
    const badVerPath = portfolioVersionPath(vaultRoot, 'broken-version');
    fs.mkdirSync(path.dirname(badVerPath), { recursive: true });
    fs.writeFileSync(badVerPath, '{"schema":1,"bad":true', 'utf8');

    const newerVerPath = portfolioVersionPath(vaultRoot, 'future-version');
    const newerJson = JSON.stringify(
      {
        ...createPortfolioFixtureState().versions[0],
        id: 'future-version',
        name: 'Future Version',
        schema: 99,
      },
      null,
      2,
    );
    fs.writeFileSync(newerVerPath, newerJson, 'utf8');

    const mixedLoad = await window.teka.portfolioLoad();
    expect(mixedLoad.ok).toBe(true);
    if (!mixedLoad.ok) return;
    expect(mixedLoad.data.corruptVersions).toHaveLength(1);
    expect(mixedLoad.data.corruptVersions[0].id).toBe('broken-version');
    const newerLoaded = mixedLoad.data.versions.find((v) => v.data.id === 'future-version');
    expect(newerLoaded?.readOnly).toBe(true);

    const refusedSave = await window.teka.portfolioSaveVersion(
      { ...newerLoaded!.data, schema: 1, name: 'Overwrite attempt' },
    );
    expect(refusedSave.ok).toBe(false);
    if (!refusedSave.ok) {
      expect(refusedSave.code).toBe('NEWER_SCHEMA');
    }
    expect(fs.readFileSync(newerVerPath, 'utf8')).toBe(newerJson);
  });

  it('produces byte-deterministic preview HTML containing only allowlisted data and zero canaries', async () => {
    const state = createPortfolioFixtureState();
    const first = await window.teka.portfolioPreview({
      masterOverride: state.master,
      versionOverride: state.versions[0],
      mode: 'export',
    });
    const second = await window.teka.portfolioPreview({
      masterOverride: state.master,
      versionOverride: state.versions[0],
      mode: 'export',
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    expect(first.data.slideCount).toBeGreaterThan(0);
    expect(Buffer.from(first.data.html, 'utf8').equals(Buffer.from(second.data.html, 'utf8'))).toBe(
      true,
    );
    expect(first.data.html).toContain("font-family: 'Inter'");
    expect(first.data.html).toContain('Marcel Broodthaers');
    expect(first.data.html).toContain('ą ć ę ł ń ó ś ź ż');

    for (const canary of PORTFOLIO_FIXTURE_CANARY_VALUES) {
      expect(first.data.html).not.toContain(canary);
    }
    expect(first.data.html).not.toContain(vaultRoot);
    // All fixture images are unregistered in this unit test -> replaced with valid PNG placeholder + warnings.
    expect(first.data.missingImages.length).toBeGreaterThan(0);
    expect(first.data.html).toContain(MISSING_IMAGE_PLACEHOLDER_DATA_URI);
  });

  it('prepares metadata-free cached web images capped at 2400px and blocks path traversal', async () => {
    const srcPath = path.join(vaultRoot, '2025', 'large_master_web.jpg');
    await createLargeJpegWithExif(srcPath, 3200, 2000);
    const stat = fs.statSync(srcPath);
    const key = 'img_0123456789abcdef';
    const imgCacheDir = path.join(cacheDir, 'portfolio-images');
    const fileRec = makeStubFile({
      fileId: 'f1',
      rawFsPath: srcPath,
      stSize: stat.size,
      stMtimeMs: stat.mtimeMs,
    });

    const prepared = await prepareMetadataFreeWebImage({
      imageKey: key,
      file: fileRec,
      cacheDir: imgCacheDir,
      maxEdge: PORTFOLIO_EXPORT_MAX_EDGE,
    });
    expect(prepared.status).toBe('ready');
    if (prepared.status !== 'ready') return;

    expect(prepared.path.startsWith(imgCacheDir)).toBe(true);
    expect(prepared.path.startsWith(vaultRoot)).toBe(false);

    const meta = await sharp(prepared.path).metadata();
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(2400);
    expect(meta.width).toBe(2400);
    expect(meta.height).toBe(1500);
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.iptc).toBeUndefined();
    expect(meta.icc).toBeDefined();

    const outBytes = fs.readFileSync(prepared.path);
    expect(outBytes.includes(Buffer.from('CANARY_EXIF_ARTIST'))).toBe(false);
    expect(outBytes.includes(Buffer.from('CANARY_EXIF_COPYRIGHT'))).toBe(false);

    // Cloud-only file is never opened or prepared.
    const cloudResult = await prepareMetadataFreeWebImage({
      imageKey: key,
      file: { ...fileRec, isDataless: true, rawFsPath: path.join(vaultRoot, 'nonexistent-cloud.jpg') },
      cacheDir: imgCacheDir,
      maxEdge: PORTFOLIO_EXPORT_MAX_EDGE,
    });
    expect(cloudResult.status).toBe('cloud_only');

    // Missing file returns readable status.
    const missingResult = await prepareMetadataFreeWebImage({
      imageKey: 'img_fedcba9876543210',
      file: { ...fileRec, rawFsPath: path.join(vaultRoot, 'gone.jpg') },
      cacheDir: imgCacheDir,
      maxEdge: PORTFOLIO_EXPORT_MAX_EDGE,
    });
    expect(missingResult.status).toBe('missing');

    // Traversal keys are strictly rejected.
    expect(isSafePortfolioImageKey('../etc/passwd')).toBe(false);
    expect(isSafePortfolioImageKey('img_../../secret')).toBe(false);
    expect(isSafePortfolioImageKey('img_0123456789abcdef\0')).toBe(false);
    expect(isSafePortfolioImageKey(key)).toBe(true);

    imageRegistry.registerImageFile(key, fileRec, imgCacheDir);
    for (const badUrl of [
      'teka-portfolio://img/../etc/passwd',
      'teka-portfolio://img/img_0123456789abcdef%2e%2e/x',
      'teka-portfolio://img/not-a-valid-key',
      'https://example.invalid/remote.jpg',
    ]) {
      const res = await imageRegistry.handleProtocolRequest(new Request(badUrl));
      expect(res.status).toBe(403);
    }

    const goodRes = await imageRegistry.handleProtocolRequest(
      new Request(`teka-portfolio://img/${key}?size=export`),
    );
    expect(goodRes.status).toBe(200);
    expect(goodRes.headers.get('Content-Type')).toBe('image/jpeg');
    expect((await goodRes.arrayBuffer()).byteLength).toBeGreaterThan(100);
  });

  it('runs at most 2 fit-check passes, steps body size down to the 12px floor, and emits plain-English overflow warning', async () => {
    const state = createPortfolioFixtureState();
    const firstWork = snapshot.works[0];
    const singleShotSnapshot: Snapshot = {
      ...snapshot,
      works: [
        {
          ...firstWork,
          shots: firstWork.shots.slice(0, 1),
          description: [
            'Pierwszy akapit z polskimi znakami: ą ć ę ł ń ó ś ź ż.',
            'Drugi akapit z kolejnym zdaniem testowym dla podziału strony.',
          ].join('\n\n'),
        },
      ],
      projects: [],
    };
    const version: Version = {
      ...state.versions[0],
      selection: { mode: 'chosen', ids: [firstWork.id] },
    };
    const master: Master = {
      ...state.master,
      intro: { heading: '', body: '', contact: '' },
    };

    let callCount = 0;
    const result = await runFitCheck({
      snapshot: singleShotSnapshot,
      master,
      version,
      mode: 'export',
      fontMode: 'none',
      resolveImages: (deck) => imageRegistry.resolveDeckImageSources(deck, 'preview'),
      measureOverflow: (_html, deck) => {
        callCount += 1;
        return deck.slides.slice(0, 1).map((s) => s.id);
      },
    });

    // Pass 0 baseline + Pass 1 font drop (14px -> 12px) + Pass 2 split = 3 measurements max, then warning.
    expect(callCount).toBe(3);
    expect(result.passes).toBe(2);
    const overflowWarning = result.rendered.warnings.find((w) => w.kind === 'text-overflow');
    expect(overflowWarning).toBeDefined();
    expect(overflowWarning?.message).toContain('Page 1');
    // After W1 unified all tiers to 14px, every overflowing slide with body text steps down to 12px.
    const steppedSlide = result.deck.slides[0];
    expect(result.fontSizeSteps[steppedSlide.id]).toBe(1);
    expect(result.rendered.slides[0].bodySizePx).toBe(12);
  });

  it('preserves previous PDF on failed export and blocks unsafe export paths', async () => {
    const state = createPortfolioFixtureState();
    const exportPath = resolvePortfolioExportPath(vaultRoot, 'full-portfolio');
    expect(exportPath).toBe(
      path.join(vaultRoot, '_exports', 'portfolio', 'full-portfolio', 'full-portfolio.pdf'),
    );
    // A version id is the only name accepted, so nothing can steer the PDF out of its folder.
    expect(() => resolvePortfolioExportPath(vaultRoot, '../../2025')).toThrow(/nothing was saved/);

    const previousBytes = Buffer.from('%PDF-1.7\nprevious-export-sentinel\n%%EOF\n', 'ascii');
    fs.mkdirSync(path.dirname(exportPath), { recursive: true });
    await writePdfAtomic(exportPath, previousBytes);

    const failingRenderer: PortfolioElectronRenderer = {
      measureOverflow: async () => [],
      renderPdf: async () => {
        throw new Error('Simulated Chromium printToPDF failure');
      },
      getBlockedRequests: () => [],
      dispose: async () => undefined,
    };

    const failed = await exportPortfolioDeckToPdf({
      vaultRoot,
      snapshot,
      master: state.master,
      version: state.versions[0],
      imageRegistry,
      rendererFactory: () => failingRenderer,
    });
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.code).toBe('EXPORT_FAILED');
      expect(failed.previousExportPreserved).toBe(true);
      expect(failed.message).toBe("Couldn't create the PDF. Your previous export is unchanged.");
    }
    expect(fs.readFileSync(exportPath).equals(previousBytes)).toBe(true);
    const dirEntries = fs.readdirSync(path.dirname(exportPath));
    expect(dirEntries.filter((f) => f.endsWith('.tmp'))).toEqual([]);

    // Invalid non-PDF bytes are also rejected without touching previous file.
    await expect(writePdfAtomic(exportPath, Buffer.from('not a pdf', 'utf8'))).rejects.toThrow(
      /not a valid PDF/,
    );
    expect(fs.readFileSync(exportPath).equals(previousBytes)).toBe(true);
  });

  describe('safe export over IPC', () => {
    let assertWritable: () => Promise<void>;
    let onRender: () => void;

    beforeEach(() => {
      assertWritable = async () => undefined;
      onRender = () => undefined;
      const platform = createDefaultPlatformAdapter({
        cacheBaseDirOverride: cacheDir,
        configBaseDirOverride: dataDir,
      });
      registerPortfolioIpcHandlers(
        new PortfolioService(
          {
            getOpenVaultRoot: () => vaultRoot,
            getPlatform: () => platform,
            assertVaultWritable: () => assertWritable(),
            getExifTool: () => undefined,
            listStacks: () => [],
          } as unknown as ArchiveService,
          {
            imageRegistry,
            snapshotOverride: () => snapshot,
            rendererFactory: () => ({
              measureOverflow: async () => [],
              renderPdf: async () => {
                onRender();
                return Buffer.from('%PDF-1.7\nfake\n%%EOF\n', 'ascii');
              },
              getBlockedRequests: () => [],
              dispose: async () => undefined,
            }),
          },
        ),
      );
    });

    const pdfPath = (id: string) => path.join(vaultRoot, '_exports', 'portfolio', id, `${id}.pdf`);

    it('names each PDF by version id, so two same-named versions make two files', async () => {
      await window.teka.portfolioLoad();
      const ids: string[] = [];
      for (let n = 0; n < 2; n += 1) {
        const made = await window.teka.portfolioCreateVersion({ name: 'Example Gallery' });
        if (!made.ok) throw new Error(made.message);
        ids.push(made.data.data.id);
      }
      for (const versionId of ids) {
        const reply = await window.teka.portfolioExportPdf({ versionId });
        expect(reply.ok && reply.data.outputPath).toBe(pdfPath(versionId));
      }
      expect(new Set(ids).size).toBe(2);
      expect(ids.every((id) => fs.existsSync(pdfPath(id)))).toBe(true);
    });

    it('ignores any destination or name sent with the request', async () => {
      await window.teka.portfolioLoad();
      const outside = path.join(tmpRoot, 'elsewhere', 'chosen.pdf');
      const reply = await window.teka.portfolioExportPdf({
        versionId: 'full-portfolio',
        outputPath: outside,
        exportName: 'Chosen name',
      } as { versionId: string });
      expect(reply.ok && reply.data.outputPath).toBe(pdfPath('full-portfolio'));
      expect(fs.existsSync(outside)).toBe(false);
    });

    it('refuses a vault the guard will not write, also when it changes while rendering', async () => {
      await window.teka.portfolioLoad();
      assertWritable = async () => {
        throw new VaultLinkError('unlinked');
      };
      const before = await window.teka.portfolioExportPdf({ versionId: 'full-portfolio' });
      expect(!before.ok && before.code).toBe('VAULT_NOT_AVAILABLE');

      assertWritable = async () => undefined;
      onRender = () => {
        assertWritable = async () => {
          throw new VaultLinkError('unlinked');
        };
      };
      const during = await window.teka.portfolioExportPdf({ versionId: 'full-portfolio' });
      expect(!during.ok && during.code).toBe('VAULT_NOT_AVAILABLE');
      expect(fs.existsSync(path.join(vaultRoot, '_exports'))).toBe(false);
    });

    it.skipIf(process.getuid?.() === 0)('refuses a read-only vault folder', async () => {
      await window.teka.portfolioLoad();
      fs.chmodSync(vaultRoot, 0o555);
      try {
        const reply = await window.teka.portfolioExportPdf({ versionId: 'full-portfolio' });
        expect(!reply.ok && reply.code).toBe('INVALID_PATH');
        expect(!reply.ok && reply.message).toContain('cannot save into your vault folder');
        expect(fs.existsSync(path.join(vaultRoot, '_exports'))).toBe(false);
      } finally {
        fs.chmodSync(vaultRoot, 0o755);
      }
    });

    it.each(['_exports', path.join('_exports', 'portfolio')])(
      'refuses a linked %s folder and writes nothing through it',
      async (linked) => {
        await window.teka.portfolioLoad();
        const target = path.join(tmpRoot, 'elsewhere');
        fs.mkdirSync(target);
        fs.mkdirSync(path.dirname(path.join(vaultRoot, linked)), { recursive: true });
        fs.symlinkSync(target, path.join(vaultRoot, linked));

        const reply = await window.teka.portfolioExportPdf({ versionId: 'full-portfolio' });
        expect(!reply.ok && reply.code).toBe('INVALID_PATH');
        expect(!reply.ok && reply.message).toContain('is a link to another place');
        expect(fs.readdirSync(target)).toEqual([]);
      },
    );
  });

  it('builds landscape printToPDF options without flipping orientation', () => {
    const wide = buildPrintToPdfOptions('16:9');
    expect(wide.landscape).toBe(false);
    expect(wide.printBackground).toBe(true);
    expect(wide.displayHeaderFooter).toBe(false);
    expect(wide.preferCSSPageSize).toBe(true);
    expect(wide.pageSize && typeof wide.pageSize === 'object').toBe(true);
    if (wide.pageSize && typeof wide.pageSize === 'object') {
      expect(wide.pageSize.width).toBeGreaterThan(wide.pageSize.height);
    }

    const a4 = buildPrintToPdfOptions('a4-landscape');
    expect(a4.landscape).toBe(false);
    if (a4.pageSize && typeof a4.pageSize === 'object') {
      expect(a4.pageSize.width).toBeCloseTo(297 / 25.4, 4);
      expect(a4.pageSize.height).toBeCloseTo(210 / 25.4, 4);
    }
  });

  it('configures packaged Layouts resources and third-party license notices', () => {
    const eb = fs.readFileSync(path.join(process.cwd(), 'electron-builder.yml'), 'utf8');
    expect(eb).toContain('from: resources/layouts');
    expect(eb).toContain('to: layouts');

    const notices = fs.readFileSync(
      path.join(process.cwd(), 'packaging', 'THIRD-PARTY-LICENSES.md'),
      'utf8',
    );
    expect(notices).toContain('liquidjs');
    expect(notices).toContain('10.31.2');
    expect(notices).toContain('commander');
    expect(notices).toContain('5.1.0');

    // Dev fallback resolves repo resources/layouts.
    expect(fs.existsSync(path.join(resolvePortfolioLayoutsDir(), '_fonts'))).toBe(true);

    // Simulated packaged resourcesPath resolves <resourcesPath>/layouts.
    const fakeRes = path.join(tmpRoot, 'packaged-resources');
    fs.mkdirSync(path.join(fakeRes, 'layouts', 'opener'), { recursive: true });
    expect(
      resolvePortfolioLayoutsDir(undefined, {
        isPackaged: true,
        resourcesPath: fakeRes,
        appPath: '/nonexistent/app.asar',
      }),
    ).toBe(path.join(fakeRes, 'layouts'));
  });
});
