import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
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
    shell: { showItemInFolder: vi.fn() },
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
import { renderDeck } from '../../src/core/layouts/renderer';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { composeDeck } from '../../src/core/portfolio/compose';
import { buildPortfolioSnapshot } from '../../src/core/portfolio/snapshot';
import type { Master, Snapshot, Version } from '../../src/core/portfolio/types';
import {
  loadPortfolio,
  portfolioMasterPath,
  portfolioVersionPath,
} from '../../src/core/portfolio/store';
import {
  PortfolioImageRegistry,
  PortfolioService,
  registerPortfolioIpcHandlers,
  type PortfolioElectronRenderer,
} from '../../src/electron/portfolio';
import type { PortfolioPageFormat } from '../../src/shared/ipc';
import { createFakeDom } from '../fixtures/fake-dom';
import {
  PORTFOLIO_FIXTURE_CANARY_VALUES,
  createPortfolioFixtureCatalogue,
  shufflePortfolioFixtureCatalogue,
} from '../fixtures/portfolio';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makePortfolioTekaBridge() {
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
    portfolioExportPdf: (input: { versionId: string; exportName?: string }) =>
      electronMock.ipcRenderer.invoke('teka:portfolioExportPdf', input),
    portfolioShowExportedPdf: (filePath: string) =>
      electronMock.ipcRenderer.invoke('teka:portfolioShowExportedPdf', filePath),
    portfolioListLayouts: () => electronMock.ipcRenderer.invoke('teka:portfolioListLayouts'),
    portfolioCustomizeLayout: (input: Record<string, unknown>) =>
      electronMock.ipcRenderer.invoke('teka:portfolioCustomizeLayout', input),
    portfolioShowLayoutFolder: (layoutId: string) =>
      electronMock.ipcRenderer.invoke('teka:portfolioShowLayoutFolder', layoutId),
  };
}

function makeFakeRenderer(): PortfolioElectronRenderer {
  const minimalPdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n', 'ascii');
  return {
    measureOverflow: async () => [],
    renderPdf: async () => minimalPdf,
    getBlockedRequests: () => [],
    dispose: async () => undefined,
  };
}

function collectTsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsxFiles(full));
    else if (entry.name.endsWith('.tsx')) out.push(full);
  }
  return out;
}

describe('Q1 integrated acceptance, determinism, and visual polish', () => {
  let server: ViteDevServer;
  let PortfolioShell: React.FC<Record<string, unknown>>;
  let resolvePortfolioTabShortcut: (
    e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean },
    tabs: readonly string[],
    active: string,
  ) => string | null;
  let resolveModeShortcutAction: (input: Record<string, unknown>) => string | null;
  let fitPreviewBox: (
    availWidth: number,
    availHeight: number,
    format: PortfolioPageFormat,
  ) => { width: number; height: number; scale: number };
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let tmpRoot: string;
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
    const shellMod = (await server.ssrLoadModule(
      '/src/renderer/portfolio/shell/PortfolioShell.tsx',
    )) as {
      PortfolioShell: React.FC<Record<string, unknown>>;
      resolvePortfolioTabShortcut: typeof resolvePortfolioTabShortcut;
    };
    PortfolioShell = shellMod.PortfolioShell;
    resolvePortfolioTabShortcut = shellMod.resolvePortfolioTabShortcut;

    const modesMod = (await server.ssrLoadModule('/src/renderer/modes.ts')) as {
      resolveModeShortcutAction: typeof resolveModeShortcutAction;
    };
    resolveModeShortcutAction = modesMod.resolveModeShortcutAction;

    const previewMod = (await server.ssrLoadModule(
      '/src/renderer/portfolio/version/SlidePreview.tsx',
    )) as {
      fitPreviewBox: typeof fitPreviewBox;
    };
    fitPreviewBox = previewMod.fitPreviewBox;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-q1-ui-'));
    vaultRoot = path.join(tmpRoot, 'vault');
    cacheDir = path.join(tmpRoot, 'cache');
    dataDir = path.join(tmpRoot, 'data');
    fs.mkdirSync(vaultRoot, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    electronMock.handlers.clear();
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
    vi.unstubAllGlobals();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  function createService(getSnapshot: () => Snapshot): PortfolioService {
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
    const service = new PortfolioService(fakeArchiveService, {
      imageRegistry: new PortfolioImageRegistry(),
      snapshotOverride: () => getSnapshot(),
      rendererFactory: () => makeFakeRenderer(),
    });
    registerPortfolioIpcHandlers(service);
    return service;
  }

  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);

  async function click(testId: string, checked?: boolean) {
    const el = find(testId);
    expect(el, `Expected element [data-testid="${testId}"]`).not.toBeNull();
    if (checked !== undefined) (el as unknown as { checked: boolean }).checked = checked;
    await act(async () => el!.click());
    await settle();
  }

  async function type(testId: string, value: string) {
    const el = find(testId);
    expect(el, `Expected input [data-testid="${testId}"]`).not.toBeNull();
    await act(async () => {
      (dom.doc as { activeElement: unknown }).activeElement = el;
      el!.dispatchEvent(new dom.FakeEvent('focusin', { bubbles: true }));
      const setter = Object.getOwnPropertyDescriptor(dom.FakeElement.prototype, 'value')?.set;
      setter?.call(el, value);
      el!.dispatchEvent(new dom.FakeEvent('input', { bubbles: true }));
      el!.dispatchEvent(new dom.FakeEvent('keyup', { bubbles: true }));
    });
  }

  async function selectValue(testId: string, value: string) {
    const el = find(testId);
    expect(el, `Expected select [data-testid="${testId}"]`).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(dom.FakeElement.prototype, 'value')?.set;
      setter?.call(el, value);
      el!.dispatchEvent(new dom.FakeEvent('change', { bubbles: true }));
    });
    await settle();
  }

  async function mount(initialModeState: Record<string, unknown> = {}) {
    await act(async () => root?.unmount());
    (dom.win as unknown as { teka: object }).teka = makePortfolioTekaBridge();
    const Harness: React.FC = () => {
      const [modeState, setModeState] = React.useState<Record<string, unknown>>(initialModeState);
      return React.createElement(PortfolioShell, {
        summary: null,
        activeVaultRawPath: null,
        vaultLinked: true,
        setMode: () => undefined,
        openArtworkInBrowse: () => undefined,
        modeState,
        setModeState,
      });
    };
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(React.createElement(Harness));
    });
    await settle();
  }

  it('runs the full acceptance scenario across Master, two versions, overrides, added photo, restart, and both exports', async () => {
    let snapshot = buildPortfolioSnapshot(createPortfolioFixtureCatalogue());
    expect(snapshot.works).toHaveLength(8);
    expect(snapshot.works.some((w) => w.id === 'INV-2025-009')).toBe(false);

    createService(() => snapshot);
    await mount({ tab: 'master' });

    // Master shows all 8 flagged works and zero unflagged works.
    const masterWorkIds = Array.from(dom.container.querySelectorAll('li'))
      .map((el) => el.getAttribute('data-work-id'))
      .filter(Boolean);
    expect(masterWorkIds).toHaveLength(8);
    for (const unflagged of ['INV-2025-009', 'INV-2024-010', 'INV-2023-011', 'INV-2021-012']) {
      expect(masterWorkIds).not.toContain(unflagged);
    }

    // Create second version with different background, format, selection, and descriptions OFF.
    await click('portfolio-new-version');
    await type('portfolio-new-name', 'Example Gallery Dark');
    await click('portfolio-new-create');

    const v2Id = 'example-gallery-dark';
    expect(find(`portfolio-tab-${v2Id}`)?.getAttribute('aria-selected')).toBe('true');

    await click('portfolio-version-background-111111');
    await selectValue('portfolio-version-setting-pageFormat', 'a4-landscape');
    await click('portfolio-version-include-INV-2025-002', false);
    await click('portfolio-version-setting-showDescription', false);

    // Find a multi-photo work slide in Version 2's deck whose work has a description.
    const beforePinState = loadPortfolio(vaultRoot);
    const v2BeforePin = beforePinState.versions.find((v) => v.data.id === v2Id)!.data;
    const v2DeckBeforePin = composeDeck({
      snapshot,
      master: beforePinState.master.data,
      version: v2BeforePin,
    });
    const candidateIndex = v2DeckBeforePin.slides.findIndex((s) => {
      if (s.kind !== 'work' || s.images.length < 2) return false;
      const work = snapshot.works.find((w) => w.id === s.sourceId);
      return Boolean(work?.description?.trim());
    });
    expect(candidateIndex).toBeGreaterThanOrEqual(0);
    const targetSlide = v2DeckBeforePin.slides[candidateIndex];
    const targetWorkId = targetSlide.sourceId;
    const suppressedShotId = targetSlide.images[0].shotId;
    const survivingShotId = targetSlide.images[1].shotId;

    // Select that slide in the UI and turn descriptions ON (pins the slide).
    await click(`portfolio-slide-${candidateIndex + 1}`);
    await click('portfolio-slide-setting-showDescription', true);

    // Select one photo on that pinned slide and turn descriptions OFF for that photo only.
    await click(`portfolio-select-photo-${suppressedShotId}`);
    await click('portfolio-photo-setting-showDescription', false);

    // Add a new synthetic photo to that work.
    snapshot = {
      ...snapshot,
      works: snapshot.works.map((w) =>
        w.id === targetWorkId
          ? {
              ...w,
              shots: [
                ...w.shots,
                {
                  id: 'sh_added_q1',
                  order: 99,
                  isCover: false,
                  width: 900,
                  height: 1200,
                  ratio: 0.75,
                  orientation: 'vertical',
                  variant: 'detail',
                  title: 'Dodane zdjęcie',
                  description: null,
                  caption: '2025, detail',
                  imageKey: 'img_000000000000q1ad',
                },
              ],
            }
          : w,
      ),
    };

    // Simulate app restart: unmount UI, create brand-new PortfolioService reading the same disk files, remount.
    await act(async () => root?.unmount());
    root = null;
    electronMock.handlers.clear();
    createService(() => snapshot);
    await mount({ tab: `v:${v2Id}` });

    // Confirm raw files on disk match our expectations.
    expect(fs.existsSync(portfolioMasterPath(vaultRoot))).toBe(true);
    expect(fs.existsSync(portfolioVersionPath(vaultRoot, 'full-portfolio'))).toBe(true);
    expect(fs.existsSync(portfolioVersionPath(vaultRoot, v2Id))).toBe(true);

    const afterRestart = loadPortfolio(vaultRoot);
    const masterAfter = afterRestart.master.data;
    const v1After = afterRestart.versions.find((v) => v.data.id === 'full-portfolio')!.data;
    const v2After = afterRestart.versions.find((v) => v.data.id === v2Id)!.data;

    // Master & Version 1 stayed untouched.
    // A new portfolio starts on the Gallery theme.
    expect(masterAfter.settings).toEqual({ theme: 'gallery', accent: 'teka' });
    expect(v1After.settings).toEqual({});
    expect(v1After.selection).toEqual({ mode: 'follow', ids: [] });
    expect(v1After.slides).toEqual({});
    expect(v1After.shots).toEqual({});

    // Version 2 kept all intended changes and adjustments after restart.
    expect(v2After.settings).toEqual({
      background: '#111111',
      pageFormat: 'a4-landscape',
      showDescription: false,
    });
    expect(v2After.selection).toEqual({ mode: 'follow', ids: ['INV-2025-002'] });
    expect(v2After.slides[targetSlide.id]).toBeDefined();
    expect(v2After.slides[targetSlide.id].settings.showDescription).toBe(true);
    expect(v2After.slides[targetSlide.id].shots).toEqual(targetSlide.images.map((i) => i.shotId));
    expect(v2After.shots[suppressedShotId]).toEqual({ showDescription: false });

    // In Version 2's composed deck after adding sh_added_q1:
    // - added photo appears (no shot repeated across deck)
    // - pinned slide survived with exact shots and showDescription: true
    // - suppressed photo has showDescription: false and no description
    // - other photo on the pinned slide has showDescription: true
    // - non-overridden slides have showDescription: false
    const v2DeckAfter = composeDeck({
      snapshot,
      master: masterAfter,
      version: v2After,
    });
    const allShotIds = v2DeckAfter.slides.flatMap((s) => s.images.map((i) => i.shotId));
    expect(new Set(allShotIds).size).toBe(allShotIds.length);
    expect(allShotIds).toContain('sh_added_q1');

    const pinnedAfter = v2DeckAfter.slides.find((s) => s.id === targetSlide.id);
    expect(pinnedAfter).toBeDefined();
    expect(pinnedAfter!.pinned).toBe(true);
    expect(pinnedAfter!.images.map((i) => i.shotId)).toEqual(
      targetSlide.images.map((i) => i.shotId),
    );
    const suppressedImg = pinnedAfter!.images.find((i) => i.shotId === suppressedShotId)!;
    const survivingImg = pinnedAfter!.images.find((i) => i.shotId === survivingShotId)!;
    expect(suppressedImg.showDescription).toBe(false);
    expect(suppressedImg.description).toBeUndefined();
    expect(survivingImg.showDescription).toBe(true);

    const otherWorkSlides = v2DeckAfter.slides.filter(
      (s) => s.kind === 'work' && s.id !== targetSlide.id,
    );
    expect(otherWorkSlides.length).toBeGreaterThan(0);
    for (const other of otherWorkSlides) {
      expect(other.images.every((i) => i.showDescription === false)).toBe(true);
      expect(other.text.description).toBeUndefined();
    }

    // Export both versions via IPC and verify both succeed cleanly.
    const exportV1 = (await electronMock.ipcRenderer.invoke('teka:portfolioExportPdf', {
      versionId: 'full-portfolio',
      exportName: 'Full portfolio',
    })) as { ok: boolean; data?: { format: string; outputPath: string; pageCount: number } };
    const exportV2 = (await electronMock.ipcRenderer.invoke('teka:portfolioExportPdf', {
      versionId: v2Id,
      exportName: 'Example Gallery Dark',
    })) as { ok: boolean; data?: { format: string; outputPath: string; pageCount: number } };

    expect(exportV1.ok).toBe(true);
    expect(exportV2.ok).toBe(true);
    expect(exportV1.data?.format).toBe('16:9');
    expect(exportV2.data?.format).toBe('a4-landscape');
    expect(fs.existsSync(exportV1.data!.outputPath)).toBe(true);
    expect(fs.existsSync(exportV2.data!.outputPath)).toBe(true);
  });

  it('produces byte-identical Snapshot, Deck, and HTML for identical and shuffled inputs with zero canaries', () => {
    const baseInput = createPortfolioFixtureCatalogue();
    const snapA = buildPortfolioSnapshot(baseInput);
    const snapB = buildPortfolioSnapshot(shufflePortfolioFixtureCatalogue(baseInput, 42));
    const snapC = buildPortfolioSnapshot(shufflePortfolioFixtureCatalogue(baseInput, 99));

    const snapBytesA = Buffer.from(JSON.stringify(snapA), 'utf8');
    expect(snapBytesA.equals(Buffer.from(JSON.stringify(snapB), 'utf8'))).toBe(true);
    expect(snapBytesA.equals(Buffer.from(JSON.stringify(snapC), 'utf8'))).toBe(true);

    const state = loadPortfolio(vaultRoot);
    const deck1 = composeDeck({
      snapshot: snapA,
      master: state.master.data,
      version: state.versions[0].data,
    });
    const deck2 = composeDeck({
      snapshot: snapC,
      master: state.master.data,
      version: state.versions[0].data,
    });
    expect(
      Buffer.from(JSON.stringify(deck1), 'utf8').equals(
        Buffer.from(JSON.stringify(deck2), 'utf8'),
      ),
    ).toBe(true);

    const html1 = renderDeck(deck1, { mode: 'export', fontMode: 'inline' }).html;
    const html2 = renderDeck(deck2, { mode: 'export', fontMode: 'inline' }).html;
    expect(Buffer.from(html1, 'utf8').equals(Buffer.from(html2, 'utf8'))).toBe(true);
    for (const canary of PORTFOLIO_FIXTURE_CANARY_VALUES) {
      expect(html1).not.toContain(canary);
    }
  });

  it('fits 16:9 and A4 landscape previews inside 800, 1280, and 1920 viewports with zero overflow', () => {
    const viewports = [
      { name: '800x600', width: 800, height: 600, strip: 140, settings: 220, stagePad: 24, chromeH: 130 },
      { name: '1280x800', width: 1280, height: 800, strip: 200, settings: 280, stagePad: 32, chromeH: 130 },
      { name: '1920x1080', width: 1920, height: 1080, strip: 200, settings: 280, stagePad: 32, chromeH: 130 },
    ];
    const formats: Array<{ format: PortfolioPageFormat; ratio: number }> = [
      { format: '16:9', ratio: 1280 / 720 },
      { format: 'a4-landscape', ratio: 1122 / 793 },
    ];

    for (const vp of viewports) {
      const availW = vp.width - vp.strip - vp.settings - vp.stagePad;
      const availH = vp.height - vp.chromeH - vp.stagePad;
      for (const { format, ratio } of formats) {
        const box = fitPreviewBox(availW, availH, format);
        expect(box.width, `${vp.name} ${format} width`).toBeLessThanOrEqual(availW);
        expect(box.height, `${vp.name} ${format} height`).toBeLessThanOrEqual(availH);
        expect(Math.abs(box.width / box.height - ratio), `${vp.name} ${format} ratio`).toBeLessThan(
          0.02,
        );
      }
    }
  });

  it('enforces Portfolio CSS breakpoints, --alert-error contrast token, Alt+1..9 reservation, and accessible keyboard focus', async () => {
    const portfolioCss = fs.readFileSync(
      path.join(REPO_ROOT, 'src/renderer/styles/portfolio.css'),
      'utf8',
    );
    expect(portfolioCss).toContain('@media (max-width: 1100px)');
    expect(portfolioCss).toContain('@media (max-width: 900px)');
    expect(portfolioCss).toContain('.teka-portfolio-tablist');
    expect(portfolioCss).toContain('.teka-portfolio-tab');
    expect(portfolioCss).toContain('.teka-portfolio-tabbar-actions');
    expect(portfolioCss).toContain('.teka-portfolio-swatch');
    expect(portfolioCss).toContain(':focus-visible');

    const globalsCss = fs.readFileSync(
      path.join(REPO_ROOT, 'src/renderer/styles/globals.css'),
      'utf8',
    );
    expect(globalsCss).toContain("@import './portfolio.css';");

    const tsxFiles = collectTsxFiles(path.join(REPO_ROOT, 'src/renderer/portfolio'));
    expect(tsxFiles.length).toBeGreaterThan(0);
    for (const file of tsxFiles) {
      const src = fs.readFileSync(file, 'utf8');
      expect(src, `${path.relative(REPO_ROOT, file)} must not reference undefined --color-danger`).not.toContain(
        '--color-danger',
      );
    }

    const layoutPickerSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/renderer/portfolio/adjustments/LayoutPicker.tsx'),
      'utf8',
    );
    expect(layoutPickerSrc).not.toContain('disabled:opacity-40');
    expect(layoutPickerSrc).toContain('disabled:cursor-not-allowed');
    expect(layoutPickerSrc).toContain('title={choice.reason');

    // Alt+1..9 must stay free for future app tabs.
    for (let n = 1; n <= 9; n += 1) {
      expect(
        resolvePortfolioTabShortcut(
          { key: String(n), ctrlKey: false, metaKey: false, altKey: true, shiftKey: false },
          ['master', 'v:full-portfolio'],
          'master',
        ),
      ).toBeNull();
      expect(
        resolveModeShortcutAction({
          key: String(n),
          ctrlKey: false,
          metaKey: false,
          altKey: true,
          shiftKey: false,
          needsFirstRunIdentity: false,
          modalOpen: false,
        }),
      ).toBeNull();
    }

    // ArrowLeft/ArrowRight/Home/End move selection AND focus across Portfolio tabs.
    const snapshot = buildPortfolioSnapshot(createPortfolioFixtureCatalogue());
    createService(() => snapshot);
    await mount({ tab: 'master' });
    await click('portfolio-new-version');
    await type('portfolio-new-name', 'Second Version');
    await click('portfolio-new-create');

    const masterTab = find('portfolio-tab-master')!;
    const fullTab = find('portfolio-tab-full-portfolio')!;
    const secondTab = find('portfolio-tab-second-version')!;

    await act(async () => {
      secondTab.dispatchEvent(new dom.FakeEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    });
    await settle();
    expect(masterTab.getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      masterTab.dispatchEvent(new dom.FakeEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    });
    await settle();
    expect(fullTab.getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      fullTab.dispatchEvent(new dom.FakeEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    });
    await settle();
    expect(secondTab.getAttribute('aria-selected')).toBe('true');
  });
});
