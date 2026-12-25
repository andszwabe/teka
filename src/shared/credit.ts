/**
 * Photo credit ("Credit Line" in the IPTC Photo Metadata Standard) is
 * "the credit to person(s) and/or organisation(s) required by the supplier of the image to be used
 * when published" — a free-text line such as `© Marcel Broodthaers` or
 * `© Marcel Broodthaers, courtesy of Example Gallery`.
 *
 * In this product the supplier of the image is the artist, so the default credit names the artist
 * (and the presenting venue when the picture was taken in a show). The photographer belongs in
 * `Creator`, the rights holder in `Copyright Notice`; neither is derived from this line.
 */
export const DEFAULT_CREDIT_TEMPLATE = '© {artist}';

export const VENUE_CREDIT_TEMPLATE = '© {artist}, courtesy of {venue}';

export const PHOTOGRAPHER_FALLBACK_CREDIT_TEMPLATE = '© {photographer}';

export const PHOTO_CREDIT_HELP_TEXT =
  'IPTC Credit Line: the credit the supplier of the image requires when published (e.g. "© Marcel Broodthaers" or "© Marcel Broodthaers, courtesy of Example Gallery"). The photographer is written to Creator and the rights holder to Copyright Notice — this line is optional free text.';

export interface ProfileCreditFieldsInput {
  defaultPhotographer?: string | null;
  defaultCreditLine?: string | null;
  defaultCreditTemplate?: string | null;
}

export interface ProfileCreditFields {
  defaultPhotographer: string;
  defaultCreditLine: string;
  migratedFromLegacy: boolean;
}

/**
 * Resolves the two separate profile credit fields (`defaultPhotographer` and `defaultCreditLine`),
 * migrating the legacy `defaultCreditTemplate` value once when `defaultCreditLine` is not yet stored.
 */
export function migrateProfileCreditFields(
  input?: ProfileCreditFieldsInput | null,
): ProfileCreditFields {
  const defaultPhotographer =
    typeof input?.defaultPhotographer === 'string' ? input.defaultPhotographer : '';
  if (typeof input?.defaultCreditLine === 'string') {
    return {
      defaultPhotographer,
      defaultCreditLine: input.defaultCreditLine,
      migratedFromLegacy: false,
    };
  }
  if (typeof input?.defaultCreditTemplate === 'string') {
    return {
      defaultPhotographer,
      defaultCreditLine: input.defaultCreditTemplate,
      migratedFromLegacy: true,
    };
  }
  return {
    defaultPhotographer,
    defaultCreditLine: DEFAULT_CREDIT_TEMPLATE,
    migratedFromLegacy: false,
  };
}

export interface CreditContext {
  artistName?: string | null;
  photographer?: string | null;
  venue?: string | null;
  gallery?: string | null;
  year?: string | null;
}

/**
 * Years a `{year}` placeholder in `Default Copyright` may resolve from, in precedence order:
 * the artwork's creation year, the event's opening year (a view), the photo's
 * `EXIF:DateTimeOriginal` capture year, then the current calendar year.
 *
 * The resolver is deliberately pure: callers pass the candidates they already know, so the
 * same function can serve import (which read EXIF) and Details (which did not).
 */
export interface CopyrightTemplateContext {
  artistName?: string | null;
  artworkYear?: string | number | null;
  eventYear?: string | number | null;
  exifYear?: string | number | null;
  /** Test seam / explicit override; defaults to the current calendar year. */
  currentYear?: string | number | null;
}

function normalizeYearCandidate(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const text = String(value).trim();
  if (!text) return '';
  const match = text.match(/(?:^|\D)(\d{4})(?:\D|$)/);
  return match ? match[1] : '';
}

/**
 * Renders a `Default Copyright` template. `{artist}` fills from the open vault's artist name
 * and `{year}` follows D-140's precedence: artwork year → event opening year → EXIF capture
 * year → current year. A template without either placeholder is returned exactly as typed.
 */
export function resolveCopyrightTemplate(
  template: string | null | undefined,
  context: CopyrightTemplateContext = {},
): string {
  const raw = template ?? '';
  if (!/\{(?:artist|year)\}/i.test(raw)) return raw;

  const artist = clean(context.artistName);
  const year =
    normalizeYearCandidate(context.artworkYear) ||
    normalizeYearCandidate(context.eventYear) ||
    normalizeYearCandidate(context.exifYear) ||
    normalizeYearCandidate(context.currentYear) ||
    String(new Date().getFullYear());

  return raw
    .replace(/\{artist\}/gi, artist)
    .replace(/\{year\}/gi, year)
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function clean(value: string | null | undefined): string {
  return (value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
}

/**
 * Picks the effective template: the configured one, or the venue-aware default
 * `© {artist}, courtesy of {venue}` when the template is not configured (`undefined` / `null`)
 * or is still the plain default `© {artist}` and the card belongs to an exhibition with a known
 * venue. An explicit empty string (`''` or whitespace-only) is a decision to leave the credit
 * blank and stays `''`.
 */
export function resolveCreditTemplate(
  template: string | null | undefined,
  ctx: CreditContext = {},
): string {
  const venue = clean(ctx.venue);
  if (template === undefined || template === null) {
    return venue ? VENUE_CREDIT_TEMPLATE : DEFAULT_CREDIT_TEMPLATE;
  }
  const configured = clean(template);
  if (configured === '') {
    return '';
  }
  if (configured === DEFAULT_CREDIT_TEMPLATE) {
    return venue ? VENUE_CREDIT_TEMPLATE : DEFAULT_CREDIT_TEMPLATE;
  }
  return configured;
}

/**
 * Resolves the published credit line for a card.
 *
 * - Template is resolved against the artist profile; `{venue}`, `{gallery}`, `{year}` fill in when known.
 * - If the artist name is unknown, fall back to `© {photographer}`.
 * - If both are unknown, return '' — a credit is never invented.
 */
export function resolveCredit(
  ctx: CreditContext & { template?: string | null } = {},
): string {
  const artist = clean(ctx.artistName);
  const photographer = clean(ctx.photographer);
  const venue = clean(ctx.venue);
  const gallery = clean(ctx.gallery) || venue;
  const year = clean(ctx.year);
  const template = resolveCreditTemplate(ctx.template, ctx);
  if (!template) return '';

  if (!artist && /\{artist\}/i.test(template)) {
    if (!photographer) return '';
    return PHOTOGRAPHER_FALLBACK_CREDIT_TEMPLATE.replace('{photographer}', photographer);
  }

  if (!artist && !photographer && !venue && !gallery && !year) return '';

  const substituted = template
    .replace(/\{artist\}/gi, artist)
    .replace(/\{photographer\}/gi, photographer)
    .replace(/\{venue\}/gi, venue)
    .replace(/\{gallery\}/gi, gallery)
    .replace(/\{year\}/gi, year);

  // Drop clauses whose token had no value (`© X, courtesy of {venue}` -> `© X`).
  const clauses = substituted
    .split(',')
    .map((clause) => clause.trim())
    .filter((clause) => clause.length > 0 && !/\{(artist|photographer|venue|gallery|year)\}/i.test(clause));

  const rendered = clauses.join(', ').replace(/\s{2,}/g, ' ').trim();
  return rendered;
}
