/** PDFs an artist sent, kept in the curator's own vault and listed under that artist's archive. */

/** `damaged` and `encrypted` files are kept as they are; the label says what to expect. */
export type DocumentCondition = 'ok' | 'encrypted' | 'damaged';

export interface ArtistDocument {
  documentId: string;
  /** File name inside `_documents/`. */
  fileName: string;
  /** The name the file had when it was added. */
  originalName: string;
  title: string | null;
  pageCount: number | null;
  condition: DocumentCondition;
  sha256: string;
  size: number;
  addedAt: string;
  /** False when the file is not in `_documents/` any more, or is only in the cloud. */
  available: boolean;
}

/** One picture that can be picked on a PDF page. */
export interface PickablePicture {
  index: number;
  order: number;
  /** Maps the unit square onto the page, in PDF user space. */
  matrix: readonly [number, number, number, number, number, number];
  /** The picture's own size in pixels, not its size on the page. */
  width: number;
  height: number;
}

export interface PagePictureList {
  pictures: PickablePicture[];
  /** Pictures on the page that cannot be picked. */
  unsupported: number;
}

export interface SavePicturesInput {
  documentId: string;
  artistName: string;
  picks: { page: number; index: number }[];
}

export interface SavePicturesResult {
  saved: number;
  /** Picked before and still in the vault, so nothing was written for them. */
  alreadySaved: number;
  unsupported: number;
}

export interface AddDocumentsResult {
  added: number;
  duplicates: number;
  failed: { name: string; message: string }[];
}
