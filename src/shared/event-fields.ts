import type { EventKind, RecordDisagreement } from './types';

/** A change to an event, applied to every photo of it. An absent field is left as each photo has it. */
export interface EventCorrection {
  title?: string;
  /** Follows a changed opening date when it is not given itself. */
  year?: string | null;
  venue?: string | null;
  city?: string | null;
  country?: string | null;
  /**
   * A list is the event's whole new list of curators, on every photo. A single name replaces each
   * photo's first curator and keeps the others. Blank, `null` or an empty list clears them all.
   */
  curator?: string | readonly string[] | null;
  /** The whole new list of exhibition text authors; `null` or an empty list clears them. */
  exhibitionTextAuthor?: readonly string[] | null;
  kind?: string | null;
  openingDate?: string | null;
  closingDate?: string | null;
}

/** An event as its photos describe it. Where they disagree, the value most of them have. */
export interface EventFields {
  title: string;
  kind: EventKind | '';
  year: string;
  /** No photo says the year: it is only the name of the year folder. */
  yearFromFolder: boolean;
  openingDate: string;
  closingDate: string;
  venue: string;
  city: string;
  country: string;
  curators: string[];
  textAuthors: string[];
}

export type CorrectEventReply =
  | {
      readonly ok: true;
      /** Differs from the id asked for when the event was only guessed until now. */
      readonly eventId: string;
      readonly updatedFiles: number;
    }
  | {
      readonly ok: false;
      /** Plain words, shown as they are. */
      readonly message: string;
      /** The photos that stopped it, relative to the vault. */
      readonly files: readonly string[];
    };

/** Why these fields cannot be saved, in words for the user; null when they can. */
export function eventFieldsProblem(fields: EventFields): string | null {
  if (!fields.title.trim()) return 'Give the event a name.';
  if (fields.year.trim() && !/^(19|20)\d{2}$/.test(fields.year.trim())) {
    return 'Write the year with four digits, for example 2019.';
  }
  return null;
}

/** A new opening date brings its year along; clearing the date keeps the year. */
export function withOpeningDate(fields: EventFields, openingDate: string): EventFields {
  const year = /^(\d{4})-/.exec(openingDate)?.[1];
  return { ...fields, openingDate, year: year ?? fields.year };
}

/**
 * The correction that saves an edited event. Every field is sent, so a photo that disagreed or had
 * nothing gets the value on screen. The exception is an untouched year that comes from the year folder:
 * nobody has said it is the event's, so it is not written into the photos.
 */
export function eventCorrectionFromFields(
  before: EventFields,
  after: EventFields,
): EventCorrection {
  const year = after.year.trim();
  return {
    title: after.title.trim(),
    ...(before.yearFromFolder && year === before.year.trim() ? {} : { year }),
    kind: after.kind,
    openingDate: after.openingDate,
    closingDate: after.closingDate,
    venue: after.venue.trim(),
    city: after.city.trim(),
    country: after.country.trim(),
    curator: after.curators,
    exhibitionTextAuthor: after.textAuthors,
  };
}

export interface MostCommonDate {
  field: 'openingDate' | 'closingDate';
  value: string;
  fileCount: number;
  totalCount: number;
}

/**
 * The date more photos of an event have than any other. Null on a tie, where only the user can know,
 * and for anything that is not an event's date.
 */
export function mostCommonDate(item: RecordDisagreement): MostCommonDate | null {
  if (item.entityType !== 'event') return null;
  if (item.field !== 'openingDate' && item.field !== 'closingDate') return null;
  const [first, second] = [...item.values].sort((a, b) => b.files.length - a.files.length);
  if (!first || first.files.length === second?.files.length) return null;
  return {
    field: item.field,
    value: first.value,
    fileCount: first.files.length,
    totalCount: item.values.reduce((sum, entry) => sum + entry.files.length, 0),
  };
}
