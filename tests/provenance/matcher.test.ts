import { describe, expect, it } from 'vitest';
import {
  captureTupleCorroborates,
  matchAsset,
  type FingerprintSubject,
  type Verification,
} from '../../src/core/provenance/matcher';

function makePdqWithHammingDistance(distance: number): Uint8Array {
  const bytes = new Uint8Array(32);
  let remaining = distance;
  for (let i = 0; i < 32 && remaining > 0; i++) {
    let byteVal = 0;
    for (let bit = 0; bit < 8 && remaining > 0; bit++) {
      byteVal |= 1 << bit;
      remaining -= 1;
    }
    bytes[i] = byteVal;
  }
  return bytes;
}

const ZERO_PDQ = new Uint8Array(32);

function makeSubject(
  assetId: string,
  distanceFromZero: number,
  overrides: Partial<FingerprintSubject> = {},
): FingerprintSubject {
  return {
    assetId,
    pdq: makePdqWithHammingDistance(distanceFromZero),
    pdqQuality: 90,
    fileSha256: `file-${assetId}`,
    imageDataHash: `pixel-${assetId}`,
    anchorSource: 'preview',
    ...overrides,
  };
}

describe('Provenance matcher cascade', () => {
  it('links exact fileSha256 or non-null imageDataHash at Tier 1', async () => {
    const target = makeSubject('target', 120, {
      fileSha256: 'aaa',
      imageDataHash: 'bbb',
    });
    const sameFile = makeSubject('src-file', 120, {
      fileSha256: 'aaa',
      imageDataHash: 'other',
    });
    const samePixel = makeSubject('src-pixel', 120, {
      fileSha256: 'different',
      imageDataHash: 'bbb',
    });
    const unrelated = makeSubject('other', 120);

    const fileRes = await matchAsset(target, [sameFile, unrelated]);
    expect(fileRes.status).toBe('linked');
    expect(fileRes.method).toBe('hash');
    expect(fileRes.confidence).toBe('deterministic');
    expect(fileRes.sourceAssetId).toBe('src-file');

    const pixelRes = await matchAsset(target, [samePixel, unrelated]);
    expect(pixelRes.status).toBe('linked');
    expect(pixelRes.method).toBe('hash');
    expect(pixelRes.confidence).toBe('deterministic');
    expect(pixelRes.sourceAssetId).toBe('src-pixel');
  });

  it('links duplicate pairs at Tier 2 (d <= 20, min(Q) >= 50, margin >= 15)', async () => {
    const target = makeSubject('target', 0, { pdq: ZERO_PDQ, pdqQuality: 85 });
    const duplicate = makeSubject('dup', 6, { pdqQuality: 72 });
    const distant = makeSubject('far', 120);

    const res = await matchAsset(target, [duplicate, distant]);
    expect(res.status).toBe('linked');
    expect(res.method).toBe('pdq');
    expect(res.confidence).toBe('high');
    expect(res.sourceAssetId).toBe('dup');
    expect(res.evidence.pdqDistance).toBe(6);
    expect(res.evidence.margin).toBe(114);
  });

  it('holds low-quality or low-margin PDQ duplicates as ambiguous instead of guessing', async () => {
    const target = makeSubject('target', 0, { pdq: ZERO_PDQ, pdqQuality: 80 });

    const lowQ = makeSubject('low-q', 4, { pdqQuality: 45 });
    const lowQRes = await matchAsset(target, [lowQ]);
    expect(lowQRes.status).toBe('ambiguous');
    expect(lowQRes.reason).toBe('pdq_quality_below_threshold');

    const close1 = makeSubject('c1', 8, { pdqQuality: 80 });
    const close2 = makeSubject('c2', 16, { pdqQuality: 80 }); // margin = 8 < 15
    const tightMarginRes = await matchAsset(target, [close1, close2]);
    expect(tightMarginRes.status).toBe('ambiguous');
    expect(tightMarginRes.reason).toBe('pdq_margin_insufficient');
  });

  it('routes preview<->render pairs (PDQ 34-44) into Tier 3 prefilter and links only on passing geometry', async () => {
    const target = makeSubject('target', 0, { pdq: ZERO_PDQ });
    const render38 = makeSubject('render-38', 38);
    const far115 = makeSubject('far-115', 115);

    const calledPairs: string[] = [];
    const passRes = await matchAsset(target, [far115, render38], {
      verifyGeometry: async (anchorId, targetId): Promise<Verification> => {
        calledPairs.push(`${anchorId}->${targetId}`);
        return { inliers: 420, ratio: 0.91, area: 0.98, method: 'orb' };
      },
    });
    expect(calledPairs).toEqual(['render-38->target']);
    expect(passRes.status).toBe('linked');
    expect(passRes.method).toBe('geometric');
    expect(passRes.confidence).toBe('high');
    expect(passRes.sourceAssetId).toBe('render-38');

    // Degenerate area (e.g. area = 50 from Exp 3) must fail geometry and stay unresolved
    const degenerateRes = await matchAsset(target, [render38], {
      verifyGeometry: async () => ({ inliers: 55, ratio: 0.71, area: 50, method: 'orb' }),
    });
    expect(degenerateRes.status).toBe('unresolved');
    expect(degenerateRes.reason).toBe('geometric_verification_failed');

    // Low inliers (< 45) stays unresolved
    const weakRes = await matchAsset(target, [render38], {
      verifyGeometry: async () => ({ inliers: 40, ratio: 0.71, area: 1.0, method: 'orb' }),
    });
    expect(weakRes.status).toBe('unresolved');
    expect(weakRes.reason).toBe('geometric_verification_failed');
  });

  it('caps prefilter verification at 5 ascending candidates and marks >1 passing candidates ambiguous', async () => {
    const target = makeSubject('target', 0, { pdq: ZERO_PDQ });
    const candidates = [
      makeSubject('c-55', 55),
      makeSubject('c-25', 25),
      makeSubject('c-45', 45),
      makeSubject('c-35', 35),
      makeSubject('c-50', 50),
      makeSubject('c-40', 40),
      makeSubject('c-60', 60),
    ];

    const inspected: string[] = [];
    const res = await matchAsset(target, candidates, {
      verifyGeometry: async (anchorId) => {
        inspected.push(anchorId);
        if (anchorId === 'c-25' || anchorId === 'c-35') {
          return { inliers: 90, ratio: 0.8, area: 1.0, method: 'orb' };
        }
        return { inliers: 10, ratio: 0.2, area: 1.0, method: 'orb' };
      },
    });

    expect(inspected).toEqual(['c-25', 'c-35', 'c-40', 'c-45', 'c-50']);
    expect(res.status).toBe('ambiguous');
    expect(res.method).toBe('geometric');
    expect(res.reason).toBe('multiple_geometric_matches');
    expect(res.evidence.candidates).toBe('c-25,c-35');
  });

  it('handles unavailable verifier (Tier 5) and empty/distant pool (Tier 6)', async () => {
    const target = makeSubject('target', 0, { pdq: ZERO_PDQ });
    const inBand = makeSubject('c-40', 40);
    const outBand = makeSubject('c-120', 120);

    const emptyRes = await matchAsset(target, []);
    expect(emptyRes.status).toBe('unresolved');
    expect(emptyRes.reason).toBe('no_candidates');

    const unavailInBand = await matchAsset(target, [inBand], {
      verifyGeometry: async () => ({ inliers: 0, ratio: 0, area: 0, method: 'unavailable' }),
    });
    expect(unavailInBand.status).toBe('ambiguous');
    expect(unavailInBand.reason).toBe('geometric_verifier_unavailable');

    const unavailOutBand = await matchAsset(target, [outBand], {
      verifyGeometry: async () => ({ inliers: 0, ratio: 0, area: 0, method: 'unavailable' }),
    });
    expect(unavailOutBand.status).toBe('unresolved');
    expect(unavailOutBand.reason).toBe('no_candidates');
  });

  it('never lets capture tuples promote a match, and downgrades linked -> ambiguous on conflict', async () => {
    expect(captureTupleCorroborates({ make: 'Canon', iso: 100 }, { make: 'Canon', iso: 100 })).toBe(
      'agree',
    );
    expect(captureTupleCorroborates({ make: 'Canon' }, { model: 'Z6' })).toBe('silent');
    expect(captureTupleCorroborates({ make: 'Canon' }, { make: 'Nikon' })).toBe('conflict');

    const target = makeSubject('target', 0, {
      pdq: ZERO_PDQ,
      captureTuple: { make: 'Canon', model: 'EOS R5', dateTimeOriginal: '2025:04:01 10:00:00' },
    });
    const conflictingDup = makeSubject('dup', 2, {
      captureTuple: { make: 'Nikon', model: 'Z 6', dateTimeOriginal: '2025:04:01 10:00:00' },
    });

    const res = await matchAsset(target, [conflictingDup]);
    expect(res.status).toBe('ambiguous');
    expect(res.reason).toBe('capture_tuple_conflict');
    expect(res.evidence.captureTuple).toBe('conflict');
  });
});
