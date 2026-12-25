import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  computeHomographyAreaRatio,
  computeQuadArea,
  downscaleDimensions,
  isGeometricVerifierAvailable,
  verifyGeometry,
  type RawImageInput,
} from '../../src/core/provenance/geometric';
import { generatedJpegBuffer } from '../fixtures/generated-images';

async function grayPicture(seed: number): Promise<RawImageInput> {
  const { data, info } = await sharp(await generatedJpegBuffer(seed))
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: 1 };
}

describe('Geometric verifier (opencv-wasm ORB + RANSAC)', () => {
  it('computes downscaleDimensions, shoelace quad area, and homography area ratio accurately', () => {
    expect(downscaleDimensions(4000, 3000, 1400)).toEqual({ width: 1400, height: 1050 });
    expect(downscaleDimensions(640, 427, 1400)).toEqual({ width: 640, height: 427 });

    expect(
      computeQuadArea([
        [0, 0],
        [10, 0],
        [10, 20],
        [0, 20],
      ]),
    ).toBe(200);

    // Identity homography -> area ratio 1.0
    expect(computeHomographyAreaRatio([1, 0, 0, 0, 1, 0, 0, 0, 1], 640, 427)).toBeCloseTo(1.0, 6);

    // 2x uniform scale -> area ratio 4.0
    expect(computeHomographyAreaRatio([2, 0, 10, 0, 2, 20, 0, 0, 1], 640, 427)).toBeCloseTo(4.0, 6);

    // Degenerate zero-denominator homography -> 0
    expect(computeHomographyAreaRatio([1, 0, 0, 0, 1, 0, 0, 0, 0], 640, 427)).toBe(0);
  });

  it('reports the verifier as unavailable and never fabricates a measurement', async () => {
    // 2A ships with the ORB path disabled (see src/core/provenance/geometric.ts and docs/64).
    // What must hold is the contract the matcher relies on: an explicit `unavailable` result with
    // zeroed numbers, so the cascade downgrades to `ambiguous` instead of inventing a link.
    expect(await isGeometricVerifierAvailable()).toBe(false);

    const img1 = await grayPicture(1);
    const img2 = await grayPicture(2);

    for (const [a, b] of [
      [img1, img1],
      [img1, img2],
    ] as const) {
      const res = await verifyGeometry(a, b);
      expect(res.method).toBe('unavailable');
      expect(res.inliers).toBe(0);
      expect(res.ratio).toBe(0);
      expect(res.area).toBe(0);
    }
  });
});
