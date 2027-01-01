import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveVersionOrder } from '../../src/core/portfolio/resolve';
import {
  createVersion,
  deleteVersion,
  duplicateVersion,
  loadPortfolio,
  saveMaster,
  saveVersion,
} from '../../src/core/portfolio/store';
import { DEFAULT_SETTINGS, type Master, type Version } from '../../src/core/portfolio/types';
import { createFakeDom }from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const WORKS = ['a', 'b', 'c'];

type Shell = React.FC<Record<string, unknown>>;

/** The renderer module is loaded through Vite, as the Node type check does not cover it. */
interface VersionModel {
  BUILT_IN_SETTINGS: object;
  singleSlideDocument: (html: string, slideId: string) => string;
  versionOrder: (master: string[], own?: string[]) => string[];
  withFollow: (version: Version, follow: boolean, workIds: string[]) => Version;
  withWorkIncluded: (version: Version, workId: string, include: boolean) => Version;
}

function work(id: string) {
  return {
    id,
    projectIds: [],
    title: `Work ${id}`,
    creators: ['Marcel Broodthaers'],
    year: '1968',
    medium: null,
    dimensions: null,
    caption: null,
    description: null,
    shots: [{ id: `sh_${id}`, isCover: true, imageKey: `img_${id}`, order: null }],
  };
}

function previewReply(version: Version, note: string) {
  const slides = WORKS.filter((id) => !version.selection.ids.includes(id)).map((id) => ({
    id: `sl_${id}`,
    kind: 'work',
    sourceId: id,
    text: { title: `Work ${id}` },
    images: [{ shotId: `sh_${id}`, workId: id, src: `img_${id}` }],
    theme: { background: '#FFFFFF', foreground: '#111111', format: '16:9' },
  }));
  return {
    ok: true,
    data: {
      html: `<html><head></head><body>${note}</body></html>`,
      deck: { slides },
      warnings: [],
      missingImages: [],
      format: '16:9',
    },
  };
}

/** The real portfolio files in a throwaway folder behind the same calls the window makes. */
function createVault(vaultRoot: string) {
  const state = loadPortfolio(vaultRoot);
  saveMaster(vaultRoot, { ...state.master.data, order: [...WORKS] });
  const attempt = <T>(run: () => T) => {
    try {
      return { ok: true as const, data: run() };
    } catch {
      return { ok: false as const, code: 'CONFLICT', message: 'changed' };
    }
  };
  const read = () => loadPortfolio(vaultRoot);
  const teka = {
    portfolioLoad: vi.fn(async () => ({
      ok: true,
      data: {
        ...read(),
        layouts: [],
        snapshot: {
          schema: 1,
          artist: { name: '', bio: null, contact: null },
          projects: [],
          works: WORKS.map(work),
        },
        knownShotIds: WORKS.map(work).flatMap((w) => w.shots.map((s) => s.id)),
        knownShotsIncomplete: false,
      },
    })),
    portfolioSaveMaster: vi.fn(async (next: Master, options: { expectedRevision?: string }) =>
      attempt(() => saveMaster(vaultRoot, next, options)),
    ),
    portfolioSaveVersion: vi.fn(async (next: Version, options: { expectedRevision?: string }) =>
      attempt(() => saveVersion(vaultRoot, next, options)),
    ),
    portfolioCreateVersion: vi.fn(async (input: { name: string }) =>
      attempt(() => createVersion(vaultRoot, input)),
    ),
    portfolioDuplicateVersion: vi.fn(async (id: string, name: string) =>
      attempt(() => duplicateVersion(vaultRoot, id, name)),
    ),
    portfolioDeleteVersion: vi.fn(async (id: string) =>
      attempt(() => ({ deleted: deleteVersion(vaultRoot, id) })),
    ),
    portfolioPreview: vi.fn(async (input: { versionId?: string }): Promise<unknown> => {
      const version = read().versions.find((v) => v.data.id === input.versionId)!.data;
      return previewReply(version, `saved ${version.settings.background ?? 'inherited'}`);
    }),
  };
  return {
    teka,
    master: () => read().master.data,
    versions: () => read().versions.map((v) => v.data),
    version: (id: string) => read().versions.find((v) => v.data.id === id)?.data,
  };
}

describe('U2 app page security policy', () => {
  it('lets portfolio images load and changes nothing else', () => {
    const html = fs.readFileSync(path.join(REPO_ROOT, 'src/renderer/index.html'), 'utf8');
    const policy = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1];
    expect(policy).toBe(
      "default-src 'self'; img-src 'self' thumb: teka-portfolio: data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'self';",
    );
  });
});

describe('U2 version helpers', () => {
  const version: Version = {
    schema: 1,
    id: 'short',
    name: 'Short',
    selection: { mode: 'follow', ids: [] },
    hiddenShots: [],
    settings: {},
    slides: {},
    shots: {},
  };

  let server: ViteDevServer;
  let model: VersionModel;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    model = (await server.ssrLoadModule(
      '/src/renderer/portfolio/version/model.ts',
    )) as unknown as VersionModel;
  });

  afterAll(async () => {
    await server?.close();
  });

  it('shows the same built-in values and work order as the engine', () => {
    const { BUILT_IN_SETTINGS, versionOrder } = model;
    expect(BUILT_IN_SETTINGS).toEqual(DEFAULT_SETTINGS);
    const master = ['a', 'b', 'c', 'd'];
    for (const own of [undefined, [], ['c', 'a'], ['d', 'x', 'b']]) {
      expect(versionOrder(master, own)).toEqual(resolveVersionOrder(master, own));
    }
  });

  it('keeps what is included when automatic adding is switched', () => {
    const { withFollow, withWorkIncluded } = model;
    const without = withWorkIncluded(version, 'b', false);
    expect(without.selection).toEqual({ mode: 'follow', ids: ['b'] });
    const chosen = withFollow(without, false, WORKS);
    expect(chosen.selection).toEqual({ mode: 'chosen', ids: ['a', 'c'] });
    expect(withFollow(chosen, true, WORKS).selection).toEqual({ mode: 'follow', ids: ['b'] });
    expect(version.selection.ids).toEqual([]);
  });

  it('shows one page of the engine document', () => {
    const doc = model.singleSlideDocument('<head></head><body></body>', 'sl_1');
    expect(doc).toContain('.teka-slide:not([data-slide-id="sl_1"]){display:none!important}');
  });
});

describe('U2 version workspace', () => {
  let server: ViteDevServer;
  let PortfolioShell: Shell;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let vaultRoot: string;
  let vault: ReturnType<typeof createVault>;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    PortfolioShell = (
      (await server.ssrLoadModule('/src/renderer/portfolio/shell/PortfolioShell.tsx')) as {
        PortfolioShell: Shell;
      }
    ).PortfolioShell;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
    vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-u2-'));
    vault = createVault(vaultRoot);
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
  const frame = () => find('portfolio-preview-frame')?.getAttribute('srcdoc') ?? '';

  async function click(testId: string, checked?: boolean) {
    const el = find(testId);
    expect(el, `Expected element [data-testid="${testId}"]`).not.toBeNull();
    if (checked !== undefined) (el as unknown as { checked: boolean }).checked = checked;
    await act(async () => el!.click());
    await settle();
  }

  async function type(testId: string, value: string) {
    const el = find(testId)!;
    await act(async () => {
      (dom.doc as { activeElement: unknown }).activeElement = el;
      el.dispatchEvent(new dom.FakeEvent('focusin', { bubbles: true }));
      const setter = Object.getOwnPropertyDescriptor(dom.FakeElement.prototype, 'value')?.set;
      setter?.call(el, value);
      el.dispatchEvent(new dom.FakeEvent('input', { bubbles: true }));
      el.dispatchEvent(new dom.FakeEvent('keyup', { bubbles: true }));
    });
  }

  async function leave(testId: string) {
    await act(async () => {
      find(testId)!.dispatchEvent(new dom.FakeEvent('focusout', { bubbles: true }));
    });
    await settle();
  }

  async function mount(tab = 'v:full-portfolio') {
    await act(async () => root?.unmount());
    (dom.win as unknown as { teka: object }).teka = vault.teka;
    const Harness: React.FC = () => {
      const [modeState, setModeState] = React.useState<Record<string, unknown>>({ tab });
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

  it('shows inherited settings with their source, and Reset restores them', async () => {
    createVersion(vaultRoot, { name: 'Short' });
    const master = vault.master();
    saveMaster(vaultRoot, { ...master, settings: { background: '#D9D9D9' } });
    await mount();
    expect(text('portfolio-inherited-background')).toContain('From Master');
    expect(find('portfolio-version-reset-background')).toBeNull();

    await click('portfolio-version-background-111111');
    expect(vault.version('full-portfolio')!.settings).toEqual({ background: '#111111' });
    expect(vault.master().settings).toEqual({ background: '#D9D9D9' });
    expect(vault.version('short')!.settings).toEqual({});
    expect(text('portfolio-inherited-background')).not.toContain('From Master');
    expect(frame()).toContain('saved #111111');

    await click('portfolio-version-setting-showDescription', false);
    expect(vault.version('full-portfolio')!.settings.showDescription).toBe(false);

    await click('portfolio-version-reset-background');
    expect(vault.version('full-portfolio')!.settings).toEqual({ showDescription: false });
    expect(text('portfolio-inherited-background')).toContain('From Master');
    expect(frame()).toContain('saved inherited');
  });

  it('follows TEKA’s title colour until this version is given its own', async () => {
    await mount();
    expect(text('portfolio-inherited-accent')).toContain('From Master');
    expect(find('portfolio-version-accent-picker')).toBeNull();

    await click('portfolio-version-accent-follow', false);
    await click('portfolio-version-accent-blue');
    expect(vault.version('full-portfolio')!.settings).toEqual({ accent: '#2456c8' });
    expect(vault.master().settings.accent).toBe('teka');

    await click('portfolio-version-reset-accent');
    expect(vault.version('full-portfolio')!.settings).toEqual({});
    expect(find('portfolio-version-accent-picker')).toBeNull();
  });

  it('chooses and orders works and photos for this version only, keeping them after reload', async () => {
    createVersion(vaultRoot, { name: 'Short' });
    await mount();
    await click('portfolio-version-include-b', false);
    await click('portfolio-version-down-a');
    await click('portfolio-version-photos-c');
    await click('portfolio-version-photo-sh_c', false);

    const saved = vault.version('full-portfolio')!;
    expect(saved.selection).toEqual({ mode: 'follow', ids: ['b'] });
    expect(saved.order).toEqual(['b', 'a', 'c']);
    expect(saved.hiddenShots).toEqual(['sh_c']);
    expect(vault.master().order).toEqual(WORKS);
    expect(vault.master().excludedShots).toEqual([]);
    expect(vault.version('short')!.selection.ids).toEqual([]);
    expect(vault.version('short')!.order).toBeUndefined();

    await mount();
    expect(text('portfolio-version-count')).toContain('2');
    await click('portfolio-version-reset-order');
    expect(vault.version('full-portfolio')!.order).toBeUndefined();
  });

  it('creates, renames, duplicates and deletes versions that survive reload', async () => {
    await mount();
    await click('portfolio-new-version');
    await type('portfolio-new-name', 'Example Gallery');
    await click('portfolio-new-create');
    const made = vault.versions().find((v) => v.name === 'Example Gallery')!;
    expect(find(`portfolio-tab-${made.id}`)!.getAttribute('aria-selected')).toBe('true');

    await type('portfolio-version-name', 'Small show');
    await leave('portfolio-version-name');
    expect(vault.version(made.id)!.name).toBe('Small show');

    await click('portfolio-version-background-111111');
    await click('portfolio-version-duplicate');
    const copy = vault.versions().find((v) => v.name === 'Small show copy')!;
    expect(copy.settings.background).toBe('#111111');
    expect(find(`portfolio-tab-${copy.id}`)!.getAttribute('aria-selected')).toBe('true');

    await click('portfolio-version-background-D9D9D9');
    expect(vault.version(copy.id)!.settings.background).toBe('#D9D9D9');
    expect(vault.version(made.id)!.settings.background).toBe('#111111');

    await mount(`v:${copy.id}`);
    expect((find('portfolio-version-name') as unknown as { value: string }).value).toBe(
      'Small show copy',
    );

    await click('portfolio-version-delete');
    await click('portfolio-delete-cancel');
    expect(vault.version(copy.id)).toBeDefined();
    await click('portfolio-version-delete');
    await click('portfolio-delete-confirm');
    expect(vault.version(copy.id)).toBeUndefined();
    expect(vault.version(made.id)).toBeDefined();
    expect(find('portfolio-tab-master')!.getAttribute('aria-selected')).toBe('true');

    await mount('master');
    expect(find(`portfolio-tab-${copy.id}`)).toBeNull();
    expect(find(`portfolio-tab-${made.id}`)).not.toBeNull();
  });

  it('never lets an older preview replace a newer one', async () => {
    const waiting: Array<(reply: unknown) => void> = [];
    vault.teka.portfolioPreview.mockImplementation(
      () => new Promise((resolve) => waiting.push(resolve)),
    );
    await mount();
    expect(find('portfolio-preview-loading')).not.toBeNull();
    await click('portfolio-version-background-111111');
    expect(waiting).toHaveLength(2);

    const current = vault.version('full-portfolio')!;
    await act(async () => waiting[1](previewReply(current, 'newer')));
    await settle();
    await act(async () => waiting[0](previewReply(current, 'older')));
    await settle();
    expect(frame()).toContain('newer');
    expect(frame()).not.toContain('older');
  });

  it('does not show one version’s late preview under another', async () => {
    createVersion(vaultRoot, { name: 'Short' });
    const waiting: Array<(reply: unknown) => void> = [];
    vault.teka.portfolioPreview.mockImplementation(
      () => new Promise((resolve) => waiting.push(resolve)),
    );
    await mount();
    await click('portfolio-tab-short');
    await act(async () => waiting[0](previewReply(vault.version('full-portfolio')!, 'late')));
    await settle();
    expect(find('portfolio-preview-frame')).toBeNull();
    expect(find('portfolio-preview-loading')).not.toBeNull();
  });

  it('selects slides from the strip and explains a failed preview plainly', async () => {
    await mount();
    expect(text('portfolio-preview-position')).toContain('Slide 1 of 3');
    await click('portfolio-slide-2');
    expect(text('portfolio-preview-position')).toContain('Slide 2 of 3');
    expect(frame()).toContain('[data-slide-id="sl_b"]');

    vault.teka.portfolioPreview.mockResolvedValue({
      ok: false,
      code: 'IO_ERROR',
      message: '/secret/path',
    });
    await click('portfolio-level-version');
    await click('portfolio-version-background-111111');
    expect(text('portfolio-preview-error')).toContain('TEKA could not');
    expect(text('portfolio-preview-error')).not.toContain('/secret');
  });

  it('shows left-out Master works as Off in Master and leaves them out of counts', async () => {
    saveMaster(vaultRoot, { ...vault.master(), excludedWorks: ['b'] });
    await mount();

    expect(text('portfolio-version-count')).toContain('2');
    expect(text('portfolio-version-off-b')).toBe('Off in Master');
    const bCheckbox = find('portfolio-version-include-b')!;
    expect((bCheckbox as unknown as { checked: boolean }).checked).toBe(false);
    expect(bCheckbox.getAttribute('disabled')).not.toBeNull();

    await click('portfolio-version-photos-b');
    expect(find('portfolio-version-photo-sh_b')?.getAttribute('disabled')).not.toBeNull();
    const workRowLabels = dom.container
      .querySelector('[data-version-work-id="b"]')
      ?.querySelectorAll('label');
    expect(workRowLabels?.[0]?.textContent).toContain('Off in Master');

    // Switching to chosen mode must also keep b out of counts and selection.ids.
    await click('portfolio-version-follow', false);
    expect(vault.version('full-portfolio')!.selection).toEqual({
      mode: 'chosen',
      ids: ['a', 'c'],
    });
    expect(text('portfolio-version-count')).toContain('2');
  });
});
