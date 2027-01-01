import { describe, expect, it, beforeEach } from 'vitest';
import { THUMBNAIL_VARIANT_PRECEDENCE } from '../../src/shared/shot-variants';
import {
  buildIngestItemDecisions,
  countUndecidedCards,
  createDefaultBatchDefaults,
  createInitialCardDraft,
  describeGroupLabel,
  isClassifyComplete,
  nextEditableCardIndex,
  orderCardsForDescribe,
  updateCardDraft,
} from '../../src/shared/ingest-draft';
import type { ArtworkObjectEntry, BatchIngestDefaults, IngestCard } from '../../src/shared/types';

function makeCard(id: string, baseName: string): IngestCard {
  return {
    cardId: id,
    baseName,
    files: [
      {
        rawFsPath: `/tmp/${baseName}.jpg`,
        fileNameNfc: `${baseName}.jpg`,
        extension: '.jpg',
        imageRole: 'master',
        mediaFamily: 'raster',
        pixelWidth: 800,
        pixelHeight: 600,
        stSize: 1024,
        isDataless: false,
        verdict: 'verified',
        qualityHint: null,
        reducedCopy: false,
        variantLabel: null,
        flags: [],
      },
    ],
    previewFsPath: `/tmp/${baseName}.jpg`,
    hasJpeg: false,
    hasDerivative: false,
    hasMaster: true,
    hasRaw: false,
    seq: null,
    seriesTemplate: baseName,
    flags: [],
  };
}

describe('two-stage import: classify before describe', () => {
  let defaults: BatchIngestDefaults;

  beforeEach(() => {
    defaults = {
      ...createDefaultBatchDefaults({ artistName: 'Katarzyna Kobro' }),
      captureType: 'exhibition',
      year: '2026',
    };
  });

  it('starts every card undecided and closes the pass only when all are decided', () => {
    const cards = [makeCard('c1', 'IMG_001'), makeCard('c2', 'IMG_002'), makeCard('c3', 'IMG_003')];
    let drafts: Record<string, ReturnType<typeof createInitialCardDraft>> = {};
    for (const card of cards) drafts[card.cardId] = createInitialCardDraft(defaults);

    expect(Object.values(drafts).every((d) => d.classification === 'unassigned')).toBe(true);
    expect(countUndecidedCards(cards, drafts)).toBe(3);
    expect(isClassifyComplete(cards, drafts)).toBe(false);

    drafts = updateCardDraft(drafts, 'c1', { classification: 'artwork' });
    drafts = updateCardDraft(drafts, 'c2', { classification: 'view' });
    expect(countUndecidedCards(cards, drafts)).toBe(1);
    expect(isClassifyComplete(cards, drafts)).toBe(false);

    drafts = updateCardDraft(drafts, 'c3', { classification: 'exclude' });
    expect(countUndecidedCards(cards, drafts)).toBe(0);
    expect(isClassifyComplete(cards, drafts)).toBe(true);
  });

  it('advances to the next shot in order, classified or not, and stops at the last', () => {
    const cards = [makeCard('c1', 'IMG_001'), makeCard('c2', 'IMG_002'), makeCard('c3', 'IMG_003')];
    let drafts: Record<string, ReturnType<typeof createInitialCardDraft>> = {};
    for (const card of cards) drafts[card.cardId] = createInitialCardDraft(defaults);

    // c2 has a label already and is still the next shot.
    drafts = updateCardDraft(drafts, 'c2', { classification: 'view' });
    expect(nextEditableCardIndex(cards, drafts, 0)).toBe(1);

    // A shot in the vault cannot be changed, so it is passed over.
    drafts = updateCardDraft(drafts, 'c2', { committedAt: '2026-12-28T12:00:00.000Z' });
    expect(nextEditableCardIndex(cards, drafts, 0)).toBe(2);

    // The last shot, a single shot, and a last shot followed only by vault shots stay selected.
    expect(nextEditableCardIndex(cards, drafts, 2)).toBe(2);
    expect(nextEditableCardIndex(cards.slice(0, 1), drafts, 0)).toBe(0);
    expect(nextEditableCardIndex(cards.slice(0, 2), drafts, 0)).toBe(0);
  });

  it('describes artworks before views, and rejects last', () => {
    const cards = [
      makeCard('c0', 'room-wide'),
      makeCard('c1', 'obra-a'),
      makeCard('c2', 'throwaway'),
      makeCard('c3', 'obra-b'),
    ];
    const drafts = {
      c0: { ...createInitialCardDraft(defaults), classification: 'view' as const },
      c1: { ...createInitialCardDraft(defaults), classification: 'artwork' as const },
      c2: { ...createInitialCardDraft(defaults), classification: 'exclude' as const },
      c3: { ...createInitialCardDraft(defaults), classification: 'artwork' as const },
    };

    expect(orderCardsForDescribe(cards, drafts)).toEqual([1, 3, 0, 2]);
    expect(describeGroupLabel('artwork')).toBe('Artworks');
    expect(describeGroupLabel('view')).toBe('Views');
    expect(describeGroupLabel('exclude')).toBe('Rejected');
    expect(describeGroupLabel('unassigned')).toBe(null);
  });

  it('resolves a view to works that carry a title and drops references that resolve to nothing', () => {
    const cards = [makeCard('c0', 'obra-a'), makeCard('c1', 'room-wide')];
    const sessionWork: ArtworkObjectEntry & { source: 'session' } = {
      invNo: 'TK-26-SES01',
      title: 'Nocne',
      creator: null,
      year: null,
      medium: null,
      media: [],
      mediumParts: [],
      artworkType: null,
      artworkTypes: [],
      heightCm: null,
      widthCm: null,
      depthCm: null,
      dimensionsRaw: null,
      copyright: null,
      source: 'session',
    };
    const drafts = {
      c0: {
        ...createInitialCardDraft(defaults),
        classification: 'artwork' as const,
        workTitle: 'Nocne',
        artworkInvNo: 'TK-26-SES01',
      },
      c1: {
        ...createInitialCardDraft(defaults),
        classification: 'view' as const,
        visibleArtworkInvNos: ['TK-26-SES01', 'TK-26-GONE'],
      },
    };

    const decisions = buildIngestItemDecisions(cards, drafts, [sessionWork], defaults);
    const view = decisions.find((d) => d.cardId === 'c1');
    expect(view?.visibleArtworks?.map((w) => w.title)).toEqual(['Nocne']);
  });

  it('keeps undecided cards out of the plan instead of archiving them silently', () => {
    const cards = [makeCard('c1', 'IMG_001'), makeCard('c2', 'IMG_002')];
    const drafts = {
      c1: { ...createInitialCardDraft(defaults), classification: 'artwork' as const, workTitle: 'Obraz' },
      c2: createInitialCardDraft(defaults),
    };

    const decisions = buildIngestItemDecisions(cards, drafts, [], defaults);
    expect(decisions[0].classification).toBe('artwork');
    expect(decisions[0].artwork?.title).toBe('Obraz');
    expect(decisions[1].classification).toBe('unassigned');
    expect(decisions[1].artwork).toBeUndefined();
  });

  it('defaults shotVariant to wall while keeping D-91 cover precedence crop -> wall -> view', () => {
    const draft = createInitialCardDraft(defaults);
    expect(draft.shotVariant).toBe('wall');

    const cards = [makeCard('c1', 'IMG_001')];
    const drafts = {
      c1: {
        ...draft,
        classification: 'artwork' as const,
        workTitle: 'Untitled Study',
        shotVariant: '',
      },
    };
    const decisions = buildIngestItemDecisions(cards, drafts, [], defaults);
    expect(decisions[0]?.shotVariant).toBe('wall');
    expect(THUMBNAIL_VARIANT_PRECEDENCE).toEqual(['crop', 'wall', 'view']);
  });
});
