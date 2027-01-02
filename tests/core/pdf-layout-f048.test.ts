import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzePdf } from '../../src/core/documents/pdf-layout/analyze';
import { buildReview, type ReviewContext } from '../../src/core/documents/pdf-review';
import type { PdfLayoutReport } from '../../src/shared/pdf-layout';
import {
  syntheticLayoutPdf,
  type FixturePage,
  type FixturePicture,
  type FixtureText,
} from '../helpers/synthetic-layout-pdf';

const ASSETS = path.resolve('node_modules/pdfjs-dist');
const read = (pages: FixturePage[]): Promise<PdfLayoutReport> =>
  analyzePdf(syntheticLayoutPdf(pages), ASSETS);

/** Lines set one under another. A line in `_underscores_` is italic. */
const block = (x: number, y: number, lines: string[]): FixtureText[] =>
  lines.map((line, i) => {
    const italic = /^_.*_/.test(line);
    const [, words, rest] = /^_(.*)_(.*)$/.exec(line) ?? [null, line, ''];
    const at = { x, y: y + i * 9 * 1.3, size: 9 };
    return [
      { ...at, text: words!, ...(italic ? { font: 'italic' as const } : {}) },
      ...(rest ? [{ ...at, x: x + words!.length * 4.5, text: rest }] : []),
    ];
  }).flat();

const picture = (x: number, y: number): FixturePicture => ({ x, y, width: 200, height: 150 });

const context: ReviewContext = {
  role: 'curator',
  documentArtist: '',
  knownArtists: [],
  stored: { schemaVersion: 1, documentSha256: 'abc', items: {} },
  presentWorks: new Set(),
  exhibitionSaved: false,
};

const fieldsOf = (report: PdfLayoutReport): Record<string, string> =>
  Object.fromEntries((report.works[0]?.fields ?? []).map((f) => [f.field, f.value]));

describe('long captions (F-048)', () => {
  it('reads a long caption with measurements and medium as a whole', async () => {
    const lines = [
      'Marcel Broodthaers',
      '_Study for a Room_, 1968',
      'Oil, acrylic and pencil',
      'on printed paper mounted',
      'on linen, with collage,',
      'painted wooden frame,',
      '200 × 300 cm',
      'Gift of the friends',
      'of Example Gallery',
    ];
    const report = await read([{ texts: block(50, 275, lines), pictures: [picture(50, 100)] }]);
    const captions = report.pages[0].blocks.filter((b) => b.role === 'caption');
    expect(captions.map((b) => b.lines.length)).toEqual([lines.length]);
    expect(fieldsOf(report)).toMatchObject({
      title: 'Study for a Room',
      dimensions: '200 × 300 cm',
    });
    expect(fieldsOf(report).medium).toContain('Oil');
    expect(report.pairs).toHaveLength(1);
  });

  it.each([
    [
      'two long sentences',
      [
        'The largest work in the room is an oil on canvas,',
        '200 × 300 cm, which was begun during a cold winter',
        'and then left against the studio wall for years.',
        'When the painter returned to it after the long war',
        'the surface had cracked in many places, and they',
        'chose to keep every mark rather than cover it over',
        'with another layer of fresh and brighter colour.',
      ],
    ],
    [
      'measurements inside a sentence',
      [
        'Visitors often ask about the large oil on canvas',
        'that measures 200 × 300 cm and hangs by the door.',
        'It was lent to us. It was then cleaned.',
        'Nobody knows why. The frame is new.',
        'The label was lost. A copy exists.',
        'We hope to learn more. Ask at the desk.',
        'Thank you for reading this far today.',
      ],
    ],
  ])('still leaves narrative with %s alone', async (_, lines) => {
    const report = await read([{ texts: block(50, 275, lines), pictures: [picture(50, 100)] }]);
    expect(report.pages[0].blocks.map((b) => b.role)).toEqual(['body']);
    expect(report.works).toEqual([]);
  });
});

describe('italic titles over several lines (F-048)', () => {
  const titleOf = async (lines: string[]) => {
    const report = await read([{ texts: block(50, 275, lines), pictures: [picture(50, 100)] }]);
    const review = buildReview('d', 'abc', report, context);
    return review.items[0].fields.find((f) => f.field === 'title')!;
  };

  it('joins the wrapped lines and quotes all of them', async () => {
    const title = await titleOf([
      'Marcel Broodthaers',
      '_A Long Account of the_',
      '_Quiet Garden and its_',
      '_Many Small Rooms_, 1968',
      'Oil on canvas, 40 × 50 cm',
    ]);
    expect(title.value).toBe('A Long Account of the Quiet Garden and its Many Small Rooms');
    expect(title.sourceText).toBe(
      'A Long Account of the\nQuiet Garden and its\nMany Small Rooms, 1968',
    );
    expect(title.confidence).toBe('read');
    expect(title.box[3] - title.box[1]).toBeGreaterThan(25);
  });

  it.each([
    ['an upright line', ['_Blue Field_', 'second version', '_not the title_']],
    ['words after the italics', ['_Blue Field_, 1968', '_not the title_']],
    ['a closing year in italics', ['_Blue Field_ 1968', '_not the title_']],
  ])('stops at %s', async (_, lines) => {
    const title = await titleOf(['Marcel Broodthaers', ...lines, '40 × 50 cm']);
    expect(title.value).toBe('Blue Field');
  });
});

describe('a lone caption far from its lone picture (F-048)', () => {
  const caption = (x: number, y: number, title = 'Shell') =>
    block(x, y, [`_${title}_, 1965`, 'Bronze, 20 × 20 cm']);

  it('is paired, and marked to be checked', async () => {
    const report = await read([{ texts: caption(50, 400), pictures: [picture(50, 100)] }]);
    expect(report.pairs).toMatchObject([
      { method: 'only-on-page', pictures: [{ page: 1, index: 0 }] },
    ]);
  });

  it.each<[string, FixturePage[]]>([
    ['past the cap', [{ texts: caption(50, 560), pictures: [picture(50, 100)] }]],
    [
      'with two captions',
      [{ texts: [...caption(50, 400), ...caption(320, 400, 'Reed')], pictures: [picture(50, 100)] }],
    ],
    [
      'with two pictures',
      [{ texts: caption(50, 400), pictures: [picture(50, 100), picture(320, 100)] }],
    ],
    [
      'with two of each',
      [
        {
          texts: [...caption(50, 400), ...caption(320, 400, 'Reed')],
          pictures: [picture(50, 100), picture(320, 100)],
        },
      ],
    ],
    ['across a page', [{ texts: caption(50, 400) }, { pictures: [picture(50, 100)] }]],
  ])('is left unpaired %s', async (_, pages) => {
    expect((await read(pages)).pairs).toEqual([]);
  });
});

describe('ticking the exhibition for the person (F-048)', () => {
  const cover = (extra: FixtureText[] = []): FixturePage[] => [
    {
      texts: [
        { x: 50, y: 200, text: 'Quiet Gardens', size: 32, font: 'bold' },
        { x: 50, y: 250, text: 'Example Gallery', size: 12 },
        { x: 50, y: 266, text: '12 March – 20 April 1974', size: 12 },
        ...extra,
      ],
    },
    { texts: block(50, 275, ['_Shell_, 1965', 'Bronze, 20 × 20 cm']) },
  ];
  const exhibition = async (pages: FixturePage[], given: Partial<ReviewContext> = {}) =>
    buildReview('d', 'abc', await read(pages), { ...context, ...given }).exhibition;
  const second: FixtureText = { x: 50, y: 500, text: 'Night Harbours', size: 24, font: 'bold' };

  it('ticks a title read plainly, with the venue and dates beside it', async () => {
    expect(await exhibition(cover())).toMatchObject({ suggested: true, uncertain: false });
  });

  it('leaves a doubtful title unticked but keeps its name', async () => {
    expect(await exhibition(cover([second]))).toMatchObject({
      suggested: false,
      uncertain: true,
      values: { title: 'Quiet Gardens' },
    });
  });

  it('trusts a title the person confirmed before', async () => {
    const values = { title: 'Quiet Gardens', startDate: '', endDate: '', venue: '', city: '' };
    const stored = { ...context.stored, exhibition: { eventId: 'e', values } };
    expect(await exhibition(cover([second]), { stored })).toMatchObject({
      suggested: true,
      uncertain: false,
    });
  });
});
