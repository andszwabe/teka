/**
 * One canonical key for a user-visible name.
 *
 * Suggestions, duplicate detection and the filename step all derive from this function, so a title typed with a
 * stray leading dash, curly quotes or Polish diacritics cannot produce one key in the dropdown and another on disk.
 * The key is display-agnostic: it keeps non-Latin letters (Cyrillic, CJK) instead of emptying them, and it drops
 * terminal punctuation (`?`, `!`) that stays part of the display title (owner decision Q5).
 *
 * The key is space-separated; the filename layer is the only place that turns it into a hyphenated ASCII stem.
 */

/** Latin letters that Unicode decomposition does not split into a base letter and a mark. */
const SPECIAL_FOLD_MAP: Record<string, string> = {
  ł: 'l',
  Ł: 'L',
  ø: 'o',
  Ø: 'O',
  đ: 'd',
  Đ: 'D',
  ð: 'd',
  Ð: 'D',
  ħ: 'h',
  Ħ: 'H',
  ŧ: 't',
  Ŧ: 'T',
  ŋ: 'n',
  Ŋ: 'N',
  ı: 'i',
  ə: 'a',
  Ə: 'A',
  ß: 'ss',
  ẞ: 'SS',
  æ: 'ae',
  Æ: 'Ae',
  œ: 'oe',
  Œ: 'Oe',
  þ: 'th',
  Þ: 'Th',
};

/**
 * The one place a letter loses its diacritics (D-168): `Łukasz` → `Lukasz`, `Müller` → `Muller`,
 * `Strauß` → `Strauss`. Case stays. Letters without a Latin form (Cyrillic, Greek, Chinese) stay as they
 * are; the caller decides what that means.
 */
export function foldToLatin(text: string): string {
  let folded = '';
  for (const ch of text.normalize('NFKD')) {
    folded += SPECIAL_FOLD_MAP[ch] ?? ch;
  }
  return folded.replace(/\p{M}+/gu, '');
}

/** Hyphen, en/em dash, minus, soft hyphen and their typographic cousins all read as one word break. */
const DASH_LIKE_RE =
  /[-\u00AD\u2010-\u2015\u2043\u2212\u2E3A\u2E3B\uFE58\uFE63\uFF0D]/g;

/** Curly quotes, primes and the acute/backtick lookalikes fold to a plain apostrophe. */
const QUOTE_LIKE_RE =
  /[\u2018\u2019\u201A\u201B\u201C\u201D\u201E\u201F\u2032\u2033\u00B4\u0060"]/g;

/** Sentence and path punctuation that separates words rather than distinguishing them. */
const SEPARATOR_RE = /[.,:;_/\\]+/g;

/** Edge punctuation (and symbols such as `%`, `+`, `©`) never belongs in the key. */
const EDGE_NOISE_RE = /^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu;

/**
 * The canonical comparison key for an artwork, event or vocabulary name.
 *
 * `-no title bajka`, ` no-title-bajka`, `No title bajka ` and `No — title, bajka!` all produce `no title bajka`.
 * Real distinctions survive: `Bajka` and `Bajka II` stay different keys, and a title that is nothing but
 * punctuation produces `''` (callers treat that as empty input).
 */
export function canonicalNameKey(title: string): string {
  if (!title) return '';

  const key = foldToLatin(title)
    .toLowerCase()
    .replace(DASH_LIKE_RE, ' ')
    .replace(QUOTE_LIKE_RE, "'")
    .replace(SEPARATOR_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // Repeated so `"— (No title!)"` loses the bracket left behind by the first pass.
    .replace(EDGE_NOISE_RE, '')
    .replace(EDGE_NOISE_RE, '');

  return key;
}

export type TitleValidationReason = 'leading-punctuation' | 'empty' | 'quotes-only';

export interface TitleValidation {
  ok: boolean;
  reason?: TitleValidationReason;
}

/**
 * The characters a title may not start with. Terminal `?` and `!` stay allowed (owner decision Q5);
 * everything here would either be thrown away by the filename layer or read as a list/markdown marker.
 */
const LEADING_REFUSED_CHARS = new Set([
  '-', '_', '/', '\\', '.', ',', ':', ';', '!', '?', "'", '"', '„', '(', '[', '#', '*',
  '–', '—', '‘', '’', '“', '”', '«', '»', ')', ']', '}',
]);

/** Only quotes (and spaces) — e.g. `""` or `„”` — carry no title at all. */
const QUOTES_ONLY_RE = /^[\s'"„“”‘’«»]+$/u;

/** Anything with no letter or digit is punctuation, symbols or nothing useful. */
const NO_WORD_CHAR_RE = /^[\s\p{P}\p{S}]+$/u;

/**
 * Layer 1 input validation for a user-visible title.
 *
 * A title may end with `?` or `!`, may contain them anywhere, and may carry trailing spaces; those
 * are display/title details the filename layer strips on its own. It may not begin with punctuation
 * or a quote/bracket, and it may not be empty or consist only of punctuation. The raw value is never
 * rewritten here — callers show the reason and let the user fix it.
 */
export function validateTitleInput(raw: string): TitleValidation {
  if (!raw.trim()) return { ok: false, reason: 'empty' };
  if (QUOTES_ONLY_RE.test(raw)) return { ok: false, reason: 'quotes-only' };
  if (NO_WORD_CHAR_RE.test(raw)) return { ok: false, reason: 'leading-punctuation' };

  const first = Array.from(raw.trimStart())[0] ?? '';
  if (LEADING_REFUSED_CHARS.has(first)) {
    return { ok: false, reason: 'leading-punctuation' };
  }

  return { ok: true };
}

/** Plain words for the inline notice; shared so every field says the same thing. */
export const TITLE_VALIDATION_MESSAGES: Record<TitleValidationReason, string> = {
  'leading-punctuation': "A title can't start with punctuation.",
  empty: "A title can't be empty.",
  'quotes-only': "A title can't be only punctuation or quotes.",
};

/** Characters punctuation/symbol removal leaves behind as word breaks. */
const FILENAME_DROPPED_RE = /[\p{P}\p{S}]+/gu;

/**
 * The display stem a filename preview shows: the title with the trailing `?`/`!` and every
 * punctuation/symbol character the slug step drops removed. Case, spacing and diacritics stay as
 * typed; the ASCII slug step remains the only place that decides case folding and separators, so a
 * valid title still reaches the plan exactly as before. `Who's Afraid of Red?` → `Whos Afraid of Red`.
 */
export function filenameStem(title: string): string {
  return title
    .normalize('NFC')
    .replace(/[?!]+$/u, '')
    .replace(FILENAME_DROPPED_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}
