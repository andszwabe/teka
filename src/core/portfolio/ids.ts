import crypto from 'node:crypto';
import { hexToPdq, minDihedralHamming, pdqToHex } from '../provenance/pdq';
import type {
  LayoutId,
  Master,
  ShotId,
  ShotIdentityFile,
  ShotIdentityRef,
  SlideId,
  SlideKind,
  Version,
  VersionId,
  WorkId,
} from './types';

export interface ShotIdentityCandidate {
  key: string;
  files: readonly ShotIdentityFile[];
}

const SLUG_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const WHITESPACE_RE = /\s/;
const MAX_WORK_ID_LENGTH = 256;
const MAX_SHOT_ID_LENGTH = 256;
const MAX_SLIDE_ID_LENGTH = 128;
const MAX_SLUG_LENGTH = 64;

const POLISH_STROKE_MAP: Record<string, string> = {
  ł: 'l',
  Ł: 'L',
};

const ROLE_PRIORITY: Record<string, number> = {
  master: 0,
  web: 1,
  raw: 2,
  other: 3,
  sidecar: 4,
};

const PDQ_MATCH_MAX_DISTANCE = 31;
const PDQ_MATCH_MIN_MARGIN = 15;
const PDQ_MIN_ANCHOR_QUALITY = 30;
const PDQ_HASH_BITS = 256;
const PDQ_HEX_RE = /^([0-9a-f]{64})(?::q(\d{1,3}))?$/i;
const PDQ_DEGENERATE_ZERO = '0'.repeat(64);
const PDQ_DEGENERATE_ONE = 'f'.repeat(64);

/**
 * Normalizes a PDQ hash (32-byte Uint8Array/Buffer, 64-hex string, or `<64hex>:qNN` string)
 * to lowercase 64-char hex, rejecting degenerate all-zero/all-one hashes and low-quality anchors.
 */
export function normalizePdqHex(raw: string | Uint8Array | null | undefined): string | null {
  if (raw instanceof Uint8Array) {
    if (raw.byteLength !== 32) return null;
    const view = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    const hex = pdqToHex(view);
    return hex === PDQ_DEGENERATE_ZERO || hex === PDQ_DEGENERATE_ONE ? null : hex;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = PDQ_HEX_RE.exec(trimmed);
  if (!match) return null;
  if (match[2] !== undefined && Number(match[2]) < PDQ_MIN_ANCHOR_QUALITY) return null;
  const hex = match[1].toLowerCase();
  return hex === PDQ_DEGENERATE_ZERO || hex === PDQ_DEGENERATE_ONE ? null : hex;
}

function shortSha256(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 16);
}

function uniqueSorted(values: Iterable<string>): string[] {
  return Array.from(new Set(values)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function nonEmptyTrimmed(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function isValidWorkId(value: unknown): value is WorkId {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_WORK_ID_LENGTH &&
    value.trim() === value &&
    !hasControlChar(value)
  );
}

export function isValidShotId(value: unknown): value is ShotId {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_SHOT_ID_LENGTH &&
    value.trim() === value &&
    !hasControlChar(value)
  );
}

export function isValidSlideId(value: unknown): value is SlideId {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_SLIDE_ID_LENGTH &&
    !hasControlChar(value) &&
    !WHITESPACE_RE.test(value) &&
    !value.includes('/') &&
    !value.includes('\\')
  );
}

export function isValidVersionId(value: unknown): value is VersionId {
  return typeof value === 'string' && SLUG_ID_RE.test(value);
}

export function isValidLayoutId(value: unknown): value is LayoutId {
  return typeof value === 'string' && SLUG_ID_RE.test(value);
}

/**
 * Generates a filename-safe lowercase `VersionId` slug from a human-readable name,
 * transliterating diacritics (including Polish `ł`/`Ł`) and resolving collisions with `-2`, `-3`, ...
 */
export function slugifyVersionId(name: string, existingIds?: ReadonlySet<string>): VersionId {
  const folded = name
    .replace(/[łŁ]/g, (ch) => POLISH_STROKE_MAP[ch] ?? ch)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  const base = (folded || 'portfolio').slice(0, MAX_SLUG_LENGTH).replace(/-+$/g, '') || 'portfolio';
  if (!existingIds || !existingIds.has(base)) return base;

  for (let n = 2; ; n += 1) {
    const suffix = `-${n}`;
    const trimmedBase = base.slice(0, MAX_SLUG_LENGTH - suffix.length).replace(/-+$/g, '') || 'p';
    const candidate = `${trimmedBase}${suffix}`;
    if (!existingIds.has(candidate)) return candidate;
  }
}

/**
 * Deterministic slide identifier: `sl_<16hex>` over a NUL-delimited tuple so field boundaries
 * never collide. Retained once pinned inside `Version.slides`.
 */
export function buildSlideId(
  kind: SlideKind,
  sourceId: string,
  leadShotId?: ShotId | null,
  pageIndex = 0,
): SlideId {
  const parts = [kind, sourceId, leadShotId ?? ''];
  if (pageIndex > 0) parts.push(String(pageIndex));
  return `sl_${shortSha256(parts.join('\0'))}`;
}

function fileContentToken(file: ShotIdentityFile): string | null {
  const imageHash = nonEmptyTrimmed(file.imageDataHash);
  if (imageHash) return `img:${imageHash}`;
  const sampleHash = nonEmptyTrimmed(file.headTailHash);
  if (sampleHash) return `sample:${sampleHash}`;
  return null;
}

function fileAnchorToken(file: ShotIdentityFile): string | null {
  const content = fileContentToken(file);
  if (content) return content;
  const docId = nonEmptyTrimmed(file.xmpDocId);
  if (docId) return `doc:${docId}`;
  const origId = nonEmptyTrimmed(file.originalDocumentId);
  if (origId) return `orig:${origId}`;
  const pdqHex = normalizePdqHex(file.pdq);
  if (pdqHex) return `pdq:${pdqHex}`;
  return null;
}

function roleRank(role: string | undefined): number {
  if (!role) return 3;
  return ROLE_PRIORITY[role] ?? 3;
}

/**
 * Extracts sorted, deduplicated durable identity tokens across all files of a shot (no paths).
 */
export function extractShotIdentityTokens(files: readonly ShotIdentityFile[]): {
  documentIds: string[];
  contentHashes: string[];
  originalDocumentIds: string[];
  pdqHashes: string[];
} {
  const documentIds: string[] = [];
  const contentHashes: string[] = [];
  const originalDocumentIds: string[] = [];
  const pdqHashes: string[] = [];

  for (const file of files) {
    const docId = nonEmptyTrimmed(file.xmpDocId);
    if (docId) documentIds.push(docId);
    const imageHash = nonEmptyTrimmed(file.imageDataHash);
    if (imageHash) contentHashes.push(`img:${imageHash}`);
    const sampleHash = nonEmptyTrimmed(file.headTailHash);
    if (sampleHash) contentHashes.push(`sample:${sampleHash}`);
    const origId = nonEmptyTrimmed(file.originalDocumentId);
    if (origId) originalDocumentIds.push(origId);
    const pdqHex = normalizePdqHex(file.pdq);
    if (pdqHex) pdqHashes.push(pdqHex);
  }

  return {
    documentIds: uniqueSorted(documentIds),
    contentHashes: uniqueSorted(contentHashes),
    originalDocumentIds: uniqueSorted(originalDocumentIds),
    pdqHashes: uniqueSorted(pdqHashes),
  };
}

/**
 * Derives a deterministic, rename- and move-proof `ShotId` (`sh_<16hex>`) from a shot's files.
 * Ranks media files by role (`master` > `web` > `raw` > `other` > `sidecar`), prefers
 * metadata-invariant `imageDataHash` over RAW `headTailHash`, `xmpDocId`, and `originalDocumentId`,
 * and tie-breaks lexicographically by token (never by filename or path).
 * Returns `null` when no file carries any durable identity token.
 */
export function deriveShotId(files: readonly ShotIdentityFile[]): ShotId | null {
  let bestRank = Infinity;
  let bestToken: string | null = null;

  for (const file of files) {
    const token = fileAnchorToken(file);
    if (!token) continue;
    const rank = roleRank(file.imageRole);
    if (
      rank < bestRank ||
      (rank === bestRank && (bestToken === null || token < bestToken))
    ) {
      bestRank = rank;
      bestToken = token;
    }
  }

  return bestToken ? `sh_${shortSha256(bestToken)}` : null;
}

/**
 * Resolves durable `ShotId`s across a whole catalogue deterministically and one-to-one for lineage:
 * 1. Strong `documentIds` matches (in sorted `shotRefs` ID order).
 * 2. Strong `contentHashes` matches (preferring unclaimed refs first).
 * 3. Weak `originalDocumentIds` lineage matches accepted ONLY when strictly 1-to-1 among
 *    still-unresolved candidates and still-unclaimed refs (never swallows a sibling export).
 * 4. Fallback to `deriveShotId(candidate.files)`.
 */
export function resolveShotIds(
  candidates: readonly ShotIdentityCandidate[],
  shotRefs?: Readonly<Record<ShotId, ShotIdentityRef>>,
): Map<string, ShotId | null> {
  const result = new Map<string, ShotId | null>();
  if (candidates.length === 0) return result;

  const sortedRefIds = shotRefs
    ? Object.keys(shotRefs).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    : [];

  if (!shotRefs || sortedRefIds.length === 0) {
    for (const candidate of candidates) {
      result.set(candidate.key, deriveShotId(candidate.files));
    }
    return result;
  }

  // Sort candidates by key so resolution is strictly independent of input ordering.
  const ordered = [...candidates].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const prepared = ordered.map((candidate) => {
    const tokens = extractShotIdentityTokens(candidate.files);
    return {
      candidate,
      docSet: new Set(tokens.documentIds),
      hashSet: new Set(tokens.contentHashes),
      origSet: new Set(tokens.originalDocumentIds),
      pdqBits: tokens.pdqHashes.map((hex) => hexToPdq(hex)),
      resolved: false,
    };
  });

  const claimedRefIds = new Set<ShotId>();

  // Pass 1: strong documentIds matches.
  for (const entry of prepared) {
    if (entry.docSet.size === 0) continue;
    for (const shotId of sortedRefIds) {
      if (shotRefs[shotId].documentIds?.some((id) => entry.docSet.has(id))) {
        result.set(entry.candidate.key, shotId);
        entry.resolved = true;
        claimedRefIds.add(shotId);
        break;
      }
    }
  }

  // Pass 2: strong contentHashes matches (prefer unclaimed ref first).
  for (const entry of prepared) {
    if (entry.resolved || entry.hashSet.size === 0) continue;
    let firstMatch: ShotId | null = null;
    let unclaimedMatch: ShotId | null = null;
    for (const shotId of sortedRefIds) {
      if (!shotRefs[shotId].contentHashes?.some((h) => entry.hashSet.has(h))) continue;
      if (firstMatch === null) firstMatch = shotId;
      if (!claimedRefIds.has(shotId)) {
        unclaimedMatch = shotId;
        break;
      }
    }
    const chosen = unclaimedMatch ?? firstMatch;
    if (chosen !== null) {
      result.set(entry.candidate.key, chosen);
      entry.resolved = true;
      claimedRefIds.add(chosen);
    }
  }

  // Pass 3: weak originalDocumentIds lineage matches — strictly 1-to-1 among unresolved/unclaimed.
  const candidateToRefs = new Map<string, ShotId[]>();
  const refToCandidates = new Map<ShotId, string[]>();
  for (const entry of prepared) {
    if (entry.resolved || entry.origSet.size === 0) continue;
    for (const shotId of sortedRefIds) {
      if (claimedRefIds.has(shotId)) continue;
      if (!shotRefs[shotId].originalDocumentIds?.some((id) => entry.origSet.has(id))) continue;
      const refsForCand = candidateToRefs.get(entry.candidate.key);
      if (refsForCand) refsForCand.push(shotId);
      else candidateToRefs.set(entry.candidate.key, [shotId]);

      const candsForRef = refToCandidates.get(shotId);
      if (candsForRef) candsForRef.push(entry.candidate.key);
      else refToCandidates.set(shotId, [entry.candidate.key]);
    }
  }

  for (const entry of prepared) {
    if (entry.resolved) continue;
    const refsForCand = candidateToRefs.get(entry.candidate.key);
    if (!refsForCand || refsForCand.length !== 1) continue;
    const refId = refsForCand[0];
    const candsForRef = refToCandidates.get(refId);
    if (!candsForRef || candsForRef.length !== 1) continue;
    result.set(entry.candidate.key, refId);
    entry.resolved = true;
    claimedRefIds.add(refId);
  }

  // Pass 4: perceptual PDQ match — strictly mutually unique with distance <= 31 and margin >= 15.
  const unresolvedWithPdq = prepared.filter((entry) => !entry.resolved && entry.pdqBits.length > 0);
  const unclaimedRefsWithPdq: Array<{ shotId: ShotId; bits: Uint8Array[] }> = [];
  for (const shotId of sortedRefIds) {
    if (claimedRefIds.has(shotId)) continue;
    const rawHashes = shotRefs[shotId].pdqHashes;
    if (!rawHashes || rawHashes.length === 0) continue;
    const bits: Uint8Array[] = [];
    for (const rawHash of rawHashes) {
      const hex = normalizePdqHex(rawHash);
      if (hex) bits.push(hexToPdq(hex));
    }
    if (bits.length > 0) unclaimedRefsWithPdq.push({ shotId, bits });
  }

  if (unresolvedWithPdq.length > 0 && unclaimedRefsWithPdq.length > 0) {
    const bestRefForCand = new Map<string, { shotId: ShotId; dist: number; secondDist: number }>();
    const bestCandForRef = new Map<ShotId, { key: string; dist: number; secondDist: number }>();

    for (const entry of unresolvedWithPdq) {
      let bestShotId: ShotId | null = null;
      let bestDist = PDQ_HASH_BITS + 1;
      let secondDist = PDQ_HASH_BITS;

      for (const ref of unclaimedRefsWithPdq) {
        let dist = PDQ_HASH_BITS;
        for (const cb of entry.pdqBits) {
          for (const rb of ref.bits) {
            const d = minDihedralHamming(cb, rb);
            if (d < dist) dist = d;
            if (dist === 0) break;
          }
          if (dist === 0) break;
        }

        if (dist < bestDist) {
          if (bestShotId !== null) secondDist = bestDist;
          bestDist = dist;
          bestShotId = ref.shotId;
        } else if (dist < secondDist) {
          secondDist = dist;
        }

        const prevRefBest = bestCandForRef.get(ref.shotId);
        if (!prevRefBest) {
          bestCandForRef.set(ref.shotId, {
            key: entry.candidate.key,
            dist,
            secondDist: PDQ_HASH_BITS,
          });
        } else if (dist < prevRefBest.dist) {
          prevRefBest.secondDist = prevRefBest.dist;
          prevRefBest.dist = dist;
          prevRefBest.key = entry.candidate.key;
        } else if (dist < prevRefBest.secondDist) {
          prevRefBest.secondDist = dist;
        }
      }

      if (bestShotId !== null) {
        bestRefForCand.set(entry.candidate.key, {
          shotId: bestShotId,
          dist: bestDist,
          secondDist,
        });
      }
    }

    for (const entry of unresolvedWithPdq) {
      const candMatch = bestRefForCand.get(entry.candidate.key);
      if (!candMatch || candMatch.dist > PDQ_MATCH_MAX_DISTANCE) continue;
      if (candMatch.secondDist - candMatch.dist < PDQ_MATCH_MIN_MARGIN) continue;
      const refMatch = bestCandForRef.get(candMatch.shotId);
      if (!refMatch || refMatch.key !== entry.candidate.key) continue;
      if (refMatch.secondDist - refMatch.dist < PDQ_MATCH_MIN_MARGIN) continue;

      result.set(entry.candidate.key, candMatch.shotId);
      entry.resolved = true;
      claimedRefIds.add(candMatch.shotId);
    }
  }

  // Pass 5: fallback to deriveShotId.
  for (const entry of prepared) {
    if (entry.resolved) continue;
    result.set(entry.candidate.key, deriveShotId(entry.candidate.files));
  }

  return result;
}

/**
 * Resolves a single shot's durable `ShotId` against `Master.shotRefs`, delegating to
 * `resolveShotIds` so ambiguous lineage matches fall back to `deriveShotId`.
 */
export function resolveShotId(
  files: readonly ShotIdentityFile[],
  shotRefs?: Readonly<Record<ShotId, ShotIdentityRef>>,
): ShotId | null {
  return resolveShotIds([{ key: 'single', files }], shotRefs).get('single') ?? null;
}

/**
 * Merges a shot's current durable identity tokens into `shotRefs[shotId]` (sorted, deduplicated,
 * never storing paths) and returns the updated `ShotIdentityRef`.
 */
export function recordShotRef(
  shotRefs: Record<ShotId, ShotIdentityRef>,
  shotId: ShotId,
  files: readonly ShotIdentityFile[],
): ShotIdentityRef {
  const existing = shotRefs[shotId] ?? {};
  const incoming = extractShotIdentityTokens(files);

  const documentIds = uniqueSorted([...(existing.documentIds ?? []), ...incoming.documentIds]);
  const contentHashes = uniqueSorted([...(existing.contentHashes ?? []), ...incoming.contentHashes]);
  const originalDocumentIds = uniqueSorted([
    ...(existing.originalDocumentIds ?? []),
    ...incoming.originalDocumentIds,
  ]);
  const existingPdqs = (existing.pdqHashes ?? [])
    .map((h) => normalizePdqHex(h))
    .filter((h): h is string => h !== null);
  const pdqHashes = uniqueSorted([...existingPdqs, ...incoming.pdqHashes]);

  const merged: ShotIdentityRef = {
    ...(documentIds.length > 0 ? { documentIds } : {}),
    ...(contentHashes.length > 0 ? { contentHashes } : {}),
    ...(originalDocumentIds.length > 0 ? { originalDocumentIds } : {}),
    ...(pdqHashes.length > 0 ? { pdqHashes } : {}),
  };
  shotRefs[shotId] = merged;
  return merged;
}

/**
 * Checks whether a `ShotIdentityRef` holds at least one durable anchor token.
 */
export function hasShotIdentityRefTokens(ref: ShotIdentityRef | undefined): boolean {
  if (!ref) return false;
  return (
    (ref.documentIds?.length ?? 0) > 0 ||
    (ref.contentHashes?.length ?? 0) > 0 ||
    (ref.originalDocumentIds?.length ?? 0) > 0 ||
    (ref.pdqHashes?.length ?? 0) > 0
  );
}

/**
 * Collects all unique, sorted `ShotId`s referenced by Master choices (`excludedShots`, `intro.shotId`).
 */
export function collectReferencedShotIdsFromMaster(
  master: Pick<Master, 'excludedShots' | 'intro'>,
): ShotId[] {
  const ids = new Set<ShotId>(master.excludedShots);
  if (master.intro.shotId !== undefined) {
    ids.add(master.intro.shotId);
  }
  return uniqueSorted(ids);
}

/**
 * Collects all unique, sorted `ShotId`s referenced by Version choices
 * (`hiddenShots`, `intro.shotId`, `slides[*].shots`, `shots[*]`).
 */
export function collectReferencedShotIdsFromVersion(
  version: Pick<Version, 'hiddenShots' | 'intro' | 'slides' | 'shots'>,
): ShotId[] {
  const ids = new Set<ShotId>(version.hiddenShots);
  if (typeof version.intro?.shotId === 'string') {
    ids.add(version.intro.shotId);
  }
  for (const slideId of Object.keys(version.slides)) {
    for (const shotId of version.slides[slideId].shots) {
      ids.add(shotId);
    }
  }
  for (const shotId of Object.keys(version.shots)) {
    ids.add(shotId);
  }
  return uniqueSorted(ids);
}

/**
 * Records durable identity anchors for every `shotId` present in `shotFilesById`.
 * Returns `true` if `shotRefs` changed (idempotent across repeated saves).
 */
export function recordShotRefsForIds(
  shotRefs: Record<ShotId, ShotIdentityRef>,
  shotIds: readonly ShotId[],
  shotFilesById:
    | ReadonlyMap<ShotId, readonly ShotIdentityFile[]>
    | Readonly<Record<ShotId, readonly ShotIdentityFile[]>>,
): boolean {
  let changed = false;
  for (const shotId of uniqueSorted(shotIds)) {
    let files: readonly ShotIdentityFile[] | undefined;
    if (shotFilesById instanceof Map) {
      files = shotFilesById.get(shotId);
    } else if (Object.prototype.hasOwnProperty.call(shotFilesById, shotId)) {
      files = (shotFilesById as Readonly<Record<ShotId, readonly ShotIdentityFile[]>>)[shotId];
    }
    if (!files || files.length === 0) continue;

    const before = Object.prototype.hasOwnProperty.call(shotRefs, shotId)
      ? JSON.stringify(shotRefs[shotId])
      : null;
    const merged = recordShotRef(shotRefs, shotId, files);
    const after = JSON.stringify(merged);
    if (before !== after) {
      changed = true;
    }
  }
  return changed;
}
