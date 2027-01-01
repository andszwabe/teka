/**
 * Facebook ThreatExchange PDQ 256-bit perceptual hash + quality metric.
 *
 * Pipeline (matches the reference C++/Python `pdqhash` implementation):
 * 1. Convert RGB24 buffer to BT.601 luma: `Y = 0.299 * R + 0.587 * G + 0.114 * B`.
 * 2. Downscale to 64x64 using a 2-pass separable Jarosz tent filter
 *    (window size `floor((dim + 2*64 - 1) / (2*64))`) and center-sampled decimation.
 * 3. Compute the image-domain gradient quality score (0..100):
 *    `gradSum = sum(|trunc((b64[i,j] - b64[i+1,j]) * 100 / 255)|)` (vertical)
 *            + `sum(|trunc((b64[i,j] - b64[i,j+1]) * 100 / 255)|)` (horizontal);
 *    `quality = min(100, trunc(gradSum / 90))`.
 *    Note: This is the exact ThreatExchange `pdqImageDomainQualityMetric` formula
 *    used to produce `tests/fixtures/provenance/tests/fixtures/generated-images.ts` (qualities 100, 100, 100, 89).
 * 4. Compute 16x16 Type-II 2D DCT (frequencies 1..16, skipping DC) on the 64x64 luma matrix.
 * 5. Threshold each coefficient against the lower median (`sorted[127]`) and pack 256 bits
 *    into `Uint8Array(32)` in big-endian bit order (`bits[0]` MSB = coefficient `(15, 15)`).
 */

export interface PdqResult {
  bits: Uint8Array;
  quality: number;
}

const PDQ_DIM = 64;
const DCT_DIM = 16;
const HASH_BITS = 256;
const HASH_BYTES = 32;

const LUMA_R = 0.299;
const LUMA_G = 0.587;
const LUMA_B = 0.114;

/**
 * Precomputed 16x64 1D DCT-II basis matrix (rows u = 1..16, cols x = 0..63),
 * matching `DCT_matrix_scale = sqrt(2 / 64)` from ThreatExchange PDQ.
 */
const DCT_BASIS = (() => {
  const mat = new Float32Array(DCT_DIM * PDQ_DIM);
  const scale = Math.sqrt(2 / PDQ_DIM);
  const piOver2N = Math.PI / (2 * PDQ_DIM);
  for (let i = 0; i < DCT_DIM; i++) {
    const freq = i + 1;
    for (let j = 0; j < PDQ_DIM; j++) {
      mat[i * PDQ_DIM + j] = scale * Math.cos(piOver2N * freq * (2 * j + 1));
    }
  }
  return mat;
})();

/**
 * 256-entry popcount lookup table for fast Hamming distance.
 */
const POPCOUNT_LUT = (() => {
  const lut = new Uint8Array(256);
  for (let i = 1; i < 256; i++) {
    lut[i] = lut[i >> 1] + (i & 1);
  }
  return lut;
})();

interface DihedralSpec {
  readonly transpose: boolean;
  readonly flipX: boolean;
  readonly flipY: boolean;
}

/**
 * Eight dihedral symmetries matching `computeDihedral` in ThreatExchange PDQ:
 * 0: identity, 1: rot90 CW, 2: rot180, 3: rot270 CW,
 * 4: flipX (horizontal mirror), 5: flipY (vertical mirror),
 * 6: transpose (main diagonal), 7: anti-diagonal (rot180 + transpose).
 */
const DIHEDRAL_SPECS: readonly DihedralSpec[] = [
  { transpose: false, flipX: false, flipY: false },
  { transpose: true, flipX: true, flipY: false },
  { transpose: false, flipX: true, flipY: true },
  { transpose: true, flipX: false, flipY: true },
  { transpose: false, flipX: true, flipY: false },
  { transpose: false, flipX: false, flipY: true },
  { transpose: true, flipX: false, flipY: false },
  { transpose: true, flipX: true, flipY: true },
];

function computeJaroszFilterWindowSize(oldDim: number, newDim: number): number {
  return Math.floor((oldDim + 2 * newDim - 1) / (2 * newDim));
}

function box1DFloat(
  inVec: Float32Array,
  inStart: number,
  inStride: number,
  outVec: Float32Array,
  outStart: number,
  outStride: number,
  len: number,
  windowSize: number,
): void {
  if (windowSize <= 1 || len <= 1) {
    for (let i = 0; i < len; i++) {
      outVec[outStart + i * outStride] = inVec[inStart + i * inStride];
    }
    return;
  }

  const w = Math.min(windowSize, len);
  const half = Math.floor((w + 2) / 2);
  const phase1Nreps = half - 1;
  const phase2Nreps = w - half + 1;
  const phase3Nreps = len - w;
  const phase4Nreps = half - 1;

  let li = 0;
  let ri = 0;
  let oi = 0;
  let sum = 0;
  let currentWindowSize = 0;

  for (let i = 0; i < phase1Nreps && ri < len; i++) {
    sum += inVec[inStart + ri * inStride];
    currentWindowSize += 1;
    ri += 1;
  }

  for (let i = 0; i < phase2Nreps && ri < len; i++) {
    sum += inVec[inStart + ri * inStride];
    currentWindowSize += 1;
    ri += 1;
    outVec[outStart + oi * outStride] = sum / currentWindowSize;
    oi += 1;
  }

  for (let i = 0; i < phase3Nreps && ri < len; i++) {
    sum += inVec[inStart + ri * inStride];
    sum -= inVec[inStart + li * inStride];
    ri += 1;
    li += 1;
    outVec[outStart + oi * outStride] = sum / currentWindowSize;
    oi += 1;
  }

  for (let i = 0; i < phase4Nreps && oi < len; i++) {
    sum -= inVec[inStart + li * inStride];
    currentWindowSize -= 1;
    li += 1;
    outVec[outStart + oi * outStride] = currentWindowSize > 0 ? sum / currentWindowSize : 0;
    oi += 1;
  }

  while (oi < len) {
    outVec[outStart + oi * outStride] = currentWindowSize > 0 ? sum / currentWindowSize : 0;
    oi += 1;
  }
}

function boxAlongRows(
  inp: Float32Array,
  out: Float32Array,
  rows: number,
  cols: number,
  windowSize: number,
): void {
  for (let i = 0; i < rows; i++) {
    const rowStart = i * cols;
    box1DFloat(inp, rowStart, 1, out, rowStart, 1, cols, windowSize);
  }
}

function boxAlongCols(
  inp: Float32Array,
  out: Float32Array,
  rows: number,
  cols: number,
  windowSize: number,
): void {
  for (let j = 0; j < cols; j++) {
    box1DFloat(inp, j, cols, out, j, cols, rows, windowSize);
  }
}

function jaroszFilterFloat(
  buf1: Float32Array,
  buf2: Float32Array,
  rows: number,
  cols: number,
  rowWindowSize: number,
  colWindowSize: number,
): void {
  boxAlongRows(buf1, buf2, rows, cols, colWindowSize);
  boxAlongCols(buf2, buf1, rows, cols, rowWindowSize);
  boxAlongRows(buf1, buf2, rows, cols, colWindowSize);
  boxAlongCols(buf2, buf1, rows, cols, rowWindowSize);
}

function downsample64x64Luma(rgb: Uint8Array, width: number, height: number): Float32Array {
  const pixelCount = width * height;
  const buf1 = new Float32Array(pixelCount);
  const buf2 = new Float32Array(pixelCount);

  for (let i = 0, p = 0; i < pixelCount; i++, p += 3) {
    buf1[i] = LUMA_R * rgb[p] + LUMA_G * rgb[p + 1] + LUMA_B * rgb[p + 2];
  }

  const rowWindowSize = computeJaroszFilterWindowSize(height, PDQ_DIM);
  const colWindowSize = computeJaroszFilterWindowSize(width, PDQ_DIM);
  jaroszFilterFloat(buf1, buf2, height, width, rowWindowSize, colWindowSize);

  const b64 = new Float32Array(PDQ_DIM * PDQ_DIM);
  for (let i = 0; i < PDQ_DIM; i++) {
    const ini = Math.floor(((i + 0.5) * height) / PDQ_DIM);
    const rowOffset = ini * width;
    for (let j = 0; j < PDQ_DIM; j++) {
      const inj = Math.floor(((j + 0.5) * width) / PDQ_DIM);
      b64[i * PDQ_DIM + j] = buf1[rowOffset + inj];
    }
  }
  return b64;
}

function computeQualityFrom64x64(b64: Float32Array): number {
  let gradientSum = 0;

  for (let i = 0; i < PDQ_DIM - 1; i++) {
    const row = i * PDQ_DIM;
    const nextRow = (i + 1) * PDQ_DIM;
    for (let j = 0; j < PDQ_DIM; j++) {
      const u = b64[row + j];
      const v = b64[nextRow + j];
      const d = Math.trunc(((u - v) * 100) / 255);
      gradientSum += Math.abs(d);
    }
  }

  for (let i = 0; i < PDQ_DIM; i++) {
    const row = i * PDQ_DIM;
    for (let j = 0; j < PDQ_DIM - 1; j++) {
      const u = b64[row + j];
      const v = b64[row + j + 1];
      const d = Math.trunc(((u - v) * 100) / 255);
      gradientSum += Math.abs(d);
    }
  }

  const quality = Math.trunc(gradientSum / 90);
  return quality > 100 ? 100 : quality;
}

function compute16x16Dct(b64: Float32Array): Float32Array {
  const temp = new Float32Array(DCT_DIM * PDQ_DIM);
  for (let i = 0; i < DCT_DIM; i++) {
    const dRow = i * PDQ_DIM;
    const tRow = i * PDQ_DIM;
    for (let j = 0; j < PDQ_DIM; j++) {
      let sum = 0;
      for (let k = 0; k < PDQ_DIM; k++) {
        sum += DCT_BASIS[dRow + k] * b64[k * PDQ_DIM + j];
      }
      temp[tRow + j] = sum;
    }
  }

  const dct = new Float32Array(DCT_DIM * DCT_DIM);
  for (let i = 0; i < DCT_DIM; i++) {
    const tRow = i * PDQ_DIM;
    const outRow = i * DCT_DIM;
    for (let j = 0; j < DCT_DIM; j++) {
      const dCol = j * PDQ_DIM;
      let sum = 0;
      for (let k = 0; k < PDQ_DIM; k++) {
        sum += temp[tRow + k] * DCT_BASIS[dCol + k];
      }
      dct[outRow + j] = sum;
    }
  }
  return dct;
}

function quantizeDctToBits(dct: Float32Array): Uint8Array {
  const sorted = Float32Array.from(dct).sort();
  // Lower median matching ThreatExchange Torben median on 256 elements (0-indexed 127)
  const median = sorted[127];

  const bits = new Uint8Array(HASH_BYTES);
  for (let k = 0; k < HASH_BITS; k++) {
    if (dct[k] > median) {
      // Bit k maps to position (255 - k) in big-endian byte layout to match PDQ hex output
      const rev = 255 - k;
      bits[rev >> 3] |= 1 << (7 - (rev & 7));
    }
  }
  return bits;
}

function assertValidRgbInput(rgb: Uint8Array, width: number, height: number): void {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(`Invalid image dimensions (${width}x${height}); expected positive integers.`);
  }
  const expectedLength = width * height * 3;
  if (rgb.length < expectedLength) {
    throw new RangeError(
      `RGB buffer too small (${rgb.length} bytes) for ${width}x${height} RGB24 image (need ${expectedLength}).`,
    );
  }
}

function assertValidHashBuffer(bits: Uint8Array, label = 'hash'): void {
  if (bits.length !== HASH_BYTES) {
    throw new RangeError(`Invalid PDQ ${label} length (${bits.length} bytes); expected ${HASH_BYTES}.`);
  }
}

function getDctBit(bits: Uint8Array, i: number, j: number): number {
  const rev = 255 - (i * DCT_DIM + j);
  return (bits[rev >> 3] >> (7 - (rev & 7))) & 1;
}

function setDctBit(bits: Uint8Array, i: number, j: number, value: number): void {
  if (value === 0) return;
  const rev = 255 - (i * DCT_DIM + j);
  bits[rev >> 3] |= 1 << (7 - (rev & 7));
}

/**
 * Computes the 256-bit PDQ perceptual hash and quality score (0..100) from an RGB24 pixel buffer.
 */
export function computePdq(rgb: Uint8Array, width: number, height: number): PdqResult {
  assertValidRgbInput(rgb, width, height);
  const b64 = downsample64x64Luma(rgb, width, height);
  const quality = computeQualityFrom64x64(b64);
  const dct = compute16x16Dct(b64);
  const bits = quantizeDctToBits(dct);
  return { bits, quality };
}

/**
 * Computes all 8 DCT-domain dihedral hashes directly from the unquantized 16x16 DCT matrix,
 * avoiding any sign-flip bias around the median for rotated/mirrored variants.
 */
export function computePdqDihedral(
  rgb: Uint8Array,
  width: number,
  height: number,
): { hashes: Uint8Array[]; quality: number } {
  assertValidRgbInput(rgb, width, height);
  const b64 = downsample64x64Luma(rgb, width, height);
  const quality = computeQualityFrom64x64(b64);
  const dct = compute16x16Dct(b64);

  const hashes = DIHEDRAL_SPECS.map((spec) => {
    const transformed = new Float32Array(HASH_BITS);
    for (let i = 0; i < DCT_DIM; i++) {
      for (let j = 0; j < DCT_DIM; j++) {
        const si = spec.transpose ? j : i;
        const sj = spec.transpose ? i : j;
        let coeff = dct[si * DCT_DIM + sj];
        if (spec.flipX && (j & 1) === 0) coeff = -coeff;
        if (spec.flipY && (i & 1) === 0) coeff = -coeff;
        transformed[i * DCT_DIM + j] = coeff;
      }
    }
    return quantizeDctToBits(transformed);
  });

  return { hashes, quality };
}

/**
 * Bitwise Hamming distance between two 256-bit (32-byte) PDQ hashes.
 */
export function hamming(a: Uint8Array, b: Uint8Array): number {
  assertValidHashBuffer(a, 'a');
  assertValidHashBuffer(b, 'b');
  let distance = 0;
  for (let i = 0; i < HASH_BYTES; i++) {
    distance += POPCOUNT_LUT[a[i] ^ b[i]];
  }
  return distance;
}

/**
 * Produces the 8 dihedral symmetries (identity, 3 rotations, 4 mirror+rotations)
 * directly in hash bit-space from a 32-byte PDQ hash.
 */
export function dihedral(bits: Uint8Array): Uint8Array[] {
  assertValidHashBuffer(bits, 'bits');
  return DIHEDRAL_SPECS.map((spec) => {
    const out = new Uint8Array(HASH_BYTES);
    for (let i = 0; i < DCT_DIM; i++) {
      for (let j = 0; j < DCT_DIM; j++) {
        const si = spec.transpose ? j : i;
        const sj = spec.transpose ? i : j;
        let bit = getDctBit(bits, si, sj);
        let negate = false;
        if (spec.flipX && (j & 1) === 0) negate = !negate;
        if (spec.flipY && (i & 1) === 0) negate = !negate;
        if (negate) bit ^= 1;
        setDctBit(out, i, j, bit);
      }
    }
    return out;
  });
}

/**
 * Minimum Hamming distance across all 8 dihedral symmetries of `a` against `b`.
 */
export function minDihedralHamming(a: Uint8Array, b: Uint8Array): number {
  const variants = dihedral(a);
  let best = HASH_BITS;
  for (const variant of variants) {
    const d = hamming(variant, b);
    if (d < best) {
      best = d;
      if (best === 0) return 0;
    }
  }
  return best;
}

/** Minimum distance over the four symmetries that swap width and height (90°/270° turns). */
export function minQuarterTurnHamming(a: Uint8Array, b: Uint8Array): number {
  const variants = dihedral(a).filter((_, index) => DIHEDRAL_SPECS[index].transpose);
  return Math.min(...variants.map((variant) => hamming(variant, b)));
}

export function pdqToHex(bits: Uint8Array): string {
  assertValidHashBuffer(bits, 'bits');
  return Buffer.from(bits).toString('hex');
}

export function hexToPdq(hex: string): Uint8Array {
  const cleaned = hex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleaned)) {
    throw new RangeError(`Invalid PDQ hex string (expected 64 hex chars, got length ${cleaned.length}).`);
  }
  return new Uint8Array(Buffer.from(cleaned, 'hex'));
}

export function formatAssetPdq(bits: Uint8Array, quality: number): string {
  const clampedQuality = Math.max(0, Math.min(100, Math.round(quality)));
  return `${pdqToHex(bits)}:q${String(clampedQuality).padStart(2, '0')}`;
}
