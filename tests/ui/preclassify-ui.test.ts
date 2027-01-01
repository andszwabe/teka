import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportContext } from '../../src/shared/import-context';
import type {
  ImportSessionView,
  ImportShotSuggestion,
  ImportShotView,
} from '../../src/shared/import-session';
import {
  cardDraftFromSession,
  cardDraftToDescribePatch,
} from '../../src/shared/card-draft-session';
import { autoJudgedHelp } from '../../src/shared/ingest-cards';
import {
  applyShotSuggestions,
  classifyCardDraft,
  createDefaultBatchDefaults,
  createInitialCardDraft,
  isAutoJudged,
  type CardDraft,
} from '../../src/shared/ingest-draft';
import type { IngestCard } from '../../src/shared/types';
import { createFakeDom } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SESSION_DIR = '/vault/imports/2026-12-28-suggest';
const FLOOR = 'a floor and several pictures on the wall';
const BORDER = 'one work with an even border around it';

const STUDIO: ImportContext = {
  captureType: 'studio',
  photographer: '',
  eventName: '',
  credit: '',
  year: '2026',
  venue: '',
  city: '',
  country: '',
  curator: [],
  untitledWord: 'untitled',
  withArtists: [],
};

function makeCard(cardId: string): IngestCard {
  const fsPath = `${SESSION_DIR}/edited/${cardId}.jpg`;
  return {
    cardId,
    baseName: cardId,
    seq: 1,
    seriesTemplate: cardId,
    files: [
      {
        rawFsPath: fsPath,
        fileNameNfc: `${cardId}.jpg`,
        extension: '.jpg',
        imageRole: 'master',
        mediaFamily: 'raster',
        pixelWidth: 2400,
        pixelHeight: 1600,
        stSize: 1_000_000,
        isDataless: false,
        verdict: 'verified',
        qualityHint: 'high',
        reducedCopy: false,
        variantLabel: null,
        flags: [],
      },
    ],
    previewFsPath: fsPath,
    hasJpeg: true,
    hasDerivative: false,
    hasMaster: true,
    hasRaw: false,
    flags: [],
  };
}

const CARDS = ['card-1', 'card-2', 'card-3', 'card-4'].map(makeCard);

const suggestion = (
  cardId: string,
  classification: ImportShotSuggestion['classification'],
  reason = '',
): ImportShotSuggestion => ({ cardId, classification, reason });

const SUGGESTIONS = [
  suggestion('card-1', 'view', FLOOR),
  suggestion('card-2', 'artwork', BORDER),
  suggestion('card-3', 'unclassified', 'the picture does not show clearly which it is'),
  suggestion('card-4', 'view', FLOOR),
];

describe('pre-selecting suggestions on the drafts', () => {
  const defaults = createDefaultBatchDefaults();
  const drafts = (patch: Record<string, Partial<CardDraft>> = {}): Record<string, CardDraft> =>
    Object.fromEntries(
      CARDS.map((card) => [
        card.cardId,
        { ...createInitialCardDraft(defaults, card), ...patch[card.cardId] },
      ]),
    );

  it('fills undecided shots only, and never one in the vault', () => {
    const before = drafts({
      'card-1': { classification: 'exclude' },
      'card-4': { committedAt: '2026-12-28T12:00:00.000Z' },
    });
    const { drafts: after, applied } = applyShotSuggestions(
      before,
      CARDS,
      SUGGESTIONS,
      'exhibition',
    );
    expect(applied.map((entry) => entry.cardId)).toEqual(['card-2']);
    expect(after['card-1']).toBe(before['card-1']);
    expect(after['card-2'].classification).toBe('artwork');
    expect(after['card-3'].classification).toBe('unassigned');
    expect(after['card-4']).toBe(before['card-4']);
  });

  it('changes nothing in a studio import, and makes a mixed-import view an exhibition shot', () => {
    const before = drafts({ 'card-1': { cardBranch: 'studio' } });
    expect(applyShotSuggestions(before, CARDS, SUGGESTIONS, 'studio').drafts).toBe(before);
    const mixed = applyShotSuggestions(before, CARDS, SUGGESTIONS, 'mixed').drafts;
    expect(mixed['card-1']).toMatchObject({ classification: 'view', cardBranch: 'exhibition' });
  });

  it('marks a label as judged until a person chooses one, the same one included', () => {
    const { drafts: after } = applyShotSuggestions(drafts(), CARDS, SUGGESTIONS, 'exhibition');
    expect(CARDS.map((card) => isAutoJudged(after[card.cardId]))).toEqual([
      true,
      true,
      false,
      true,
    ]);
    const chosen = classifyCardDraft(after, CARDS[0], 'card-1', 'view', 'exhibition')['card-1'];
    expect(chosen.classification).toBe('view');
    expect(isAutoJudged(chosen)).toBe(false);
  });

  it('keeps the mark when the import is closed and opened again', () => {
    const { drafts: after } = applyShotSuggestions(drafts(), CARDS, SUGGESTIONS, 'exhibition');
    const describe = cardDraftToDescribePatch(after['card-1']);
    const reopened = (classification: 'view' | 'reject'): CardDraft =>
      cardDraftFromSession(defaults, { classification, describe }, CARDS[0]);
    expect(isAutoJudged(reopened('view'))).toBe(true);
    expect(isAutoJudged(reopened('reject'))).toBe(false);
  });

  it('says what TEKA saw, when that is still known', () => {
    expect(autoJudgedHelp(SUGGESTIONS[0], 'view')).toBe(
      'Automatically judged from the picture: a floor and several pictures on the wall. Change it if it is wrong.',
    );
    const plain = 'Automatically judged from the picture. Change it if it is wrong.';
    expect(autoJudgedHelp(undefined, 'view')).toBe(plain);
    expect(autoJudgedHelp(SUGGESTIONS[0], 'artwork')).toBe(plain);
  });
});

interface IngestWizardModule {
  IngestWizard: React.FC<Record<string, unknown>>;
}

describe('suggestions on the classify screen', () => {
  let server: ViteDevServer;
  let wizardMod: IngestWizardModule;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    wizardMod = (await server.ssrLoadModule(
      '/src/renderer/components/IngestWizard.tsx',
    )) as unknown as IngestWizardModule;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
  });

  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const pressed = (testId: string) => find(testId)?.getAttribute('aria-pressed');
  const click = (testId: string) =>
    act(async () => {
      find(testId)!.click();
    });
  const selectCard = (cardId: string) =>
    act(async () => {
      dom.container.querySelector(`[data-card-id="${cardId}"]`)!.click();
    });
  const colorOf = (element: unknown): string | undefined =>
    (element as { style: Record<string, string> } | null)?.style.color;
  /** The quiet cue on a classification button: its colour and its tooltip. */
  const cue = (testId: string) => ({
    auto: find(testId)?.getAttribute('data-auto-judged') ?? null,
    title: find(testId)?.getAttribute('title') ?? null,
    color: colorOf(find(testId)),
  });
  const railLabels = () =>
    dom.container
      .querySelectorAll('[data-testid="classify-card-label"]')
      .map((label) => [label.textContent, colorOf(label)]);
  const NO_CUE = { auto: null, title: null, color: 'var(--text-primary)' };
  const activeCard = () =>
    CARDS.map((card) => card.cardId).find(
      (cardId) =>
        dom.container
          .querySelector(`[data-card-id="${cardId}"]`)
          ?.getAttribute('aria-selected') === 'true',
    );

  /** Opens the classify screen; the suggestions arrive when `answer` is called. */
  async function openClassify(
    options: { shots?: Record<string, ImportShotView>; context?: ImportContext } = {},
  ) {
    const view: ImportSessionView = {
      record: {
        schemaVersion: 2,
        id: 'ses_suggest',
        branch: options.context?.captureType === 'studio' ? 'studio' : 'event',
        folderName: '2026-12-28-suggest',
        stage: 'classify',
        createdAt: '2026-12-28T12:00:00.000Z',
        updatedAt: '2026-12-28T12:00:00.000Z',
        rawsDecision: null,
        sourcePath: '/incoming',
        sourceKind: 'folder',
        shots: options.shots ?? {},
        splits: [],
        joins: [],
      },
      context: options.context ?? null,
      sessionDir: SESSION_DIR,
    };
    const ok = (data: unknown) => ({ schemaVersion: 2, ok: true, data });
    let resolve: (reply: unknown) => void = () => {};
    const suggestImportClassifications = vi.fn(
      (..._args: unknown[]) =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const decideImportShot = vi.fn(async (..._args: unknown[]) => ok({}));

    (dom.win as { teka?: Record<string, unknown> }).teka = {
      listResumableImports: vi.fn(async () => ok([])),
      getImportSessionView: vi.fn(async () => ok(view)),
      getImportCards: vi.fn(async () => ok(CARDS)),
      describeImportShot: vi.fn(async () => ok({})),
      suggestImportClassifications,
      decideImportShot,
      getArtistProfile: vi.fn(async () => ({
        artistName: 'Marcel Broodthaers',
        defaultMedium: '',
        defaultMediumParts: [],
        defaultMedia: [],
        defaultTypes: [],
        defaultCopyright: '',
        defaultCity: '',
        defaultCountry: '',
        defaultCreditTemplate: '',
      })),
      getUserProfile: vi.fn(async () => ({ displayName: 'Marcel Broodthaers' })),
      getIngestDefaults: vi.fn(async () => ({
        creditTemplate: '',
        untitledWord: 'untitled',
        defaultMedia: [],
        defaultTypes: [],
      })),
      nextStudioImportName: vi.fn(async () => 'studio_import_1'),
      getVaultLanguages: vi.fn(async () => ({ mainLanguage: 'en', secondLanguage: null })),
      getArchiveFieldSuggestions: vi.fn(async () => ({
        people: [],
        venues: [],
        cities: [],
        countries: [],
        curators: [],
        photographers: [],
        credits: [],
        eventNames: [],
        mediums: [],
      })),
      suggestField: vi.fn(async () => []),
      recordSessionSuggestion: vi.fn(async () => {}),
      listEvents: vi.fn(async () => []),
      deriveCountryForCity: vi.fn(async () => ({ countryName: null, ambiguous: false })),
    };

    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(wizardMod.IngestWizard, {
          defaultArchiveRoot: '/vault',
          archiveArtworks: [],
          onClose: vi.fn(),
          onCompleted: vi.fn(async () => {}),
          pendingResumeId: 'ses_suggest',
          onPendingResumeConsumed: vi.fn(),
        }),
      );
    });
    const deadline = Date.now() + 5000;
    while (!find('classify-progress')) {
      if (Date.now() > deadline) throw new Error('The classify screen did not open');
      await act(async () => {
        await new Promise((done) => setTimeout(done, 10));
      });
    }

    return {
      suggestImportClassifications,
      decisions: () => decideImportShot.mock.calls.map((call) => [call[2], call[3]]),
      answer: () =>
        act(async () => {
          resolve(ok(SUGGESTIONS));
          await new Promise((done) => setTimeout(done, 0));
        }),
    };
  }

  it('pre-selects the label in yellow, explains it in the tooltip, and lets the user change it', async () => {
    const { suggestImportClassifications, decisions, answer } = await openClassify();
    expect(suggestImportClassifications.mock.calls[0][2]).toEqual([
      'card-1',
      'card-2',
      'card-3',
      'card-4',
    ]);

    await answer();
    expect(activeCard()).toBe('card-1');
    expect(pressed('classify-view')).toBe('true');
    expect(cue('classify-view')).toEqual({
      auto: 'true',
      title: `Automatically judged from the picture: ${FLOOR}. Change it if it is wrong.`,
      color: 'var(--text-auto-judged)',
    });
    expect(cue('classify-artwork')).toMatchObject({ auto: null, title: null });
    expect(railLabels()).toEqual([
      ['view', 'var(--text-auto-judged)'],
      ['artwork', 'var(--text-auto-judged)'],
      ['not classified', 'var(--text-muted)'],
      ['view', 'var(--text-auto-judged)'],
    ]);
    // The explanation is in the tooltip only; no line on the screen repeats it.
    expect(dom.container.textContent).not.toContain(FLOOR);
    expect(dom.container.textContent).not.toMatch(/suggested|automatically/i);
    expect(decisions()).toEqual([
      ['card-1', 'view'],
      ['card-2', 'artwork'],
      ['card-4', 'view'],
    ]);
    expect(find('classify-progress')?.textContent).toContain('3 of 4 shots classified');

    await click('classify-artwork');
    expect(decisions().at(-1)).toEqual(['card-1', 'artwork']);
    // The next shot is pre-selected already, and it is still the next shot.
    expect(activeCard()).toBe('card-2');
    expect(cue('classify-artwork')).toMatchObject({ auto: 'true' });

    await selectCard('card-1');
    expect(pressed('classify-artwork')).toBe('true');
    expect(cue('classify-artwork')).toEqual(NO_CUE);
  });

  it('walks every shot in order, and choosing the judged label makes it the user’s own', async () => {
    const { decisions, answer } = await openClassify();
    await answer();

    await click('classify-view');
    expect(activeCard()).toBe('card-2');
    await click('classify-artwork');
    expect(activeCard()).toBe('card-3');
    for (const button of ['artwork', 'view', 'other', 'exclude']) {
      expect(pressed(`classify-${button}`), button).toBe('false');
    }
    await click('classify-other');
    expect(activeCard()).toBe('card-4');
    await click('classify-view');
    // The last shot stays selected, as with the arrow keys.
    expect(activeCard()).toBe('card-4');

    expect(decisions().slice(3)).toEqual([
      ['card-1', 'view'],
      ['card-2', 'artwork'],
      ['card-3', 'other'],
      ['card-4', 'view'],
    ]);
    expect(cue('classify-view')).toEqual(NO_CUE);
    expect(railLabels().every(([, color]) => color === 'var(--text-muted)')).toBe(true);
    expect(find('classify-progress')?.textContent).toContain('4 of 4 shots classified');
  });

  it('brings the yellow label back when the choice is undone', async () => {
    const { decisions, answer } = await openClassify();
    await answer();
    await click('classify-artwork');
    const { KeyboardEvent: KeyEvent } = globalThis as unknown as {
      KeyboardEvent: new (type: string, init: Record<string, unknown>) => object;
    };
    await act(async () => {
      dom.win.dispatchEvent(
        new KeyEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(activeCard()).toBe('card-1');
    expect(decisions().at(-1)).toEqual(['card-1', 'view']);
    expect(cue('classify-view')).toMatchObject({ auto: 'true' });
    expect(cue('classify-view').title).toContain(FLOOR);
  });

  it('keeps a saved decision, and one made while the pictures were being looked at', async () => {
    const saved: ImportShotView = {
      classification: 'reject',
      masterPickFsPath: null,
      excludedFsPaths: [],
      describe: {},
      updatedAt: '2026-12-28T12:00:00.000Z',
    };
    const { suggestImportClassifications, decisions, answer } = await openClassify({
      shots: { 'card-4': saved },
    });
    expect(suggestImportClassifications.mock.calls[0][2]).not.toContain('card-4');

    await click('classify-other');
    await answer();
    expect(decisions()).toEqual([
      ['card-1', 'other'],
      ['card-2', 'artwork'],
    ]);
    await selectCard('card-4');
    expect(pressed('classify-exclude')).toBe('true');
    expect(cue('classify-exclude').auto).toBeNull();
    expect(cue('classify-exclude').color).toBe('var(--text-primary)');
  });

  it('ignores an answer that comes after the wizard closed', async () => {
    const { decisions, answer } = await openClassify();
    await act(async () => root?.unmount());
    root = null;
    await answer();
    expect(decisions()).toEqual([]);
  });

  it('asks for nothing in a studio import, which offers no View', async () => {
    const { suggestImportClassifications } = await openClassify({ context: STUDIO });
    expect(suggestImportClassifications).not.toHaveBeenCalled();
    expect(find('classify-view')).toBeNull();
    expect(cue('classify-artwork').auto).toBeNull();
  });
});
