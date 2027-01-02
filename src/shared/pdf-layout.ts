/**
 * What TEKA reads from a PDF and what it makes of it. Every box is `[x0, y0, x1, y1]` in points,
 * measured from the top left corner of the page as it is shown.
 */
import type { Box } from './pdf-pictures';

export type { Box };

/** One stretch of text as the file draws it. */
export interface TextRun {
  text: string;
  box: Box;
  /** The type size in points. */
  size: number;
  /** Direction of writing in degrees, clockwise from left to right. */
  angle: number;
  rtl: boolean;
  bold: boolean;
  italic: boolean;
}

export interface PagePictureBox {
  /** Position among the page's pictures, as in the manual picker. */
  index: number;
  /** The part that can be seen: cut to the clipping and to the page. */
  box: Box;
  cropped: boolean;
  /** The picture's own size in pixels, not its size on the page. Absent when the file does not say. */
  pixelWidth?: number;
  pixelHeight?: number;
}

/** One page as read, before any interpretation. */
export interface PageReading {
  page: number;
  /** The page's printed label, when the file names one. */
  label: string | null;
  width: number;
  height: number;
  runs: TextRun[];
  pictures: PagePictureBox[];
  unsupportedPictures: number;
}

export interface Bookmark {
  title: string;
  level: number;
  page: number | null;
}

export interface DocumentReading {
  pages: PageReading[];
  /** Pages in the file; more than `pages.length` when reading stopped early. */
  pageCount: number;
  bookmarks: Bookmark[];
  metadata: { title?: string; author?: string; subject?: string; keywords?: string };
}

export type PageType = 'text' | 'mixed' | 'scanned' | 'empty';

export type BlockRole =
  'heading' | 'caption' | 'body' | 'figure-number' | 'list-entry' | 'credit' | 'furniture';

export interface TextLine {
  text: string;
  box: Box;
  size: number;
  bold: boolean;
  /** The italic part of the line, where titles usually are. */
  italic: string;
}

export interface TextBlock {
  id: string;
  page: number;
  box: Box;
  column: number;
  size: number;
  role: BlockRole;
  lines: TextLine[];
  text: string;
  /** The figure or plate number the block carries. */
  figure: number | null;
}

export interface PageLayout {
  page: number;
  type: PageType;
  /** In reading order: column by column, top to bottom. */
  blocks: TextBlock[];
  /** Running headers, footers and page numbers, left out of `blocks`. */
  furniture: TextBlock[];
  pictures: PagePictureBox[];
}

export type PairMethod = 'figure-number' | 'direction' | 'position' | 'facing-page';

export interface CaptionPair {
  captionId: string;
  pictures: { page: number; index: number }[];
  method: PairMethod;
}

export type CaptionPlacement = 'below' | 'above' | 'left' | 'right';

export type SuggestedField =
  'artist' | 'title' | 'year' | 'medium' | 'dimensions' | 'exhibition' | 'venue' | 'dates';

/** A guess with its evidence. It is never saved as data without a person accepting it. */
export interface Suggestion {
  field: SuggestedField;
  value: string;
  sourceText: string;
  page: number;
  box: Box;
  method: 'text';
  alternatives: string[];
}

export interface CaptionSuggestions {
  captionId: string;
  fields: Suggestion[];
}

export interface PdfLayoutReport {
  pageCount: number;
  pagesRead: number;
  metadata: DocumentReading['metadata'];
  bookmarks: Bookmark[];
  pages: PageLayout[];
  captionPlacement: CaptionPlacement | null;
  pairs: CaptionPair[];
  works: CaptionSuggestions[];
  exhibition: Suggestion[];
}
