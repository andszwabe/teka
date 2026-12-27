import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildIngestItemDecisions,
  createDefaultBatchDefaults,
  createInitialCardDraft,
  type CardDraft,
} from '../../src/shared/ingest-draft';
import { ARTWORK_SHOT_VARIANTS } from '../../src/shared/shot-variants';
import type { IngestCard } from '../../src/shared/types';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface KeyLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  target?: { tagName?: string };
}

interface ChipLike {
  key?: string;
  label: string;
  value?: string;
}

interface ChipUndoEntryLike {
  key?: string;
  label?: string;
  value: string;
}

interface ChipUndoResolutionLike {
  chipIndex: number;
  stackIndex: number;
}

interface ShotVariantOptionLike {
  value: string;
  label: string;
  help?: string;
}

interface ShotVariantKeyResultLike {
  value: string;
  label: string;
  text: string;
}

interface SmartComboboxModule {
  SmartCombobox: React.FC<Record<string, unknown>>;
  ShotVariantCombobox: React.FC<{
    value: string;
    options: readonly ShotVariantOptionLike[];
    onChange: (value: string) => void;
    testId: string;
    className?: string;
  }>;
  resolveChipUndo: (
    chips: readonly ChipLike[],
    stack: readonly ChipUndoEntryLike[],
  ) => ChipUndoResolutionLike | null;
  resolveChipUndoKey: (
    event: KeyLike,
    textValue: string,
    chips: readonly ChipLike[],
    stack: readonly ChipUndoEntryLike[],
  ) => ChipUndoResolutionLike | null;
  resolveShotVariantKey: (input: {
    key: string;
    value: string;
    text: string;
    options: readonly ShotVariantOptionLike[];
  }) => ShotVariantKeyResultLike | null;
  matchShotVariant: (
    options: readonly ShotVariantOptionLike[],
    query: string,
  ) => string | null;
}

interface IngestWizardModule {
  shotCycleDelta: (event: KeyLike) => -1 | 0 | 1;
  stepShotIndex: (order: readonly number[], currentIdx: number, delta: number) => number;
}

interface DescribeStageModule {
  DescribeStage: React.FC<Record<string, unknown>>;
}

function makeCard(cardId: string): IngestCard {
  return {
    cardId,
    baseName: cardId,
    seq: null,
    seriesTemplate: cardId,
    files: [],
    previewFsPath: null,
    hasJpeg: false,
    hasDerivative: false,
    hasMaster: false,
    hasRaw: false,
    flags: [],
  };
}

function makeDescribeStageProps(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const cards = [makeCard('card-1'), makeCard('card-2')];
  const draft: CardDraft = {
    ...createInitialCardDraft(createDefaultBatchDefaults()),
    classification: 'artwork',
    shotVariant: 'wall',
  };
  return {
    cards,
    activeCardIdx: 0,
    activeCard: cards[0],
    activeDraft: draft,
    batchDefaults: createDefaultBatchDefaults(),
    allCandidates: [],
    archiveSuggestions: {
      people: [],
      venues: [],
      cities: [],
      countries: [],
      curators: [],
      photographers: [],
      credits: [],
      eventNames: [],
      mediums: [],
    },
    sessionWorks: [],
    setSessionWorks: () => {},
    creditTemplate: '',
    userDisplayName: '',
    curatorOptions: [],
    inputClass: '',
    mediumOptions: [],
    artworkTypeOptions: [],
    viewKindOptions: [],
    loadUnifiedOptions: async () => [],
    isReq: () => false,
    patchActiveDraft: () => {},
    flushNow: () => {},
    recordSessionValue: () => {},
    handleAcceptTitleCandidate: () => {},
    handleCreateOrLinkTitle: () => {},
    onNextShot: () => {},
    nextShotDisabled: false,
    ...overrides,
  };
}

function buttonTag(html: string, testId: string): string {
  const pattern = new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`);
  return html.match(pattern)?.[0] ?? '';
}

function isDisabled(tag: string): boolean {
  return /\sdisabled(?:="")?(?=\s|>)/.test(tag);
}

describe('Import keyboard flow', () => {
  let server: ViteDevServer;
  let wizardMod: IngestWizardModule;
  let smartComboboxMod: SmartComboboxModule;
  let describeStageMod: DescribeStageModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    wizardMod = (await server.ssrLoadModule(
      '/src/renderer/components/IngestWizard.tsx',
    )) as IngestWizardModule;
    smartComboboxMod = (await server.ssrLoadModule(
      '/src/renderer/components/SmartCombobox.tsx',
    )) as SmartComboboxModule;
    describeStageMod = (await server.ssrLoadModule(
      '/src/renderer/components/ingest/DescribeStage.tsx',
    )) as DescribeStageModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  describe('Ctrl+Tab cycles shots', () => {
    it('moves forward with Ctrl+Tab and backward with Ctrl+Shift+Tab from inside an input', () => {
      const inInput = { tagName: 'INPUT' };
      expect(
        wizardMod.shotCycleDelta({ key: 'Tab', ctrlKey: true, target: inInput }),
      ).toBe(1);
      expect(
        wizardMod.shotCycleDelta({
          key: 'Tab',
          ctrlKey: true,
          shiftKey: true,
          target: inInput,
        }),
      ).toBe(-1);
      expect(
        wizardMod.shotCycleDelta({ key: 'Tab', metaKey: true, target: inInput }),
      ).toBe(1);
    });

    it('leaves plain Tab and modified, non-Tab keys alone', () => {
      expect(wizardMod.shotCycleDelta({ key: 'Tab' })).toBe(0);
      expect(wizardMod.shotCycleDelta({ key: 'Tab', shiftKey: true })).toBe(0);
      expect(wizardMod.shotCycleDelta({ key: 'a', ctrlKey: true })).toBe(0);
    });

    it('steps to the next and previous entry of the describe order without running off the ends', () => {
      const order = [0, 2, 1, 3];
      expect(wizardMod.stepShotIndex(order, 2, 1)).toBe(1);
      expect(wizardMod.stepShotIndex(order, 1, -1)).toBe(2);
      expect(wizardMod.stepShotIndex(order, 3, 1)).toBe(3);
      expect(wizardMod.stepShotIndex(order, 0, -1)).toBe(0);
    });
  });

  describe('Shot Variant is a normal Tab stop', () => {
    it('renders an input, not a select', () => {
      const html = renderToStaticMarkup(
        React.createElement(smartComboboxMod.ShotVariantCombobox, {
          value: 'wall',
          options: ARTWORK_SHOT_VARIANTS,
          onChange: () => {},
          testId: 'ingest-variant-select',
          className: 'control',
        }),
      );
      expect(html.startsWith('<div')).toBe(true);
      expect(html).toContain('<input');
      expect(html).toContain('data-testid="ingest-variant-select"');
      expect(html).not.toContain('<select');
      expect(html).not.toContain('tabindex="-1"');
    });

    it('uses ArrowDown/ArrowUp to change and Enter to accept the typed variant', () => {
      const down = smartComboboxMod.resolveShotVariantKey({
        key: 'ArrowDown',
        value: 'crop',
        text: 'crop',
        options: ARTWORK_SHOT_VARIANTS,
      });
      expect(down?.value).toBe('wall');
      expect(down?.text).toBe('wall');

      const up = smartComboboxMod.resolveShotVariantKey({
        key: 'ArrowUp',
        value: 'crop',
        text: 'crop',
        options: ARTWORK_SHOT_VARIANTS,
      });
      expect(up?.value).toBe('verso');

      const enter = smartComboboxMod.resolveShotVariantKey({
        key: 'Enter',
        value: 'wall',
        text: 'ba',
        options: ARTWORK_SHOT_VARIANTS,
      });
      expect(enter?.value).toBe('verso');
      expect(enter?.text).toBe('Back');
    });

    it('matches a variant by its typed name', () => {
      expect(smartComboboxMod.matchShotVariant(ARTWORK_SHOT_VARIANTS, 'ba')).toBe('verso');
      expect(smartComboboxMod.matchShotVariant(ARTWORK_SHOT_VARIANTS, 'det')).toBe('detail');
      expect(smartComboboxMod.matchShotVariant(ARTWORK_SHOT_VARIANTS, '')).toBeNull();
    });

    it('keeps the data-testid in the import inspector', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          describeStageMod.DescribeStage,
          makeDescribeStageProps(),
        ),
      );
      expect(html).toContain('data-testid="ingest-variant-select"');
      expect(html).toContain('Shot Variant');
    });
  });

  describe('Hover shot arrows', () => {
    const previewCard = (cardId: string): IngestCard => ({
      ...makeCard(cardId),
      previewFsPath: `/tmp/${cardId}.tif`,
    });

    it('replaces the inspector Next Shot button with viewer prev/next hover arrows', () => {
      const cards = [previewCard('card-1'), previewCard('card-2')];
      const html = renderToStaticMarkup(
        React.createElement(
          describeStageMod.DescribeStage,
          makeDescribeStageProps({
            cards,
            activeCardIdx: 0,
            activeCard: cards[0],
            onPrevShot: () => {},
            prevShotDisabled: true,
            nextShotDisabled: false,
          }),
        ),
      );
      expect(html).not.toContain('data-testid="ingest-next-shot"');
      const prevTag = buttonTag(html, 'viewer-prev-shot');
      const nextTag = buttonTag(html, 'viewer-next-shot');
      expect(prevTag).toContain('aria-label="Previous shot"');
      expect(isDisabled(prevTag)).toBe(true);
      expect(nextTag).toContain('aria-label="Next shot"');
      expect(isDisabled(nextTag)).toBe(false);
    });

    it('disables the next arrow on the last shot', () => {
      const cards = [previewCard('card-1'), previewCard('card-2')];
      const html = renderToStaticMarkup(
        React.createElement(
          describeStageMod.DescribeStage,
          makeDescribeStageProps({
            cards,
            activeCardIdx: 1,
            activeCard: cards[1],
            onPrevShot: () => {},
            prevShotDisabled: false,
            nextShotDisabled: true,
          }),
        ),
      );
      expect(isDisabled(buttonTag(html, 'viewer-prev-shot'))).toBe(false);
      expect(isDisabled(buttonTag(html, 'viewer-next-shot'))).toBe(true);
    });

    it('advances through the same order as the arrow keys', () => {
      const order = [0, 2, 1, 3];
      expect(wizardMod.stepShotIndex(order, 0, 1)).toBe(2);
      expect(wizardMod.stepShotIndex(order, 3, 1)).toBe(3);
      expect(wizardMod.stepShotIndex(order, 2, -1)).toBe(0);
    });
  });

  describe('Second-language title (D-143)', () => {
    it('shows plain "Title" and no second field in a single-language vault', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          describeStageMod.DescribeStage,
          makeDescribeStageProps({ mainLanguage: 'en', secondLanguage: null }),
        ),
      );
      expect(html).toContain('>Title</span>');
      expect(html).not.toContain('Title (English)');
      expect(html).not.toContain('Title in Polish');
      expect(html).not.toContain('data-testid="ingest-title-secondary-input"');
    });

    it('labels the main title and shows "Title in Polish" when Polish is the second language', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          describeStageMod.DescribeStage,
          makeDescribeStageProps({ mainLanguage: 'en', secondLanguage: 'pl' }),
        ),
      );
      expect(html).toContain('Title (English)');
      expect(html).toContain('Title in Polish');
      expect(html).toContain('data-testid="ingest-title-secondary-input"');
    });

    it('carries the typed second title into the draft artwork entry, not just the DOM', () => {
      const defaults = createDefaultBatchDefaults();
      const card = makeCard('card-1');
      const draft: CardDraft = {
        ...createInitialCardDraft(defaults),
        classification: 'artwork',
        workTitle: 'Untitled Study',
        artworkInvNo: 'TK-25-TEST1',
        titleSecondary: 'Rozbłysk',
        titleSecondaryLang: 'pl',
      };

      const decisions = buildIngestItemDecisions(
        [card],
        { 'card-1': draft },
        [],
        defaults,
      );

      expect(decisions[0].artwork).toMatchObject({
        title: 'Untitled Study',
        titleSecondary: 'Rozbłysk',
        titleSecondaryLang: 'pl',
      });
    });
  });

  describe('Ctrl+Z removes the just-added chip', () => {
    const chips: ChipLike[] = [{ label: 'Shared Horizon', value: 'Shared Horizon' }];
    const stack: ChipUndoEntryLike[] = [{ value: 'Shared Horizon' }];

    it('removes the last added chip when the input is empty', () => {
      const result = smartComboboxMod.resolveChipUndoKey(
        { key: 'z', ctrlKey: true },
        '',
        chips,
        stack,
      );
      expect(result?.chipIndex).toBe(0);
    });

    it('also handles Cmd+Z', () => {
      const result = smartComboboxMod.resolveChipUndoKey(
        { key: 'z', metaKey: true },
        '',
        chips,
        stack,
      );
      expect(result?.chipIndex).toBe(0);
    });

    it('falls through to native text undo when the input has text', () => {
      expect(
        smartComboboxMod.resolveChipUndoKey({ key: 'z', ctrlKey: true }, 'Shared', chips, stack),
      ).toBeNull();
    });

    it('ignores a plain Z and a stack with no matching chip', () => {
      expect(smartComboboxMod.resolveChipUndoKey({ key: 'z' }, '', chips, stack)).toBeNull();
      expect(
        smartComboboxMod.resolveChipUndo(
          chips,
          [{ value: 'Some Other Work' }],
        ),
      ).toBeNull();
    });
  });
});
