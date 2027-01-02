/**
 * Measures the bundled Tesseract on generated scanned pages: how many words and caption lines it
 * reads right, and how long a page takes. Linux x64 only, where the program is bundled. The numbers
 * are printed; run `npm test -- tests/core/pdf-ocr-accuracy.test.ts` to see them.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ocrBundleDir, ocrLanguages, readPageText } from '../../src/core/documents/ocr/ocr';
import { scanPng, type ScanPage, type ScanText } from '../helpers/synthetic-scan';

const bundleDir = ocrBundleDir(path.resolve(__dirname, '../../resources'));
// The binaries are kept out of git, so a checkout may lack them.
const hasBundle = bundleDir !== null && fs.existsSync(path.join(bundleDir, 'tesseract'));

const block = (x: number, y: number, texts: string[], size = 11): ScanText[] =>
  texts.map((text, i) => ({ x, y: y + i * size * 1.4, text, size }));

const PAGES: ScanPage[] = [
  {
    texts: [
      ...block(60, 90, ['Quiet Gardens'], 30),
      ...block(60, 140, ['Example Gallery', '12 March – 20 April 1974'], 13),
      ...block(60, 520, ['Marcel Broodthaers', 'Blue Field, 1968', 'Oil on canvas', '40 × 50 cm']),
    ],
    works: [{ x: 60, y: 220, width: 300, height: 260 }],
  },
  {
    texts: [
      ...block(60, 360, ['Paul Klee', 'Garden Wall, 1921', 'Ink on paper', '300 × 210 mm']),
      ...block(330, 360, ['Władysław Strzemiński', 'Łąka, 1930', 'olej na płótnie', '60 × 45 cm']),
      ...block(60, 720, ['Günter Fruhtrunk', 'Grüne Fläche, 1971', 'Acryl auf Leinwand']),
      ...block(330, 720, ['Vilhelm Hammershøi', 'Stue på Strandgade, 1901', 'olie på lærred']),
    ],
    works: [
      { x: 60, y: 90, width: 220, height: 240, tone: 60 },
      { x: 330, y: 90, width: 200, height: 240, tone: 140 },
    ],
  },
];

const words = (text: string): string[] => text.split(/\s+/).filter(Boolean);

/** Marks TEKA reads as the same in measurements and date ranges. */
const alike = (text: string): string => text.replace(/×/g, 'x').replace(/–/g, '-');

function score(truth: readonly string[], read: readonly string[]) {
  const found = read.flatMap(words);
  let right = 0;
  let total = 0;
  const missed: string[] = [];
  for (const text of truth) {
    if (!read.some((line) => line.includes(text))) missed.push(text);
    for (const word of words(text)) {
      total += 1;
      const at = found.indexOf(word);
      if (at < 0) continue;
      found.splice(at, 1);
      right += 1;
    }
  }
  return { right, total, exact: truth.length - missed.length, lines: truth.length, missed };
}

async function measure(quality: 'clean' | 'poor') {
  const truth: string[] = [];
  const read: string[] = [];
  const times: number[] = [];
  for (const page of PAGES) {
    const image = await scanPng(page, quality);
    const started = performance.now();
    const lines = await readPageText(image, { bundleDir: bundleDir! });
    times.push((performance.now() - started) / 1000);
    truth.push(...(page.texts ?? []).map((t) => t.text));
    read.push(...lines.map((line) => line.text));
  }
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  console.info(
    `${quality} scans: ${mean.toFixed(2)} s a page, slowest ${Math.max(...times).toFixed(2)} s`,
  );
  const strict = score(truth, read);
  const loose = score(truth.map(alike), read.map(alike));
  for (const [name, s] of [
    ['letter for letter', strict],
    ['with × as x and – as -', loose],
  ] as const) {
    console.info(
      `  ${quality}, ${name}: ${s.right}/${s.total} words ` +
        `(${((100 * s.right) / s.total).toFixed(1)}%), ${s.exact}/${s.lines} lines; ` +
        `missed ${JSON.stringify(s.missed)}`,
    );
  }
  return { words: loose.right / loose.total, slowest: Math.max(...times) };
}

describe.skipIf(!hasBundle)('the bundled OCR on generated scanned pages', () => {
  it('carries all five languages', async () => {
    expect(await ocrLanguages(bundleDir!)).toEqual(['eng', 'pol', 'deu', 'dan', 'nor']);
  });

  it('reads clean 300 dpi pages', async () => {
    const result = await measure('clean');
    expect(result.words).toBeGreaterThan(0.9);
    expect(result.slowest).toBeLessThan(120);
  }, 300_000);

  it('reads poor scans well enough to check by eye', async () => {
    const result = await measure('poor');
    expect(result.words).toBeGreaterThan(0.75);
    expect(result.slowest).toBeLessThan(120);
  }, 300_000);
});
