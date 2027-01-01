/**
 * Exhibitions a curator documents in their own vault, one record each in
 * `<vault>/.teka/exhibitions/<eventId>.json`. Separate from Events, which are rebuilt from photos.
 * Keys this build does not know are kept wherever they appear.
 */

export type ExhibitionStatus = 'planned' | 'past';

/** A photo is what it is, not where it sits: the document id first, else the content hash. */
export interface ExhibitionPhotoRef {
  documentId: string | null;
  contentHash: string | null;
  /** Vault-relative path when attached; for readers, never identity. */
  file: string;
}

export type ExhibitionAttachment =
  | { kind: 'shot'; label: string; photos: ExhibitionPhotoRef[] }
  | { kind: 'work'; artworkInvNo: string; title: string }
  | { kind: 'pdfPage'; file: string; sizeBytes: number; sha256: string; page: number };

export interface ExhibitionArtist {
  name: string;
  /** The linked artist archive this name came from, if it did. */
  archiveId?: string;
}

export interface ExhibitionDetails {
  title: string;
  /** `YYYY-MM-DD`, or empty when not known. */
  startDate: string;
  endDate: string;
  venue: string;
  city: string;
  coCurators: string[];
  status: ExhibitionStatus;
  text: string;
  artists: ExhibitionArtist[];
  attachments: ExhibitionAttachment[];
}

export interface ExhibitionRecord extends ExhibitionDetails {
  schemaVersion: number;
  /** The permanent `ev_<uuid>` id that photos of this exhibition carry. */
  eventId: string;
}

export interface ExhibitionAttachmentState {
  /** False when something the attachment points at is not in the vault now. */
  found: boolean;
  note: string | null;
  fileId: string | null;
}

export interface ExhibitionPhoto {
  fileId: string;
  label: string;
}

export interface ExhibitionView {
  record: ExhibitionRecord;
  /** Hash of the record as read; saving and deleting require it. */
  revision: string;
  /** Written by a newer TEKA: shown, never changed. */
  readOnly: boolean;
  /** In the order of `record.attachments`. */
  attachmentStates: ExhibitionAttachmentState[];
  /** Photos that carry this exhibition's id. Found, never written. */
  installationPhotos: ExhibitionPhoto[];
}

export interface ExhibitionList {
  exhibitions: ExhibitionView[];
  /** Files in the exhibitions folder that were left alone, in plain words. */
  problems: string[];
}

export interface ExhibitionChoices {
  shots: { label: string; fileId: string | null; photos: ExhibitionPhotoRef[] }[];
  works: { artworkInvNo: string; title: string }[];
  artists: ExhibitionArtist[];
  /** Events in this vault whose id a new exhibition may take over. */
  events: { eventId: string; title: string; year: string | null; venue: string | null }[];
}

export type ExhibitionReply<T> = { ok: true; value: T } | { ok: false; message: string };

export function emptyExhibitionDetails(): ExhibitionDetails {
  return {
    title: '',
    startDate: '',
    endDate: '',
    venue: '',
    city: '',
    coCurators: [],
    status: 'planned',
    text: '',
    artists: [],
    attachments: [],
  };
}
