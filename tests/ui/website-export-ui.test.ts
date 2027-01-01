import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_LAYOUT_MANIFESTS } from '../../src/core/portfolio/compose';
import { createVersion, loadPortfolio, saveMaster } from '../../src/core/portfolio/store';
import type {
  PortfolioLayoutSummary,
  WebsiteExportKitResult,
  WebsiteKitSummary,
  WebsiteReply,
} from '../../src/shared/ipc';
import { createFakeDom } from '../fixtures/fake-dom';

const SUMMARY: WebsiteKitSummary = {
  workCount: 21,
  imageCount: 22,
  works: Array.from({ length: 21 }, (_, i) => ({ name: `Study ${i + 1}`, imageCount: 1 })),
  missing: {
    artistName: false,
    works: [{ name: 'Study 1', fields: ['medium'] }],
    events: [],
    photoCaptions: 22,
    photoDescriptions: 0,
  },
  comparison: {
    status: 'compared',
    changes: {
      added: ['Study 2'],
      removed: [],
      changed: [{ name: 'Study 1', parts: ['year'] }],
      events: [],
      artistName: false,
      workOrder: true,
    },
  },
};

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

function makeWork(id: string) {
  return {
    id,
    projectIds: [],
    title: `Study ${id}`,
    creators: ['Marcel Broodthaers'],
    year: '1968',
    medium: null,
    dimensions: null,
    caption: null,
    description: null,
    shots: [
      {
        id: `sh_${id}`,
        order: null,
        isCover: true,
        width: 1600,
        height: 1000,
        ratio: 1.6,
        orientation: 'horizontal' as const,
        variant: null,
        title: null,
        description: null,
        caption: null,
        imageKey: `img_${id}`,
      },
    ],
  };
}

function createMockEnv(vaultRoot: string, includeWorks = true) {
  const state = loadPortfolio(vaultRoot);
  if (includeWorks) {
    saveMaster(vaultRoot, { ...state.master.data, order: ['a'] });
    createVersion(vaultRoot, { name: 'Example Gallery' });
  }
  const read = () => loadPortfolio(vaultRoot);
  const teka = {
    portfolioLoad: vi.fn(async () => ({
      ok: true,
      data: {
        ...read(),
        layouts: BUILT_IN_LAYOUTS,
        snapshot: {
          schema: 1,
          artist: { name: 'Marcel Broodthaers', bio: null, contact: null },
          projects: [],
          works: includeWorks ? [makeWork('a')] : [],
        },
      },
    })),
    portfolioSaveMaster: vi.fn(),
    portfolioSaveVersion: vi.fn(),
    portfolioCreateVersion: vi.fn(),
    portfolioDuplicateVersion: vi.fn(),
    portfolioDeleteVersion: vi.fn(),
    portfolioPreview: vi.fn(async () => ({ ok: false, code: 'IO_ERROR', message: 'unused' })),
    portfolioExportPdf: vi.fn(),
    portfolioShowExportedPdf: vi.fn(),
    portfolioListLayouts: vi.fn(async () => ({ ok: true, data: BUILT_IN_LAYOUTS })),
    portfolioCustomizeLayout: vi.fn(),
    portfolioShowLayoutFolder: vi.fn(),
    websitePreviewKit: vi.fn(
      async (): Promise<WebsiteReply<WebsiteKitSummary>> => ({ ok: true, data: SUMMARY }),
    ),
    websiteExportKit: vi.fn(
      async (): Promise<WebsiteReply<WebsiteExportKitResult>> => ({
        ok: true,
        data: { workCount: 2, imageCount: 3 },
      }),
    ),
    websiteShowExportedFolder: vi.fn(
      async (): Promise<WebsiteReply<{ shown: boolean }>> => ({
        ok: true,
        data: { shown: true },
      }),
    ),
  };
  return { teka };
}

describe('C2 Export website kit UI', () => {
  let server: ViteDevServer;
  let PortfolioShell: Shell;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let vaultRoot: string;
  let env: ReturnType<typeof createMockEnv>;
  let setVaultPath: ((next: string) => void) | null = null;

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

  /** The light test DOM keeps focus on disabled and removed elements; a real browser does not. */
  type Focusable = {
    focus(): void;
    hasAttribute(name: string): boolean;
    getAttribute(name: string): string | null;
  };
  type FocusDoc = {
    activeElement: Focusable;
    body: Focusable;
    contains(node: unknown): boolean;
  };
  function refuseFocusWhenDisabled() {
    const proto = dom.FakeElement.prototype as Focusable;
    const focus = proto.focus;
    proto.focus = function (this: Focusable) {
      if (!this.hasAttribute('disabled')) focus.call(this);
    };
  }
  /** `hasOpenDialog` asks for a comma list, which the light test DOM cannot read. */
  function readSelectorLists() {
    type Queryable = { querySelector(selector: string): unknown };
    const proto = dom.FakeElement.prototype as Queryable;
    const query = proto.querySelector;
    proto.querySelector = function (this: Queryable, selector: string) {
      for (const part of selector.split(', ')) {
        const found = query.call(this, part);
        if (found) return found;
      }
      return null;
    };
  }
  /** What the browser does on its next frame. */
  function dropLostFocus() {
    const doc = dom.doc as FocusDoc;
    const el = doc.activeElement;
    if (el.hasAttribute('disabled') || !doc.contains(el)) doc.activeElement = doc.body;
  }

  beforeEach(() => {
    dom = createFakeDom();
    refuseFocusWhenDisabled();
    readSelectorLists();
    vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-c2-ui-'));
    env = createMockEnv(vaultRoot);
    setVaultPath = null;
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
    vi.unstubAllGlobals();
    fs.rmSync(vaultRoot, { recursive: true, force: true });
  });

  const settle = async () => {
    await act(async () => void (await new Promise((r) => setTimeout(r, 25))));
    dropLostFocus();
  };
  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const text = (testId: string) => find(testId)?.textContent ?? '';
  const activeEl = () => (dom.doc as { activeElement: unknown }).activeElement;

  async function click(testId: string) {
    const el = find(testId);
    expect(el, `Expected element [data-testid="${testId}"]`).not.toBeNull();
    await act(async () => el!.click());
    await settle();
  }

  async function exportFromButton() {
    await click('website-export-kit');
    await click('website-review-export');
  }

  async function mount(tab = 'master') {
    await act(async () => root?.unmount());
    (dom.win as unknown as { teka: object }).teka = env.teka;
    const Harness: React.FC = () => {
      const [modeState, setModeState] = React.useState<Record<string, unknown>>({ tab });
      const [activeVault, setActiveVault] = React.useState(vaultRoot);
      setVaultPath = setActiveVault;
      return React.createElement(PortfolioShell, {
        summary: null,
        activeVaultRawPath: activeVault,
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

  it('shows Export website kit on Master, Version, and empty Portfolio tabs', async () => {
    await mount('master');
    expect(find('website-export-kit')).not.toBeNull();
    expect(text('website-export-kit')).toBe('Export website kit');

    await click('portfolio-tab-full-portfolio');
    expect(find('website-export-kit')).not.toBeNull();

    // Empty Portfolio still exposes Export website kit because Website works are independent.
    const emptyVault = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-c2-empty-'));
    try {
      env = createMockEnv(emptyVault, false);
      await mount('master');
      expect(find('portfolio-empty')).not.toBeNull();
      expect(find('website-export-kit')).not.toBeNull();
    } finally {
      fs.rmSync(emptyVault, { recursive: true, force: true });
    }
  });

  it('handles keyboard focus, progress, tab switching, Show folder, errors, and Escape restore', async () => {
    let resolveExport!: (reply: WebsiteReply<WebsiteExportKitResult>) => void;
    env.teka.websiteExportKit.mockImplementationOnce(
      () => new Promise((resolve) => (resolveExport = resolve)),
    );

    await mount('master');
    const trigger = find('website-export-kit')!;
    expect(trigger.getAttribute('type')).toBe('button');
    expect(trigger.getAttribute('tabindex')).not.toBe('-1');
    trigger.focus();
    expect(activeEl()).toBe(trigger);

    await exportFromButton();
    expect(env.teka.websiteExportKit).toHaveBeenCalledWith();
    expect(find('website-export-progress')?.getAttribute('role')).toBe('status');
    expect(text('website-export-progress')).toContain('Creating website kit');
    expect(text('website-export-kit')).toBe('Exporting website kit…');
    expect(find('website-export-kit')?.getAttribute('aria-busy')).toBe('true');

    // Second click while exporting is ignored.
    await click('website-export-kit');
    expect(env.teka.websiteExportKit).toHaveBeenCalledTimes(1);

    // Switching tabs stays responsive and keeps website export progress visible.
    await click('portfolio-tab-full-portfolio');
    expect(text('website-export-progress')).toContain('Creating website kit');

    await act(async () => {
      resolveExport({ ok: true, data: { workCount: 2, imageCount: 3 } });
    });
    await settle();
    expect(find('website-export-success')?.getAttribute('role')).toBe('status');
    expect(text('website-export-success')).toBe('Exported website kit (2 works, 3 photos).');
    expect(find('website-export-kit')?.getAttribute('aria-busy')).toBeNull();

    // Show folder calls zero-arg IPC and surfaces errors visibly, clearing them on retry.
    await click('website-export-show');
    expect(env.teka.websiteShowExportedFolder).toHaveBeenCalledWith();

    env.teka.websiteShowExportedFolder.mockResolvedValueOnce({
      ok: false,
      code: 'NOT_FOUND',
      message: 'TEKA could not find the website kit folder. Export the website kit again.',
    });
    await click('website-export-show');
    expect(find('website-export-show-error')?.getAttribute('role')).toBe('alert');
    expect(text('website-export-show-error')).toContain('could not find the website kit folder');

    await click('website-export-show');
    expect(find('website-export-show-error')).toBeNull();

    // Escape inside the status bar closes it and restores focus to Export website kit.
    const showBtn = find('website-export-show')!;
    showBtn.focus();
    await act(async () => {
      showBtn.dispatchEvent(
        new dom.FakeEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    await settle();
    expect(find('website-export-success')).toBeNull();
    expect(activeEl()).toBe(find('website-export-kit'));
  });

  it('shows plain-English errors, retries cleanly, and restores focus on Close', async () => {
    env.teka.websiteExportKit.mockResolvedValueOnce({
      ok: false,
      code: 'EXPORT_FAILED',
      message: 'One photo could not be read, so the website files were not created.',
    });

    await mount('master');
    await exportFromButton();
    expect(find('website-export-error')?.getAttribute('role')).toBe('alert');
    expect(text('website-export-error')).toContain('One photo could not be read');

    // Trying again shows the summary again before anything is written.
    await click('website-export-retry');
    expect(env.teka.websiteExportKit).toHaveBeenCalledTimes(1);
    await click('website-review-export');
    expect(text('website-export-success')).toBe('Exported website kit (2 works, 3 photos).');

    await click('website-export-close');
    expect(find('website-export-success')).toBeNull();
    expect(activeEl()).toBe(find('website-export-kit'));
  });

  it('shows guidance when exporting zero works and resets when switching vaults', async () => {
    env.teka.websiteExportKit.mockResolvedValueOnce({
      ok: true,
      data: { workCount: 0, imageCount: 0 },
    });

    await mount('master');
    await exportFromButton();
    expect(text('website-export-success')).toBe(
      'Exported website kit (0 works, 0 photos). Mark photos for Website in Browse to include them.',
    );

    await act(async () => {
      setVaultPath?.(`${vaultRoot}-other`);
    });
    await settle();
    expect(find('website-export-success')).toBeNull();
  });

  it('shows the summary every time, warns about missing texts, and Cancel does not export', async () => {
    await mount('master');

    await click('website-export-kit');
    expect(find('website-export-review')?.getAttribute('aria-modal')).toBe('true');
    expect(env.teka.websiteExportKit).not.toHaveBeenCalled();
    expect(activeEl()).toBe(find('website-review-cancel'));
    expect(text('website-review-counts')).toBe('Going out: 21 works, 22 photos');
    // A long list starts short and can be opened in full.
    expect(text('website-review-works')).toContain('Study 1 (1 photo)');
    expect(text('website-review-works')).not.toContain('Study 21');
    await click('website-review-works-all');
    expect(text('website-review-works')).toContain('Study 21');
    expect(text('website-review-missing')).toContain('You can still export.');
    expect(text('website-review-missing-works')).toBe('Study 1: medium');
    expect(text('website-review-change-list')).toBe(
      'Added: Study 2Changed: Study 1 (year)The order of works changed.',
    );

    await click('website-review-cancel');
    expect(find('website-export-review')).toBeNull();
    expect(env.teka.websiteExportKit).not.toHaveBeenCalled();
    expect(activeEl()).toBe(find('website-export-kit'));

    await click('website-export-kit');
    const dialog = find('website-export-review')!;
    await act(async () => {
      dialog.dispatchEvent(
        new dom.FakeEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    await settle();
    expect(find('website-export-review')).toBeNull();
    expect(env.teka.websiteExportKit).not.toHaveBeenCalled();

    // Missing texts do not block the export.
    await exportFromButton();
    expect(env.teka.websitePreviewKit).toHaveBeenCalledTimes(3);
    expect(env.teka.websiteExportKit).toHaveBeenCalledTimes(1);
  });

  describe('keyboard focus', () => {
    const DONE: WebsiteReply<WebsiteExportKitResult> = {
      ok: true,
      data: { workCount: 2, imageCount: 3 },
    };
    const FAILED = { ok: false, code: 'EXPORT_FAILED', message: 'Synthetic failure.' } as const;
    const body = () => (dom.doc as FocusDoc).body;
    /** The focused control's test id, or `body` when focus was lost. */
    const focused = () => {
      const el = (dom.doc as FocusDoc).activeElement;
      return el === body() ? 'body' : el.getAttribute('data-testid');
    };

    /** A keyboard user presses a button: it has focus when it is clicked. */
    async function press(testId: string) {
      find(testId)!.focus();
      await click(testId);
    }

    function hold<T>(mock: { mockImplementationOnce(fn: () => Promise<T>): unknown }) {
      let resolve!: (reply: T) => void;
      mock.mockImplementationOnce(() => new Promise<T>((done) => (resolve = done)));
      return async (reply: T) => {
        await act(async () => resolve(reply));
        await settle();
      };
    }

    async function startExport() {
      const finish = hold(env.teka.websiteExportKit);
      await mount('master');
      await press('website-export-kit');
      await press('website-review-export');
      expect(find('website-export-progress')).not.toBeNull();
      expect(focused()).toBe('body');
      return finish;
    }

    async function startCheck() {
      const finish = hold(env.teka.websitePreviewKit);
      await mount('master');
      await press('website-export-kit');
      expect(find('website-export-checking')).not.toBeNull();
      expect(focused()).toBe('body');
      return finish;
    }

    it('returns to Export website kit when the export succeeds', async () => {
      const finish = await startExport();
      await finish(DONE);
      expect(find('website-export-success')).not.toBeNull();
      expect(focused()).toBe('website-export-kit');
    });

    it('returns to Export website kit when the export fails', async () => {
      const finish = await startExport();
      await finish(FAILED);
      expect(find('website-export-error')).not.toBeNull();
      expect(focused()).toBe('website-export-kit');
    });

    it('returns to Export website kit when the first check fails', async () => {
      const finish = await startCheck();
      await finish(FAILED);
      expect(find('website-export-error')).not.toBeNull();
      expect(focused()).toBe('website-export-kit');
    });

    it('returns to Export website kit when Try again is followed by another failed check', async () => {
      env.teka.websitePreviewKit.mockResolvedValueOnce(FAILED);
      await mount('master');
      await press('website-export-kit');
      const finish = hold(env.teka.websitePreviewKit);
      await press('website-export-retry');
      expect(focused()).toBe('body');
      await finish(FAILED);
      expect(find('website-export-error')).not.toBeNull();
      expect(focused()).toBe('website-export-kit');
    });

    it('leaves focus on a control the user moved to during the export', async () => {
      const finish = await startExport();
      const tab = find('portfolio-tab-master')!;
      tab.focus();
      await finish(DONE);
      expect(find('website-export-success')).not.toBeNull();
      expect(focused()).toBe('portfolio-tab-master');
    });

    it('does not move focus behind a dialog opened during the export', async () => {
      const finish = await startExport();
      await press('portfolio-layouts-open');
      (dom.doc as FocusDoc).activeElement = body();
      await finish(DONE);
      expect(focused()).toBe('body');
    });

    it.each(['check', 'export'] as const)(
      'does not move focus when the vault changes during the %s and the old request finishes',
      async (phase) => {
        const finish =
          phase === 'check'
            ? await startCheck().then((done) => () => done({ ok: true, data: SUMMARY }))
            : await startExport().then((done) => () => done(DONE));
        await act(async () => setVaultPath?.(`${vaultRoot}-other`));
        await settle();
        await finish();
        expect(find('website-export-success')).toBeNull();
        expect(find('website-export-review')).toBeNull();
        expect(focused()).toBe('body');
      },
    );

    describe('PDF export', () => {
      const PDF_DONE = {
        ok: true,
        data: {
          outputPath: '/synthetic/Example Gallery.pdf',
          pageCount: 3,
          warnings: [],
          missingImages: [],
        },
      };

      async function startPdf() {
        const finish = hold(env.teka.portfolioExportPdf);
        await mount('v:example-gallery');
        await press('portfolio-export-pdf');
        expect(find('portfolio-export-progress')).not.toBeNull();
        expect(focused()).toBe('body');
        return finish;
      }

      it.each([
        ['succeeds', PDF_DONE, 'portfolio-export-success'],
        ['fails', FAILED, 'portfolio-export-error'],
      ])('returns to Export PDF when the export %s', async (_, reply, message) => {
        const finish = await startPdf();
        await finish(reply);
        expect(find(message)).not.toBeNull();
        expect(focused()).toBe('portfolio-export-pdf');
      });

      it('returns to Export PDF when Try again is followed by another failure', async () => {
        const first = await startPdf();
        await first(FAILED);
        const second = hold(env.teka.portfolioExportPdf);
        await press('portfolio-export-retry');
        expect(focused()).toBe('body');
        await second(FAILED);
        expect(find('portfolio-export-error')).not.toBeNull();
        expect(focused()).toBe('portfolio-export-pdf');
      });

      it.each([
        ['success', PDF_DONE],
        ['an error', FAILED],
      ])('returns to Export PDF on Close after %s', async (_, reply) => {
        const finish = await startPdf();
        await finish(reply);
        await press('portfolio-export-close');
        expect(find('portfolio-export-close')).toBeNull();
        expect(focused()).toBe('portfolio-export-pdf');
      });

      it('leaves focus on a control the user moved to during the export', async () => {
        const finish = await startPdf();
        find('portfolio-tab-example-gallery')!.focus();
        await finish(PDF_DONE);
        expect(find('portfolio-export-success')).not.toBeNull();
        expect(focused()).toBe('portfolio-tab-example-gallery');
      });

      it('does not move focus behind a dialog opened during the export', async () => {
        const finish = await startPdf();
        await press('portfolio-layouts-open');
        (dom.doc as FocusDoc).activeElement = body();
        await finish(PDF_DONE);
        expect(find('portfolio-export-success')).not.toBeNull();
        expect(focused()).toBe('body');
      });

      it("does not move focus when another version's export finishes, or on returning to it", async () => {
        const finish = await startPdf();
        await click('portfolio-tab-full-portfolio');
        (dom.doc as FocusDoc).activeElement = body();
        await finish(PDF_DONE);
        expect(focused()).toBe('body');
        await click('portfolio-tab-example-gallery');
        expect(find('portfolio-export-success')).not.toBeNull();
        expect(focused()).toBe('body');
      });
    });
  });

  it('shows why the summary could not be made and does not export', async () => {
    env.teka.websitePreviewKit.mockResolvedValueOnce({
      ok: false,
      code: 'EXPORT_FAILED',
      message: 'Open a vault first, then export the website files.',
    });
    await mount('master');
    await click('website-export-kit');
    expect(text('website-export-error')).toContain('Open a vault first');
    expect(find('website-export-review')).toBeNull();
    expect(env.teka.websiteExportKit).not.toHaveBeenCalled();
  });
});
