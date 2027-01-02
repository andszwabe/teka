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
  /** Set when this is cut out of a scanned page: the area as parts of the page, from 0 to 1. */
  region?: Box;
}

/** One line read from the picture of a page: a guess, in points from the top left of the page. */
export interface ScanLine {
  text: string;
  box: Box;
  /** From 0 to 1. */
  confidence: number;
}

/** A picture found on a scanned page by comparing it with the paper. */
export interface ScanRegion {
  index: number;
  region: Box;
  box: Box;
  width: number;
  height: number;
}

export interface ScannedPageReading {
  page: number;
  lines: ScanLine[];
  regions: ScanRegion[];
}

/** Words read from one picture a person chose, in points from the top left of the page. */
export interface PictureReading {
  page: number;
  /** Which of the page's pictures was read. */
  index: number;
  lines: ScanLine[];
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
  /** The file's own pictures of a scanned page, where cut-outs stand in for them above. */
  otherPictures?: PagePictureBox[];
  /** The file's own text where it was broken and the page was read from its picture instead. */
  unusableRuns?: TextRun[];
}

/** `only-on-page` is a weaker match: a lone caption and picture that stand far apart. */
export type PairMethod =
  'figure-number' | 'direction' | 'position' | 'facing-page' | 'only-on-page';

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
  /** The file's own text, or text read from the picture of a scanned page. */
  method: 'text' | 'ocr';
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
  /** Pages that are pictures, or hold broken text, which only reading their picture can help with. */
  scanPages?: number[];
  /** What each chosen picture holds beyond the words the page already has. */
  pictureWords?: { page: number; index: number; text: string }[];
}
