/**
 * The review of what TEKA read in a PDF (F-046). The draft only reads; nothing is written until the
 * person's decisions come back in `SavePdfReviewInput`.
 */
import type { Box, PairMethod, SuggestedField, Suggestion } from './pdf-layout';
import type { UserRole } from './types';

/** A picture whose longer side has fewer pixels than this is marked as low resolution. */
export const LOW_RESOLUTION_LONG_EDGE = 1500;

export const isLowResolution = (width: number, height: number): boolean =>
  Math.max(width, height) < LOW_RESOLUTION_LONG_EDGE;

export interface PdfReviewPicture {
  page: number;
  /** Position among the page's pictures, as in the manual picker. */
  index: number;
  /** The picture's own size in pixels; 0 when the file does not say. */
  width: number;
  height: number;
  /** The page shows only part of it. The whole picture is what gets saved. */
  cropped: boolean;
  /** Where it shows, in points from the top left of the page. */
  box: Box;
  /** Set for a cut-out of a scanned page: the area as parts of the page, from 0 to 1. */
  region?: Box;
}

/** A picture as chosen for a work. */
export interface PdfPickedPicture {
  page: number;
  index: number;
  region?: Box;
}

export interface PdfScanProgress {
  documentId: string;
  /** Pages finished. */
  done: number;
  total: number;
}

export interface PdfScanResult {
  read: number;
  /** Pages that could not be read or took too long. */
  failed: number;
  cancelled: boolean;
}

/** What reading the words in one chosen picture gave. */
export interface PdfPictureRead {
  /** Words the page did not already hold; empty when there are none. */
  words: string;
  /** Captions found among them, now offered as works. */
  works: number;
  cancelled: boolean;
}

export interface PdfReviewScan {
  /** Whether this copy of TEKA can read the words on scanned pages. */
  available: boolean;
  /** Scanned pages that have not been read yet and can be. */
  waiting: number[];
  read: number[];
  /** Every picture cut out of the pages read. */
  regions: PdfReviewPicture[];
  /** Pictures whose words can be asked for, on pages that are not waiting to be read whole. */
  pictures?: PdfReviewPicture[];
  /** Pictures already read, with the words found in each. */
  words?: { page: number; index: number; text: string }[];
}

export interface PdfReviewField extends Suggestion {
  /** `check` when there was more than one reading, or it came from a heading elsewhere. */
  confidence: 'read' | 'check';
}

export interface PdfReviewValues {
  artists: string[];
  title: string;
  year: string;
  medium: string;
  dimensions: string;
}

export type PdfReviewStatus = 'new' | 'saved' | 'ignored';

export interface PdfReviewItem {
  id: string;
  page: number;
  /** The caption's words and place; empty and null for a work added by hand. */
  caption: string;
  box: Box | null;
  /** How the picture was matched to the caption, or null when none was. */
  match: PairMethod | null;
  pictures: PdfReviewPicture[];
  fields: PdfReviewField[];
  /** What the form starts with: the stored choice, else the reading, else the default. */
  values: PdfReviewValues;
  /** Where the starting artist came from. */
  artistFrom: 'caption' | 'heading' | 'default' | 'stored' | 'none';
  status: PdfReviewStatus;
}

export interface PdfReviewExhibition {
  title: string;
  /** `YYYY-MM-DD`, or empty. */
  startDate: string;
  endDate: string;
  venue: string;
  city: string;
}

export interface PdfReview {
  documentId: string;
  /** The file the review was read from; saving is refused if it has changed since. */
  documentSha256: string;
  role: UserRole;
  /** The artist the PDF was added for; used where the file names nobody. */
  defaultArtist: string;
  /** Names to offer when assigning artists. */
  knownArtists: string[];
  pageCount: number;
  pagesRead: number;
  /** Pages that are pictures of text and whose words have not been read. */
  scannedPages: number[];
  scan?: PdfReviewScan;
  items: PdfReviewItem[];
  exhibition: {
    fields: PdfReviewField[];
    values: PdfReviewExhibition;
    /** Whether the form starts with "record this exhibition" ticked. */
    suggested: boolean;
    /** The title is a guess, so it is never ticked for the person. */
    uncertain?: boolean;
    /** Already recorded from this PDF and still in the vault. */
    saved: boolean;
  };
}

export interface PdfReviewDecision {
  id: string;
  /** `undecided` forgets an earlier "ignore" and writes nothing else. */
  action: 'save' | 'ignore' | 'undecided';
  pictures: PdfPickedPicture[];
  values: PdfReviewValues;
}

export interface SavePdfReviewInput {
  documentId: string;
  documentSha256: string;
  decisions: PdfReviewDecision[];
  /** Null when the exhibition is not to be recorded. */
  exhibition: PdfReviewExhibition | null;
}

export interface SavePdfReviewResult {
  /** Works written now. */
  saved: number;
  /** Works whose pictures were all in the vault already. */
  alreadySaved: number;
  ignored: number;
  /** Pictures that could not be read from the file. */
  unsupported: number;
  exhibition: 'created' | 'updated' | 'unchanged' | 'exists' | null;
}

export const REVIEW_FIELDS: readonly SuggestedField[] = [
  'artist',
  'title',
  'year',
  'medium',
  'dimensions',
];
