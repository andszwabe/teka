import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzePdf } from '../../src/core/documents/pdf-layout/analyze';
import {
  emptyScore,
  fixturePdf,
  LAYOUT_FIXTURES,
  scoreFixture,
  type LayoutFixture,
} from '../helpers/layout-fixtures';

const ASSETS = path.resolve('node_modules/pdfjs-dist');

async function score(group: LayoutFixture['group']) {
  const total = emptyScore();
  for (const fixture of LAYOUT_FIXTURES.filter((f) => f.group === group)) {
    scoreFixture(fixture, await analyzePdf(fixturePdf(fixture), ASSETS), total);
  }
  return total;
}

describe('layout-first understanding of a PDF (F-045)', () => {
  it('pairs captions and reads fields on the generated catalogues', async () => {
    const total = await score(undefined);
    const { suggested, correct, truth } = total.pairs;
    expect(correct / suggested).toBeGreaterThanOrEqual(0.95);
    expect(correct / truth).toBeGreaterThanOrEqual(0.8);
  });

  it('keeps every reading a suggestion with its source', async () => {
    const report = await analyzePdf(fixturePdf(LAYOUT_FIXTURES[0]), ASSETS);
    const suggestions = [...report.works.flatMap((w) => w.fields), ...report.exhibition];
    expect(suggestions.length).toBeGreaterThan(0);
    for (const s of suggestions) {
      expect(s.method).toBe('text');
      expect(s.sourceText).not.toBe('');
      expect(s.box[2]).toBeGreaterThan(s.box[0]);
    }
    expect(report.pages.map((p) => p.type)).toEqual(['text', 'mixed', 'mixed']);
    expect(report.captionPlacement).toBe('below');
    expect(report.pages[1].furniture.map((b) => b.text)).toEqual([
      'Quiet Gardens at Example Gallery',
      '2',
    ]);
  });
});
