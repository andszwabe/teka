/** A venue and the artists it represents, handed from one vault to another as one file. Public details only. */

export const RECORD_SHARE_FORMAT = 'teka-records';
export const RECORD_SHARE_SCHEMA_VERSION = 1;
export const RECORD_SHARE_MAX_BYTES = 2 * 1024 * 1024;

export type RecordImportStatus =
  /** Not in this vault yet. */
  | 'new'
  /** The file holds a later version of what is here. */
  | 'update'
  | 'same'
  /** What is here is later than the file. */
  | 'older'
  /** Both were changed, or it was deleted here: the person chooses. */
  | 'conflict'
  /** Saved here by a newer TEKA, so it is left alone. */
  | 'locked';

export type RecordImportChoice = 'mine' | 'theirs';

export interface RecordImportChange {
  label: string;
  mine: string;
  theirs: string;
}

export interface RecordImportItem {
  id: string;
  kind: 'venue' | 'person';
  name: string;
  status: RecordImportStatus;
  deletedHere: boolean;
  /** Empty unless the status is `update` or `conflict`. */
  changes: RecordImportChange[];
}

export interface RecordImportPreview {
  /** Send this back to import: it changes when the file or a record here does. */
  stamp: string;
  items: RecordImportItem[];
}

/** By record id; a conflict without a choice keeps what is here. */
export type RecordImportChoices = Record<string, RecordImportChoice>;

export interface RecordImportResult {
  added: number;
  updated: number;
}
