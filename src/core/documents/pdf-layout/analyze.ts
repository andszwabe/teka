/** The whole reading of one PDF: pages, layout, caption pairs and suggestions. It writes nothing. */
import type {
  PdfLayoutReport,
  PictureReading,
  ScannedPageReading,
  Suggestion,
} from '../../../shared/pdf-layout';
import { MAX_PICKING_PDF_BYTES } from '../pictures';
import { pairCaptions } from './captions';
import { exhibitionSuggestions, workSuggestions } from './fields';
import { buildLayout } from './layout';
import { addPictureReadings } from './picture-words';
import { readDocumentPages } from './read';
import { applyScanReadings, needsScanReading } from './scans';

export interface PdfLayoutJob {
  kind: 'layout';
  data: Uint8Array;
  assetsDir?: string;
  /** What was read from the pictures of scanned pages. */
  scans?: ScannedPageReading[];
  /** What was read from pictures a person chose. */
  pictureReadings?: PictureReading[];
}

export interface PdfLayoutResult {
  kind: 'layout';
  report: PdfLayoutReport;
}

export async function analyzePdf(
  data: Uint8Array,
  assetsDir?: string,
  scans: readonly ScannedPageReading[] = [],
  pictureReadings: readonly PictureReading[] = [],
): Promise<PdfLayoutReport> {
  if (data.byteLength > MAX_PICKING_PDF_BYTES) {
    throw new Error('This PDF is too large to read. Nothing was changed.');
  }
  const reading = await readDocumentPages(data, assetsDir);
  const scanPages = reading.pages.filter(needsScanReading).map((p) => p.page);
  const merged = applyScanReadings(reading.pages, scans);
  const pages = buildLayout(merged.pages).map((page) => {
    const otherPictures = merged.setAside.get(page.page);
    const unusableRuns = merged.unusableRuns.get(page.page);
    return {
      ...page,
      ...(otherPictures ? { otherPictures } : {}),
      ...(unusableRuns ? { unusableRuns } : {}),
    };
  });
  const { pairs, placement } = pairCaptions(pages);
  const read = new Set(scans.map((s) => s.page).filter((page) => scanPages.includes(page)));
  const marked = (fields: Suggestion[]): Suggestion[] =>
    fields.map((field) => (read.has(field.page) ? { ...field, method: 'ocr' } : field));
  const report: PdfLayoutReport = {
    pageCount: reading.pageCount,
    pagesRead: reading.pages.length,
    metadata: reading.metadata,
    bookmarks: reading.bookmarks,
    pages,
    captionPlacement: placement,
    pairs,
    works: workSuggestions(pages).map((w) => ({ ...w, fields: marked(w.fields) })),
    exhibition: marked(exhibitionSuggestions(pages, reading.metadata)),
    scanPages,
  };
  return addPictureReadings(report, merged.pages, pictureReadings);
}
