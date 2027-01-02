/** The whole reading of one PDF: pages, layout, caption pairs and suggestions. It writes nothing. */
import type { PdfLayoutReport } from '../../../shared/pdf-layout';
import { MAX_PICKING_PDF_BYTES } from '../pictures';
import { pairCaptions } from './captions';
import { exhibitionSuggestions, workSuggestions } from './fields';
import { buildLayout } from './layout';
import { readDocumentPages } from './read';

export interface PdfLayoutJob {
  kind: 'layout';
  data: Uint8Array;
  assetsDir?: string;
}

export interface PdfLayoutResult {
  kind: 'layout';
  report: PdfLayoutReport;
}

export async function analyzePdf(data: Uint8Array, assetsDir?: string): Promise<PdfLayoutReport> {
  if (data.byteLength > MAX_PICKING_PDF_BYTES) {
    throw new Error('This PDF is too large to read. Nothing was changed.');
  }
  const reading = await readDocumentPages(data, assetsDir);
  const pages = buildLayout(reading.pages);
  const { pairs, placement } = pairCaptions(pages);
  return {
    pageCount: reading.pageCount,
    pagesRead: reading.pages.length,
    metadata: reading.metadata,
    bookmarks: reading.bookmarks,
    pages,
    captionPlacement: placement,
    pairs,
    works: workSuggestions(pages),
    exhibition: exhibitionSuggestions(pages, reading.metadata),
  };
}
