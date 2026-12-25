import { describe, expect, it } from 'vitest';
import {
  countCompleteDrafts,
  createDefaultBatchDefaults,
  createInitialCardDraft,
  findFirstIncompleteCardIndex,
  isCardDraftComplete,
  type CardDraft,
} from '../../src/shared/ingest-draft';
import type { IngestCard } from '../../src/shared/types';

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

describe('classify-pass rules', () => {
  const defaults = createDefaultBatchDefaults({ artistName: 'Marcel Broodthaers' });

  const makeDraft = (patch: Partial<CardDraft> = {}): CardDraft => ({
    ...createInitialCardDraft(defaults),
    // A draft belongs to a card that already went through the classify pass.
    classification: 'artwork',
    ...patch,
  });

  it('treats only described classifications as complete', () => {
    expect(isCardDraftComplete(makeDraft({ classification: 'artwork', workTitle: 'Only title' }))).toBe(
      true,
    );
    expect(isCardDraftComplete(makeDraft({ classification: 'artwork' }))).toBe(false);
    expect(isCardDraftComplete(makeDraft({ classification: 'view' }))).toBe(true);
    expect(isCardDraftComplete(makeDraft({ classification: 'exclude' }))).toBe(true);
    expect(isCardDraftComplete(makeDraft({ classification: 'unassigned' }))).toBe(false);
  });

  it('resumes at the first incomplete card, or 0 when all are complete', () => {
    const cards = [
      makeCard('c1', 'IMG_001'),
      makeCard('c2', 'IMG_002'),
      makeCard('c3', 'IMG_003'),
    ];
    const drafts = {
      c1: makeDraft({ classification: 'artwork', workTitle: 'One' }),
      c2: makeDraft({ classification: 'artwork' }),
      c3: makeDraft({ classification: 'artwork', workTitle: 'Three' }),
    };

    expect(findFirstIncompleteCardIndex(cards, drafts)).toBe(1);
    expect(countCompleteDrafts(cards, drafts)).toBe(2);

    const allComplete = {
      c1: makeDraft({ classification: 'exclude' }),
      c2: makeDraft({ classification: 'view' }),
      c3: makeDraft({ classification: 'artwork', workTitle: 'Three' }),
    };
    expect(findFirstIncompleteCardIndex(cards, allComplete)).toBe(0);
  });
});
