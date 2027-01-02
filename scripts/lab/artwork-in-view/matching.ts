/**
 * The parts of the artwork-in-view experiment that need no image library: geometry, the picture
 * check, the decision to suggest or stay quiet, and the counting. The numbers here are settings of an
 * experiment, not product thresholds.
 */
import type { Point } from '../../dataset/labels';
import { homography, project } from '../../dataset/rooms';

export interface Grey {
  data: Uint8Array;
  width: number;
  height: number;
}

export const RULES = {
  minInliers: 12,
  minInlierRatio: 0.3,
  /** Correlation between the work and what the view shows at the place found. */
  minLikeness: 0.45,
  /** Share of the view the found shape must cover. */
  minAreaShare: 0.001,
  /** Two suggestions overlapping this much claim the same place. */
  sameplaceOverlap: 0.4,
  /** The better of two claims must beat the other by this factor, or both are dropped. */
  clearlyBetter: 1.6,
} as const;

export interface Candidate {
  workId: string;
  /** In view pixels: top left, top right, bottom right, bottom left of the work. */
  corners: Point[];
  inliers: number;
  inlierRatio: number;
  likeness: number;
}

export const signedArea = (points: readonly Point[]): number =>
  points.reduce((sum, [x, y], at) => {
    const [nextX, nextY] = points[(at + 1) % points.length];
    return sum + (x * nextY - nextX * y) / 2;
  }, 0);

/** Convex and turning the same way as the work itself, so neither folded nor mirrored. */
export function isUprightQuad(corners: readonly Point[]): boolean {
  return corners.every(([x, y], at) => {
    const [bx, by] = corners[(at + 1) % 4];
    const [cx, cy] = corners[(at + 2) % 4];
    return (bx - x) * (cy - by) - (by - y) * (cx - bx) > 0;
  });
}

/** The part of `subject` inside the convex shape `clip`; both turn the positive way. */
function clipTo(subject: Point[], clip: readonly Point[]): Point[] {
  return clip.reduce((kept, [ax, ay], at) => {
    const [bx, by] = clip[(at + 1) % clip.length];
    const side = ([x, y]: Point): number => (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    return kept.flatMap((point, index) => {
      const next = kept[(index + 1) % kept.length];
      const here = side(point);
      const there = side(next);
      const out: Point[] = here >= 0 ? [point] : [];
      if (here >= 0 !== there >= 0) {
        const t = here / (here - there);
        out.push([point[0] + t * (next[0] - point[0]), point[1] + t * (next[1] - point[1])]);
      }
      return out;
    });
  }, subject);
}

/** Intersection over union of two convex quadrilaterals, in either turning direction. */
export function overlap(first: readonly Point[], second: readonly Point[]): number {
  const turn = (q: readonly Point[]): Point[] => (signedArea(q) < 0 ? [...q].reverse() : [...q]);
  const a = turn(first);
  const b = turn(second);
  const shared = Math.abs(signedArea(clipTo(a, b)));
  const union = signedArea(a) + signedArea(b) - shared;
  return union > 0 ? shared / union : 0;
}

/**
 * Normalised correlation between `work` (a small picture of the whole work) and the view sampled at
 * the same places through `corners`. Places outside the view are left out; with under half of the
 * work inside, the answer is 0.
 */
export function likeness(work: Grey, view: Grey, corners: readonly Point[]): number {
  const { width: w, height: h } = work;
  const map = homography(
    [
      [0, 0],
      [w, 0],
      [w, h],
      [0, h],
    ],
    corners,
  );
  let n = 0;
  let sa = 0;
  let sb = 0;
  let saa = 0;
  let sbb = 0;
  let sab = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const [vx, vy] = project(map, x + 0.5, y + 0.5);
      if (!(vx >= 0 && vy >= 0 && vx < view.width && vy < view.height)) continue;
      const a = work.data[y * w + x];
      const b = view.data[Math.floor(vy) * view.width + Math.floor(vx)];
      n += 1;
      sa += a;
      sb += b;
      saa += a * a;
      sbb += b * b;
      sab += a * b;
    }
  }
  if (n < (w * h) / 2) return 0;
  const spread = Math.sqrt((saa - (sa * sa) / n) * (sbb - (sb * sb) / n));
  return spread > 0 ? (sab - (sa * sb) / n) / spread : 0;
}

const strength = (c: Candidate): number => c.inliers * Math.max(0, c.likeness);

/** What is worth suggesting. Doubt means no suggestion. */
export function decide(
  candidates: readonly Candidate[],
  view: { width: number; height: number },
): Candidate[] {
  const sound = candidates.filter(
    (c) =>
      c.inliers >= RULES.minInliers &&
      c.inlierRatio >= RULES.minInlierRatio &&
      c.likeness >= RULES.minLikeness &&
      isUprightQuad(c.corners) &&
      signedArea(c.corners) >= RULES.minAreaShare * view.width * view.height,
  );
  return sound.filter((c) =>
    sound.every(
      (other) =>
        other === c ||
        overlap(c.corners, other.corners) < RULES.sameplaceOverlap ||
        strength(c) >= RULES.clearlyBetter * strength(other),
    ),
  );
}

/** A work the labels say is in a view. */
export interface Truth {
  workId: string;
  corners: Point[];
  visibleFraction: number;
  /** Width in pixels when the view's long side is 1,400, so every size is judged on one set. */
  widthAt1400: number;
  flat: boolean;
}

export interface ViewResult {
  view: string;
  kind: string;
  truth: Truth[];
  suggestions: Array<{ workId: string; corners: Point[]; inliers: number; likeness: number }>;
}

export type Verdict = 'correct' | 'wrong-place' | 'not-there';

export function verdictOf(
  suggestion: { workId: string; corners: readonly Point[] },
  truth: readonly Truth[],
): Verdict {
  const same = truth.filter((t) => t.workId === suggestion.workId);
  if (same.length === 0) return 'not-there';
  return same.some((t) => overlap(t.corners, suggestion.corners) >= 0.5) ? 'correct' : 'wrong-place';
}

export interface Rate {
  hit: number;
  of: number;
  /** null when there is nothing to count. */
  share: number | null;
}

const rate = (hit: number, of: number): Rate => ({ hit, of, share: of ? hit / of : null });

/** The groups of works recall is reported for. A work may fall in several. */
const STRATA: Record<string, (t: Truth) => boolean> = {
  target: (t) => !t.flat && t.widthAt1400 >= 150 && t.visibleFraction >= 0.5,
  flat: (t) => t.flat,
  tiny: (t) => t.widthAt1400 < 150,
  'mostly-hidden': (t) => t.visibleFraction < 0.5,
  all: () => true,
};

export function score(results: readonly ViewResult[]): {
  precision: Rate;
  rightWork: Rate;
  recall: Record<string, Rate>;
  byKind: Record<string, { precision: Rate; targetRecall: Rate }>;
} {
  const count = (set: readonly ViewResult[]) => {
    const verdicts = set.flatMap((r) => r.suggestions.map((s) => verdictOf(s, r.truth)));
    const recall = Object.fromEntries(
      Object.entries(STRATA).map(([name, belongs]) => {
        const wanted = set.flatMap((r) =>
          r.truth.filter(belongs).map((t) => ({ t, suggestions: r.suggestions })),
        );
        const found = wanted.filter(({ t, suggestions }) =>
          suggestions.some((s) => s.workId === t.workId && overlap(t.corners, s.corners) >= 0.5),
        );
        return [name, rate(found.length, wanted.length)];
      }),
    );
    return {
      precision: rate(verdicts.filter((v) => v === 'correct').length, verdicts.length),
      rightWork: rate(verdicts.filter((v) => v !== 'not-there').length, verdicts.length),
      recall,
    };
  };
  const kinds = [...new Set(results.map((r) => r.kind))].sort();
  return {
    ...count(results),
    byKind: Object.fromEntries(
      kinds.map((kind) => {
        const part = count(results.filter((r) => r.kind === kind));
        return [kind, { precision: part.precision, targetRecall: part.recall.target }];
      }),
    ),
  };
}
