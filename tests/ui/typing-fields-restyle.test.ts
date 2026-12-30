import { readFileSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ImageStack, VaultState } from '../../src/shared/types';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function getAttr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'));
  return match ? match[1] : null;
}

function getTagByTestId(html: string, testId: string): string {
  const re = new RegExp(`<[a-z0-9-]+\\b[^>]*data-testid="${testId}"[^>]*>`, 'i');
  const match = html.match(re);
  expect(match, `expected element with data-testid="${testId}"`).not.toBeNull();
  return match![0];
}

function hasFullBoxBorder(tag: string): boolean {
  const cls = getAttr(tag, 'class') ?? '';
  return cls.split(/\s+/).some((token) => token === 'border');
}

function assertPaperFieldClass(tag: string): void {
  const cls = getAttr(tag, 'class') ?? '';
  expect(cls).toContain('border-0');
  expect(cls).toContain('border-b');
  expect(cls).toContain('border-b-[var(--border-strong)]');
  expect(cls).toContain('bg-transparent');
  expect(cls).toContain('hover:bg-[var(--state-hover)]');
  expect(cls).toContain('focus:border-b-[var(--text-primary)]');
  expect(cls).toContain('focus-visible:outline');
  expect(cls).not.toContain('outline-none');
  expect(hasFullBoxBorder(tag)).toBe(false);
}

const SAMPLE_FILE = {
  fileId: 'file-1',
  shotKey: '/vault/2026/work/work',
  rawFsPath: '/vault/2026/work/work_master.jpg',
  canonicalNfcPath: '/vault/2026/work/work_master.jpg',
  relativeNfcPath: '2026/work/work_master.jpg',
  fileNameNfc: 'work_master.jpg',
  extension: '.jpg',
  assetRole: 'work_stack',
  imageRole: 'master',
  pixelWidth: 2000,
  pixelHeight: 1500,
  stSize: 1024,
  stMtimeMs: 1_700_000_000_000,
  isDataless: false,
  headTailHash: 'abc',
};

const SAMPLE_STACK = {
  shotKey: '/vault/2026/work/work',
  baseName: 'work',
  displayTitle: 'Untitled Study',
  relativeFolderNfc: '2026/work',
  logicalParentDirNfc: '/vault/2026/work',
  assetRole: 'work_stack',
  year: '2026',
  files: [SAMPLE_FILE],
  previewFile: SAMPLE_FILE,
  hasMaster: true,
  hasJpeg: false,
  hasRaw: false,
  hasCloudOnlyFiles: false,
  totalSizeBytes: 1024,
  latestMtimeMs: 1_700_000_000_000,
  metadata: {
    assetType: 'artwork',
    shotVariant: 'wall',
    artworks: [{ invNo: 'INV-1', title: 'Untitled Study', year: '2026', creators: ['Marcel Broodthaers'] }],
    destinations: ['website'],
  },
  parsed: {
    year: '2026',
    baseName: 'work',
    shotVariant: 'wall',
    imageVariant: null,
    dimensionsRaw: null,
    venue: null,
  },
} as unknown as ImageStack;

const SAMPLE_STACK_2 = {
  ...SAMPLE_STACK,
  shotKey: '/vault/2026/work2/work2',
  baseName: 'work2',
  displayTitle: 'Second Study',
} as unknown as ImageStack;

const SAMPLE_SUMMARY = {
  rootPath: '/vault',
  totalFiles: 2,
  totalStacks: 2,
  unclassifiedCount: 0,
  missingJpegCount: 1,
  cloudOnlyCount: 0,
  needsDetailsCount: 0,
} as unknown as VaultState;

const noop = () => {};

describe('I4: typing fields restyle (94 s5)', () => {
  let server: ViteDevServer;
  let smartComboboxMod: {
    PAPER_FIELD_CLASS: string;
    FieldPill: React.FC<Record<string, unknown>>;
    SmartCombobox: React.FC<Record<string, unknown>>;
    ShotVariantCombobox: React.FC<Record<string, unknown>>;
  };
  let dateFieldMod: {
    DateField: React.FC<Record<string, unknown>>;
  };
  let detailsPanelMod: {
    DetailsPanel: React.FC<Record<string, unknown>>;
  };
  let eventPanelMod: {
    EventPanel: React.FC<Record<string, unknown>>;
  };
  let draftStoreMod: {
    DraftStore: new () => {
      get: (k: string) => unknown;
      set: (k: string, v: unknown) => void;
      delete: (k: string) => void;
      attach: (fn: () => void) => () => void;
    };
  };

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      configFile: path.join(REPO_ROOT, 'electron.vite.config.ts'),
      logLevel: 'silent',
      server: { middlewareMode: true },
    });
    smartComboboxMod = (await server.ssrLoadModule(
      '/src/renderer/components/SmartCombobox.tsx',
    )) as typeof smartComboboxMod;
    dateFieldMod = (await server.ssrLoadModule(
      '/src/renderer/components/DateField.tsx',
    )) as typeof dateFieldMod;
    detailsPanelMod = (await server.ssrLoadModule(
      '/src/renderer/components/DetailsPanel.tsx',
    )) as typeof detailsPanelMod;
    eventPanelMod = (await server.ssrLoadModule(
      '/src/renderer/components/EventPanel.tsx',
    )) as typeof eventPanelMod;
    draftStoreMod = (await server.ssrLoadModule(
      '/src/renderer/lib/draft-store.ts',
    )) as typeof draftStoreMod;
  });

  afterAll(async () => {
    await server.close();
  });

  it('SmartCombobox single renders paper-field underline, error underline, and underline-free read-only state', () => {
    const restHtml = renderToStaticMarkup(
      React.createElement(smartComboboxMod.SmartCombobox, {
        mode: 'single',
        value: 'Example Gallery',
        inputTestId: 'sc-rest',
      }),
    );
    const restInput = getTagByTestId(restHtml, 'sc-rest');
    assertPaperFieldClass(restInput);
    expect(getAttr(restInput, 'style')).toBeNull();

    const errHtml = renderToStaticMarkup(
      React.createElement(smartComboboxMod.SmartCombobox, {
        mode: 'single',
        value: '',
        requiredEmpty: true,
        inputTestId: 'sc-err',
      }),
    );
    const errInput = getTagByTestId(errHtml, 'sc-err');
    assertPaperFieldClass(errInput);
    expect(getAttr(errInput, 'style')).toContain('border-color:var(--alert-error)');
    expect(getAttr(errInput, 'style') ?? '').not.toContain('background-color');

    const roHtml = renderToStaticMarkup(
      React.createElement(smartComboboxMod.SmartCombobox, {
        mode: 'single',
        value: 'Belgium',
        readOnly: true,
        inputTestId: 'sc-ro',
      }),
    );
    const roInput = getTagByTestId(roHtml, 'sc-ro');
    const roCls = getAttr(roInput, 'class') ?? '';
    expect(roCls).toContain('border-0');
    expect(roCls).not.toContain('border-b');
    expect(roCls).toContain('focus-visible:outline');
  expect(roCls).not.toContain('outline-none');
    expect(getAttr(roInput, 'style')).toContain('border-bottom-width:0');
    expect(getAttr(roInput, 'style')).not.toContain('dashed');
  });

  it('SmartCombobox chips & FieldPill use underline wrapper, borderless vocab pills, and dashed extension pills', () => {
    const html = renderToStaticMarkup(
      React.createElement(smartComboboxMod.SmartCombobox, {
        mode: 'chips',
        wrapperTestId: 'chips-wrap',
        inputTestId: 'chips-input',
        chipTestId: 'chip',
        requiredEmpty: true,
        chips: [
          { label: 'oil', value: 'oil', isExtension: false },
          { label: 'egg tempera', value: 'egg tempera', isExtension: true },
        ],
      }),
    );
    const wrap = getTagByTestId(html, 'chips-wrap');
    const wrapCls = getAttr(wrap, 'class') ?? '';
    expect(wrapCls).toContain('border-0');
    expect(wrapCls).toContain('border-b');
    expect(wrapCls).toContain('focus-within:outline');
    expect(getAttr(wrap, 'style')).toContain('border-color:var(--alert-error)');
    expect(getAttr(wrap, 'style') ?? '').not.toContain('background-color');

    const vocabMatch = html.match(/<span\b[^>]*data-chip-kind="vocab"[^>]*>/i);
    expect(vocabMatch).not.toBeNull();
    expect(getAttr(vocabMatch![0], 'class')).toContain('border-0');
    expect(getAttr(vocabMatch![0], 'style')).toContain('background-color:var(--state-hover)');

    const extMatch = html.match(/<span\b[^>]*data-chip-kind="extension"[^>]*>/i);
    expect(extMatch).not.toBeNull();
    expect(getAttr(extMatch![0], 'class')).toContain('border-dashed');
    expect(getAttr(extMatch![0], 'style')).toContain('border-color:var(--border-strong)');
  });

  it('DateField defaults to paper-field underline, keeps borderless calendar button, and shows in-flow error alert', () => {
    const html = renderToStaticMarkup(
      React.createElement(dateFieldMod.DateField, {
        value: '2026-03-01',
        invalidText: '2026-99',
        onChange: noop,
        dateFormat: 'YYYY-MM-DD',
        'data-testid': 'df',
      }),
    );
    const input = getTagByTestId(html, 'df');
    assertPaperFieldClass(input);
    expect(getAttr(input, 'aria-invalid')).toBe('true');
    expect(getAttr(input, 'style')).toContain('border-color:var(--alert-error)');

    const calBtn = getTagByTestId(html, 'df-calendar-btn');
    expect(getAttr(calBtn, 'class')).toContain('border-0');
    expect(getAttr(calBtn, 'class')).toContain('focus-visible:outline');
    expect(getAttr(calBtn, 'class')).not.toContain('outline-none');

    const err = getTagByTestId(html, 'df-error');
    const errCls = getAttr(err, 'class') ?? '';
    expect(errCls).not.toContain('absolute');
    expect(getAttr(err, 'style')).toContain('color:var(--alert-error)');
    expect(getAttr(err, 'style') ?? '').not.toContain('background-color');
  });

  it('DetailsPanel keeps outer border-l and strips resting boxes from inputs, type toggles, Undo/Redo, and file rows', () => {
    const singleHtml = renderToStaticMarkup(
      React.createElement(detailsPanelMod.DetailsPanel, {
        summary: SAMPLE_SUMMARY,
        selectedStacks: [SAMPLE_STACK],
        allArtworks: [],
        onSaveStackMetadata: async () => {},
        onBatchSaveMetadata: async () => {},
      }),
    );
    const aside = getTagByTestId(singleHtml, 'details-panel');
    expect(getAttr(aside, 'class')).toContain('border-l');

    const artworkTypeBtn = getTagByTestId(singleHtml, 'details-type-artwork');
    const viewTypeBtn = getTagByTestId(singleHtml, 'details-type-view');
    expect(getAttr(artworkTypeBtn, 'class')).toContain('border-0');
    expect(getAttr(artworkTypeBtn, 'class')).toContain('bg-[var(--state-selected)]');
    expect(getAttr(viewTypeBtn, 'class')).toContain('border-0');
    expect(getAttr(viewTypeBtn, 'class')).toContain('bg-transparent');

    expect(getAttr(getTagByTestId(singleHtml, 'metadata-undo-btn'), 'class')).toContain('border-0');
    expect(getAttr(getTagByTestId(singleHtml, 'metadata-redo-btn'), 'class')).toContain('border-0');
    expect(getAttr(getTagByTestId(singleHtml, 'rename-stack-toggle'), 'class')).toContain('border-0');
    expect(getAttr(getTagByTestId(singleHtml, 'details-stack-file'), 'class')).toContain('border-0');

    const multiHtml = renderToStaticMarkup(
      React.createElement(detailsPanelMod.DetailsPanel, {
        summary: SAMPLE_SUMMARY,
        selectedStacks: [SAMPLE_STACK, SAMPLE_STACK_2],
        allArtworks: [],
        onSaveStackMetadata: async () => {},
        onBatchSaveMetadata: async () => {},
      }),
    );
    const selectMatch = multiHtml.match(/<select\b[^>]*>/i);
    expect(selectMatch).not.toBeNull();
    assertPaperFieldClass(selectMatch![0]);
  });

  it('EventPanel renders paper fields and marks empty title and invalid year with red underline', () => {
    const drafts = new draftStoreMod.DraftStore();
    drafts.set('vault:ev-1', {
      eventTitle: 'Quiet Room',
      baseline: {
        title: 'Quiet Room',
        kind: 'gallery',
        year: '2026',
        yearFromFolder: false,
        openingDate: '',
        closingDate: '',
        venue: 'Example Gallery',
        city: '',
        country: '',
        curators: ['Marcel Broodthaers'],
        textAuthors: [],
      },
      fields: {
        title: '',
        kind: 'gallery',
        year: '26',
        yearFromFolder: false,
        openingDate: '',
        closingDate: '',
        venue: 'Example Gallery',
        city: '',
        country: '',
        curators: ['Marcel Broodthaers'],
        textAuthors: [],
      },
      openingDateText: '',
      closingDateText: '',
    });

    const html = renderToStaticMarkup(
      React.createElement(eventPanelMod.EventPanel, {
        eventId: 'ev-1',
        drafts,
        draftKey: 'vault:ev-1',
        onSave: async () => ({ ok: true, eventId: 'ev-1', updatedFiles: 1 }),
      }),
    );

    const title = getTagByTestId(html, 'event-edit-title');
    assertPaperFieldClass(title);
    expect(getAttr(title, 'aria-invalid')).toBe('true');
    expect(getAttr(title, 'style')).toContain('border-color:var(--alert-error)');

    const year = getTagByTestId(html, 'event-edit-year');
    assertPaperFieldClass(year);
    expect(getAttr(year, 'aria-invalid')).toBe('true');
    expect(getAttr(year, 'style')).toContain('border-color:var(--alert-error)');

    const venue = getTagByTestId(html, 'event-edit-venue');
    assertPaperFieldClass(venue);
    expect(getAttr(venue, 'aria-invalid')).toBeNull();

    const kind = getTagByTestId(html, 'event-edit-kind');
    assertPaperFieldClass(kind);

    const opening = getTagByTestId(html, 'event-edit-opening-date');
    assertPaperFieldClass(opening);
    expect(getAttr(getTagByTestId(html, 'event-panel-save-btn'), 'class')).toContain('border-0');
  });
});


describe('focus-visible outline sites', () => {
  it('never pair outline-none with a focus-visible outline', () => {
    const files = [
      'SmartCombobox.tsx',
      'DateField.tsx',
      'DetailsPanel.tsx',
      'TopBar.tsx',
      'ingest/CardRail.tsx',
      'ingest/ClassifyStage.tsx',
    ];
    for (const rel of files) {
      const src = readFileSync(path.join(__dirname, '../../src/renderer/components', rel), 'utf8');
      const classes = src.match(/className=(?:\{[^}]*\}|"([^"]*)")/g) ?? [];
      for (const cls of classes) {
        if (cls.includes('focus-visible:outline')) {
          expect(cls, rel).not.toContain('outline-none');
        }
      }
    }
  });
});
