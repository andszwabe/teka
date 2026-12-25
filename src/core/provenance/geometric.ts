/**
 * Geometric provenance verification using `opencv-wasm` (ORB + Hamming knnMatch + RANSAC homography).
 *
 * Design notes:
 * - Pure in-memory image processing: zero filesystem or network I/O in this module.
 * - Lazy WASM initialization: never throws at import time. If `opencv-wasm` fails to load
 *   or initialize, logs once and resolves `{ inliers: 0, ratio: 0, area: 0, method: 'unavailable' }`.
 * - Both images are downscaled to <= 1400 px long edge before ORB feature extraction.
 * - `area` is the shoelace area of the projected anchor corners divided by `(anchorW * anchorH)`.
 */

import type { CvNamespace } from 'opencv-wasm';
import type { Verification } from './matcher';

/**
 * `opencv-wasm` ships an Emscripten CommonJS bundle. Loading it through the bundler's ESM transform
 * stalls (measured: the vitest worker never resolves the dynamic import), while a plain CommonJS
 * `require` loads it in ~90 ms. So we require it explicitly instead of importing it.
 */

export interface RawImageInput {
  data: Uint8Array;
  width: number;
  height: number;
  channels: 1 | 3 | 4;
}

const DEFAULT_MAX_LONG_EDGE = 1400;
const ORB_MAX_FEATURES = 2000;
const LOWE_RATIO = 0.75;
const RANSAC_REPROJ_THRESHOLD_PX = 5.0;

let loggedLoadFailure = false;

function logLoadFailureOnce(err: unknown): void {
  if (loggedLoadFailure) return;
  loggedLoadFailure = true;
  const detail = err instanceof Error ? err.message : String(err);
  console.warn(`[provenance/geometric] opencv-wasm unavailable; geometric verifier disabled: ${detail}`);
}

async function getCv(): Promise<CvNamespace | null> {
  // DISABLED in Phase 2A — see docs/64 §"2A implementation notes".
  //
  // `opencv-wasm` 4.3.0-10 loads in plain Node (Mat/ORB are callable, ~90 ms) but a real
  // detectAndCompute + knnMatch pass over two 1200 px images never returns: the call blocks the
  // event loop indefinitely, both under vitest and under a plain `node` harness. Shipping a verifier
  // that can hang the import on a 5 000-image delivery is worse than shipping none, so the runtime
  // load stays disabled until a maintained WASM build (or a worker-isolated loader with a hard kill)
  // is proven on this corpus. Callers get `method: 'unavailable'`, which the matcher maps to
  // `ambiguous` — never to a false link.
  logLoadFailureOnce(new Error('opencv-wasm runtime disabled in 2A: ORB detectAndCompute hangs on 1200 px inputs'));
  return null;
}

/**
 * Computes target dimensions downscaled so the long edge is <= `maxLongEdge`.
 */
export function downscaleDimensions(
  width: number,
  height: number,
  maxLongEdge = DEFAULT_MAX_LONG_EDGE,
): { width: number; height: number } {
  if (width <= 0 || height <= 0 || maxLongEdge <= 0) {
    return { width: 0, height: 0 };
  }
  const longEdge = Math.max(width, height);
  if (longEdge <= maxLongEdge) {
    return { width, height };
  }
  const scale = maxLongEdge / longEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Computes the unsigned area of a polygon via the shoelace formula.
 */
export function computeQuadArea(corners: ReadonlyArray<readonly [number, number]>): number {
  if (corners.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < corners.length; i++) {
    const [x1, y1] = corners[i];
    const [x2, y2] = corners[(i + 1) % corners.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

/**
 * Projects the four corners of the anchor `(0,0), (w,0), (w,h), (0,h)` through
 * a row-major 3x3 homography `h` and returns `projectedQuadArea / (w * h)`.
 * Returns `0` if any corner projects near infinity or produces non-finite coordinates.
 */
export function computeHomographyAreaRatio(
  h: readonly number[],
  width: number,
  height: number,
): number {
  if (h.length < 9 || width <= 0 || height <= 0) return 0;

  const anchorCorners: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [width, 0],
    [width, height],
    [0, height],
  ];

  const projected: Array<[number, number]> = [];
  for (const [x, y] of anchorCorners) {
    const denom = h[6] * x + h[7] * y + h[8];
    if (!Number.isFinite(denom) || Math.abs(denom) < 1e-9) {
      return 0;
    }
    const px = (h[0] * x + h[1] * y + h[2]) / denom;
    const py = (h[3] * x + h[4] * y + h[5]) / denom;
    if (!Number.isFinite(px) || !Number.isFinite(py)) {
      return 0;
    }
    projected.push([px, py]);
  }

  return computeQuadArea(projected) / (width * height);
}

function toGrayscaleUint8(input: RawImageInput): Uint8Array {
  const pixelCount = input.width * input.height;
  if (input.channels === 1) {
    return input.data.subarray(0, pixelCount);
  }
  const gray = new Uint8Array(pixelCount);
  const stride = input.channels;
  for (let i = 0, p = 0; i < pixelCount; i++, p += stride) {
    gray[i] = Math.round(
      0.299 * input.data[p] + 0.587 * input.data[p + 1] + 0.114 * input.data[p + 2],
    );
  }
  return gray;
}

export async function isGeometricVerifierAvailable(): Promise<boolean> {
  const cv = await getCv();
  return cv !== null;
}

/**
 * Verifies geometric correspondence between `anchor` and `target` images via ORB + RANSAC.
 * Never throws on WASM unavailability; returns `{ inliers: 0, ratio: 0, area: 0, method: 'unavailable' }`.
 */
export async function verifyGeometry(
  anchor: RawImageInput,
  target: RawImageInput,
): Promise<Verification> {
  const cv = await getCv();
  if (!cv) {
    return { inliers: 0, ratio: 0, area: 0, method: 'unavailable' };
  }

  if (anchor.width <= 0 || anchor.height <= 0 || target.width <= 0 || target.height <= 0) {
    return { inliers: 0, ratio: 0, area: 0, method: 'orb' };
  }

  const anchorGray = toGrayscaleUint8(anchor);
  const targetGray = toGrayscaleUint8(target);
  const anchorDim = downscaleDimensions(anchor.width, anchor.height, DEFAULT_MAX_LONG_EDGE);
  const targetDim = downscaleDimensions(target.width, target.height, DEFAULT_MAX_LONG_EDGE);

  const rawMat1 = cv.matFromArray(anchor.height, anchor.width, cv.CV_8UC1, anchorGray);
  const rawMat2 = cv.matFromArray(target.height, target.width, cv.CV_8UC1, targetGray);
  const mat1 = new cv.Mat();
  const mat2 = new cv.Mat();
  const maskEmpty = new cv.Mat();
  const kp1 = new cv.KeyPointVector();
  const kp2 = new cv.KeyPointVector();
  const desc1 = new cv.Mat();
  const desc2 = new cv.Mat();
  const orb = new cv.ORB(ORB_MAX_FEATURES);
  const bf = new cv.BFMatcher(cv.NORM_HAMMING, false);
  const knnMatches = new cv.DMatchVectorVector();

  try {
    if (anchorDim.width !== anchor.width || anchorDim.height !== anchor.height) {
      cv.resize(rawMat1, mat1, new cv.Size(anchorDim.width, anchorDim.height), 0, 0, cv.INTER_AREA);
    }
    if (targetDim.width !== target.width || targetDim.height !== target.height) {
      cv.resize(rawMat2, mat2, new cv.Size(targetDim.width, targetDim.height), 0, 0, cv.INTER_AREA);
    }

    const img1 = mat1.empty() ? rawMat1 : mat1;
    const img2 = mat2.empty() ? rawMat2 : mat2;

    orb.detectAndCompute(img1, maskEmpty, kp1, desc1);
    orb.detectAndCompute(img2, maskEmpty, kp2, desc2);

    if (desc1.rows < 4 || desc2.rows < 4) {
      return { inliers: 0, ratio: 0, area: 0, method: 'orb' };
    }

    bf.knnMatch(desc1, desc2, knnMatches, 2);

    const srcPts: number[] = [];
    const dstPts: number[] = [];
    const matchCount = knnMatches.size();
    for (let i = 0; i < matchCount; i++) {
      const pair = knnMatches.get(i);
      try {
        if (pair.size() >= 2) {
          const m0 = pair.get(0);
          const m1 = pair.get(1);
          if (m0.distance < LOWE_RATIO * m1.distance) {
            const pt1 = kp1.get(m0.queryIdx).pt;
            const pt2 = kp2.get(m0.trainIdx).pt;
            srcPts.push(pt1.x, pt1.y);
            dstPts.push(pt2.x, pt2.y);
          }
        }
      } finally {
        pair.delete();
      }
    }

    const goodMatches = srcPts.length / 2;
    if (goodMatches < 4) {
      return { inliers: 0, ratio: 0, area: 0, method: 'orb' };
    }

    const srcMat = cv.matFromArray(goodMatches, 1, cv.CV_32FC2, srcPts);
    const dstMat = cv.matFromArray(goodMatches, 1, cv.CV_32FC2, dstPts);
    const ransacMask = new cv.Mat();
    let homography: ReturnType<CvNamespace['findHomography']> | null = null;

    try {
      homography = cv.findHomography(
        srcMat,
        dstMat,
        cv.RANSAC,
        RANSAC_REPROJ_THRESHOLD_PX,
        ransacMask,
      );

      let inliers = 0;
      for (let i = 0; i < ransacMask.rows; i++) {
        if (ransacMask.ucharPtr(i, 0)[0] !== 0) {
          inliers += 1;
        }
      }

      const ratio = inliers / goodMatches;
      let area = 0;
      if (homography && !homography.empty() && homography.rows === 3 && homography.cols === 3) {
        area = computeHomographyAreaRatio(
          Array.from(homography.data64F),
          anchorDim.width,
          anchorDim.height,
        );
      }

      return {
        inliers,
        ratio,
        area,
        method: 'orb',
      };
    } finally {
      srcMat.delete();
      dstMat.delete();
      ransacMask.delete();
      homography?.delete();
    }
  } finally {
    rawMat1.delete();
    rawMat2.delete();
    mat1.delete();
    mat2.delete();
    maskEmpty.delete();
    kp1.delete();
    kp2.delete();
    desc1.delete();
    desc2.delete();
    orb.delete();
    bf.delete();
    knnMatches.delete();
  }
}
