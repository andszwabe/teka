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
import { suggestionLine } from '../../src/shared/ingest-cards';
import {
  applyShotSuggestions,
  createDefaultBatchDefaults,
  createInitialCardDraft,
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

  it('explains the label only while the shot still carries it', () => {
    expect(suggestionLine(SUGGESTIONS[0], 'view')).toBe(
      'Suggested: Exhibition view — a floor and several pictures on the wall. Change it if it is wrong.',
    );
    expect(suggestionLine(SUGGESTIONS[0], 'artwork')).toBeNull();
    expect(suggestionLine(SUGGESTIONS[2], 'unassigned')).toBeNull();
    expect(suggestionLine(undefined, 'view')).toBeNull();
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

  it('pre-selects the label, says why, keeps the selected shot and lets the user change it', async () => {
    const { suggestImportClassifications, decisions, answer } = await openClassify();
    expect(suggestImportClassifications.mock.calls[0][2]).toEqual([
      'card-1',
      'card-2',
      'card-3',
      'card-4',
    ]);
    expect(find('classify-suggestion')).toBeNull();

    await answer();
    expect(activeCard()).toBe('card-1');
    expect(pressed('classify-view')).toBe('true');
    expect(find('classify-suggestion')?.textContent).toBe(
      `Suggested: Exhibition view — ${FLOOR}. Change it if it is wrong.`,
    );
    expect(decisions()).toEqual([
      ['card-1', 'view'],
      ['card-2', 'artwork'],
      ['card-4', 'view'],
    ]);
    expect(find('classify-progress')?.textContent).toContain('3 of 4 shots classified');

    await click('classify-artwork');
    expect(decisions().at(-1)).toEqual(['card-1', 'artwork']);
    // The sweep goes on to the one shot without a label, which shows no made-up suggestion.
    expect(activeCard()).toBe('card-3');
    expect(find('classify-suggestion')).toBeNull();
    for (const button of ['artwork', 'view', 'other', 'exclude']) {
      expect(pressed(`classify-${button}`), button).toBe('false');
    }

    await selectCard('card-1');
    expect(pressed('classify-artwork')).toBe('true');
    expect(find('classify-suggestion')).toBeNull();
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
    expect(find('classify-suggestion')).toBeNull();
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
    expect(find('classify-suggestion')).toBeNull();
  });
});
