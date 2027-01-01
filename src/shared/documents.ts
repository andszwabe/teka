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

export interface AddDocumentsResult {
  added: number;
  duplicates: number;
  failed: { name: string; message: string }[];
}
