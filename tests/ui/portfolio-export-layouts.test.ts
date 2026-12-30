import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_LAYOUT_MANIFESTS } from '../../src/core/portfolio/compose';
import {
  createVersion,
  loadPortfolio,
  saveMaster,
  saveVersion,
} from '../../src/core/portfolio/store';
import type { Master, Version } from '../../src/core/portfolio/types';
import type {
  PortfolioCustomizeLayoutInput,
  PortfolioLayoutSummary,
  PortfolioReply,
} from '../../src/shared/ipc';
import { createFakeDom } from '../fixtures/fake-dom';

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
    description: 'Short catalogue note.',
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

function createMockEnv(vaultRoot: string) {
  const state = loadPortfolio(vaultRoot);
  saveMaster(vaultRoot, { ...state.master.data, order: ['a'] });
  const second = createVersion(vaultRoot, { name: 'Example Gallery' });

  let layouts: PortfolioLayoutSummary[] = [...BUILT_IN_LAYOUTS];
  let previewWarnings: Array<{ kind: string; message: string; slideId?: string }> = [];

  const read = () => loadPortfolio(vaultRoot);
  const teka = {
    portfolioLoad: vi.fn(async () => ({
      ok: true,
      data: {
        ...read(),
        layouts,
        snapshot: {
          schema: 1,
          artist: { name: 'Marcel Broodthaers', bio: null, contact: null },
          projects: [],
          works: [makeWork('a')],
        },
      },
    })),
    portfolioSaveMaster: vi.fn(async (next: Master, options: { expectedRevision?: string }) => ({
      ok: true,
      data: saveMaster(vaultRoot, next, options),
    })),
    portfolioSaveVersion: vi.fn(async (next: Version, options: { expectedRevision?: string }) => ({
      ok: true,
      data: saveVersion(vaultRoot, next, options),
    })),
    portfolioCreateVersion: vi.fn(async (input: { name: string }) => ({
      ok: true,
      data: createVersion(vaultRoot, input),
    })),
    portfolioDuplicateVersion: vi.fn(),
    portfolioDeleteVersion: vi.fn(),
    portfolioPreview: vi.fn(async (input: { versionId?: string }) => {
      const version = read().versions.find((v) => v.data.id === input.versionId)!.data;
      return {
        ok: true,
        data: {
          html: `<html><head></head><body>${version.name}</body></html>`,
          deck: {
            schema: 1,
            versionId: version.id,
            versionName: version.name,
            format: '16:9',
            slides: [
              {
                id: 'sl_a',
                kind: 'work',
                sourceId: 'a',
                role: 'wide',
                layoutId: version.settings.layouts?.wide ?? 'wide',
                variant: 'text-below',
                tier: 'S',
                pinned: false,
                pageIndex: 0,
                text: { title: 'Study a', description: 'Short catalogue note.' },
                images: [
                  {
                    shotId: 'sh_a',
                    workId: 'a',
                    src: 'img_a',
                    alt: 'Study a',
                    ratio: 1.6,
                    orientation: 'horizontal',
                    fit: 'contain',
                    showTitle: true,
                    showDescription: true,
                    showCaption: true,
                  },
                ],
                theme: { background: '#FFFFFF', foreground: '#111111', format: '16:9' },
              },
            ],
            warnings: previewWarnings,
          },
          warnings: previewWarnings,
          missingImages: [],
          fitHints: [],
          fontSizeSteps: {},
          passes: 1,
          format: '16:9',
          slideCount: 1,
        },
      };
    }),
    portfolioExportPdf: vi.fn(async (): Promise<PortfolioReply<unknown>> => ({
      ok: true,
      data: {
        outputPath: path.join(vaultRoot, '_exports', 'portfolio', 'full-portfolio', 'full-portfolio.pdf'),
        pageCount: 3,
        format: '16:9',
        warnings: [],
        missingImages: [],
        fitHints: [],
        passes: 1,
        blockedRequests: [],
      },
    })),
    portfolioShowExportedPdf: vi.fn(async (): Promise<PortfolioReply<{ shown: boolean }>> => ({
      ok: true,
      data: { shown: true },
    })),
    portfolioListLayouts: vi.fn(async (): Promise<PortfolioReply<PortfolioLayoutSummary[]>> => ({
      ok: true,
      data: layouts,
    })),
    portfolioCustomizeLayout: vi.fn(
      async (
        input: PortfolioCustomizeLayoutInput,
      ): Promise<PortfolioReply<{ layout: PortfolioLayoutSummary; layouts: PortfolioLayoutSummary[] }>> => {
        const created: PortfolioLayoutSummary = {
          id: input.newId,
          name: input.newName?.trim() || `${input.sourceRole} custom`,
          role: input.sourceRole,
          variants: [...BUILT_IN_LAYOUT_MANIFESTS[input.sourceRole].variants],
          builtIn: false,
          valid: true,
          summary: 'Layout is valid.',
          issues: [],
          images: { ...BUILT_IN_LAYOUT_MANIFESTS[input.sourceRole].images },
          textTiers: [...BUILT_IN_LAYOUT_MANIFESTS[input.sourceRole].textTiers],
        };
        layouts = [...layouts, created];
        return { ok: true, data: { layout: created, layouts } };
      },
    ),
    portfolioShowLayoutFolder: vi.fn(async (): Promise<PortfolioReply<{ shown: boolean }>> => ({
      ok: true,
      data: { shown: true },
    })),
  };

  return {
    teka,
    secondVersionId: second.data.id,
    setLayouts: (next: PortfolioLayoutSummary[]) => {
      layouts = next;
    },
    setPreviewWarnings: (next: typeof previewWarnings) => {
      previewWarnings = next;
    },
    version: (id = 'full-portfolio') => read().versions.find((v) => v.data.id === id)!.data,
  };
}

describe('U4 Export PDF flow and Customise Layout UI', () => {
  let server: ViteDevServer;
  let PortfolioShell: Shell;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let vaultRoot: string;
  let env: ReturnType<typeof createMockEnv>;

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
    vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-u4-ui-'));
    env = createMockEnv(vaultRoot);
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

  async function click(testId: string) {
    const el = find(testId);
    expect(el, `Expected element [data-testid="${testId}"]`).not.toBeNull();
    await act(async () => el!.click());
    await settle();
  }

  async function type(testId: string, value: string) {
    const el = find(testId)!;
    expect(el, `Expected input [data-testid="${testId}"]`).not.toBeNull();
    await act(async () => {
      (dom.doc as { activeElement: unknown }).activeElement = el;
      el.dispatchEvent(new dom.FakeEvent('focusin', { bubbles: true }));
      const setter = Object.getOwnPropertyDescriptor(dom.FakeElement.prototype, 'value')?.set;
      setter?.call(el, value);
      el.dispatchEvent(new dom.FakeEvent('input', { bubbles: true }));
      el.dispatchEvent(new dom.FakeEvent('keyup', { bubbles: true }));
    });
  }

  async function mount(tab = 'v:full-portfolio') {
    await act(async () => root?.unmount());
    (dom.win as unknown as { teka: object }).teka = env.teka;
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

  it('waits for an edit made just before export, so the PDF is made from it', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    env.teka.portfolioSaveVersion.mockImplementationOnce(async (next, options) => {
      await held;
      return { ok: true, data: saveVersion(vaultRoot, next, options) };
    });
    let backgroundAtExport: unknown;
    env.teka.portfolioExportPdf.mockImplementationOnce(async () => {
      backgroundAtExport = env.version().settings.background;
      return { ok: false, code: 'EXPORT_FAILED', message: 'not under test' };
    });

    await mount('v:full-portfolio');
    await click('portfolio-version-background-111111');
    await click('portfolio-export-pdf');
    expect(env.teka.portfolioExportPdf).not.toHaveBeenCalled();

    await act(async () => release());
    await settle();
    expect(env.teka.portfolioExportPdf).toHaveBeenCalledWith({ versionId: 'full-portfolio' });
    expect(backgroundAtExport).toBe('#111111');
  });

  it('makes no PDF when a pending edit is not saved, and exports when asked again', async () => {
    let fail!: () => void;
    const held = new Promise<void>((resolve) => (fail = resolve));
    env.teka.portfolioSaveVersion.mockImplementationOnce(async () => {
      await held;
      throw new Error('disk is gone');
    });

    await mount('v:full-portfolio');
    await click('portfolio-version-background-111111');
    await click('portfolio-export-pdf');
    await act(async () => fail());
    await settle();

    expect(env.teka.portfolioExportPdf).not.toHaveBeenCalled();
    expect(text('portfolio-export-error')).toContain('did not create the PDF');

    await click('portfolio-export-retry');
    expect(env.teka.portfolioExportPdf).toHaveBeenCalledTimes(1);
  });

  it('shows progress, keeps tabs responsive, handles Show file and errors, and scopes status per version', async () => {
    let resolveExport!: (reply: PortfolioReply<unknown>) => void;
    env.teka.portfolioExportPdf.mockImplementationOnce(
      () => new Promise((resolve) => (resolveExport = resolve)),
    );

    await mount('v:full-portfolio');
    await click('portfolio-export-pdf');
    expect(text('portfolio-export-progress')).toContain('Creating PDF');
    expect(text('portfolio-export-pdf')).toBe('Exporting…');
    expect(
      (find('portfolio-export-pdf') as unknown as { hasAttribute: (n: string) => boolean }).hasAttribute(
        'disabled',
      ) || (find('portfolio-export-pdf') as unknown as { disabled?: boolean }).disabled === true,
    ).toBe(true);

    // Switching tabs while exporting stays responsive and does not leak progress to the other version.
    await click(`portfolio-tab-${env.secondVersionId}`);
    expect(find('portfolio-export-progress')).toBeNull();
    await click('portfolio-tab-full-portfolio');
    expect(text('portfolio-export-progress')).toContain('Creating PDF');

    // Finish export with success.
    await act(async () => {
      resolveExport({
        ok: true,
        data: {
          outputPath: path.join(
            vaultRoot,
            '_exports',
            'portfolio',
            'full-portfolio',
            'full-portfolio.pdf',
          ),
          pageCount: 3,
          format: '16:9',
          warnings: [],
          missingImages: [],
          fitHints: [],
          passes: 1,
          blockedRequests: [],
        },
      });
    });
    await settle();
    expect(text('portfolio-export-success')).toContain('full-portfolio.pdf');
    expect(text('portfolio-export-success')).toContain('3 pages');

    // Show file opens exported PDF; failure is displayed visibly (never silent).
    await click('portfolio-export-show');
    expect(env.teka.portfolioShowExportedPdf).toHaveBeenCalledTimes(1);
    env.teka.portfolioShowExportedPdf.mockResolvedValueOnce({
      ok: false,
      code: 'INVALID_PATH',
      message: 'That exported PDF could not be found.',
    });
    await click('portfolio-export-show');
    expect(text('portfolio-export-show-error')).toContain('could not be found');

    await click('portfolio-export-close');
    expect(find('portfolio-export-success')).toBeNull();
  });

  it('shows plain-English export error and supports Retry and Close', async () => {
    env.teka.portfolioExportPdf.mockResolvedValueOnce({
      ok: false,
      code: 'EXPORT_FAILED',
      message: 'ENOENT raw internal detail',
      previousExportPreserved: true,
    });

    await mount('v:full-portfolio');
    await click('portfolio-export-pdf');
    expect(text('portfolio-export-error')).toBe(
      "Couldn't create the PDF. Your previous export is unchanged.",
    );

    // Retry succeeds using default mock implementation.
    await click('portfolio-export-retry');
    expect(text('portfolio-export-success')).toContain('full-portfolio.pdf');
  });

  it('lists Layouts, validates custom IDs, creates, reveals folder, assigns role, and reloads', async () => {
    await mount('v:full-portfolio');
    await click('portfolio-layouts-open');
    expect(find('portfolio-layouts-modal')).not.toBeNull();
    expect(text('portfolio-layout-item-opener')).toContain('0–1 photos');
    expect(text('portfolio-layout-item-pair')).toContain('2 photos');
    expect(text('portfolio-layout-item-wide')).toContain('1 photo');

    // Invalid and reserved IDs show inline validation errors.
    await type('portfolio-customize-id', 'Bad Name!');
    await click('portfolio-customize-submit');
    expect(text('portfolio-customize-error')).toContain('lowercase letters');

    await type('portfolio-customize-id', 'opener');
    await click('portfolio-customize-submit');
    expect(text('portfolio-customize-error')).toContain('reserved');

    // Create valid custom Layout.
    await type('portfolio-customize-name', 'Example Gallery Opener');
    await type('portfolio-customize-id', 'example-gallery-opener');
    await click('portfolio-customize-submit');
    expect(env.teka.portfolioCustomizeLayout).toHaveBeenCalledWith({
      sourceRole: 'opener',
      newId: 'example-gallery-opener',
      newName: 'Example Gallery Opener',
    });
    expect(find('portfolio-layout-item-example-gallery-opener')).not.toBeNull();

    // Show folder failure is reported visibly.
    env.teka.portfolioShowLayoutFolder.mockResolvedValueOnce({
      ok: false,
      code: 'INVALID_PATH',
      message: 'Custom Layout folder could not be found.',
    });
    await click('portfolio-layouts-created-show');
    expect(text('portfolio-layouts-feedback-error')).toContain('could not be found');

    // Assign created layout to active version role.
    await click('portfolio-layouts-created-assign');
    expect(env.version().settings.layouts?.opener).toBe('example-gallery-opener');

    // Reload calls portfolioListLayouts and updates status.
    await click('portfolio-layouts-reload');
    expect(env.teka.portfolioListLayouts).toHaveBeenCalledTimes(1);
    expect(text('portfolio-layouts-feedback')).toContain('Layouts reloaded.');

    // First Escape blurs the focused input; second Escape closes the modal without leaving Portfolio shell.
    await act(async () => {
      dom.win.dispatchEvent(new dom.FakeEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await settle();
    expect(find('portfolio-layouts-modal')).not.toBeNull();
    await act(async () => {
      dom.win.dispatchEvent(new dom.FakeEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await settle();
    expect(find('portfolio-layouts-modal')).toBeNull();
    expect(find('portfolio-shell')).not.toBeNull();
  });

  it('shows broken custom Layout errors, fallback warnings, and Use built-in recovery', async () => {
    const broken: PortfolioLayoutSummary = {
      id: 'broken-wide',
      name: 'Broken Wide',
      role: 'wide',
      variants: ['text-below'],
      builtIn: false,
      valid: false,
      summary: 'This Layout could not be used: Disallowed <script> tag.',
      issues: [{ area: 'template', message: 'Disallowed <script> tag.' }],
    };
    env.setLayouts([...BUILT_IN_LAYOUTS, broken]);
    env.setPreviewWarnings([
      {
        kind: 'layout-fallback',
        slideId: 'sl_a',
        message:
          'Custom Layout “Broken Wide” (broken-wide) could not be used: Disallowed <script> tag. TEKA used the built-in “One wide photo” Layout instead.',
      },
    ]);
    saveVersion(vaultRoot, {
      ...env.version(),
      settings: { layouts: { wide: 'broken-wide' } },
    });

    await mount('v:full-portfolio');
    expect(text('portfolio-layout-fallback-warning')).toContain('Broken Wide');
    expect(text('portfolio-layout-fallback-warning')).toContain('Disallowed <script> tag.');
    expect(text('portfolio-version-layout-fallback-wide')).toContain('Broken Wide');

    // Modal also surfaces full issue list.
    await click('portfolio-layouts-open');
    expect(text('portfolio-layout-error-broken-wide')).toContain('Disallowed <script> tag.');
    expect(text('portfolio-layouts-role-fallback-wide')).toContain('Broken Wide');

    // Use built-in clears the broken assignment.
    await click('portfolio-layouts-use-builtin-wide');
    expect(env.version().settings.layouts?.wide).toBeUndefined();
  });
});
