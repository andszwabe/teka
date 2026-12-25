export const MAX_KEYWORD_UTF8_BYTES = 64;

export type KeywordRejectReason = 'empty' | 'all_digits' | 'too_long_utf8_bytes';

export type KeywordSanitizeResult =
  | { ok: true; value: string; byteLength: number }
  | { ok: false; reason: KeywordRejectReason; message: string; byteLength: number };

export class KeywordValidationError extends Error {
  readonly reason: KeywordRejectReason;
  readonly rawInput: string;
  readonly byteLength: number;

  constructor(reason: KeywordRejectReason, rawInput: string, byteLength: number, message: string) {
    super(message);
    this.name = 'KeywordValidationError';
    this.reason = reason;
    this.rawInput = rawInput;
    this.byteLength = byteLength;
  }
}

const utf8Encoder = new TextEncoder();

/** Returns the UTF-8 byte length of `value` without relying on Node `Buffer`. */
export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).length;
}

/**
 * Live keystroke sanitizer for UI inputs (docs/56 §2.2):
 * - NFC normalizes, strips leading `#`, converts spaces to `-`,
 *   drops characters outside `[\p{L}\p{N}_/-]`, collapses `--` and `//`,
 *   trims leading `-`/`/` (keeps trailing `-`/`/` while user is still typing).
 */
export function sanitizeKeywordDraft(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/^[\s#]+/, '')
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_/-]+/gu, '')
    .replace(/-{2,}/g, '-')
    .replace(/\/{2,}/g, '/')
    .replace(/^[-/]+/, '');
}

/**
 * Commit / write sanitizer & validator (docs/56 §2.2 + docs/61 §1 & §6.3):
 * 1. NFC normalize & trim outer whitespace.
 * 2. Strip leading `#` characters.
 * 3. Replace internal whitespace runs with `-`.
 * 4. Drop characters outside `[\p{L}\p{N}_/-]` (Unicode letters, digits, `_`, `-`, `/`).
 * 5. Collapse consecutive `--` / `//`; trim leading & trailing `-` / `/`.
 * 6. Reject empty (`'empty'`).
 * 7. Reject all-numerical values `/^\p{Nd}+$/u` (`'all_digits'`, e.g. `1984` -> hint `y1984`).
 * 8. Reject `utf8ByteLength(val) > 64` (`'too_long_utf8_bytes'`) — NEVER silently truncates.
 */
export function sanitizeKeyword(raw: string): KeywordSanitizeResult {
  const value = raw
    .normalize('NFC')
    .trim()
    .replace(/^#+/, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_/-]+/gu, '')
    .replace(/-{2,}/g, '-')
    .replace(/\/{2,}/g, '/')
    .replace(/^[-/]+|[-/]+$/g, '');

  if (value.length === 0) {
    return {
      ok: false,
      reason: 'empty',
      message: 'Keyword cannot be empty.',
      byteLength: 0,
    };
  }

  const byteLength = utf8ByteLength(value);

  if (/^\p{Nd}+$/u.test(value)) {
    return {
      ok: false,
      reason: 'all_digits',
      message: 'Keyword cannot be all digits (e.g. use "y1984" instead of "1984").',
      byteLength,
    };
  }

  if (byteLength > MAX_KEYWORD_UTF8_BYTES) {
    return {
      ok: false,
      reason: 'too_long_utf8_bytes',
      message: `Keyword exceeds the ${MAX_KEYWORD_UTF8_BYTES}-byte UTF-8 IPTC limit (${byteLength} bytes).`,
      byteLength,
    };
  }

  return { ok: true, value, byteLength };
}

/** Calls `sanitizeKeyword(raw)` and throws `KeywordValidationError` if invalid. */
export function assertValidKeyword(raw: string): string {
  const res = sanitizeKeyword(raw);
  if (!res.ok) {
    throw new KeywordValidationError(res.reason, raw, res.byteLength, res.message);
  }
  return res.value;
}

/** NFC + lowercase comparison key (Obsidian case-insensitive matching). */
export function normalizeKeywordKey(keyword: string): string {
  return keyword.normalize('NFC').trim().toLowerCase();
}

/** Case-insensitive NFC deduplication preserving the first spelling seen verbatim. */
export function dedupeKeywords(keywords: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const kw of keywords) {
    if (kw.trim().length === 0) continue;
    const key = normalizeKeywordKey(kw);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(kw);
  }
  return out;
}

/** Exact closed vocabulary of legacy v0.1.1 TEKA machine tokens (NEVER prefix wildcards). */
export const LEGACY_TOKEN_VOCABULARY = {
  type: ['type:artwork', 'type:view'] as const,
  shot: [
    'shot:crop',
    'shot:wall',
    'shot:view',
    'shot:detail',
    'shot:angle',
    'shot:verso',
    'shot:install',
    'shot:gallery',
    'shot:space',
    'shot:opening',
    'shot:exterior',
    'shot:installation view',
    'shot:wide view',
    'shot:wall view',
    'shot:detail view',
    'shot:studio view',
  ] as const,
  dest: ['dest:website', 'dest:instagram', 'dest:press', 'dest:portfolio'] as const,
  event: [
    'event:gallery',
    'event:museum',
    'event:fair',
    'event:biennial',
    'event:auction',
    'event:other',
  ] as const,
  show: ['show:solo', 'show:duo', 'show:group'] as const,
  worktype: [
    'worktype:painting',
    'worktype:work_on_paper',
    'worktype:photograph',
    'worktype:print',
    'worktype:sculpture',
    'worktype:installation',
    'worktype:video',
    'worktype:other',
  ] as const,
  teka: ['teka:auto-jpeg'] as const,
} as const;

const EXACT_LEGACY_TOKENS = new Set<string>([
  ...LEGACY_TOKEN_VOCABULARY.type,
  ...LEGACY_TOKEN_VOCABULARY.shot,
  ...LEGACY_TOKEN_VOCABULARY.dest,
  ...LEGACY_TOKEN_VOCABULARY.event,
  ...LEGACY_TOKEN_VOCABULARY.show,
  ...LEGACY_TOKEN_VOCABULARY.worktype,
  ...LEGACY_TOKEN_VOCABULARY.teka,
]);

const LEGACY_EVENT_YEAR_RE = /^event-year:(19|20)\d{2}$/i;
const LEGACY_EVENT_OPEN_RE = /^event-open:\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/i;
const LEGACY_EVENT_CLOSE_RE = /^event-close:\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/i;

/** Exact closed-vocabulary legacy TEKA token matcher (NEVER prefix wildcards). */
export function isLegacyTekaToken(value: string): boolean {
  const norm = normalizeKeywordKey(value);
  if (!norm) return false;
  if (EXACT_LEGACY_TOKENS.has(norm)) return true;
  return (
    LEGACY_EVENT_YEAR_RE.test(norm) ||
    LEGACY_EVENT_OPEN_RE.test(norm) ||
    LEGACY_EVENT_CLOSE_RE.test(norm)
  );
}

/**
 * Returns verbatim strings from `keywords` that match the exact closed legacy TEKA vocabulary
 * (deduplicated by exact string so callers can pass them directly to ExifTool `-=`).
 */
export function extractLegacyTekaTokens(keywords: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const kw of keywords) {
    if (!isLegacyTekaToken(kw)) continue;
    if (seen.has(kw)) continue;
    seen.add(kw);
    out.push(kw);
  }
  return out;
}
