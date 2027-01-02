/**
 * Invented catalogues with known truth, and the scoring that compares TEKA's reading with it. Used by
 * the tests and by `scripts/pdf-layout-report.mjs`. Artists are long dead; the venue is made up.
 */
import type { PdfLayoutReport, SuggestedField } from '../../src/shared/pdf-layout';
import {
  syntheticLayoutPdf,
  type FixturePage,
  type FixturePicture,
  type FixtureText,
} from './synthetic-layout-pdf';

type Fields = Partial<Record<SuggestedField, string>>;

interface Work {
  /** Words found only in this work's caption. */
  caption: string;
  /** Pictures as "page:index"; none for a list entry. */
  pictures: string[];
  fields: Fields;
}

export interface LayoutFixture {
  name: string;
  /**
   * `hard` cases are outside what the reading was built around. `held-out` ones were written after
   * the rules were finished and scored once; do not tune the rules to them.
   */
  group?: 'hard' | 'held-out';
  pages: FixturePage[];
  works: Work[];
  exhibition?: Fields;
}

const picture = (x: number, y: number, width = 200, height = 150): FixturePicture => ({
  x,
  y,
  width,
  height,
});

/** Lines set one under another. A line in `_underscores_` is italic. */
function block(x: number, y: number, lines: string[], size = 9): FixtureText[] {
  return lines.flatMap((line, i) => {
    const at = y + i * size * 1.3;
    let column = 0;
    // Each letter is half the type size wide, so one stretch follows straight on from the last.
    return line.split('_').flatMap((text, part): FixtureText[] => {
      const run: FixtureText = { x: x + (column * size) / 2, y: at, text, size };
      column += text.length;
      return text ? [part % 2 ? { ...run, font: 'italic' } : run] : [];
    });
  });
}

const heading = (x: number, y: number, text: string, size = 22): FixtureText => ({
  x,
  y,
  text,
  size,
  font: 'bold',
});

const prose = (x: number, y: number): FixtureText[] =>
  block(
    x,
    y,
    [
      'The works gathered here were made over many quiet seasons and',
      'return to the same few motifs, turning them until they change.',
      'Seen together they read as one long study of light and weight.',
    ],
    11,
  );

const running = (page: number): FixtureText[] => [
  { x: 50, y: 40, text: 'Quiet Gardens at Example Gallery', size: 8 },
  { x: 290, y: 815, text: String(page), size: 8 },
];

const work = (
  caption: string,
  pictures: string[],
  artist: string | null,
  title: string,
  year: string,
  medium: string,
  dimensions: string,
): Work => ({
  caption,
  pictures,
  fields: { ...(artist ? { artist } : {}), title, year, medium, dimensions },
});

const BROODTHAERS = 'Marcel Broodthaers';

export const LAYOUT_FIXTURES: LayoutFixture[] = [
  {
    name: 'captions-below',
    pages: [
      {
        texts: [
          heading(50, 200, 'Quiet Gardens', 32),
          ...block(50, 250, ['Example Gallery', '12 March – 20 April 1974'], 12),
        ],
      },
      {
        texts: [
          ...running(2),
          ...block(50, 265, [BROODTHAERS, '_Blue Field_, 1968', 'Oil on canvas', '40 × 50 cm']),
          ...block(320, 265, [BROODTHAERS, '_Low Tide_, 1969', 'Ink on paper', '30 × 21 cm']),
          ...prose(50, 420),
        ],
        pictures: [picture(50, 100), picture(320, 100)],
      },
      {
        texts: [
          ...running(3),
          ...block(50, 465, [BROODTHAERS, '_North Window_, 1970', 'Bronze', '60 × 20 × 20 cm']),
        ],
        pictures: [picture(50, 150, 400, 300)],
      },
    ],
    works: [
      work('Blue Field', ['2:0'], BROODTHAERS, 'Blue Field', '1968', 'Oil on canvas', '40 × 50 cm'),
      work('Low Tide', ['2:1'], BROODTHAERS, 'Low Tide', '1969', 'Ink on paper', '30 × 21 cm'),
      work('North Window', ['3:0'], BROODTHAERS, 'North Window', '1970', 'Bronze', '60 × 20 × 20 cm'),
    ],
    exhibition: {
      exhibition: 'Quiet Gardens',
      venue: 'Example Gallery',
      dates: '12 March – 20 April 1974',
    },
  },
  {
    name: 'captions-beside',
    pages: [
      {
        texts: [
          ...block(265, 110, ['Paul Klee', '_Garden Wall_, 1921', 'Watercolour on paper', '24 × 31 cm']),
          ...block(265, 330, ['Paul Klee', '_Small Harbour_, 1923', 'Oil on paper', '27 × 35 cm']),
          ...block(265, 550, ['Paul Klee', '_Red Roof_, 1925', 'Gouache on paper', '20 × 28 cm']),
        ],
        pictures: [picture(50, 100), picture(50, 320), picture(50, 540)],
      },
    ],
    works: [
      work('Garden Wall', ['1:0'], 'Paul Klee', 'Garden Wall', '1921', 'Watercolour on paper', '24 × 31 cm'),
      work('Small Harbour', ['1:1'], 'Paul Klee', 'Small Harbour', '1923', 'Oil on paper', '27 × 35 cm'),
      work('Red Roof', ['1:2'], 'Paul Klee', 'Red Roof', '1925', 'Gouache on paper', '20 × 28 cm'),
    ],
  },
  {
    name: 'facing-page',
    pages: [
      { texts: [heading(50, 200, 'Four Rooms', 30)] },
      {
        texts: [
          ...block(50, 300, ['Hilma af Klint', '_Spiral_, 1908', 'Tempera on paper', '50 × 70 cm']),
        ],
      },
      { pictures: [picture(80, 150, 420, 500)] },
    ],
    works: [
      work('Spiral', ['3:0'], 'Hilma af Klint', 'Spiral', '1908', 'Tempera on paper', '50 × 70 cm'),
    ],
    exhibition: { exhibition: 'Four Rooms' },
  },
  {
    name: 'figure-numbers',
    pages: [
      {
        texts: [
          { x: 50, y: 262, text: '2', size: 9 },
          { x: 320, y: 262, text: '1', size: 9 },
          ...block(50, 700, ['Fig. 1 Sophie Taeuber-Arp','Composition A, 1930', 'Oil on canvas, 60 × 60 cm']),
          ...block(320, 700, ['Fig. 2 Sophie Taeuber-Arp', 'Composition B, 1931', 'Gouache, 30 × 40 cm']),
        ],
        pictures: [picture(50, 100), picture(320, 100)],
      },
    ],
    works: [
      work('Composition A', ['1:1'], 'Sophie Taeuber-Arp', 'Composition A', '1930', 'Oil on canvas', '60 × 60 cm'),
      work('Composition B', ['1:0'], 'Sophie Taeuber-Arp', 'Composition B', '1931', 'Gouache', '30 × 40 cm'),
    ],
  },
  {
    name: 'several-artists',
    pages: [
      { texts: [heading(50, 200, 'Two Positions', 30)] },
      {
        texts: [
          heading(50, 90, 'Katarzyna Kobro', 18),
          ...block(50, 325, ['_Hanging Form_, 1921', 'Steel and wood, 40 × 20 × 15 cm']),
          ...block(320, 325, ['_Spatial Study_, 1928', 'Painted steel, 45 × 64 × 40 cm']),
        ],
        pictures: [picture(50, 160), picture(320, 160)],
      },
      {
        texts: [
          heading(50, 90, 'Kazimierz Malewicz', 18),
          ...block(50, 325, ['_White Square Study_, 1917', 'Pencil on paper, 11 × 16 cm']),
        ],
        pictures: [picture(50, 160)],
      },
    ],
    works: [
      work('Hanging Form', ['2:0'], 'Katarzyna Kobro', 'Hanging Form', '1921', 'Steel and wood', '40 × 20 × 15 cm'),
      work('Spatial Study', ['2:1'], 'Katarzyna Kobro', 'Spatial Study', '1928', 'Painted steel', '45 × 64 × 40 cm'),
      work('White Square', ['3:0'], 'Kazimierz Malewicz', 'White Square Study', '1917', 'Pencil on paper', '11 × 16 cm'),
    ],
    exhibition: { exhibition: 'Two Positions' },
  },
  {
    name: 'left-and-right',
    pages: [
      {
        texts: [
          ...block(50, 275, ['Right: _Evening_, 1911', 'Oil on linen, 70 × 90 cm']),
          ...block(50, 320, ['Left: _Morning_, 1910', 'Oil on linen, 70 × 90 cm']),
        ],
        pictures: [picture(50, 100), picture(320, 100)],
      },
    ],
    works: [
      work('Evening', ['1:1'], null, 'Evening', '1911', 'Oil on linen', '70 × 90 cm'),
      work('Morning', ['1:0'], null, 'Morning', '1910', 'Oil on linen', '70 × 90 cm'),
    ],
  },
  {
    name: 'one-for-several',
    pages: [
      {
        texts: [...block(200, 275, ['_Frieze_, two details, 1932', 'Plaster, 30 × 200 cm'])],
        pictures: [picture(50, 100), picture(320, 100)],
      },
    ],
    works: [work('Frieze', ['1:0', '1:1'], null, 'Frieze', '1932', 'Plaster', '30 × 200 cm')],
  },
  {
    name: 'polish',
    pages: [
      {
        texts: [
          heading(50, 200, 'Ciche ogrody', 30),
          ...block(50, 250, ['Galeria Przykładowa', '12 marca – 20 kwietnia 1974'], 12),
        ],
      },
      {
        texts: [
          ...block(50, 265, ['Katarzyna Kobro', '_Łąka o świcie_, 1933', 'olej na płótnie', '54,5 × 65 cm']),
          ...block(50, 420, ['fot. archiwum galerii']),
        ],
        pictures: [picture(50, 100)],
      },
    ],
    works: [
      work('świcie', ['2:0'], 'Katarzyna Kobro', 'Łąka o świcie', '1933', 'olej na płótnie', '54,5 × 65 cm'),
    ],
    exhibition: {
      exhibition: 'Ciche ogrody',
      venue: 'Galeria Przykładowa',
      dates: '12 marca – 20 kwietnia 1974',
    },
  },
  {
    name: 'list-of-works',
    pages: [
      {
        texts: [
          heading(50, 90, 'List of works', 18),
          ...block(50, 140, ['1. Paul Klee, _Kite_, 1920, ink on paper, 20 × 30 cm']),
          ...block(50, 180, ['2. Paul Klee, _Ladder_, 1922, oil on paper, 25 × 32 cm']),
          ...block(50, 220, ['3. Paul Klee, _Moon_, 1924, watercolour, 18 × 22 cm']),
        ],
      },
    ],
    works: [
      work('Kite', [], 'Paul Klee', 'Kite', '1920', 'ink on paper', '20 × 30 cm'),
      work('Ladder', [], 'Paul Klee', 'Ladder', '1922', 'oil on paper', '25 × 32 cm'),
      work('Moon', [], 'Paul Klee', 'Moon', '1924', 'watercolour', '18 × 22 cm'),
    ],
  },
  {
    name: 'title-without-italics',
    group: 'hard',
    pages: [
      {
        texts: [...block(50, 265, ['Winter, Brussels', '1964', 'Collage', '30 x 40 cm'])],
        pictures: [picture(50, 100)],
      },
    ],
    works: [work('Winter', ['1:0'], null, 'Winter, Brussels', '1964', 'Collage', '30 x 40 cm')],
  },
  {
    name: 'dates-in-running-text',
    group: 'hard',
    pages: [
      {
        texts: [
          ...block(50, 265, ['In 1968 the artist moved house and', 'began the series shown above.'], 11),
        ],
        pictures: [picture(50, 100)],
      },
    ],
    works: [],
  },
  {
    name: 'caption-far-away',
    group: 'hard',
    pages: [
      {
        texts: [
          ...block(50, 780, ['Marcel Broodthaers, _Shell_, 1965', 'Mixed media, 20 × 20 cm']),
        ],
        pictures: [picture(300, 60)],
      },
    ],
    works: [
      work('Shell', ['1:0'], BROODTHAERS, 'Shell', '1965', 'Mixed media', '20 × 20 cm'),
    ],
  },
  {
    name: 'spread-grid-captions',
    group: 'hard',
    pages: [
      { texts: [heading(50, 200, 'Notebooks', 30)] },
      {
        texts: [
          ...block(50, 300, ['_Page one_, 1915, pencil, 10 × 15 cm']),
          ...block(50, 340, ['_Page two_, 1916, pencil, 10 × 15 cm']),
        ],
      },
      // Read across then down, but meant to be read down then across.
      { pictures: [picture(50, 100), picture(50, 400), picture(320, 100)] },
    ],
    works: [
      work('Page one', ['3:0'], null, 'Page one', '1915', 'pencil', '10 × 15 cm'),
      work('Page two', ['3:1'], null, 'Page two', '1916', 'pencil', '10 × 15 cm'),
    ],
    exhibition: { exhibition: 'Notebooks' },
  },
  {
    name: 'captions-above',
    group: 'held-out',
    pages: [
      {
        texts: [
          ...block(50, 75, ['Kazimierz Malewicz', '_Red Square Study_, 1915', 'oil on canvas, 53 x 53 cm']),
          ...block(320, 75, ['Kazimierz Malewicz', '_Black Circle Study_, 1916', 'ink, 20 x 20 cm']),
        ],
        pictures: [picture(50, 115), picture(320, 115)],
      },
    ],
    works: [
      work('Red Square', ['1:0'], 'Kazimierz Malewicz', 'Red Square Study', '1915', 'oil on canvas', '53 x 53 cm'),
      work('Black Circle', ['1:1'], 'Kazimierz Malewicz', 'Black Circle Study', '1916', 'ink', '20 x 20 cm'),
    ],
  },
  {
    name: 'one-line-captions',
    group: 'held-out',
    pages: [
      {
        texts: [
          ...block(50, 275, ['Paul Klee, _Fish_, 1925, oil, 20 × 30 cm']),
          ...block(50, 555, ['Paul Klee, _Bird_, 1926, oil, 22 × 31 cm']),
        ],
        pictures: [picture(50, 110), picture(50, 390)],
      },
    ],
    works: [
      work('Fish', ['1:0'], 'Paul Klee', 'Fish', '1925', 'oil', '20 × 30 cm'),
      work('Bird', ['1:1'], 'Paul Klee', 'Bird', '1926', 'oil', '22 × 31 cm'),
    ],
  },
  {
    name: 'german-with-edition',
    group: 'held-out',
    pages: [
      {
        texts: [
          ...block(50, 275, [
            'Sophie Taeuber-Arp',
            '_Ohne Titel_, um 1927',
            'Radierung, 24 × 18 cm',
            'Courtesy Example Gallery',
          ]),
        ],
        pictures: [picture(50, 110)],
      },
    ],
    works: [
      work('Ohne Titel', ['1:0'], 'Sophie Taeuber-Arp', 'Ohne Titel', '1927', 'Radierung', '24 × 18 cm'),
    ],
  },
  {
    name: 'height-first-dimensions',
    group: 'held-out',
    pages: [
      {
        texts: [
          ...block(50, 275, ['Katarzyna Kobro', '_Nude_, 1925–1926', 'Bronze', 'H. 40 cm']),
        ],
        pictures: [picture(50, 110)],
      },
    ],
    works: [work('Nude', ['1:0'], 'Katarzyna Kobro', 'Nude', '1925–1926', 'Bronze', 'H. 40 cm')],
  },
  {
    name: 'two-column-essay',
    group: 'held-out',
    pages: [
      {
        texts: [heading(50, 80, 'On Patience', 20), ...prose(50, 130), ...prose(50, 220)],
      },
      {
        texts: [
          ...block(50, 130, ['The studio was rebuilt twice, first in', '1931 and again after the war, when', 'little of the old plan survived.'], 11),
        ],
        pictures: [picture(50, 300, 400, 300)],
      },
    ],
    works: [],
    exhibition: {},
  },
];

export const fixturePdf = (fixture: LayoutFixture): Buffer => syntheticLayoutPdf(fixture.pages);

export interface Score {
  pairs: { suggested: number; correct: number; truth: number };
  fields: Record<string, { right: number; truth: number; extra: number }>;
  /** Every difference from the truth, in words. */
  misses: string[];
}

export const emptyScore = (): Score => ({
  pairs: { suggested: 0, correct: 0, truth: 0 },
  fields: {},
  misses: [],
});

const same = (a: string, b: string): boolean =>
  a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();

export function scoreFixture(fixture: LayoutFixture, report: PdfLayoutReport, into: Score): void {
  const blocks = report.pages.flatMap((p) => p.blocks);
  const textOf = (id: string): string => blocks.find((b) => b.id === id)?.text ?? '';
  const miss = (what: string): void => void into.misses.push(`${fixture.name}: ${what}`);
  const count = (field: string) => (into.fields[field] ??= { right: 0, truth: 0, extra: 0 });
  const compare = (label: string, truth: Fields, found: { field: string; value: string }[]) => {
    for (const [field, value] of Object.entries(truth)) {
      const got = found.find((f) => f.field === field)?.value;
      count(field).truth += 1;
      if (got && same(got, value)) count(field).right += 1;
      else miss(`${label} ${field} should be "${value}", was ${got ? `"${got}"` : 'not suggested'}`);
    }
    for (const f of found.filter((f) => !(f.field in truth))) {
      count(f.field).extra += 1;
      miss(`${label} ${f.field} "${f.value}" was suggested but is not there`);
    }
  };

  const wanted = new Set(
    fixture.works.flatMap((w) => w.pictures.map((p) => `${w.caption}>${p}`)),
  );
  into.pairs.truth += wanted.size;
  for (const pair of report.pairs) {
    const owner = fixture.works.find((w) => textOf(pair.captionId).includes(w.caption));
    for (const { page, index } of pair.pictures) {
      into.pairs.suggested += 1;
      const key = `${owner?.caption}>${page}:${index}`;
      if (wanted.delete(key)) into.pairs.correct += 1;
      else miss(`wrong pair: "${textOf(pair.captionId).split('\n')[0]}" with ${page}:${index}`);
    }
  }
  for (const key of wanted) miss(`pair not found: ${key}`);

  for (const w of fixture.works) {
    const found = report.works.find((r) => textOf(r.captionId).includes(w.caption));
    compare(w.caption, w.fields, found?.fields ?? []);
  }
  for (const r of report.works) {
    if (!fixture.works.some((w) => textOf(r.captionId).includes(w.caption))) {
      for (const f of r.fields) {
        count(f.field).extra += 1;
        miss(`${f.field} "${f.value}" was suggested from text that is not a caption`);
      }
    }
  }
  compare('exhibition:', fixture.exhibition ?? {}, report.exhibition);
}
