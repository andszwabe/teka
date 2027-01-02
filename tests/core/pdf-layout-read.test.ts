import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readDocumentPages } from '../../src/core/documents/pdf-layout/read';
import { syntheticLayoutPdf } from '../helpers/synthetic-layout-pdf';

const ASSETS = path.resolve('node_modules/pdfjs-dist');

const PDF = syntheticLayoutPdf(
  [
    {
      texts: [
        { x: 50, y: 100, text: 'Zażółć gęślą jaźń', size: 20, font: 'bold' },
        { x: 50, y: 400, text: 'Untitled, 1968', font: 'italic' },
      ],
      pictures: [
        { x: 50, y: 150, width: 200, height: 100 },
        {
          x: 300,
          y: 150,
          width: 200,
          height: 200,
          clip: { x: 320, y: 170, width: 100, height: 50 },
        },
        { x: 500, y: 700, width: 200, height: 100 },
      ],
    },
    { japanese: { x: 50, y: 100, text: '日本語の題名' } },
  ],
  {
    title: 'Example catalogue',
    author: 'Example Gallery',
    bookmarks: [{ title: 'Plates', page: 2 }],
  },
);

describe('reading a PDF page by page (F-045)', () => {
  it('places text with its size and style, and reads letters outside Western European', async () => {
    const { pages } = await readDocumentPages(PDF, ASSETS);
    const [heading, title] = pages[0].runs;
    expect(heading).toMatchObject({ text: 'Zażółć gęślą jaźń', bold: true, italic: false });
    expect(heading.size).toBeCloseTo(20);
    expect(heading.box[0]).toBeCloseTo(50);
    expect(heading.box[1]).toBeCloseTo(84);
    expect(title).toMatchObject({ italic: true, bold: false, angle: 0 });
  });

  it('gives the part of each picture that shows', async () => {
    const [page] = (await readDocumentPages(PDF, ASSETS)).pages;
    const boxes = page.pictures.map((p) => ({ box: p.box.map(Math.round), cropped: p.cropped }));
    expect(boxes).toEqual([
      { box: [50, 150, 250, 250], cropped: false },
      { box: [320, 170, 420, 220], cropped: true },
      { box: [500, 700, 595, 800], cropped: true },
    ]);
  });

  it('reads a predefined character map from local files', async () => {
    const { pages } = await readDocumentPages(PDF, ASSETS);
    expect(pages[1].runs.map((r) => r.text).join('')).toBe('日本語の題名');
  });

  it('reads bookmarks and metadata', async () => {
    const reading = await readDocumentPages(PDF, ASSETS);
    expect(reading.bookmarks).toEqual([{ title: 'Plates', level: 1, page: 2 }]);
    expect(reading.metadata).toEqual({ title: 'Example catalogue', author: 'Example Gallery' });
  });
});
