import crypto from 'node:crypto';
import { toNfc } from '../../naming/unicode';
import {
  AMBIGUOUS_TOKENS,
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

/**
 * The part of the original stem after its last numeric token, original case, separators trimmed.
 * Words in `keep` are part of the name, so the label starts after the last of those too.
 */
export function trailingVariantLabel(
  stem: string,
  keep: ReadonlyArray<string> = [],
): string | null {
  const positioned = tokenizeWithPositions(stem);
  let last = -1;
  positioned.forEach((entry, index) => {
    if (isBareNumberToken(entry.token) || keep.includes(entry.token.toLowerCase())) last = index;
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

function isNumberIn(token: string, min: number, max: number, maxWidth: number): boolean {
  if (!isBareNumberToken(token) || token.length > maxWidth) return false;
  const value = Number(token);
  return value >= min && value <= max;
}

/** Positions that belong to a `year month day` or `day month year` run. A date never counts shots. */
export function datePositions(tokens: ReadonlyArray<string>): number[] {
  const isYear = (token: string) => isNumberIn(token, YEAR_RUN_MIN, YEAR_RUN_MAX, 4);
  const isMonth = (token: string) => isNumberIn(token, 1, 12, 2);
  const isDay = (token: string) => isNumberIn(token, 1, 31, 2);

  const positions: number[] = [];
  for (let index = 0; index + 2 < tokens.length; index += 1) {
    const [first, middle, last] = tokens.slice(index, index + 3);
    if (!isMonth(middle)) continue;
    if ((isYear(first) && isDay(last)) || (isDay(first) && isYear(last))) {
      positions.push(index, index + 1, index + 2);
    }
  }
  return positions;
}

/** Camera file numbers written as one word (`ABC1234`, `ABC1234view`) after the last bare number. */
const CAMERA_ID_RE = /^\p{L}+\d{3,}/u;

function cameraId(file: StackFile): string {
  return file.analysisTokens
    .slice(templateTokens(file.analysisTokens).length)
    .map((token) => CAMERA_ID_RE.exec(token)?.[0])
    .filter((match) => match !== undefined)
    .join('_');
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
 * reduced-copy markers as whole tokens, except those in `keep` (the words the grouping key holds).
 * Single separators are kept exactly as written; only runs of two or more separators collapse to `_`.
 */
export function cleanBaseName(
  stem: string,
  variantLabel: string | null,
  keep: ReadonlyArray<string> = [],
): string {
  let cleaned = toNfc(stem);
  if (variantLabel !== null && variantLabel.length > 0 && cleaned.endsWith(variantLabel)) {
    cleaned = cleaned.slice(0, cleaned.length - variantLabel.length);
  }
  cleaned = cleaned.replace(STRIP_TOKENS_RE, (match: string, separator: string) =>
    keep.includes(match.slice(separator.length).toLowerCase()) ? match : '',
  );
  cleaned = cleaned.replace(/[_\-\s]{2,}/g, '_');
  return cleaned.replace(/^[_\-\s]+/, '').replace(/[_\-\s]+$/, '');
}

export function assignVariantLabels(files: ReadonlyArray<StackFile>): void {
  for (const file of files) {
    file.variantLabel = trailingVariantLabel(file.stem);
  }
}

/**
 * Size words after the last number that `keepDistinguishingTokens` put back, because the names differ
 * only in them. They are otherwise absent from the analysis tokens.
 */
function trailingSizeWords(file: StackFile): string[] {
  return file.analysisTokens
    .slice(templateTokens(file.analysisTokens).length)
    .filter((token) => AMBIGUOUS_TOKENS.has(token));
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
      seriesTemplate: [...resolved, ...trailingSizeWords(file)].join('_'),
      seq: Number(file.analysisTokens[sequenceIndex]),
    });
  }
  return assignments;
}

/**
 * A shot counter that brings different camera numbers together (`1_ABC1001`, `1_ABC2002`) is an
 * order number, not a shot. Those files fall back to their whole names; other cards are untouched.
 */
function keepCameraIdsApart(assignments: Map<StackFile, FileAssignment>): void {
  const cardKeyOf = ({ seriesTemplate, seq }: FileAssignment) => `${seriesTemplate}|${seq}`;
  const idsByCard = new Map<string, Set<string>>();

  for (const [file, assignment] of assignments) {
    const id = cameraId(file);
    if (assignment.seq === null || id === '') continue;
    const key = cardKeyOf(assignment);
    idsByCard.set(key, (idsByCard.get(key) ?? new Set<string>()).add(id));
  }

  for (const [file, assignment] of assignments) {
    const ids = idsByCard.get(cardKeyOf(assignment));
    if (!ids || ids.size < 2 || cameraId(file) === '') continue;
    file.variantLabel = null;
    assignments.set(file, { seriesTemplate: file.analysisTokens.join('_'), seq: null });
  }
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

    const dated = new Set(bucket.flatMap((file) => datePositions(file.analysisTokens)));
    let sequenceIndex: number | null = null;
    for (const position of numericPositions) {
      if (dated.has(position)) continue;
      if (slotIsSequence(bucket.map((file) => file.analysisTokens[position]))) {
        sequenceIndex = position;
      }
    }

    // A variant label is residual text after the numeric slot. When no slot exists there is nothing
    // for it to be residual to, so the trailing words stay part of the name.
    for (const file of bucket) {
      file.variantLabel =
        sequenceIndex === null ? null : trailingVariantLabel(file.stem, trailingSizeWords(file));
    }

    const assignments = assignmentForBucket(bucket, sequenceIndex);
    keepCameraIdsApart(assignments);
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
    const cleaned = card.files.map((file) =>
      cleanBaseName(file.stem, file.variantLabel, file.analysisTokens),
    );
    card.baseName = cleaned.reduce((lowest, value) => (value < lowest ? value : lowest), cleaned[0] ?? '');
  }
  return ordered.sort(compareCards);
}
