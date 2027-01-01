import os from 'node:os';
import { runWithRasterFallback } from '../../imaging/decode';
import {
  computePdq,
  hexToPdq,
  minDihedralHamming,
  minQuarterTurnHamming,
  pdqToHex,
} from '../../provenance/pdq';
import type { PdqCache, PdqCacheEntry } from './pdq-cache';
import type { CardGroup, ContentVerdict, StackFile } from './types';

/**
 * E4 — content verification. Every raster on a card is compared with that card's primary frame and
 * nothing else: no function here is ever handed two cards' files, so a cross-card similarity can
 * never add, merge, split or veto a card. Content may confirm a pair, veto archive eligibility and
 * warn; it never changes membership.
 *
 * The feed is RGB24 on purpose. `computePdq` asserts `width × height × 3` and does its own luma
 * downsample, so a `.greyscale()` buffer throws RangeError; 64×64 RGB24 is 12 288 bytes.
 */

/** Measured thresholds, spec §6.6. They are design parameters, not tuning knobs. */
export const VERIFIED_MAX_HAMMING = 20;
export const UNCERTAIN_MAX_HAMMING = 60;
export const ASPECT_TOLERANCE = 0.02;
export const MIN_VERIFIED_QUALITY = 50;

const PDQ_FEED_DIM = 64;
const PDQ_FEED_BYTES = PDQ_FEED_DIM * PDQ_FEED_DIM * 3;

export interface PdqMeasurement {
  pdq: Uint8Array;
  quality: number;
}

/**
 * The 64×64 RGB24 frame `computePdq` expects. Routes through `runWithRasterFallback` so HEVC
 * HEICs decode via the WASM fallback instead of returning `null`, while any remaining decode
 * failure still returns `null` rather than throwing: an unmeasurable file is a verdict, not a
 * crash.
 */
export async function computePdqForFile(fsPath: string): Promise<PdqMeasurement | null> {
  try {
    const { data, info } = await runWithRasterFallback(fsPath, {}, (input) =>
      input
        .rotate()
        .resize(PDQ_FEED_DIM, PDQ_FEED_DIM, { fit: 'fill' })
        .toColourspace('srgb')
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true }),
    );
    if (info.width !== PDQ_FEED_DIM || info.height !== PDQ_FEED_DIM) return null;
    if (data.length !== PDQ_FEED_BYTES) return null;
    const { bits, quality } = computePdq(data, PDQ_FEED_DIM, PDQ_FEED_DIM);
    return { pdq: bits, quality };
  } catch {
    return null;
  }
}

function pixelArea(file: StackFile): number {
  if (!file.width || !file.height || file.width <= 0 || file.height <= 0) return 0;
  return file.width * file.height;
}

/**
 * The primary frame is the card's unlabelled full-size frame — the shot as its name describes it —
 * falling back to the largest raster when every member is a re-edit. It is the reference every
 * other file is judged against; the re-edit preference decides the master later, in pairing, and
 * deliberately does not move the reference (a re-edit measured against itself would always be 0).
 */
export function selectPrimaryFrame(files: ReadonlyArray<StackFile>): StackFile | null {
  const rasters = files.filter((file) => file.family === 'raster');
  if (rasters.length === 0) return null;

  const ranked = [...rasters].sort((left, right) => {
    const leftLabelled = left.variantLabel !== null && left.variantLabel.length > 0;
    const rightLabelled = right.variantLabel !== null && right.variantLabel.length > 0;
    if (leftLabelled !== rightLabelled) return leftLabelled ? 1 : -1;
    const areaDiff = pixelArea(right) - pixelArea(left);
    if (areaDiff !== 0) return areaDiff;
    const sizeDiff = right.size - left.size;
    if (sizeDiff !== 0) return sizeDiff;
    if (left.relativePath === right.relativePath) return 0;
    return left.relativePath < right.relativePath ? -1 : 1;
  });
  return ranked[0] ?? null;
}

/** Width over height as the picture is displayed, which is what the PDQ feed sees. */
function aspectRatio(file: StackFile): number | null {
  if (!file.width || !file.height || file.width <= 0 || file.height <= 0) return null;
  return file.quarterTurned ? file.height / file.width : file.width / file.height;
}

function ratiosAgree(a: number, b: number): boolean {
  return Math.abs(a - b) / Math.max(a, b) <= ASPECT_TOLERANCE;
}

/** `true` when both ratios are known and within the 2 % tolerance (a 5 % crop fails). */
export function aspectAgrees(primary: StackFile, file: StackFile): boolean {
  const a = aspectRatio(primary);
  const b = aspectRatio(file);
  if (a === null || b === null) return false;
  return ratiosAgree(a, b);
}

/**
 * The picture distance among the turns the shapes allow, or `null` when the shapes rule out all of
 * them. Swapped sides count only for a match that is itself a quarter turn, so a stretched copy
 * does not pass.
 */
export function shapeMatchedDistance(
  primary: StackFile,
  file: StackFile,
  primaryPdq: Uint8Array,
  filePdq: Uint8Array,
): number | null {
  if (aspectAgrees(primary, file)) return minDihedralHamming(filePdq, primaryPdq);
  const a = aspectRatio(primary);
  const b = aspectRatio(file);
  if (a === null || b === null || !ratiosAgree(a, 1 / b)) return null;
  return minQuarterTurnHamming(filePdq, primaryPdq);
}

/**
 * The verdict table of spec §6.6, as a total function: quality only downgrades a small distance to
 * `uncertain`, never turns a far pair into a verified one.
 */
export function verdictFor(
  primary: StackFile,
  file: StackFile,
  primaryMeasurement: PdqMeasurement | null,
  fileMeasurement: PdqMeasurement | null,
): ContentVerdict {
  if (!primaryMeasurement || !fileMeasurement) return 'unverified';

  const distance = shapeMatchedDistance(
    primary,
    file,
    primaryMeasurement.pdq,
    fileMeasurement.pdq,
  );
  if (distance === null) return 'divergent';

  if (distance <= VERIFIED_MAX_HAMMING) {
    const quality = Math.min(primaryMeasurement.quality, fileMeasurement.quality);
    return quality >= MIN_VERIFIED_QUALITY ? 'verified' : 'uncertain';
  }
  if (distance <= UNCERTAIN_MAX_HAMMING) return 'uncertain';
  return 'divergent';
}

function storedMeasurement(file: StackFile): PdqMeasurement | null {
  return file.pdq ? { pdq: hexToPdq(file.pdq.hex), quality: file.pdq.quality } : null;
}

/**
 * Judges files that arrive on a card after verification (a join) against that card's reference,
 * from the measurements already taken. A file that could not be measured stays `unverified`.
 */
export function reverifyAgainst(reference: StackFile, files: ReadonlyArray<StackFile>): void {
  const referenceMeasurement = storedMeasurement(reference);
  for (const file of files) {
    if (file.family !== 'raster') continue;
    file.verdict = verdictFor(reference, file, referenceMeasurement, storedMeasurement(file));
  }
}

async function measure(
  file: StackFile,
  cache: PdqCache | null,
): Promise<PdqMeasurement | null> {
  const cached = cache?.get(file.fsPath, file.size, file.mtimeMs);
  if (cached) return { pdq: cached.pdq, quality: cached.quality };
  // Decoding a cloud-only file would download it: it stays unverified.
  if (file.dataless) return null;

  const measured = await computePdqForFile(file.fsPath);
  if (!measured) return null;

  if (cache) {
    const entry: PdqCacheEntry = {
      pdq: measured.pdq,
      quality: measured.quality,
      width: file.width,
      height: file.height,
    };
    cache.set(file.fsPath, file.size, file.mtimeMs, entry);
  }
  return measured;
}

/**
 * Fills verdicts for exactly one card: the primary frame is the reference, every other raster is
 * compared with it. Non-rasters keep `pending` — content says nothing about a sidecar's pixels.
 */
export async function verifyCard(card: CardGroup, cache: PdqCache | null = null): Promise<void> {
  const primary = selectPrimaryFrame(card.files);
  if (!primary) return;

  const rasters = card.files.filter((file) => file.family === 'raster');
  const measurements = new Map<StackFile, PdqMeasurement | null>();
  await Promise.all(
    rasters.map(async (file) => {
      const measured = await measure(file, cache);
      measurements.set(file, measured);
      file.pdq = measured
        ? { hex: pdqToHex(measured.pdq), quality: measured.quality }
        : null;
    }),
  );

  const primaryMeasurement = measurements.get(primary) ?? null;
  for (const file of rasters) {
    if (file === primary) {
      file.verdict = primaryMeasurement ? 'verified' : 'unverified';
      continue;
    }
    file.verdict = verdictFor(primary, file, primaryMeasurement, measurements.get(file) ?? null);
  }
}

/**
 * Decoding dominates the verdict pass, so cards are visited by a small worker pool rather than one
 * at a time. Two cores stay free for the rest of the app: the default never drops below 2 and never
 * rises above 6, whatever the machine reports.
 */
export function defaultVerdictConcurrency(): number {
  return Math.max(2, Math.min(6, os.cpus().length - 2));
}

/**
 * The pool over cards. Every comparison inside `verifyCard` is confined to the card it was handed,
 * so the visitors are independent: the verdicts, roles and ordering are identical to a sequential
 * pass, file for file.
 */
export async function assignVerdicts(
  cards: ReadonlyArray<CardGroup>,
  cache: PdqCache | null = null,
  concurrency: number = defaultVerdictConcurrency(),
): Promise<void> {
  const requested = Number.isFinite(concurrency) ? Math.floor(concurrency) : 0;
  const workers = Math.max(1, requested);
  const workerCount = Math.min(workers, cards.length);
  let next = 0;

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const index = next;
        next += 1;
        if (index >= cards.length) return;
        await verifyCard(cards[index], cache);
      }
    }),
  );
}
