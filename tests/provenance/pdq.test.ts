import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  computePdq,
  computePdqDihedral,
  dihedral,
  formatAssetPdq,
  hamming,
  hexToPdq,
  minDihedralHamming,
  pdqToHex,
} from '../../src/core/provenance/pdq';
import { generatedPixels, type GeneratedPixels } from '../fixtures/generated-images';

function hashOf(picture: GeneratedPixels) {
  return computePdq(picture.data, picture.width, picture.height);
}

/** Swaps rows and columns pixel by pixel, with no resampling. */
function transpose({ data, width, height }: GeneratedPixels): GeneratedPixels {
  const out = Buffer.alloc(data.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      data.copy(out, (x * height + y) * 3, (y * width + x) * 3, (y * width + x) * 3 + 3);
    }
  }
  return { data: out, width: height, height: width };
}

describe('PDQ perceptual hash', () => {
  it('gives a detailed picture a 256-bit hash of high quality that survives the hex round trip', () => {
    const { bits, quality } = hashOf(generatedPixels(1));
    expect(bits).toBeInstanceOf(Uint8Array);
    expect(bits.length).toBe(32);
    expect(quality).toBeGreaterThanOrEqual(50);
    expect(quality).toBeLessThanOrEqual(100);
    // The threshold is the lower median, so half of the bits are set.
    expect(hamming(bits, new Uint8Array(32))).toBe(128);
    expect(hexToPdq(pdqToHex(bits))).toEqual(bits);
  });

  it('keeps a reduced, recompressed copy within the duplicate distance', async () => {
    const picture = generatedPixels(1);
    const { data, info } = await sharp(picture.data, {
      raw: { width: picture.width, height: picture.height, channels: 3 },
    })
      .resize(480)
      .jpeg({ quality: 80 })
      .toBuffer()
      .then((jpeg) => sharp(jpeg).raw().toBuffer({ resolveWithObject: true }));

    const copy = computePdq(data, info.width, info.height);
    expect(hamming(hashOf(picture).bits, copy.bits)).toBeLessThanOrEqual(20);
  });

  it('produces distance 0 for identical images and preserves symmetry & triangle inequality', () => {
    const h1a = hashOf(generatedPixels(1));
    const h1b = hashOf(generatedPixels(1));
    const h2 = hashOf(generatedPixels(2));
    const h3 = hashOf(generatedPixels(3));

    expect(hamming(h1a.bits, h1b.bits)).toBe(0);
    expect(h1a.quality).toBe(h1b.quality);

    const d12 = hamming(h1a.bits, h2.bits);
    const d21 = hamming(h2.bits, h1a.bits);
    const d13 = hamming(h1a.bits, h3.bits);
    const d23 = hamming(h2.bits, h3.bits);

    expect(d12).toBe(d21);
    expect(d12).toBeGreaterThan(60);
    expect(d13).toBeLessThanOrEqual(d12 + d23);
  });

  it('produces 8 dihedral symmetries close to the DCT-domain ones and recovers a transposed picture', () => {
    const base = generatedPixels(1);
    const baseHash = hashOf(base);
    const hashVariants = dihedral(baseHash.bits);
    const dctVariants = computePdqDihedral(base.data, base.width, base.height).hashes;

    expect(hashVariants).toHaveLength(8);
    expect(dctVariants).toHaveLength(8);
    expect(hamming(hashVariants[0], baseHash.bits)).toBe(0);
    expect(hamming(dctVariants[0], baseHash.bits)).toBe(0);

    // Flipping bits and flipping coefficients are not bit-identical: the median moves when signs
    // change. The gap must stay far below the ~128 bits between two unrelated hashes.
    for (let i = 0; i < 8; i++) {
      expect(hamming(hashVariants[i], dctVariants[i]), `variant ${i}`).toBeLessThanOrEqual(32);
    }

    // Two bits of room: the filter runs over rows first, so rounding differs once they are swapped.
    const transposed = hashOf(transpose(base));
    expect(minDihedralHamming(baseHash.bits, transposed.bits)).toBeLessThanOrEqual(2);
  });

  it('gives quality 0 on flat uniform image and formats AssetPDQ tag', () => {
    const flat = new Uint8Array(128 * 128 * 3).fill(128);
    const res = computePdq(flat, 128, 128);
    expect(res.quality).toBe(0);
    expect(formatAssetPdq(res.bits, res.quality)).toMatch(/^[0-9a-f]{64}:q00$/);
  });
});
