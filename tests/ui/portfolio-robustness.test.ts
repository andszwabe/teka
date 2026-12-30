import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderDeck } from '../../src/core/layouts/renderer';
import { BUILT_IN_LAYOUT_MANIFESTS, composeDeck } from '../../src/core/portfolio/compose';
import {
  createVersion,
  loadPortfolio,
  saveMaster,
  saveVersion,
} from '../../src/core/portfolio/store';
import type { Deck, Master, Snapshot, Version } from '../../src/core/portfolio/types';
import type { PortfolioLayoutSummary } from '../../src/shared/ipc';
import { createFakeDom, type FakeDomElement } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

type Shell = React.FC<Record<string, unknown>>;

const BUILT_IN_LAYOUTS: PortfolioLayoutSummary[] = Object.values(BUILT_IN_LAYOUT_MANIFESTS).map(
  (m) => ({
    id: m.id,
    name: m.name,
    role: m.role,
    variants: [...m.variants],
    builtIn: true,
    valid: true,
    summary: 'Built-in Layout',
    issues: [],
    images: { ...m.images },
    textTiers: [...m.textTiers],
  }),
);

function makeShot(id: string, width = 1600, height = 1000, description: string | null = null) {
  return {
    id,
    order: 1,
    isCover: true,
    width,
    height,
    ratio: width / height,
    orientation: width < height ? ('vertical' as const) : ('horizontal' as const),
    variant: null,
    title: null,
    description,
    caption: null,
    imageKey: `img_${id}`,
  };
}

function makeWork(id: string, title: string, shots = [makeShot(`sh_${id}`)]) {
  return {
    id,
    projectIds: [],
    title,
    creators: ['Marcel Broodthaers'],
    year: '1968',
    medium: 'Oil on canvas',
    dimensions: '100 x 80 cm',
    caption: '1968, Oil on canvas, 100 x 80 cm',
    description: `Synthetic catalogue note for ${title}.`,
    shots,
  };
}

function makeSynthetic100Snapshot(): Snapshot {
  return {
    schema: 1,
    artist: { name: 'Marcel Broodthaers', bio: null, contact: 'Example Gallery' },
    projects: [],
    works: Array.from({ length: 100 }, (_, i) => {
      const id = `SYN-${String(i + 1).padStart(3, '0')}`;
      return makeWork(id, `Synthetic Study ${i + 1}`, [
        makeShot(`sh_${id}`, 1600, 1000, 'Synthetic catalogue note for benchmark slide. '.repeat(6)),
      ]);
    }),
  };
}

interface PreviewModel {
  indexDeckHtml: (html: string) => unknown;
  extractSingleSlideDocument: (indexed: unknown, slideId: string) => string;
  singleSlideDocument: (html: string, slideId: string) => string;
}

describe('A3 Portfolio interface robustness', () => {
  let server: ViteDevServer;
  let PortfolioShell: Shell;
  let previewModel: PreviewModel;
  let resolvePortfolioTabShortcut: (
    e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean },
    tabs: readonly string[],
    active: string,
  ) => string | null;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let tmpRoot: string;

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
      PortfolioShell: Shell;
      resolvePortfolioTabShortcut: typeof resolvePortfolioTabShortcut;
    };
    PortfolioShell = shellMod.PortfolioShell;
    resolvePortfolioTabShortcut = shellMod.resolvePortfolioTabShortcut;
    previewModel = (await server.ssrLoadModule(
      '/src/renderer/portfolio/version/model.ts',
    )) as unknown as PreviewModel;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-a3-'));
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
    vi.unstubAllGlobals();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 25))));
  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const activeEl = () => (dom.doc as { activeElement: FakeDomElement }).activeElement;

  async function click(testId: string, checked?: boolean) {
    const el = find(testId);
    expect(el, `Expected element [data-testid="${testId}"]`).not.toBeNull();
    if (checked !== undefined) (el as unknown as { checked: boolean }).checked = checked;
    await act(async () => el!.click());
    await settle();
  }

  async function keyOn(
    target: FakeDomElement | { dispatchEvent(ev: object): boolean },
    init: {
      key: string;
      ctrlKey?: boolean;
      metaKey?: boolean;
      altKey?: boolean;
      shiftKey?: boolean;
    },
  ) {
    const ev = new dom.FakeEvent('keydown', {
      bubbles: true,
      cancelable: true,
      ...init,
    }) as { defaultPrevented: boolean };
    await act(async () => {
      target.dispatchEvent(ev);
    });
    await settle();
    return ev;
  }

  function createEnv(
    snapshot: Snapshot,
    options: { layouts?: PortfolioLayoutSummary[]; extraVersion?: boolean } = {},
  ) {
    const state = loadPortfolio(tmpRoot);
    saveMaster(tmpRoot, {
      ...state.master.data,
      order: snapshot.works.map((w) => w.id),
    });
    if (options.extraVersion) {
      createVersion(tmpRoot, { name: 'Example Gallery' });
    }
    const layouts = options.layouts ?? BUILT_IN_LAYOUTS;
    const read = () => loadPortfolio(tmpRoot);
    const makeDeck = (versionId = 'full-portfolio'): Deck =>
      composeDeck({
        snapshot,
        master: read().master.data,
        version: read().versions.find((v) => v.data.id === versionId)!.data,
      });

    const teka = {
      portfolioLoad: vi.fn<() => Promise<unknown>>(async () => ({
        ok: true,
        data: { ...read(), layouts, snapshot },
      })),
      portfolioSaveMaster: vi.fn(async (next: Master, opts?: { expectedRevision?: string }) => ({
        ok: true,
        data: saveMaster(tmpRoot, next, opts),
      })),
      portfolioSaveVersion: vi.fn(async (next: Version, opts?: { expectedRevision?: string }) => ({
        ok: true,
        data: saveVersion(tmpRoot, next, opts),
      })),
      portfolioCreateVersion: vi.fn(async (input: { name: string }) => ({
        ok: true,
        data: createVersion(tmpRoot, input),
      })),
      portfolioDuplicateVersion: vi.fn(),
      portfolioDeleteVersion: vi.fn(),
      portfolioPreview: vi.fn<(input: { versionId?: string }) => Promise<unknown>>(
        async (input: { versionId?: string }) => {
          const deck = makeDeck(input.versionId);
          const rendered = renderDeck(deck, { mode: 'export', fontMode: 'inline' });
          return {
            ok: true,
            data: {
              html: rendered.html,
              deck,
              warnings: deck.warnings,
              missingImages: [],
              format: deck.format,
            },
          };
        },
      ),
      portfolioListLayouts: vi.fn(async () => ({ ok: true, data: layouts })),
      portfolioCustomizeLayout: vi.fn(),
      portfolioShowLayoutFolder: vi.fn(),
      portfolioExportPdf: vi.fn(),
      portfolioShowExportedPdf: vi.fn(),
    };

    return { teka, makeDeck, read };
  }

  async function mount(teka: object, initialTab = 'master') {
    await act(async () => root?.unmount());
    (dom.win as unknown as { teka: object }).teka = teka;
    const Harness: React.FC = () => {
      const [modeState, setModeState] = React.useState<Record<string, unknown>>({ tab: initialTab });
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

  it('supports keyboard-only navigation across tabs, new-version form, modals, strip, aside Escape, and intro picker', async () => {
    const snapshot: Snapshot = {
      schema: 1,
      artist: { name: 'Marcel Broodthaers', bio: null, contact: 'Example Gallery' },
      projects: [],
      works: [
        makeWork('a', 'Work A', [makeShot('sh_a1', 800, 1000), makeShot('sh_a2', 800, 1000)]),
        makeWork('b', 'Work B', [makeShot('sh_b1', 1500, 1000)]),
        makeWork('c', 'Work C', [makeShot('sh_c1', 1200, 1000)]),
      ],
    };
    const env = createEnv(snapshot, { extraVersion: true });
    await mount(env.teka, 'master');

    // Tablist ARIA & tabpanel wiring + Alt+1..9 stay free.
    const tabpanel = find('portfolio-shell')!.querySelector('[role="tabpanel"]')!;
    expect(tabpanel.getAttribute('aria-labelledby')).toBe('portfolio-tab-master');
    expect(find('portfolio-tab-master')!.getAttribute('aria-controls')).toBe('portfolio-tabpanel');
    expect(find('portfolio-tab-master')!.getAttribute('tabindex')).toBe('0');
    expect(find('portfolio-tab-full-portfolio')!.getAttribute('tabindex')).toBe('-1');
    for (let n = 1; n <= 9; n += 1) {
      expect(
        resolvePortfolioTabShortcut(
          { key: String(n), ctrlKey: false, metaKey: false, altKey: true, shiftKey: false },
          ['master', 'v:full-portfolio', 'v:example-gallery'],
          'master',
        ),
      ).toBeNull();
    }

    const versionIds = env.read().versions.map((v) => v.data.id);
    const [firstVer, secondVer] = versionIds;

    // ArrowRight / ArrowLeft / End / Home move selection & focus & tabpanel label.
    await keyOn(find('portfolio-tab-master')!, { key: 'ArrowRight' });
    expect(find(`portfolio-tab-${firstVer}`)!.getAttribute('aria-selected')).toBe('true');
    expect(activeEl()).toBe(find(`portfolio-tab-${firstVer}`));
    expect(tabpanel.getAttribute('aria-labelledby')).toBe(`portfolio-tab-${firstVer}`);
    await keyOn(find(`portfolio-tab-${firstVer}`)!, { key: 'End' });
    expect(find(`portfolio-tab-${secondVer}`)!.getAttribute('aria-selected')).toBe('true');
    expect(activeEl()).toBe(find(`portfolio-tab-${secondVer}`));
    await keyOn(find(`portfolio-tab-${secondVer}`)!, { key: 'ArrowLeft' });
    expect(find(`portfolio-tab-${firstVer}`)!.getAttribute('aria-selected')).toBe('true');
    await keyOn(find(`portfolio-tab-${firstVer}`)!, { key: 'Home' });
    expect(find('portfolio-tab-master')!.getAttribute('aria-selected')).toBe('true');

    // Ctrl+Tab / Ctrl+Shift+Tab / Ctrl+2 shortcuts.
    await keyOn(dom.win, { key: 'Tab', ctrlKey: true });
    expect(find(`portfolio-tab-${firstVer}`)!.getAttribute('aria-selected')).toBe('true');
    await keyOn(dom.win, { key: 'Tab', ctrlKey: true, shiftKey: true });
    expect(find('portfolio-tab-master')!.getAttribute('aria-selected')).toBe('true');

    // Intro photo picker Escape closes and restores focus to trigger button.
    const introBtn = find('portfolio-intro-photo')!;
    introBtn.focus();
    await click('portfolio-intro-photo');
    expect(find('portfolio-intro-picker')).not.toBeNull();
    await keyOn(find('portfolio-intro-picker')!, { key: 'Escape' });
    expect(find('portfolio-intro-picker')).toBeNull();
    expect(activeEl()).toBe(introBtn);

    // New version form: empty submit shows inline alert; Escape closes and restores focus.
    const newBtn = find('portfolio-new-version')!;
    newBtn.focus();
    await click('portfolio-new-version');
    await click('portfolio-new-create');
    expect(find('portfolio-new-name-error')?.getAttribute('role')).toBe('alert');
    expect(find('portfolio-new-name')).not.toBeNull();
    await keyOn(find('portfolio-new-name')!, { key: 'Escape' });
    expect(find('portfolio-new-name')).toBeNull();
    expect(activeEl()).toBe(find('portfolio-new-version'));

    // LayoutsModal: opens with focus inside, traps Tab / Shift+Tab, Escape restores focus to trigger.
    const layoutsTrigger = find('portfolio-layouts-open')!;
    layoutsTrigger.focus();
    await click('portfolio-layouts-open');
    const layoutsModal = find('portfolio-layouts-modal')!;
    const layoutsClose = find('portfolio-layouts-close')!;
    expect(activeEl()).toBe(layoutsClose);
    const submitBtn = find('portfolio-customize-submit')!;
    submitBtn.focus();
    const tabForward = await keyOn(submitBtn, { key: 'Tab' });
    expect(tabForward.defaultPrevented).toBe(true);
    expect(activeEl()).toBe(find('portfolio-layouts-reload'));
    const tabBack = await keyOn(find('portfolio-layouts-reload')!, { key: 'Tab', shiftKey: true });
    expect(tabBack.defaultPrevented).toBe(true);
    expect(activeEl()).toBe(submitBtn);
    await keyOn(layoutsModal, { key: 'Escape' });
    expect(find('portfolio-layouts-modal')).toBeNull();
    expect(activeEl()).toBe(layoutsTrigger);

    // Switch to version via Ctrl+2 and verify Delete dialog focus trap & restoration.
    await keyOn(dom.win, { key: '2', ctrlKey: true });
    expect(find('portfolio-version')).not.toBeNull();
    const delTrigger = find('portfolio-version-delete')!;
    delTrigger.focus();
    await click('portfolio-version-delete');
    const cancelBtn = find('portfolio-delete-cancel')!;
    const confirmBtn = find('portfolio-delete-confirm')!;
    expect(activeEl()).toBe(cancelBtn);
    await keyOn(cancelBtn, { key: 'Tab', shiftKey: true });
    expect(activeEl()).toBe(confirmBtn);
    await keyOn(confirmBtn, { key: 'Tab' });
    expect(activeEl()).toBe(cancelBtn);
    await keyOn(cancelBtn, { key: 'Escape' });
    expect(find('portfolio-delete-dialog')).toBeNull();
    expect(activeEl()).toBe(delTrigger);

    // SlideStrip roving tabindex and ArrowDown / ArrowUp / End / Home focus tracking.
    const strip = find('portfolio-strip')!;
    const stripBtns = strip.querySelectorAll('button');
    expect(stripBtns.filter((b) => b.getAttribute('tabindex') === '0')).toHaveLength(1);
    stripBtns[0].focus();
    await keyOn(stripBtns[0], { key: 'ArrowDown' });
    expect(activeEl()).toBe(find('portfolio-slide-2'));
    await keyOn(find('portfolio-slide-2')!, { key: 'End' });
    const lastIdx = env.makeDeck().slides.length;
    expect(activeEl()).toBe(find(`portfolio-slide-${lastIdx}`));
    await keyOn(find(`portfolio-slide-${lastIdx}`)!, { key: 'Home' });
    expect(activeEl()).toBe(find('portfolio-slide-1'));

    // Slide level Escape blur-first when focused on editable select, then returns to Version and focuses breadcrumb.
    await click('portfolio-slide-1');
    const slideSelect = find('portfolio-slide-setting-textSource')!;
    slideSelect.focus();
    await keyOn(slideSelect, { key: 'Escape' });
    expect(find('portfolio-slide-panel')).not.toBeNull();
    expect(activeEl()).not.toBe(slideSelect);
    await keyOn(find('portfolio-slide-panel')!, { key: 'Escape' });
    expect(find('portfolio-slide-panel')).toBeNull();
    expect(activeEl()).toBe(find('portfolio-level-version'));

    // Photo level Escape returns to Slide level and focuses Slide breadcrumb.
    await click('portfolio-slide-1');
    await click('portfolio-select-photo-sh_a1');
    expect(find('portfolio-photo-panel')).not.toBeNull();
    await keyOn(find('portfolio-photo-panel')!, { key: 'Escape' });
    expect(find('portfolio-photo-panel')).toBeNull();
    expect(find('portfolio-slide-panel')).not.toBeNull();
    expect(activeEl()).toBe(find('portfolio-level-slide'));
  });

  it('provides accessible labels, groups, contrast tokens, and focus-visible CSS rules', async () => {
    const snapshot: Snapshot = {
      schema: 1,
      artist: { name: 'Marcel Broodthaers', bio: null, contact: 'Example Gallery' },
      projects: [],
      works: [makeWork('a', 'Work A')],
    };
    const env = createEnv(snapshot);
    await mount(env.teka, 'master');

    // Master DefaultsSection labels and swatch group.
    await click('portfolio-background-111111');
    expect(find('portfolio-reset-background')!.getAttribute('aria-label')).toBe('Reset background');
    expect(dom.container.querySelector('[aria-label="Background colour"]')?.getAttribute('role')).toBe('group');

    // WorksList accessible labels.
    expect(find('portfolio-photos-a')!.getAttribute('aria-label')).toBe('1 photo for Work A');
    expect(find('portfolio-remove-a')!.getAttribute('aria-label')).toBe('Remove Work A from portfolio');
    await click('portfolio-photos-a');
    expect(find('portfolio-photo-sh_a')!.getAttribute('aria-label')).toBe('Include Work A, photo 1');

    // VersionSettings explicit aria-labels and selected slide number contrast.
    await click('portfolio-tab-full-portfolio');
    expect(find('portfolio-version-setting-showTitle')!.getAttribute('aria-label')).toBe('Show titles');
    expect(find('portfolio-version-setting-showDescription')!.getAttribute('aria-label')).toBe(
      'Show descriptions',
    );
    expect(find('portfolio-version-setting-showCaption')!.getAttribute('aria-label')).toBe(
      'Show captions',
    );
    const slide1Btn = find('portfolio-slide-1')!;
    const numberSpan = slide1Btn.querySelector('span')!;
    expect((numberSpan as unknown as { style: Record<string, string> }).style.color).toBe(
      'var(--text-primary)',
    );
    await click('portfolio-version-photos-a');
    expect(find('portfolio-version-photo-sh_a')!.getAttribute('aria-label')).toBe(
      'Show Work A, photo 1',
    );

    const portfolioCss = fs.readFileSync(
      path.join(REPO_ROOT, 'src/renderer/styles/portfolio.css'),
      'utf8',
    );
    expect(portfolioCss).toContain(".teka-portfolio input[type='text']:focus-visible");
    expect(portfolioCss).toContain('.teka-portfolio textarea:focus-visible');
    expect(portfolioCss).toContain('.teka-portfolio-slide-btn:focus-visible');
    expect(portfolioCss).toContain('.teka-portfolio-slide-frame-selected');
  });

  it('handles load errors, preview errors, empty decks, 0-photo works, empty LayoutsModal, and broken strip images', async () => {
    const snapshot: Snapshot = {
      schema: 1,
      artist: { name: 'Marcel Broodthaers', bio: null, contact: null },
      projects: [],
      works: [makeWork('empty', 'No Photos Work', []), makeWork('a', 'Work A')],
    };
    const env = createEnv(snapshot, { layouts: [] });

    // Load error + Retry recovery.
    const realLoad = env.teka.portfolioLoad.getMockImplementation()!;
    env.teka.portfolioLoad.mockResolvedValueOnce({
      ok: false,
      code: 'IO_ERROR',
      message: 'internal detail',
    });
    await mount(env.teka, 'master');
    const loadAlert = find('portfolio-load-error')!.querySelector('[role="alert"]');
    expect(loadAlert).not.toBeNull();
    expect(loadAlert!.textContent).not.toContain('internal detail');
    env.teka.portfolioLoad.mockImplementationOnce(realLoad);
    await click('portfolio-load-retry');
    expect(find('portfolio-work-empty')).not.toBeNull();

    // 0-photo work in Master.
    await click('portfolio-photos-empty');
    expect(find('portfolio-work-no-photos-empty')!.textContent).toBe('No photos for this work.');

    // Empty LayoutsModal state.
    await click('portfolio-layouts-open');
    expect(find('portfolio-layouts-empty')).not.toBeNull();
    const customizeSelect = find('portfolio-customize-source')!;
    expect(customizeSelect.textContent).toContain('No valid Layouts available');
    await click('portfolio-layouts-close');

    // Preview error + Retry recovery.
    const realPreview = env.teka.portfolioPreview.getMockImplementation()!;
    env.teka.portfolioPreview.mockResolvedValueOnce({
      ok: false,
      code: 'IO_ERROR',
      message: 'secret path',
    });
    await click('portfolio-tab-full-portfolio');
    const previewErr = find('portfolio-preview-error')!;
    expect(previewErr.getAttribute('role')).toBe('alert');
    expect((previewErr as unknown as { style: Record<string, string> }).style.color).toBe(
      'var(--alert-error)',
    );
    env.teka.portfolioPreview.mockImplementationOnce(realPreview);
    await click('portfolio-preview-retry');
    expect(find('portfolio-preview-frame')).not.toBeNull();

    // 0-photo work in Version works list.
    await click('portfolio-version-photos-empty');
    expect(find('portfolio-version-no-photos-empty')!.textContent).toBe('No photos for this work.');

    // Broken image fallback in SlideStrip.
    const stripImg = find('portfolio-slide-1')!.querySelector('img')!;
    await act(async () => {
      stripImg.dispatchEvent(new dom.FakeEvent('error', { bubbles: false }));
    });
    await settle();
    expect(find('portfolio-slide-1')!.querySelector('[data-testid="portfolio-strip-img-fallback"]')).not.toBeNull();

    // All works excluded -> both preview empty and strip empty messages show.
    await click('portfolio-version-include-a', false);
    await click('portfolio-version-include-empty', false);
    expect(find('portfolio-preview-empty')).not.toBeNull();
    expect(find('portfolio-strip-empty')!.textContent).toBe('No slides yet.');
  });

  it('extracts a single slide and windows SlideStrip cleanly for a synthetic 100-slide deck', async () => {
    const snapshot = makeSynthetic100Snapshot();
    const env = createEnv(snapshot);
    const deck = env.makeDeck();
    expect(deck.slides).toHaveLength(100);

    const rendered = renderDeck(deck, { mode: 'export', fontMode: 'inline' });
    const indexed = previewModel.indexDeckHtml(rendered.html);
    const extracted = previewModel.extractSingleSlideDocument(indexed, deck.slides[49].id);

    const sectionCount = (extracted.match(/class="teka-slide\b/g) ?? []).length;
    const imgCount = (extracted.match(/<img\b/g) ?? []).length;
    expect(sectionCount).toBe(1);
    expect(imgCount).toBe(1);
    expect(Buffer.byteLength(extracted)).toBeLessThan(Buffer.byteLength(rendered.html) - 100_000);

    await mount(env.teka, 'v:full-portfolio');
    const strip = find('portfolio-strip')!;
    expect(strip.querySelectorAll('li').length).toBeLessThanOrEqual(24);

    // Jump to slide 100 with End.
    find('portfolio-slide-1')!.focus();
    await keyOn(find('portfolio-slide-1')!, { key: 'End' });
    const slide100 = find('portfolio-slide-100')!;
    expect(slide100).not.toBeNull();
    expect(slide100.getAttribute('aria-current')).toBe('true');
    expect(activeEl()).toBe(slide100);
    const frameDoc100 = find('portfolio-preview-frame')!.getAttribute('srcdoc') ?? '';
    expect((frameDoc100.match(/class="teka-slide\b/g) ?? []).length).toBe(1);
    expect(frameDoc100).toContain(`data-slide-id="${deck.slides[99].id}"`);

    // Return to slide 1 with Home, jump +10 with PageDown, walk 30 slides with ArrowDown.
    await keyOn(slide100, { key: 'Home' });
    expect(activeEl()).toBe(find('portfolio-slide-1'));
    await keyOn(find('portfolio-slide-1')!, { key: 'PageDown' });
    expect(activeEl()).toBe(find('portfolio-slide-11'));
    await keyOn(find('portfolio-slide-11')!, { key: 'PageUp' });
    expect(activeEl()).toBe(find('portfolio-slide-1'));

    for (let i = 1; i <= 30; i += 1) {
      const current = find(`portfolio-slide-${i}`)!;
      await keyOn(current, { key: 'ArrowDown' });
      expect(activeEl()).toBe(find(`portfolio-slide-${i + 1}`));
    }
  });
});
