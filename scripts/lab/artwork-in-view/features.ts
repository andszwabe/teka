/**
 * Local features and homography through the installed `opencv-wasm`.
 *
 * The library object has its own `then`: it must never be returned from, or awaited in, an `async`
 * function (see opencv-probe.mjs). Everything here is therefore synchronous.
 */
import { createRequire } from 'node:module';
import type { Point } from '../../dataset/labels';
import { project } from '../../dataset/rooms';
import type { Grey } from './matching';

export type Detector = 'orb' | 'akaze';

interface Deletable {
  delete(): void;
}
interface Mat extends Deletable {
  rows: number;
  data: Uint8Array;
  data64F: Float64Array;
  empty(): boolean;
}
interface List<T> extends Deletable {
  size(): number;
  get(index: number): T;
}
interface Match {
  queryIdx: number;
  trainIdx: number;
  distance: number;
}
interface Extractor extends Deletable {
  detectAndCompute(image: Mat, mask: Mat, keys: List<{ pt: { x: number; y: number } }>, out: Mat): void;
}
interface Cv {
  CV_8UC1: number;
  CV_32FC2: number;
  NORM_HAMMING: number;
  RANSAC: number;
  Mat: new () => Mat;
  ORB: new (features: number) => Extractor;
  AKAZE: new () => Extractor;
  KeyPointVector: new () => List<{ pt: { x: number; y: number } }>;
  BFMatcher: new (norm: number, crossCheck: boolean) => Deletable & {
    knnMatch(query: Mat, train: Mat, out: List<List<Match> & Deletable>, k: number): void;
  };
  DMatchVectorVector: new () => List<List<Match> & Deletable>;
  matFromArray(rows: number, cols: number, type: number, data: ArrayLike<number>): Mat;
  findHomography(from: Mat, to: Mat, method: number, threshold: number, mask: Mat): Mat;
}

let library: { cv: Cv } | null = null;
const load = (): { cv: Cv } =>
  (library ??= { cv: (createRequire(import.meta.url)('opencv-wasm') as { cv: Cv }).cv });

export interface Features {
  points: Point[];
  descriptors: Mat;
  width: number;
  height: number;
}

export function extract(image: Grey, detector: Detector, limit: number): Features {
  const { cv } = load();
  const source = cv.matFromArray(image.height, image.width, cv.CV_8UC1, image.data);
  const extractor = detector === 'orb' ? new cv.ORB(limit) : new cv.AKAZE();
  const mask = new cv.Mat();
  const keys = new cv.KeyPointVector();
  const descriptors = new cv.Mat();
  try {
    extractor.detectAndCompute(source, mask, keys, descriptors);
    const points: Point[] = [];
    for (let at = 0; at < keys.size(); at += 1) {
      const { x, y } = keys.get(at).pt;
      points.push([x, y]);
    }
    return { points, descriptors, width: image.width, height: image.height };
  } finally {
    source.delete();
    extractor.delete();
    mask.delete();
    keys.delete();
  }
}

export const release = (features: Features): void => features.descriptors.delete();

/** Where the work's four corners fall in the view, or null when no consistent placement is found. */
export function locate(
  work: Features,
  view: Features,
): { corners: Point[]; inliers: number; inlierRatio: number } | null {
  const { cv } = load();
  if (work.descriptors.rows < 8 || view.descriptors.rows < 8) return null;
  const matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
  const matches = new cv.DMatchVectorVector();
  const from: number[] = [];
  const to: number[] = [];
  try {
    matcher.knnMatch(work.descriptors, view.descriptors, matches, 2);
    for (let at = 0; at < matches.size(); at += 1) {
      const pair = matches.get(at);
      if (pair.size() >= 2) {
        const best = pair.get(0);
        if (best.distance < 0.8 * pair.get(1).distance) {
          from.push(...work.points[best.queryIdx]);
          to.push(...view.points[best.trainIdx]);
        }
      }
      pair.delete();
    }
  } finally {
    matcher.delete();
    matches.delete();
  }
  const good = from.length / 2;
  if (good < 8) return null;
  const source = cv.matFromArray(good, 1, cv.CV_32FC2, from);
  const target = cv.matFromArray(good, 1, cv.CV_32FC2, to);
  const mask = new cv.Mat();
  const found = cv.findHomography(source, target, cv.RANSAC, 4, mask);
  try {
    if (found.empty()) return null;
    const h = Array.from(found.data64F);
    let inliers = 0;
    for (let at = 0; at < mask.rows; at += 1) if (mask.data[at]) inliers += 1;
    const corners = (
      [
        [0, 0],
        [work.width, 0],
        [work.width, work.height],
        [0, work.height],
      ] as Point[]
    ).map(([x, y]) => project(h, x, y));
    if (corners.some((point) => !point.every(Number.isFinite))) return null;
    return { corners, inliers, inlierRatio: inliers / good };
  } finally {
    source.delete();
    target.delete();
    mask.delete();
    found.delete();
  }
}
