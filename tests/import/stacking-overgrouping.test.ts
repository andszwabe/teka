import { describe, expect, it } from 'vitest';
import { cardIdFor, deriveCardGroups } from '../../src/core/ingest/stacking';
import type { CardGroup, StackContext, StackFile } from '../../src/core/ingest/stacking';

function syntheticFile(relativePath: string): StackFile {
  const segments = relativePath.split('/');
  const name = segments[segments.length - 1];
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;

  return {
    fsPath: `/delivery/${relativePath}`,
    relativePath,
    directorySegments: segments.slice(0, -1),
    name,
    stem,
    extension: '.jpg',
    family: 'raster',
    size: 1,
    mtimeMs: 1,
    width: null,
    height: null,
    dataless: false,
    device: null,
    tokens: [],
    analysisTokens: [],
    qualityHint: null,
    reducedCopy: false,
    variantLabel: null,
    verdict: 'pending',
    role: null,
    flags: [],
  };
}

function derive(paths: string[], context: StackContext = {}): CardGroup[] {
  return deriveCardGroups(paths.map(syntheticFile), context);
}

/** Card membership as sorted lists of paths, independent of card order. */
function members(cards: CardGroup[]): string[][] {
  return cards
    .map((card) => card.files.map((file) => file.relativePath).sort())
    .sort((left, right) => (left[0] < right[0] ? -1 : 1));
}

function apart(paths: string[]): string[][] {
  return [...paths].sort().map((path) => [path]);
}

describe('dated names', () => {
  it('never takes the day of three or more dates as the shot counter', () => {
    const paths = [
      '2026_03_11 Example _ABC1001.jpg',
      '2026_03_11 Example _ABC1002.jpg',
      '2026_03_14 Example _ABC1003.jpg',
      '2026_03_19 Example _ABC1004.jpg',
    ];
    const cards = derive(paths);

    expect(members(cards)).toEqual(apart(paths));
    expect(cards.every((card) => card.seq === null)).toBe(true);
    expect(new Set(cards.map((card) => card.baseName)).size).toBe(paths.length);
  });

  it('does the same for day-first dates and names without a camera number', () => {
    const paths = [
      '11-03-2026 Vase.jpg',
      '11-03-2026 Chair.jpg',
      '14-03-2026 Lamp.jpg',
      '19-03-2026 Table.jpg',
    ];
    expect(members(derive(paths))).toEqual(apart(paths));
  });

  it('still counts the shots that follow a date', () => {
    const cards = derive(
      ['001', '002', '003'].flatMap((shot) => [
        `full/2026_03_11 Example ${shot}.jpg`,
        `web/2026_03_11 Example ${shot}.jpg`,
      ]),
    );

    expect(cards.map((card) => card.seq)).toEqual([1, 2, 3]);
    expect(cards.every((card) => card.files.length === 2)).toBe(true);
  });
});

describe('leading order numbers', () => {
  it('keeps different camera numbers apart under a repeated order number', () => {
    const paths = [
      'a/1_ABC1001.jpg',
      'a/2_ABC1002.jpg',
      'a/3_ABC1003.jpg',
      'b/1_ABC2001.jpg',
      'b/2_ABC2002.jpg',
    ];
    const cards = derive(paths);

    expect(members(cards)).toEqual(apart(paths));
    // The order number that brought nothing together keeps its card id.
    const third = cards.find((card) => card.seq === 3);
    expect(third?.cardId).toBe(cardIdFor('#', 3));
  });

  it('keeps the size copies of one camera number together', () => {
    const cards = derive([
      'a/1_ABC1001.jpg',
      'a/1_ABC1001_5000px.jpg',
      'a/2_ABC1002.jpg',
      'a/3_ABC1003.jpg',
      'b/1_ABC2001.jpg',
    ]);

    expect(members(cards)).toContainEqual(['a/1_ABC1001.jpg', 'a/1_ABC1001_5000px.jpg']);
    expect(cards).toHaveLength(4);
  });
});

describe('size words', () => {
  it.each([
    ['small', 'large'],
    ['print', 'final'],
  ])('keeps "%s" and "%s" apart when there is no plain counterpart', (left, right) => {
    const paths = [`Vase ${left}.jpg`, `Vase ${right}.jpg`];
    const cards = derive(paths);

    expect(members(cards)).toEqual(apart(paths));
    expect(cards.map((card) => card.baseName).sort()).toEqual(
      [`Vase ${left}`, `Vase ${right}`].sort(),
    );
  });

  it('keeps them apart before a shot number too', () => {
    const paths = ['Vase small 01.jpg', 'Vase large 01.jpg'];
    expect(members(derive(paths))).toEqual(apart(paths));
  });

  it.each([
    ['small', 'large'],
    ['print', 'final'],
  ])('keeps "%s" and "%s" apart after a shot number', (left, right) => {
    const paths = ['001', '002', '003'].flatMap((shot) => [
      `Vase_${shot}_${left}.jpg`,
      `Vase_${shot}_${right}.jpg`,
    ]);
    const cards = derive(paths);

    expect(members(cards)).toEqual(apart(paths));
    expect(cards.map((card) => card.baseName).sort()).toEqual(
      paths.map((path) => path.replace('.jpg', '')).sort(),
    );
  });

  it('ignores them after a shot number when a plain counterpart exists', () => {
    const cards = derive(['001', '002', '003'].flatMap((shot) => [
      `Vase_${shot}.jpg`,
      `Vase_${shot}_small.jpg`,
    ]));

    expect(cards).toHaveLength(3);
    expect(cards.map((card) => card.cardId)).toEqual([1, 2, 3].map((seq) => cardIdFor('vase_#', seq)));
  });

  it('ignores them when a plain counterpart exists', () => {
    expect(derive(['Vase.jpg', 'Vase small.jpg'])).toHaveLength(1);
    expect(derive(['Web_Vase.jpg', 'Vase large.jpg', 'Vase final.jpg'])).toHaveLength(1);
  });

  it('keeps the card id of a name that nothing collides with', () => {
    const cards = derive(['full/Vase large.jpg', 'web/Vase large.jpg']);

    expect(cards).toHaveLength(1);
    expect(cards[0].cardId).toBe(cardIdFor('vase', null));
  });
});

describe('names made only of known words', () => {
  const context: StackContext = {
    artistName: 'Marcel Broodthaers',
    venue: 'Example Gallery',
    eventTitle: 'Open Field',
  };

  it('does not put them all on one card', () => {
    const paths = ['Marcel Broodthaers.jpg', 'Open Field.jpg', 'Example Gallery.jpg'];
    expect(members(derive(paths, context))).toEqual(apart(paths));
  });

  it('still joins the size copies of one such name', () => {
    expect(derive(['Web_Open_Field.jpg', 'Hr_Open_Field.jpg'], context)).toHaveLength(1);
  });

  it('keeps different known words apart under the same size word', () => {
    expect(derive(['Open Field small.jpg', 'Gallery small.jpg'], context)).toHaveLength(2);
  });

  it('keeps names made only of size words apart', () => {
    const paths = ['small.jpg', 'large.jpg'];
    expect(members(derive(paths))).toEqual(apart(paths));
  });
});

describe('detail and view names', () => {
  it('stay on the card of their shot, as before', () => {
    const cards = derive(['001.jpg', '001 detail.jpg', '001 view.jpg', '002.jpg', '003.jpg']);

    expect(cards).toHaveLength(3);
    expect(cards[0].files).toHaveLength(3);
  });
});
