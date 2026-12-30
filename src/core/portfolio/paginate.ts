import {
  measureTextLength,
  normalizeText,
  splitParagraphs,
  TEXT_TIER_THRESHOLDS,
} from './text';
import type { TextTier } from './types';

export const PAGINATE_THRESHOLDS = Object.freeze({
  FIRST_PAGE_MAX_LENGTH: TEXT_TIER_THRESHOLDS.L_MAX,
  CONTINUATION_MAX_LENGTH: 3000,
  MAX_FIT_CHECK_PASSES: 2,
});

export interface PaginateTextOptions {
  firstPageMaxLength?: number;
  continuationMaxLength?: number;
  forceSplit?: boolean;
}

export interface PaginatedTextResult {
  pages: string[];
  didSplit: boolean;
  splittable: boolean;
}

const SENTENCE_END_TOKEN_RE = /[.!?…]+[”"»’')\]}]*$/u;
const STEP_DOWN_TIERS: readonly TextTier[] = ['S', 'M', 'L'];
const TEXT_TIER_RANK: Readonly<Record<TextTier, number>> = {
  none: 0,
  S: 1,
  M: 2,
  L: 3,
  XL: 4,
};

function codePointLength(value: string): number {
  return Array.from(value).length;
}

function clampPositiveMax(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.floor(value));
}

/**
 * Splits a single paragraph into sentences on whitespace following terminal punctuation,
 * preserving abbreviations/decimals/emails (`2.5`, `v1.0`, `studio@example.invalid`) and
 * Polish diacritics or closing quotes (`„Cytat.”`, `Tak…`, `Really?!`).
 */
export function splitSentences(paragraph: string): string[] {
  const normalized = normalizeText(paragraph);
  if (normalized === undefined) return [];

  const sentences: string[] = [];
  const len = normalized.length;
  let sentenceStart = 0;
  let pos = 0;

  while (pos < len) {
    while (pos < len && /\s/u.test(normalized[pos])) pos += 1;
    if (pos >= len) break;

    const tokenStart = pos;
    while (pos < len && !/\s/u.test(normalized[pos])) pos += 1;
    const tokenEnd = pos;
    const token = normalized.slice(tokenStart, tokenEnd);

    if (SENTENCE_END_TOKEN_RE.test(token)) {
      const sentence = normalized.slice(sentenceStart, tokenEnd).trim();
      if (sentence.length > 0) {
        sentences.push(sentence);
      }
      sentenceStart = tokenEnd;
      while (sentenceStart < len && /\s/u.test(normalized[sentenceStart])) sentenceStart += 1;
      pos = sentenceStart;
    }
  }

  if (sentenceStart < len) {
    const tail = normalized.slice(sentenceStart).trim();
    if (tail.length > 0) {
      sentences.push(tail);
    }
  }

  return sentences;
}

function splitParagraphAtBudget(paragraph: string, budget: number): [string, string] {
  const sentences = splitSentences(paragraph);
  if (sentences.length > 1) {
    const packed: string[] = [];
    let currentLen = 0;
    for (let i = 0; i < sentences.length; i += 1) {
      const sentence = sentences[i];
      const addedLen = (packed.length > 0 ? 1 : 0) + codePointLength(sentence);
      if (currentLen + addedLen <= budget) {
        packed.push(sentence);
        currentLen += addedLen;
      } else {
        break;
      }
    }
    if (packed.length > 0) {
      return [packed.join(' '), sentences.slice(packed.length).join(' ')];
    }
  }

  const words = paragraph.split(/\s+/u).filter((word) => word.length > 0);
  if (words.length > 1) {
    const packed: string[] = [];
    let currentLen = 0;
    for (let i = 0; i < words.length; i += 1) {
      const word = words[i];
      const addedLen = (packed.length > 0 ? 1 : 0) + codePointLength(word);
      if (currentLen + addedLen <= budget) {
        packed.push(word);
        currentLen += addedLen;
      } else {
        break;
      }
    }
    if (packed.length > 0) {
      return [packed.join(' '), words.slice(packed.length).join(' ')];
    }
  }

  const codePoints = Array.from(paragraph);
  const head = codePoints.slice(0, budget).join('').trim();
  const tail = codePoints.slice(budget).join('').trim();
  if (head.length === 0) {
    return [codePoints.slice(0, 1).join(''), codePoints.slice(1).join('').trim()];
  }
  return [head, tail];
}

function paginateGreedy(paragraphs: readonly string[], firstMax: number, contMax: number): string[] {
  const queue = paragraphs.slice();
  const pages: string[] = [];

  while (queue.length > 0) {
    const budget = pages.length === 0 ? firstMax : contMax;
    const packed: string[] = [];

    while (queue.length > 0) {
      const candidate = packed.length === 0 ? queue[0] : `${packed.join('\n\n')}\n\n${queue[0]}`;
      if (measureTextLength(candidate) <= budget) {
        packed.push(queue.shift()!);
      } else {
        break;
      }
    }

    if (packed.length > 0) {
      pages.push(packed.join('\n\n'));
      continue;
    }

    const [head, tail] = splitParagraphAtBudget(queue.shift()!, budget);
    if (head.length > 0) {
      pages.push(head);
    }
    if (tail.length > 0) {
      queue.unshift(tail);
    }
  }

  return pages;
}

function findBalancedSplitIndex(
  items: readonly string[],
  measurePrefix: (count: number) => number,
  target: number,
): number {
  let bestK = 1;
  let bestDiff = Infinity;
  for (let k = 1; k < items.length; k += 1) {
    const diff = Math.abs(measurePrefix(k) - target);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestK = k;
    }
  }
  return bestK;
}

/**
 * Paginates normalized text across a first page (default 1500 effective length) and
 * continuation pages (default 3000 effective length), breaking on paragraph boundaries,
 * then sentence boundaries, then words, then Unicode code points without clipping.
 */
export function paginateText(
  value: string | null | undefined,
  options?: PaginateTextOptions,
): PaginatedTextResult {
  const normalized = normalizeText(value);
  if (normalized === undefined) {
    return { pages: [], didSplit: false, splittable: false };
  }

  const firstMax = clampPositiveMax(
    options?.firstPageMaxLength,
    PAGINATE_THRESHOLDS.FIRST_PAGE_MAX_LENGTH,
  );
  const contMax = clampPositiveMax(
    options?.continuationMaxLength,
    PAGINATE_THRESHOLDS.CONTINUATION_MAX_LENGTH,
  );

  const paragraphs = splitParagraphs(normalized);
  const totalLength = measureTextLength(normalized);

  if (totalLength <= firstMax && !options?.forceSplit) {
    return { pages: [normalized], didSplit: false, splittable: true };
  }

  if (options?.forceSplit && totalLength <= firstMax) {
    if (paragraphs.length >= 2) {
      const k = findBalancedSplitIndex(
        paragraphs,
        (count) => measureTextLength(paragraphs.slice(0, count).join('\n\n')),
        totalLength / 2,
      );
      const firstPage = paragraphs.slice(0, k).join('\n\n');
      const remainder = paginateGreedy(paragraphs.slice(k), contMax, contMax);
      const pages = [firstPage, ...remainder];
      return { pages, didSplit: pages.length > 1, splittable: pages.length > 1 };
    }

    const sentences = splitSentences(paragraphs[0]);
    if (sentences.length >= 2) {
      const fullLen = codePointLength(sentences.join(' '));
      const k = findBalancedSplitIndex(
        sentences,
        (count) => codePointLength(sentences.slice(0, count).join(' ')),
        fullLen / 2,
      );
      const firstPage = sentences.slice(0, k).join(' ');
      const restText = sentences.slice(k).join(' ');
      const remainder = paginateGreedy([restText], contMax, contMax);
      const pages = [firstPage, ...remainder];
      return { pages, didSplit: pages.length > 1, splittable: pages.length > 1 };
    }

    const words = paragraphs[0].split(/\s+/u).filter((word) => word.length > 0);
    if (words.length >= 2) {
      const fullLen = codePointLength(words.join(' '));
      const k = findBalancedSplitIndex(
        words,
        (count) => codePointLength(words.slice(0, count).join(' ')),
        fullLen / 2,
      );
      const firstPage = words.slice(0, k).join(' ');
      const restText = words.slice(k).join(' ');
      const remainder = paginateGreedy([restText], contMax, contMax);
      const pages = [firstPage, ...remainder];
      return { pages, didSplit: pages.length > 1, splittable: pages.length > 1 };
    }

    return { pages: [normalized], didSplit: false, splittable: false };
  }

  const pages = paginateGreedy(paragraphs, firstMax, contMax);
  return { pages, didSplit: pages.length > 1, splittable: pages.length > 1 };
}

/**
 * Steps a body text tier down by `steps` sizes (`S -> M -> L`).
 * Leaves `none` and `XL` unchanged.
 */
export function stepDownTextTier(tier: TextTier, steps: number): TextTier {
  if (!Number.isFinite(steps) || steps <= 0) return tier;
  const idx = STEP_DOWN_TIERS.indexOf(tier);
  if (idx === -1) return tier;
  return STEP_DOWN_TIERS[Math.min(STEP_DOWN_TIERS.length - 1, idx + Math.floor(steps))];
}

/**
 * Returns the larger of two text tiers (`none < S < M < L < XL`).
 */
export function maxTextTier(a: TextTier, b: TextTier): TextTier {
  return TEXT_TIER_RANK[a] >= TEXT_TIER_RANK[b] ? a : b;
}
