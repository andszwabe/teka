/**
 * Adds what was read from pictures a person chose to the layout reading of pages whose own text can be
 * used. It only adds: blocks, captions, pairs and suggestions already found stay as they are.
 */
import type {
  PageLayout,
  PageReading,
  PdfLayoutReport,
  PictureReading,
  Suggestion,
  TextBlock,
} from '../../../shared/pdf-layout';
import { pairCaptions } from './captions';
import { captionFields, exhibitionSuggestions } from './fields';
import { layoutPictureText } from './layout';
import { overlaps, runsOf } from './scans';

const isCaption = (block: TextBlock): boolean =>
  block.role === 'caption' || block.role === 'list-entry';

const keyOf = ({ page, index }: { page: number; index: number }): string => `${page}:${index}`;

export function addPictureReadings(
  report: PdfLayoutReport,
  pages: readonly PageReading[],
  readings: readonly PictureReading[],
): PdfLayoutReport {
  if (readings.length === 0) return report;
  const added = new Map<number, TextBlock[]>();
  const words: NonNullable<PdfLayoutReport['pictureWords']> = [];
  /** Pictures a caption was read from: they are the caption, so not offered as its work. */
  const sources = new Set<string>();
  const taken = new Map<number, PageReading['runs']>();
  for (const { page, index, lines } of readings) {
    const on = pages.find((p) => p.page === page);
    if (!on) continue;
    // The page's own words, and words another picture already gave, are never read over.
    const held = taken.get(page) ?? on.runs;
    const runs = runsOf(lines).filter((run) => !held.some((h) => overlaps(h.box, run.box)));
    taken.set(page, [...held, ...runs]);
    const blocks = layoutPictureText(on, index, runs);
    words.push({ page, index, text: blocks.map((b) => b.text).join('\n') });
    if (blocks.some(isCaption)) sources.add(keyOf({ page, index }));
    added.set(page, [...(added.get(page) ?? []), ...blocks]);
  }

  const read = report.pages.map((p): PageLayout => ({ ...p, blocks: added.get(p.page) ?? [] }));
  const paired = new Set(report.pairs.flatMap((p) => p.pictures.map(keyOf)));
  const { pairs } = pairCaptions(
    read.map((p) => ({
      ...p,
      pictures: p.pictures.filter((picture) => {
        const key = keyOf({ page: p.page, index: picture.index });
        return !paired.has(key) && !sources.has(key);
      }),
    })),
  );
  const guessed = (fields: Suggestion[]): Suggestion[] =>
    fields.map((field) => ({ ...field, method: 'ocr' }));

  return {
    ...report,
    pages: report.pages.map((p) => ({
      ...p,
      blocks: [...p.blocks, ...(added.get(p.page) ?? [])],
    })),
    pairs: [...report.pairs, ...pairs],
    works: [
      ...report.works,
      ...read
        .flatMap((p) => p.blocks.filter(isCaption))
        .map((block) => ({ captionId: block.id, fields: guessed(captionFields(block, null)) })),
    ],
    // Only what the page's own words did not give.
    exhibition: [
      ...report.exhibition,
      ...guessed(exhibitionSuggestions(read, {})).filter(
        (found) => !report.exhibition.some((f) => f.field === found.field),
      ),
    ],
    pictureWords: words,
  };
}
