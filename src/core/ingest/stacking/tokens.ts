import { toNfc } from '../../naming/unicode';
import type { StackContext, StackFile } from './types';

/**
 * E1 — tokens. A name is split into whole tokens; the closed tier vocabulary annotates a file,
 * it never groups or renames anything. Anything outside the vocabulary is ordinary text.
 */

export type QualityHint = 'high' | 'low' | 'sized';

/**
 * High-quality vocabulary. `hi-res` and `full-res` can never survive tokenization (the split is
 * on `-` as well), but they stay listed so the vocabulary is closed and inspectable in one place.
 */
export const HIGH_TIER_TOKENS: ReadonlySet<string> = new Set([
  'hr',
  'hires',
  'hi-res',
  'full',
  'fullres',
  'full-res',
  'print',
  'master',
]);

export const LOW_TIER_TOKENS: ReadonlySet<string> = new Set([
  'web',
  'lr',
  'lowres',
  'low-res',
  'small',
  'med',
  'medium',
  'large',
  'xl',
  'thumb',
  'preview',
]);

export const REDUCED_COPY_TOKENS: ReadonlySet<string> = new Set([
  'scaled',
  'thumb',
  'copy',
  'edit',
  'final',
  'v2',
]);

/**
 * Words that are often part of a work's own name (`Vase small`, `Vase large`). They are ignored for
 * grouping only while that cannot merge two names which differ in nothing else.
 */
export const AMBIGUOUS_TOKENS: ReadonlySet<string> = new Set(['small', 'large', 'print', 'final']);

const SIZED_TOKEN_RE = /^\d{2,5}px$/;
const BARE_NUMBER_RE = /^\d+$/;
const TOKEN_RE = /[^_\-\s]+/g;

export interface PositionedToken {
  token: string;
  start: number;
  end: number;
}

export function tokenizeWithPositions(value: string): PositionedToken[] {
  const source = toNfc(value);
  const tokens: PositionedToken[] = [];
  for (const match of source.matchAll(TOKEN_RE)) {
    const start = match.index ?? 0;
    tokens.push({ token: match[0], start, end: start + match[0].length });
  }
  return tokens;
}

/** NFC-normalise, split on `[_\-\s]+`, drop empties, keep original case. */
export function tokenize(value: string): string[] {
  return tokenizeWithPositions(value).map((entry) => entry.token);
}

export function isBareNumberToken(token: string): boolean {
  return BARE_NUMBER_RE.test(token);
}

export function tierHintForToken(token: string): QualityHint | null {
  const lower = token.toLowerCase();
  if (HIGH_TIER_TOKENS.has(lower)) return 'high';
  if (LOW_TIER_TOKENS.has(lower)) return 'low';
  if (SIZED_TOKEN_RE.test(lower)) return 'sized';
  return null;
}

/** First tier token in token order wins. */
export function firstTierHint(tokens: ReadonlyArray<string>): QualityHint | null {
  for (const token of tokens) {
    const hint = tierHintForToken(token);
    if (hint !== null) return hint;
  }
  return null;
}

export function isReducedCopyToken(token: string): boolean {
  return REDUCED_COPY_TOKENS.has(token.toLowerCase());
}

/**
 * Lowercased words the context already explains: venue, host galleries, artist name, event title.
 * Bare numbers are never collected — a number in a name is structure, never a known word.
 */
export function knownMeaningTokens(context: StackContext): Set<string> {
  const values: string[] = [];
  if (context.venue) values.push(context.venue);
  for (const gallery of context.hostGalleries ?? []) values.push(gallery);
  if (context.artistName) values.push(context.artistName);
  if (context.eventTitle) values.push(context.eventTitle);

  const known = new Set<string>();
  for (const value of values) {
    for (const token of tokenize(value)) {
      if (isBareNumberToken(token)) continue;
      known.add(token.toLowerCase());
    }
  }
  return known;
}

/**
 * The raw token list keeps every word (the display label is built from it); the analysis list is
 * what grouping sees: tier tokens, reduced-copy markers, then known-meaning words removed in that
 * order. It is never empty for a name with words: a name made only of removable words keeps its
 * known words, or failing that all of them. Case is preserved in `tokens` and lowercased in
 * `analysisTokens`.
 */
export function analyzeTokens(
  file: StackFile,
  context: StackContext,
  { keepAmbiguous = false }: { keepAmbiguous?: boolean } = {},
): void {
  const tokens = tokenize(file.stem);
  const known = knownMeaningTokens(context);

  const isMarker = (token: string) => tierHintForToken(token) !== null || isReducedCopyToken(token);
  const isKnown = (token: string) => !isBareNumberToken(token) && known.has(token.toLowerCase());
  const onlyKnownWords = tokens.every((token) => isMarker(token) || isKnown(token));

  const kept = tokens.filter((token) => {
    if (isMarker(token)) return keepAmbiguous && AMBIGUOUS_TOKENS.has(token.toLowerCase());
    return onlyKnownWords || !isKnown(token);
  });

  file.tokens = tokens;
  file.analysisTokens = (kept.length > 0 ? kept : tokens).map((token) => token.toLowerCase());
  file.reducedCopy = tokens.some((token) => isReducedCopyToken(token));
  file.qualityHint = firstTierHint(tokens);
}

/**
 * Puts `small`, `large`, `print` and `final` back into the keys of names that would otherwise merge
 * although they differ in those words. A counterpart without any of them (`Vase`, `Web_Vase`) shows
 * they only describe a copy, so they stay ignored.
 */
export function keepDistinguishingTokens(
  files: ReadonlyArray<StackFile>,
  context: StackContext,
): void {
  const groups = new Map<string, Array<{ file: StackFile; words: string }>>();
  for (const file of files) {
    const key = file.analysisTokens.join('_');
    const words = file.tokens
      .map((token) => token.toLowerCase())
      .filter((token) => AMBIGUOUS_TOKENS.has(token))
      .sort()
      .join('_');
    const group = groups.get(key) ?? [];
    group.push({ file, words });
    groups.set(key, group);
  }

  for (const group of groups.values()) {
    const spellings = new Set(group.map((entry) => entry.words));
    if (spellings.size < 2 || spellings.has('')) continue;
    for (const { file } of group) analyzeTokens(file, context, { keepAmbiguous: true });
  }
}
