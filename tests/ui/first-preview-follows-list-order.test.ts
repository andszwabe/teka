import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDefaultBatchDefaults,
  createInitialCardDraft,
  firstDescribeCardIndex,
  orderCardsForDescribe,
  type CardDraft,
} from '../../src/shared/ingest-draft';
import type {
  BatchIngestDefaults,
  IngestCard,
  IngestClassification,
} from '../../src/shared/types';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface CardRailModule {
  CardRail: React.FC<{
    cards: readonly IngestCard[];
    drafts: Record<string, CardDraft>;
    order: readonly number[];
    activeCardIdx: number;
    captureType: BatchIngestDefaults['captureType'];
    onSelect: (idx: number) => void;
    onBranchChange: (cardId: string, branch: 'exhibition' | 'studio') => void;
  }>;
}

interface DescribeStageModule {
  DescribeStage: React.FC<Record<string, unknown>>;
}

function makeCard(
  cardId: string,
  baseName: string,
  previewFsPath: string | null = `/delivery/${baseName}.tif`,
): IngestCard {
  return {
    cardId,
    baseName,
    seq: null,
    seriesTemplate: baseName,
    files: [
      {
        rawFsPath: `/delivery/${baseName}.tif`,
        fileNameNfc: `${baseName}.tif`,
        extension: '.tif',
        imageRole: 'master',
        mediaFamily: 'raster',
        pixelWidth: 4000,
        pixelHeight: 3000,
        stSize: 48_000_000,
        isDataless: false,
        verdict: 'verified',
        qualityHint: 'high',
        reducedCopy: false,
        variantLabel: null,
        flags: [],
      },
    ],
    previewFsPath,
    hasJpeg: false,
    hasDerivative: false,
    hasMaster: true,
    hasRaw: false,
    flags: [],
  };
}

function makeDrafts(
  cards: readonly IngestCard[],
  classifications: readonly IngestClassification[],
): Record<string, CardDraft> {
  const defaults = createDefaultBatchDefaults();
  const drafts: Record<string, CardDraft> = {};
  cards.forEach((card, idx) => {
    drafts[card.cardId] = {
      ...createInitialCardDraft(defaults, card),
      classification: classifications[idx] ?? 'unassigned',
    };
  });
  return drafts;
}

function makeDescribeStageProps(
  cards: readonly IngestCard[],
  activeCardIdx: number,
  drafts: Record<string, CardDraft>,
): Record<string, unknown> {
  return {
    cards,
    activeCardIdx,
    activeCard: cards[activeCardIdx],
    activeDraft: drafts[cards[activeCardIdx].cardId],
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
  };
}

function firstRailRow(html: string): string {
  const match = html.match(/<div[^>]*data-testid="ingest-card-row"[^>]*>/);
  return match?.[0] ?? '';
}

describe('S5A-3: the first preview follows the list order', () => {
  let server: ViteDevServer;
  let railMod: CardRailModule;
  let describeMod: DescribeStageModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    railMod = (await server.ssrLoadModule(
      '/src/renderer/components/ingest/CardRail.tsx',
    )) as CardRailModule;
    describeMod = (await server.ssrLoadModule(
      '/src/renderer/components/ingest/DescribeStage.tsx',
    )) as DescribeStageModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  it('previews the first artwork when the delivery has artworks and views', () => {
    const cards = [
      makeCard('card-1', 'installation-01'),
      makeCard('card-2', 'wall-02'),
      makeCard('card-3', 'detail-03'),
    ];
    const drafts = makeDrafts(cards, ['view', 'artwork', 'view']);
    const order = orderCardsForDescribe(cards, drafts);
    const landingIdx = firstDescribeCardIndex(cards, drafts);

    expect(order).toEqual([1, 0, 2]);
    expect(landingIdx).toBe(1);

    const railHtml = renderToStaticMarkup(
      React.createElement(railMod.CardRail, {
        cards,
        drafts,
        order,
        activeCardIdx: landingIdx,
        captureType: 'mixed',
        onSelect: () => undefined,
        onBranchChange: () => undefined,
      }),
    );
    const firstRow = firstRailRow(railHtml);
    expect(firstRow).toContain('data-card-id="card-2"');
    expect(firstRow).toContain('aria-selected="true"');

    const html = renderToStaticMarkup(
      React.createElement(
        describeMod.DescribeStage,
        makeDescribeStageProps(cards, landingIdx, drafts),
      ),
    );
    expect(html).toContain('data-testid="describe-photo"');
    expect(html).toContain(encodeURIComponent('/delivery/wall-02.tif'));
    expect(html).not.toContain(encodeURIComponent('/delivery/installation-01.tif'));
  });

  it('previews the first view when the delivery has only views', () => {
    const cards = [makeCard('card-1', 'installation-01'), makeCard('card-2', 'detail-02')];
    const drafts = makeDrafts(cards, ['view', 'view']);
    const order = orderCardsForDescribe(cards, drafts);
    const landingIdx = firstDescribeCardIndex(cards, drafts);

    expect(order).toEqual([0, 1]);
    expect(landingIdx).toBe(0);

    const railHtml = renderToStaticMarkup(
      React.createElement(railMod.CardRail, {
        cards,
        drafts,
        order,
        activeCardIdx: landingIdx,
        captureType: 'mixed',
        onSelect: () => undefined,
        onBranchChange: () => undefined,
      }),
    );
    expect(firstRailRow(railHtml)).toContain('data-card-id="card-1"');

    const html = renderToStaticMarkup(
      React.createElement(
        describeMod.DescribeStage,
        makeDescribeStageProps(cards, landingIdx, drafts),
      ),
    );
    expect(html).toContain(encodeURIComponent('/delivery/installation-01.tif'));
    expect(html).not.toContain(encodeURIComponent('/delivery/detail-02.tif'));
  });

  it('keeps the first card selected when it has no previewable file', () => {
    const cards = [
      makeCard('card-1', 'wall-01', null),
      makeCard('card-2', 'installation-02'),
    ];
    const drafts = makeDrafts(cards, ['artwork', 'view']);
    const landingIdx = firstDescribeCardIndex(cards, drafts);
    const order = orderCardsForDescribe(cards, drafts);

    expect(landingIdx).toBe(0);

    const railHtml = renderToStaticMarkup(
      React.createElement(railMod.CardRail, {
        cards,
        drafts,
        order,
        activeCardIdx: landingIdx,
        captureType: 'mixed',
        onSelect: () => undefined,
        onBranchChange: () => undefined,
      }),
    );
    expect(firstRailRow(railHtml)).toContain('data-card-id="card-1"');

    const html = renderToStaticMarkup(
      React.createElement(
        describeMod.DescribeStage,
        makeDescribeStageProps(cards, landingIdx, drafts),
      ),
    );
    expect(html).toContain('wall-01');
    expect(html).not.toContain('data-testid="describe-photo"');
    expect(html).not.toContain(encodeURIComponent('/delivery/installation-02.tif'));
  });
});
