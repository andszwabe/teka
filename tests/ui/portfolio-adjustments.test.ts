import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_LAYOUT_MANIFESTS, composeDeck } from '../../src/core/portfolio/compose';
import {
  resetShotSetting,
  resetSlideSetting,
  setShotSetting,
  setSlideSetting,
} from '../../src/core/portfolio/resolve';
import {
  createVersion,
  loadPortfolio,
  saveMaster,
  saveVersion,
} from '../../src/core/portfolio/store';
import type { Deck, Master, Snapshot, Version } from '../../src/core/portfolio/types';
import { createFakeDom } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const ID = 'full-portfolio';

function shot(id: string, width: number, height: number) {
  return {
    id,
    order: null,
    isCover: false,
    width,
    height,
    ratio: width / height,
    orientation: width < height ? ('vertical' as const) : ('horizontal' as const),
    variant: null,
    title: null,
    description: null,
    caption: null,
    imageKey: `img_${id}`,
  };
}

function work(id: string, shots: ReturnType<typeof shot>[]) {
  return {
    id,
    projectIds: [],
    title: `Work ${id}`,
    creators: ['Marcel Broodthaers'],
    year: '1968',
    medium: null,
    dimensions: null,
    caption: null,
    description: 'A short text.',
    shots,
  };
}

/** Work a makes one page with two photos; work b one page with a wide photo. */
const SNAPSHOT: Snapshot = {
  schema: 1,
  artist: { name: '', bio: null, contact: null },
  projects: [],
  works: [
    work('a', [shot('sh_a1', 800, 1000), shot('sh_a2', 800, 1000)]),
    work('b', [shot('sh_b1', 1500, 1000)]),
  ],
};

const LAYOUTS = Object.values(BUILT_IN_LAYOUT_MANIFESTS).map((m) => ({
  id: m.id,
  name: m.name,
  role: m.role,
  variants: [...m.variants],
  builtIn: true,
  valid: true,
  summary: 'Built-in Layout',
}));

function createVault(vaultRoot: string) {
  const state = loadPortfolio(vaultRoot);
  saveMaster(vaultRoot, {
    ...state.master.data,
    order: ['a', 'b'],
    intro: { heading: 'Introduction', body: '', contact: '' },
  });
  const read = () => loadPortfolio(vaultRoot);
  const version = (id = ID) => read().versions.find((v) => v.data.id === id)!.data;
  const deck = (id = ID): Deck =>
    composeDeck({ snapshot: SNAPSHOT, master: read().master.data, version: version(id) });
  const teka = {
    portfolioLoad: vi.fn(async () => ({
      ok: true,
      data: {
        ...read(),
        layouts: LAYOUTS,
        snapshot: SNAPSHOT,
        knownShotIds: SNAPSHOT.works.flatMap((w) => w.shots.map((s) => s.id)),
        knownShotsIncomplete: false,
      },
    })),
    portfolioSaveVersion: vi.fn(async (next: Version, options: { expectedRevision?: string }) => ({
      ok: true,
      data: saveVersion(vaultRoot, next, options),
    })),
    portfolioPreview: vi.fn(async (input: { versionId?: string }) => {
      const made = deck(input.versionId);
      return {
        ok: true,
        data: {
          html: '<html><head></head><body></body></html>',
          deck: made,
          warnings: made.warnings,
          missingImages: [],
          format: made.format,
        },
      };
    }),
  };
  return {
    teka,
    version,
    deck,
    master: (): Master => read().master.data,
    save: (change: (v: Version) => Version) => saveVersion(vaultRoot, change(version())),
  };
}

describe('U3 slide and photo adjustments', () => {
  let server: ViteDevServer;
  let PortfolioShell: React.FC<Record<string, unknown>>;
  /* The renderer module is loaded through Vite, as the Node type check does not cover it. */
  let model: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let vaultRoot: string;
  let vault: ReturnType<typeof createVault>;
  const openArtwork = vi.fn();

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
    model = await server.ssrLoadModule('/src/renderer/portfolio/adjustments/model.ts');
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
    vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-u3-'));
    vault = createVault(vaultRoot);
    openArtwork.mockReset();
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
    vi.unstubAllGlobals();
    fs.rmSync(vaultRoot, { recursive: true, force: true });
  });

  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 25))));
  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const text = (testId: string) => find(testId)?.textContent ?? '';

  async function click(testId: string, checked?: boolean) {
    const el = find(testId);
    expect(el, `Expected element [data-testid="${testId}"]`).not.toBeNull();
    if (checked !== undefined) (el as unknown as { checked: boolean }).checked = checked;
    await act(async () => el!.click());
    await settle();
  }

  async function mount() {
    (dom.win as unknown as { teka: object }).teka = vault.teka;
    const Harness: React.FC = () => {
      const [modeState, setModeState] = React.useState<Record<string, unknown>>({
        tab: `v:${ID}`,
      });
      const [away, setAway] = React.useState(false);
      // Leaving for Browse unmounts Portfolio and keeps its mode state, as the app does.
      return React.createElement(
        'div',
        null,
        React.createElement('button', {
          'data-testid': 'leave',
          onClick: () => setAway((a) => !a),
        }),
        away
          ? null
          : React.createElement(PortfolioShell, {
              summary: null,
              activeVaultRawPath: null,
              vaultLinked: true,
              setMode: () => undefined,
              openArtworkInBrowse: openArtwork,
              modeState,
              setModeState,
            }),
      );
    };
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(React.createElement(Harness));
    });
    await settle();
  }

  const slideOf = (shotId: string) =>
    vault.deck().slides.find((s) => s.images.some((i) => i.shotId === shotId))!;
  const numberOf = (shotId: string) =>
    vault.deck().slides.findIndex((s) => s.images.some((i) => i.shotId === shotId)) + 1;

  it('sets and resets values exactly as the engine does', () => {
    vault.save((v) => v);
    const version = vault.version();
    const slide = slideOf('sh_a1');
    const shots = slide.images.map((i) => i.shotId);

    const set = model.withSlideValues(version, slide, { showCaption: false });
    expect(set).toEqual(setSlideSetting(version, slide.id, 'showCaption', false, shots));
    expect(model.withSlideValues(set, slide, { showCaption: undefined })).toEqual(
      resetSlideSetting(set, slide.id, 'showCaption'),
    );
    const photo = model.withPhotoValue(version, 'sh_a1', 'imageFit', 'cover');
    expect(photo).toEqual(setShotSetting(version, 'sh_a1', 'imageFit', 'cover'));
    expect(model.withPhotoValue(photo, 'sh_a1', 'imageFit', undefined)).toEqual(
      resetShotSetting(photo, 'sh_a1', 'imageFit'),
    );
  });

  it('pins photo pages by their photos and text pages by their source', () => {
    vault.save((v) => v);
    for (const slide of vault.deck().slides) {
      vault.save((v) => model.withSlideValues(v, slide, { background: '#111111' }));
    }
    const deck = vault.deck();
    expect(deck.slides.every((s) => s.pinned && s.theme.background === '#111111')).toBe(true);
    expect(deck.warnings.filter((w) => w.kind === 'orphaned-pin')).toEqual([]);
    const intro = deck.slides.find((s) => s.kind === 'intro')!;
    expect(vault.version().slides[intro.id].anchor?.kind).toBe('intro');
    expect(vault.version().slides[slideOf('sh_a1').id].shots).toEqual(['sh_a1', 'sh_a2']);
  });

  it('overrides and resets at Master, version, slide and photo level', async () => {
    const master = vault.master();
    saveMaster(vaultRoot, { ...master, settings: { showCaption: false } });
    createVersion(vaultRoot, { name: 'Short' });
    await mount();
    expect(text('portfolio-inherited-showCaption')).toContain('From Master');
    await click('portfolio-version-setting-showCaption', true);
    expect(vault.version().settings).toEqual({ showCaption: true });

    const number = numberOf('sh_a1');
    const slideId = slideOf('sh_a1').id;
    await click(`portfolio-slide-${number}`);
    expect(text('portfolio-level-slide')).toBe(`Slide ${number}`);
    expect(text('portfolio-inherited-slide-showCaption')).toContain('From version');
    expect(vault.version().slides).toEqual({});
    await click('portfolio-slide-setting-showCaption', false);
    expect(vault.version().slides[slideId]).toEqual({
      shots: ['sh_a1', 'sh_a2'],
      settings: { showCaption: false },
    });

    await click('portfolio-select-photo-sh_a2');
    expect(text('portfolio-inherited-photo-showCaption')).toContain('From slide');
    await click('portfolio-photo-setting-showCaption', true);
    expect(vault.version().shots).toEqual({ sh_a2: { showCaption: true } });
    expect(slideOf('sh_a2').images.map((i) => i.showCaption)).toEqual([false, true]);

    await click('portfolio-version-reset-photo-showCaption');
    expect(vault.version().shots).toEqual({});
    await click('portfolio-level-slide');
    await click('portfolio-version-reset-slide-showCaption');
    expect(vault.version().slides[slideId].settings).toEqual({});
    await click('portfolio-level-version');
    await click('portfolio-version-reset-showCaption');
    expect(vault.version().settings).toEqual({});
    expect(vault.master().settings).toEqual({ showCaption: false });
    expect(vault.version('short')).toMatchObject({ settings: {}, slides: {}, shots: {} });
  });

  it('offers layouts, disables those that do not fit and resets to automatic', async () => {
    await mount();
    const slideId = slideOf('sh_b1').id;
    await click(`portfolio-slide-${numberOf('sh_b1')}`);
    const pair = find('portfolio-layout-pair-equal-height')!;
    expect(pair.getAttribute('disabled')).not.toBeNull();
    expect(pair.textContent).toContain('Needs 2 photos');
    expect(find('portfolio-layout-wide-full-bleed')!.textContent).toContain(
      'No room for the description',
    );

    await click('portfolio-layout-wide-text-left');
    expect(vault.version().slides[slideId]).toEqual({
      shots: ['sh_b1'],
      settings: { layout: 'wide', variant: 'text-left' },
    });
    expect(slideOf('sh_b1')).toMatchObject({ variant: 'text-left', pinned: true });
    expect(find('portfolio-layout-wide-text-left')!.getAttribute('aria-pressed')).toBe('true');

    await click('portfolio-slide-reset-layout');
    expect(vault.version().slides[slideId].settings).toEqual({});
    expect(slideOf('sh_b1').variant).not.toBe('text-left');
  });

  it('hides a photo in this version only and can show it again', async () => {
    await mount();
    await click(`portfolio-slide-${numberOf('sh_a1')}`);
    await click('portfolio-slide-setting-showCaption', false);
    await click('portfolio-select-photo-sh_a2');
    await click('portfolio-hide-photo');
    expect(vault.version().hiddenShots).toEqual(['sh_a2']);
    expect(dom.container.querySelector('[aria-label="Adjustments that no longer apply"]')).toBeNull();
    expect(vault.master().excludedShots).toEqual([]);
    // The selection stays with the same work.
    expect(find('portfolio-select-photo-sh_a1')).not.toBeNull();
    expect(find('portfolio-select-photo-sh_a2')).toBeNull();
    await click('portfolio-show-photo-sh_a2');
    expect(vault.version().hiddenShots).toEqual([]);
  });

  it('opens the work in Browse and returns to the same slide', async () => {
    await mount();
    const number = numberOf('sh_b1');
    await click(`portfolio-slide-${number}`);
    await click('portfolio-edit-text');
    expect(openArtwork).toHaveBeenCalledWith('b');
    await click('leave');
    await click('leave');
    expect(text('portfolio-level-slide')).toBe(`Slide ${number}`);
    expect(text('portfolio-preview-position')).toContain(`Slide ${number} of`);
  });

  it('lists adjustments that no longer apply and removes them', async () => {
    vault.save((v) => ({
      ...v,
      slides: { sl_gone: { shots: ['sh_gone'], settings: { showTitle: false } } },
      shots: { sh_gone: { showTitle: false } },
    }));
    await mount();
    expect(text('portfolio-obsolete-slide-sl_gone')).toContain('no longer applies');
    await click('portfolio-clear-slide-sl_gone');
    expect(vault.version().slides).toEqual({});
    await click('portfolio-clear-photo-sh_gone');
    expect(vault.version().shots).toEqual({});
    expect(find('portfolio-obsolete-photo-sh_gone')).toBeNull();
  });

  it('renders a centred vertical photo-only sketch for vertical photos and left-aligned for horizontal', async () => {
    await mount();

    await click(`portfolio-slide-${numberOf('sh_b1')}`);
    const horizontalButton = find('portfolio-layout-opener-photo-only');
    expect(horizontalButton).not.toBeNull();
    expect(horizontalButton!.querySelector('[data-sketch="photo-only"]')).not.toBeNull();
    expect(horizontalButton!.querySelector('[data-sketch="photo-only-vertical"]')).toBeNull();

    vault.save((v) => ({
      ...v,
      hiddenShots: ['sh_a2'],
    }));
    await click('leave');
    await click('leave');
    await click(`portfolio-slide-${numberOf('sh_a1')}`);
    const verticalButton = find('portfolio-layout-opener-photo-only');
    expect(verticalButton).not.toBeNull();
    expect(verticalButton!.querySelector('[data-sketch="photo-only-vertical"]')).not.toBeNull();
    expect(verticalButton!.querySelector('[data-sketch="photo-only"]')).toBeNull();
  });

  it('shows intro showTitle as inherited default true until overridden on the intro slide', async () => {
    const { slideValue } = (await server.ssrLoadModule(
      '/src/renderer/portfolio/adjustments/model.ts',
    )) as {
      slideValue: (
        key: string,
        master: unknown,
        version: unknown,
        slideId: string,
        slideKind?: string,
      ) => unknown;
    };

    const masterHidden = { settings: { showTitle: false } } as never;
    const versionHidden = { settings: { showTitle: false }, slides: {} } as never;
    const versionSlideHidden = {
      settings: { showTitle: false },
      slides: { sl_intro: { shots: [], settings: { showTitle: false } } },
    } as never;

    expect(slideValue('showTitle', masterHidden, versionHidden, 'sl_intro', 'intro')).toEqual({
      value: true,
      own: false,
      from: 'default',
    });
    expect(slideValue('showTitle', masterHidden, versionSlideHidden, 'sl_intro', 'intro')).toEqual({
      value: false,
      own: true,
      from: 'default',
    });
  });
});
