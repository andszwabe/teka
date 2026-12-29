import { personNames } from './person-names';
import type { BatchIngestDefaults, EventKind } from './types';

/**
 * The import context — what the artist types when the card comes out of the camera, and what TEKA reads back when the
 * editing is finished (docs/69, D-96).
 *
 * Deliberately plain: a JSON file at the root of the import folder, next to `raw/` and `edited/`. It survives a vault copy,
 * a human can read it, and it can be sent to someone with the folder.
 */

export const IMPORT_CONTEXT_FILE = 'import.json';

export const IMPORT_RAW_DIR = 'raw';
export const IMPORT_EDITED_DIR = 'edited';

/** The same words the describe stage uses, so hydrating it is a copy rather than a translation. */
export type ImportCaptureType = 'studio' | 'exhibition';

export interface ImportContext {
  captureType: ImportCaptureType;
  photographer: string;
  eventName: string;
  credit: string;
  /** Blank when an event's opening date is not known. */
  year: string;
  venue: string;
  city: string;
  country: string;
  /** Every curator in order; empty when none. */
  curator: string[];
  untitledWord: string;
  /** Multi-value, as the describe stage carries it. */
  withArtists: string[];
  /** Event branch only; the studio branch leaves them unset. */
  eventKind?: EventKind;
  openingDate?: string;
  closingDate?: string;
  /** Every author of the exhibition text, in order. */
  exhibitionTextAuthor?: string[];
  /** Fair-only field (D-133 Q-4); kept even when Kind is switched away from Fair. */
  hostGalleries?: string[];
  artistName?: string;
  defaultMedium?: string;
  defaultCopyright?: string;
}

export interface ImportContextFile extends ImportContext {
  schema: 1;
  created: string;
  updated: string;
  /** The card or folder the copy came from, for the log. */
  sourceLabel: string;
  fileCount: number;
  totalBytes: number;
}

export function emptyImportContext(): ImportContext {
  return {
    captureType: 'studio',
    photographer: '',
    eventName: '',
    credit: '',
    year: String(new Date().getFullYear()),
    venue: '',
    city: '',
    country: '',
    curator: [],
    untitledWord: 'untitled',
    withArtists: [],
  };
}

/** Accepts an `import.json` of either shape: the people fields used to hold one name in a plain string. */
export function normalizeImportContext<T extends ImportContext | null>(context: T): T {
  if (!context || typeof context !== 'object' || Array.isArray(context)) return context;
  return {
    ...context,
    curator: personNames(context.curator),
    ...(context.exhibitionTextAuthor !== undefined
      ? { exhibitionTextAuthor: personNames(context.exhibitionTextAuthor) }
      : {}),
  };
}

/** The field names are the describe stage's own, so hydrating it is a copy rather than a translation. */
export const IMPORT_CONTEXT_HYDRATED_FIELDS = [
  'captureType',
  'photographer',
  'eventName',
  'credit',
  'year',
  'venue',
  'city',
  'country',
  'curator',
  'untitledWord',
] as const;

/**
 * Fills the batch defaults from a recorded import context. Anything the context does not carry is left as it was, so a
 * half-filled `import.json` degrades into a half-filled form rather than clearing what the profile knows.
 */
export function applyImportContextToDefaults(
  defaults: BatchIngestDefaults,
  context: ImportContext,
): BatchIngestDefaults {
  const next: BatchIngestDefaults = { ...defaults };
  next.captureType = context.captureType === 'studio' ? 'studio' : 'exhibition';
  if (context.photographer) next.photographer = context.photographer;
  if (context.eventName) next.eventName = context.eventName;
  if (context.credit) next.credit = context.credit;
  // A blank year on an event is an answer (the date is not known), so this year must not stand in for it.
  if (context.year || (context.year === '' && context.captureType === 'exhibition')) {
    next.year = context.year;
  }
  if (context.venue) next.venue = context.venue;
  if (context.city) next.city = context.city;
  if (context.country) next.country = context.country;
  const curators = personNames(context.curator);
  if (curators.length > 0) next.curator = curators;
  const textAuthors = personNames(context.exhibitionTextAuthor);
  if (textAuthors.length > 0) next.exhibitionTextAuthor = textAuthors;
  if (context.untitledWord) next.untitledWord = context.untitledWord;
  if (context.eventKind) next.eventKind = context.eventKind;
  if (context.openingDate) next.openingDate = context.openingDate;
  if (context.closingDate) next.closingDate = context.closingDate;
  if (context.artistName) next.artistName = context.artistName;
  if (context.defaultMedium) next.defaultMedium = context.defaultMedium;
  if (context.defaultCopyright) next.defaultCopyright = context.defaultCopyright;
  return next;
}
