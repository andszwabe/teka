import { describe, expect, it } from 'vitest';
import {
  findPagePictures,
  pictureCorners,
  picturesAt,
  type Matrix,
  type PictureOps,
} from '../../src/shared/pdf-pictures';

// The numbers are arbitrary: the module takes the table from its caller.
const OPS: PictureOps = {
  save: 1,
  restore: 2,
  transform: 3,
  paintFormXObjectBegin: 4,
  paintFormXObjectEnd: 5,
  beginAnnotation: 6,
  endAnnotation: 7,
  paintImageXObject: 8,
  paintInlineImageXObject: 9,
  paintImageXObjectRepeat: 10,
  paintInlineImageXObjectGroup: 11,
  paintImageMaskXObject: 12,
  paintImageMaskXObjectGroup: 13,
  paintImageMaskXObjectRepeat: 14,
  paintSolidColorImageMask: 15,
};

type Step = [number, unknown[]?];

const find = (...steps: Step[]) =>
  findPagePictures({ fnArray: steps.map((s) => s[0]), argsArray: steps.map((s) => s[1] ?? null) }, OPS);

const draw = (name: string, matrix: Matrix): Step[] => [
  [OPS.save],
  [OPS.transform, [...matrix]],
  [OPS.paintImageXObject, [name, 10, 10]],
  [OPS.restore],
];

/** A 200 × 300 page at a given zoom and rotation, as PDF.js builds `viewport.transform`. */
const viewport = (scale: number, rotation: 0 | 90 | 180 | 270 = 0): Matrix => {
  const s = scale;
  if (rotation === 90) return [0, s, s, 0, 0, 0];
  if (rotation === 180) return [-s, 0, 0, s, 200 * s, 0];
  if (rotation === 270) return [0, -s, -s, 0, 300 * s, 200 * s];
  return [s, 0, 0, -s, 0, 300 * s];
};

describe('pictures on a PDF page', () => {
  it('places a picture on screen at several zoom levels', () => {
    const { pictures } = find(...draw('a', [100, 0, 0, 50, 20, 30]));
    for (const zoom of [0.5, 1, 4]) {
      expect(pictureCorners(pictures[0], viewport(zoom))).toEqual(
        [
          [20, 270],
          [120, 270],
          [120, 220],
          [20, 220],
        ].map(([x, y]) => [x * zoom, y * zoom]),
      );
    }
  });

  it('follows the page rotation', () => {
    const { pictures } = find(...draw('a', [100, 0, 0, 50, 20, 30]));
    // The middle of the picture is (70, 55) on the page.
    const middles = { 0: [70, 245], 90: [55, 70], 180: [130, 55], 270: [245, 130] } as const;
    for (const rotation of [0, 90, 180, 270] as const) {
      expect(picturesAt(pictures, viewport(1, rotation), middles[rotation])).toHaveLength(1);
      expect(picturesAt(pictures, viewport(1, rotation), [1, 1])).toHaveLength(0);
    }
  });

  it('offers overlapping pictures topmost first', () => {
    const { pictures } = find(
      ...draw('under', [100, 0, 0, 100, 0, 0]),
      ...draw('over', [100, 0, 0, 100, 50, 50]),
    );
    const hits = picturesAt(pictures, viewport(1), [75, 225]);
    expect(hits.map((p) => p.objectId)).toEqual(['over', 'under']);
    expect(picturesAt(pictures, viewport(1), [25, 275]).map((p) => p.objectId)).toEqual(['under']);
  });

  it('hits a turned picture by its real shape, not its bounding box', () => {
    const { pictures } = find(...draw('diamond', [50, 50, -50, 50, 100, 100]));
    expect(picturesAt(pictures, viewport(1), [100, 150])).toHaveLength(1);
    expect(picturesAt(pictures, viewport(1), [55, 195])).toHaveLength(0);
  });

  it('applies a form transform and drops it again afterwards', () => {
    const { pictures } = find(
      [OPS.paintFormXObjectBegin, [[2, 0, 0, 2, 10, 10], null]],
      ...draw('inside', [10, 0, 0, 10, 0, 0]),
      [OPS.paintFormXObjectEnd],
      ...draw('outside', [10, 0, 0, 10, 0, 0]),
    );
    expect(pictures.map((p) => p.matrix)).toEqual([
      [20, 0, 0, 20, 10, 10],
      [10, 0, 0, 10, 0, 0],
    ]);
  });

  it('counts what cannot be picked instead of dropping it', () => {
    const found = find(
      ...draw('flat', [0, 0, 0, 10, 0, 0]),
      [OPS.paintImageXObjectRepeat, ['r', 1, 1, new Float32Array([0, 0, 5, 5])]],
      [OPS.paintImageMaskXObject, [{}]],
      [OPS.paintInlineImageXObjectGroup, [{}, [{}, {}, {}]]],
    );
    expect(found.pictures).toHaveLength(0);
    expect(found.unsupported).toBe(7);
  });
});
