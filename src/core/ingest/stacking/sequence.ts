import crypto from 'node:crypto';
import { toNfc } from '../../naming/unicode';
import {
  HIGH_TIER_TOKENS,
  LOW_TIER_TOKENS,
  REDUCED_COPY_TOKENS,
  isBareNumberToken,
  tokenizeWithPositions,
} from './tokens';
import type { CardGroup, StackFile } from './types';

/**
 * E3 — sequence slots and cards. Numeric slots are judged by group statistics across every quality
 * family at once, never per file: a lone number stays in the key, a run of three or more uniform
 * values becomes the shot sequence. Only the rightmost qualifying slot is the shot counter.
 */

export const MIN_SEQUENCE_VALUES = 3;
export const MIN_SEQUENCE_VALUE = 1;
export const MAX_SEQUENCE_VALUE = 9999;
export const YEAR_RUN_MIN = 1900;
export const YEAR_RUN_MAX = 2100;
export const YEAR_RUN_MAX_SPAN = 12;

export function lastNumericTokenIndex(tokens: ReadonlyArray<string>): number {
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    if (isBareNumberToken(tokens[index])) return index;
  }
  return -1;
}

/** Analysis tokens from the first up to and including the last numeric token. */
export function templateTokens(analysisTokens: ReadonlyArray<string>): string[] {
  const last = lastNumericTokenIndex(analysisTokens);
  return last === -1 ? [...analysisTokens] : analysisTokens.slice(0, last + 1);
}

/** Every numeric slot of the structural template is written as `#`. */
export function structuralTemplate(analysisTokens: ReadonlyArray<string>): string {
  return templateTokens(analysisTokens)
    .map((token) => (isBareNumberToken(token) ? '#' : token))
    .join('_');
}

/** The part of the original stem after its last numeric token, original case, separators trimmed. */
export function trailingVariantLabel(stem: string): string | null {
  const positioned = tokenizeWithPositions(stem);
  let last = -1;
  positioned.forEach((entry, index) => {
    if (isBareNumberToken(entry.token)) last = index;
  });
  if (last === -1) return null;

  const rest = toNfc(stem).slice(positioned[last].end);
  const label = rest.replace(/^[_\-\s]+/, '').replace(/[_\-\s]+$/, '');
  return label.length > 0 ? label : null;
}

/** All four conditions, no contiguity test. */
export function slotIsSequence(values: ReadonlyArray<string>): boolean {
  const distinct = new Set(values);
  if (distinct.size < MIN_SEQUENCE_VALUES) return false;

  const numbers: number[] = [];
  let width = -1;
  for (const value of distinct) {
    if (!isBareNumberToken(value)) return false;
    if (width === -1) {
      width = value.length;
    } else if (value.length !== width) {
      return false;
    }
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < MIN_SEQUENCE_VALUE || parsed > MAX_SEQUENCE_VALUE) {
      return false;
    }
    numbers.push(parsed);
  }

  const min = Math.min(...numbers);
  const max = Math.max(...numbers);
  const isYearRun =
    width === 4 &&
    numbers.every((value) => value >= YEAR_RUN_MIN && value <= YEAR_RUN_MAX) &&
    max - min <= YEAR_RUN_MAX_SPAN;

  return !isYearRun;
}

export function cardIdFor(seriesTemplate: string, seq: number | null): string {
  const payload = `${seriesTemplate}|${seq === null ? '' : String(seq)}`;
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

const STRIPPED_TOKENS = [
  ...new Set([...HIGH_TIER_TOKENS, ...LOW_TIER_TOKENS, ...REDUCED_COPY_TOKENS]),
]
  .sort((left, right) => right.length - left.length)
  .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

const STRIP_TOKENS_RE = new RegExp(
  `(^|[\\_\\-\\s])(?:${STRIPPED_TOKENS.join('|')})(?=$|[\\_\\-\\s])`,
  'gi',
);

/**
 * String-level cleaning: the member's own trailing variant goes first, then tier tokens and
 * reduced-copy markers as whole tokens. Single separators are kept exactly as written; only runs of
 * two or more separators collapse to `_`.
 */
export function cleanBaseName(stem: string, variantLabel: string | null): string {
  let cleaned = toNfc(stem);
  if (variantLabel !== null && variantLabel.length > 0 && cleaned.endsWith(variantLabel)) {
    cleaned = cleaned.slice(0, cleaned.length - variantLabel.length);
  }
  cleaned = cleaned.replace(STRIP_TOKENS_RE, '');
  cleaned = cleaned.replace(/[_\-\s]{2,}/g, '_');
  return cleaned.replace(/^[_\-\s]+/, '').replace(/[_\-\s]+$/, '');
}

export function assignVariantLabels(files: ReadonlyArray<StackFile>): void {
  for (const file of files) {
    file.variantLabel = trailingVariantLabel(file.stem);
  }
}

interface FileAssignment {
  seriesTemplate: string;
  seq: number | null;
}

function assignmentForBucket(
  bucket: ReadonlyArray<StackFile>,
  sequenceIndex: number | null,
): Map<StackFile, FileAssignment> {
  const assignments = new Map<StackFile, FileAssignment>();

  if (sequenceIndex === null) {
    // No slot qualified: every number is kept verbatim in the key, so `ABC1583_1` and each
    // `…_XYZ7008`-style name stay their own card instead of collapsing onto a shared prefix.
    for (const file of bucket) {
      assignments.set(file, {
        seriesTemplate: file.analysisTokens.join('_'),
        seq: null,
      });
    }
    return assignments;
  }

  const template = templateTokens(bucket[0].analysisTokens);
  for (const file of bucket) {
    const resolved = template.map((token, index) => {
      if (index === sequenceIndex) return '#';
      if (isBareNumberToken(token)) return file.analysisTokens[index];
      return token;
    });
    assignments.set(file, {
      seriesTemplate: resolved.join('_'),
      seq: Number(file.analysisTokens[sequenceIndex]),
    });
  }
  return assignments;
}

function compareCards(left: CardGroup, right: CardGroup): number {
  if (left.seq === null && right.seq !== null) return 1;
  if (left.seq !== null && right.seq === null) return -1;
  if (left.seq !== null && right.seq !== null && left.seq !== right.seq) {
    return left.seq - right.seq;
  }
  if (left.seriesTemplate !== right.seriesTemplate) {
    return left.seriesTemplate < right.seriesTemplate ? -1 : 1;
  }
  if (left.cardId === right.cardId) return 0;
  return left.cardId < right.cardId ? -1 : 1;
}

function compareRelativePath(left: StackFile, right: StackFile): number {
  if (left.relativePath === right.relativePath) return 0;
  return left.relativePath < right.relativePath ? -1 : 1;
}

export function deriveCards(files: ReadonlyArray<StackFile>): CardGroup[] {
  const buckets = new Map<string, StackFile[]>();
  for (const file of files) {
    const key = structuralTemplate(file.analysisTokens);
    const bucket = buckets.get(key) ?? [];
    bucket.push(file);
    buckets.set(key, bucket);
  }

  const cards = new Map<string, CardGroup>();
  for (const bucket of buckets.values()) {
    const template = templateTokens(bucket[0].analysisTokens);
    const numericPositions: number[] = [];
    template.forEach((token, index) => {
      if (isBareNumberToken(token)) numericPositions.push(index);
    });

    let sequenceIndex: number | null = null;
    for (const position of numericPositions) {
      if (slotIsSequence(bucket.map((file) => file.analysisTokens[position]))) {
        sequenceIndex = position;
      }
    }

    // A variant label is residual text after the numeric slot. When no slot exists there is nothing
    // for it to be residual to, so the trailing words stay part of the name.
    for (const file of bucket) {
      file.variantLabel = sequenceIndex === null ? null : trailingVariantLabel(file.stem);
    }

    const assignments = assignmentForBucket(bucket, sequenceIndex);
    for (const file of bucket) {
      const assignment = assignments.get(file);
      if (!assignment) continue;
      const cardKey = `${assignment.seriesTemplate}|${assignment.seq === null ? '' : assignment.seq}`;
      const card = cards.get(cardKey) ?? {
        cardId: cardIdFor(assignment.seriesTemplate, assignment.seq),
        seriesTemplate: assignment.seriesTemplate,
        seq: assignment.seq,
        baseName: '',
        files: [],
      };
      card.files.push(file);
      cards.set(cardKey, card);
    }
  }

  const ordered = [...cards.values()];
  for (const card of ordered) {
    card.files.sort(compareRelativePath);
    const cleaned = card.files.map((file) => cleanBaseName(file.stem, file.variantLabel));
    card.baseName = cleaned.reduce((lowest, value) => (value < lowest ? value : lowest), cleaned[0] ?? '');
  }
  return ordered.sort(compareCards);
}
