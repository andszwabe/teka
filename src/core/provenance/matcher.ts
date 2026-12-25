/**
 * Calibrated three-tier provenance matching cascade (`docs/64`, `docs/65`).
 *
 * Thresholds (measured, never guessed):
 *   1. Exact identity: equal `fileSha256` OR equal non-null `imageDataHash` -> linked / hash / deterministic.
 *   2. PDQ duplicate: `d <= 20 && min(q1, q2) >= 50 && (d2 - d1) >= 15` -> linked / pdq / high.
 *   3. PDQ prefilter: every candidate with `20 < d <= 60` (max 5 ascending `d`), run geometric verifier.
 *      Accept when `inliers >= 45 && ratio >= 0.50 && 0.4 <= area <= 5.0` -> linked / geometric / high.
 *   4. More than one candidate passes geometry -> `ambiguous`.
 *   5. Geometric verifier unavailable when any candidate fell in prefilter -> `ambiguous`
 *      (`reason: 'geometric_verifier_unavailable'`); otherwise `unresolved`.
 *   6. No candidates -> `unresolved` (`reason: 'no_candidates'`).
 *
 * Capture tuples never promote a result: `captureTupleCorroborates(a, b)` returns
 * `'agree' | 'conflict' | 'silent'` and only downgrades an otherwise-`linked` result to `ambiguous`.
 */

import { hasExactIdentityMatch } from './identity';
import { minDihedralHamming } from './pdq';

export type LinkStatus = 'linked' | 'manual' | 'ambiguous' | 'unresolved';
export type MatchMethod = 'hash' | 'pdq' | 'geometric' | 'capture-tuple' | 'manual';
export type MatchConfidence = 'deterministic' | 'high' | 'low';

export interface Candidate {
  assetId: string;
  pdqDistance: number;
  quality: number;
}

export interface Verification {
  inliers: number;
  ratio: number;
  area: number;
  method: 'orb' | 'sift' | 'unavailable';
}

export interface MatchResult {
  status: LinkStatus;
  method: MatchMethod;
  confidence: MatchConfidence;
  sourceAssetId?: string;
  evidence: Record<string, number | string | boolean>;
  reason?: string;
}

export interface CaptureTuple {
  make?: string | null;
  model?: string | null;
  dateTimeOriginal?: string | null;
  iso?: number | null;
  focalLengthMm?: number | null;
}

export type CaptureTupleVerdict = 'agree' | 'conflict' | 'silent';

export interface FingerprintSubject {
  assetId: string;
  pdq: Uint8Array;
  pdqQuality: number;
  fileSha256?: string | null;
  imageDataHash?: string | null;
  anchorSource?: string | null;
  captureTuple?: CaptureTuple | null;
}

export interface MatchAssetOptions {
  /** Verifies geometry `(anchorAssetId, targetAssetId)`. Defaults to `{ method: 'unavailable' }`. */
  verifyGeometry?: (anchorAssetId: string, targetAssetId: string) => Promise<Verification>;
}

const PDQ_DUPLICATE_MAX_DIST = 20;
const PDQ_PREFILTER_MAX_DIST = 60;
const PDQ_MIN_QUALITY = 50;
const PDQ_MIN_MARGIN = 15;
const PDQ_MAX_BITS = 256;
const GEOMETRIC_MAX_CANDIDATES = 5;
const GEOMETRIC_MIN_INLIERS = 45;
const GEOMETRIC_MIN_RATIO = 0.5;
const GEOMETRIC_MIN_AREA = 0.4;
const GEOMETRIC_MAX_AREA = 5.0;

const CAPTURE_DATE_CONFLICT_MS = 24 * 60 * 60 * 1000;

function normalizeTextField(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase().replace(/\s+/g, ' ');
  return normalized.length > 0 ? normalized : null;
}

function parseTimestampMs(value: string | null | undefined): number | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Handle ExifTool colon-formatted dates like "2025:04:12 14:30:00"
  const isoCandidate = trimmed.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3');
  const parsed = Date.parse(isoCandidate);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Evaluates whether two optional capture tuples agree, sharply conflict, or are silent.
 * Never promotes a weak match; used solely to veto/downgrade an otherwise-`linked` match.
 */
export function captureTupleCorroborates(
  a?: CaptureTuple | null,
  b?: CaptureTuple | null,
): CaptureTupleVerdict {
  if (!a || !b) return 'silent';

  let compared = 0;

  const makeA = normalizeTextField(a.make);
  const makeB = normalizeTextField(b.make);
  if (makeA && makeB) {
    compared += 1;
    if (makeA !== makeB) return 'conflict';
  }

  const modelA = normalizeTextField(a.model);
  const modelB = normalizeTextField(b.model);
  if (modelA && modelB) {
    compared += 1;
    if (modelA !== modelB) return 'conflict';
  }

  const timeA = parseTimestampMs(a.dateTimeOriginal);
  const timeB = parseTimestampMs(b.dateTimeOriginal);
  if (timeA !== null && timeB !== null) {
    compared += 1;
    if (Math.abs(timeA - timeB) > CAPTURE_DATE_CONFLICT_MS) return 'conflict';
  }

  if (typeof a.iso === 'number' && a.iso > 0 && typeof b.iso === 'number' && b.iso > 0) {
    compared += 1;
    const maxIso = Math.max(a.iso, b.iso);
    if (Math.abs(a.iso - b.iso) / maxIso > 0.05) return 'conflict';
  }

  if (
    typeof a.focalLengthMm === 'number' &&
    a.focalLengthMm > 0 &&
    typeof b.focalLengthMm === 'number' &&
    b.focalLengthMm > 0
  ) {
    compared += 1;
    if (Math.abs(a.focalLengthMm - b.focalLengthMm) > 1.0) return 'conflict';
  }

  return compared > 0 ? 'agree' : 'silent';
}

function applyCaptureTupleGuard(
  result: MatchResult,
  target: FingerprintSubject,
  matchedCandidate: FingerprintSubject,
): MatchResult {
  const verdict = captureTupleCorroborates(target.captureTuple, matchedCandidate.captureTuple);
  const evidence: Record<string, number | string | boolean> = {
    ...result.evidence,
    captureTuple: verdict,
  };

  if (verdict === 'conflict' && result.status === 'linked') {
    return {
      status: 'ambiguous',
      method: result.method,
      confidence: 'low',
      sourceAssetId: result.sourceAssetId,
      evidence,
      reason: 'capture_tuple_conflict',
    };
  }

  return {
    ...result,
    evidence,
  };
}

function passesGeometry(v: Verification): boolean {
  return (
    v.method !== 'unavailable' &&
    v.inliers >= GEOMETRIC_MIN_INLIERS &&
    v.ratio >= GEOMETRIC_MIN_RATIO &&
    v.area >= GEOMETRIC_MIN_AREA &&
    v.area <= GEOMETRIC_MAX_AREA
  );
}

/**
 * Runs the calibrated three-tier provenance matching cascade for `target` against `candidates`.
 */
export async function matchAsset(
  target: FingerprintSubject,
  candidates: readonly FingerprintSubject[],
  options: MatchAssetOptions = {},
): Promise<MatchResult> {
  const pool = candidates.filter((c) => c.assetId !== target.assetId);
  if (pool.length === 0) {
    return {
      status: 'unresolved',
      method: 'pdq',
      confidence: 'low',
      evidence: { candidateCount: 0 },
      reason: 'no_candidates',
    };
  }

  // Tier 1: Exact file SHA-256 or ExifTool ImageDataHash
  const exactMatches: Array<{ candidate: FingerprintSubject; matchedBy: 'fileSha256' | 'imageDataHash' }> = [];
  for (const candidate of pool) {
    const exact = hasExactIdentityMatch(target, candidate);
    if (exact.matched && exact.matchedBy) {
      exactMatches.push({ candidate, matchedBy: exact.matchedBy });
    }
  }

  if (exactMatches.length === 1) {
    const hit = exactMatches[0];
    return applyCaptureTupleGuard(
      {
        status: 'linked',
        method: 'hash',
        confidence: 'deterministic',
        sourceAssetId: hit.candidate.assetId,
        evidence: {
          matchedBy: hit.matchedBy,
          exactMatchCount: 1,
        },
      },
      target,
      hit.candidate,
    );
  }

  if (exactMatches.length > 1) {
    return {
      status: 'ambiguous',
      method: 'hash',
      confidence: 'low',
      evidence: {
        exactMatchCount: exactMatches.length,
        candidates: exactMatches.map((m) => m.candidate.assetId).join(','),
      },
      reason: 'multiple_exact_matches',
    };
  }

  // If target itself has no usable anchor/PDQ, it cannot enter PDQ/geometric tiers
  if (target.anchorSource === 'unsupported') {
    return {
      status: 'unresolved',
      method: 'pdq',
      confidence: 'low',
      evidence: { candidateCount: pool.length, anchorUnsupported: true },
      reason: 'no_candidates',
    };
  }

  // Tier 2 & 3 preparation: score all supported candidates by minimum 8-way dihedral PDQ distance
  const scored: Array<Candidate & { subject: FingerprintSubject }> = [];
  for (const candidate of pool) {
    if (candidate.anchorSource === 'unsupported') continue;
    const pdqDistance = minDihedralHamming(target.pdq, candidate.pdq);
    scored.push({
      assetId: candidate.assetId,
      pdqDistance,
      quality: candidate.pdqQuality,
      subject: candidate,
    });
  }

  if (scored.length === 0) {
    return {
      status: 'unresolved',
      method: 'pdq',
      confidence: 'low',
      evidence: { candidateCount: 0 },
      reason: 'no_candidates',
    };
  }

  scored.sort((a, b) => a.pdqDistance - b.pdqDistance || a.assetId.localeCompare(b.assetId));

  const best = scored[0];
  const d1 = best.pdqDistance;
  const d2 = scored.length >= 2 ? scored[1].pdqDistance : PDQ_MAX_BITS;
  const margin = d2 - d1;
  const minQuality = Math.min(target.pdqQuality, best.quality);

  // Tier 2: PDQ duplicate
  if (d1 <= PDQ_DUPLICATE_MAX_DIST) {
    if (minQuality >= PDQ_MIN_QUALITY && margin >= PDQ_MIN_MARGIN) {
      return applyCaptureTupleGuard(
        {
          status: 'linked',
          method: 'pdq',
          confidence: 'high',
          sourceAssetId: best.assetId,
          evidence: {
            pdqDistance: d1,
            secondBestDistance: d2,
            margin,
            minQuality,
          },
        },
        target,
        best.subject,
      );
    }

    if (margin < PDQ_MIN_MARGIN) {
      const tied = scored
        .filter((s) => s.pdqDistance - d1 < PDQ_MIN_MARGIN && s.pdqDistance <= PDQ_PREFILTER_MAX_DIST)
        .map((s) => s.assetId);
      return {
        status: 'ambiguous',
        method: 'pdq',
        confidence: 'low',
        evidence: {
          pdqDistance: d1,
          secondBestDistance: d2,
          margin,
          minQuality,
          candidates: tied.join(','),
        },
        reason: 'pdq_margin_insufficient',
      };
    }

    return {
      status: 'ambiguous',
      method: 'pdq',
      confidence: 'low',
      evidence: {
        pdqDistance: d1,
        secondBestDistance: d2,
        margin,
        minQuality,
        candidateAssetId: best.assetId,
      },
      reason: 'pdq_quality_below_threshold',
    };
  }

  // Tier 3: PDQ prefilter (20 < d <= 60, max 5 ascending d)
  const prefilter = scored
    .filter((s) => s.pdqDistance > PDQ_DUPLICATE_MAX_DIST && s.pdqDistance <= PDQ_PREFILTER_MAX_DIST)
    .slice(0, GEOMETRIC_MAX_CANDIDATES);

  if (prefilter.length === 0) {
    return {
      status: 'unresolved',
      method: 'pdq',
      confidence: 'low',
      evidence: {
        bestPdqDistance: d1,
        prefilterCount: 0,
      },
      reason: 'no_candidates',
    };
  }

  const verifier = options.verifyGeometry;
  if (!verifier) {
    return {
      status: 'ambiguous',
      method: 'geometric',
      confidence: 'low',
      evidence: {
        prefilterCount: prefilter.length,
        bestPdqDistance: d1,
        candidates: prefilter.map((c) => c.assetId).join(','),
      },
      reason: 'geometric_verifier_unavailable',
    };
  }

  const verifiedResults: Array<{
    candidate: (typeof prefilter)[number];
    verification: Verification;
  }> = [];
  let sawUnavailable = false;

  for (const candidate of prefilter) {
    const verification = await verifier(candidate.assetId, target.assetId);
    if (verification.method === 'unavailable') {
      sawUnavailable = true;
    }
    verifiedResults.push({ candidate, verification });
  }

  const passing = verifiedResults.filter((r) => passesGeometry(r.verification));

  // Tier 4: multiple candidates pass geometric verification
  if (passing.length > 1) {
    return {
      status: 'ambiguous',
      method: 'geometric',
      confidence: 'low',
      evidence: {
        passingCount: passing.length,
        candidates: passing.map((p) => p.candidate.assetId).join(','),
        bestInliers: Math.max(...passing.map((p) => p.verification.inliers)),
      },
      reason: 'multiple_geometric_matches',
    };
  }

  if (passing.length === 1) {
    const win = passing[0];
    return applyCaptureTupleGuard(
      {
        status: 'linked',
        method: 'geometric',
        confidence: 'high',
        sourceAssetId: win.candidate.assetId,
        evidence: {
          pdqDistance: win.candidate.pdqDistance,
          inliers: win.verification.inliers,
          ratio: Number(win.verification.ratio.toFixed(4)),
          area: Number(win.verification.area.toFixed(4)),
          verifierMethod: win.verification.method,
        },
      },
      target,
      win.candidate.subject,
    );
  }

  // Tier 5: verifier unavailable while candidates fell in the prefilter band
  if (sawUnavailable) {
    return {
      status: 'ambiguous',
      method: 'geometric',
      confidence: 'low',
      evidence: {
        prefilterCount: prefilter.length,
        bestPdqDistance: d1,
        candidates: prefilter.map((c) => c.assetId).join(','),
      },
      reason: 'geometric_verifier_unavailable',
    };
  }

  const topEval = verifiedResults[0];
  return {
    status: 'unresolved',
    method: 'geometric',
    confidence: 'low',
    evidence: {
      prefilterCount: prefilter.length,
      bestPdqDistance: d1,
      bestInliers: topEval ? topEval.verification.inliers : 0,
      bestRatio: topEval ? Number(topEval.verification.ratio.toFixed(4)) : 0,
      bestArea: topEval ? Number(topEval.verification.area.toFixed(4)) : 0,
    },
    reason: 'geometric_verification_failed',
  };
}
