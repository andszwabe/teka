/**
 * Where the pictures sit on a PDF page, worked out from the page's drawing instructions. Pure: PDF.js
 * hands over its operator list and its `OPS` table, and nothing here imports it.
 *
 * Every picture is drawn into the unit square under the transform in force at that moment, so that
 * transform alone gives its place on the page, turned or skewed included. Clipping and transparency
 * are not followed: a picture that is cut off or covered by a shape still counts with its whole area.
 */

/** A PDF transform `[a, b, c, d, e, f]`: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Matrix = readonly [number, number, number, number, number, number];

export type Point = readonly [number, number];

export interface PageOperators {
  fnArray: ArrayLike<number>;
  argsArray: ArrayLike<unknown>;
}

/** The entries of PDF.js's `OPS` that matter here. */
export interface PictureOps {
  save: number;
  restore: number;
  transform: number;
  paintFormXObjectBegin: number;
  paintFormXObjectEnd: number;
  beginAnnotation: number;
  endAnnotation: number;
  paintImageXObject: number;
  paintInlineImageXObject: number;
  paintImageXObjectRepeat: number;
  paintInlineImageXObjectGroup: number;
  paintImageMaskXObject: number;
  paintImageMaskXObjectGroup: number;
  paintImageMaskXObjectRepeat: number;
  paintSolidColorImageMask: number;
  clip?: number;
  eoClip?: number;
  constructPath?: number;
}

/** An upright box `[x0, y0, x1, y1]`. */
export type Box = readonly [number, number, number, number];

/**
 * Pictures cut out of a scanned page are numbered from here, above any picture the file itself holds.
 */
export const REGION_INDEX = 1000;

export const pictureLabel = (index: number): string =>
  index >= REGION_INDEX ? `Cut-out ${index - REGION_INDEX + 1}` : `Picture ${index + 1}`;

/**
 * The transform that draws the unit square onto a box given in points from the top left of the page
 * as shown, so that a cut-out can be clicked and marked like any picture. `viewport` is PDF.js's
 * transform at scale 1.
 */
export function boxMatrix([a, b, c, d, e, f]: Matrix, [x0, y0, x1, y1]: Box): Matrix {
  const determinant = a * d - b * c;
  const back: Matrix = [
    d / determinant,
    -b / determinant,
    -c / determinant,
    a / determinant,
    (c * f - d * e) / determinant,
    (b * e - a * f) / determinant,
  ];
  return multiply(back, [x1 - x0, 0, 0, y1 - y0, x0, y0]);
}

export interface PagePicture {
  /** Place in the page's painting order; also tells two drawings of one picture apart. */
  order: number;
  /** PDF.js's name for the picture's data, or null when the data sits in the instruction itself. */
  objectId: string | null;
  /** Maps the unit square onto the page, in PDF user space. */
  matrix: Matrix;
  /** The box the picture is cut down to, in PDF user space. Absent when nothing cuts it. */
  clip?: Box;
}

export interface PagePictures {
  /** In painting order, so the last one is on top. */
  pictures: PagePicture[];
  /** Pictures seen on the page that cannot be picked. Always reported, never silently dropped. */
  unsupported: number;
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `inner` first, then `outer`. */
export function multiply(outer: Matrix, inner: Matrix): Matrix {
  const [a, b, c, d, e, f] = outer;
  const [g, h, i, j, k, l] = inner;
  return [
    a * g + c * h,
    b * g + d * h,
    a * i + c * j,
    b * i + d * j,
    a * k + c * l + e,
    b * k + d * l + f,
  ];
}

function applyMatrix([a, b, c, d, e, f]: Matrix, [x, y]: Point): Point {
  return [a * x + c * y + e, b * x + d * y + f];
}

/** The upright box around a box's corners after a transform. */
export function transformBox(matrix: Matrix, [x0, y0, x1, y1]: Box): Box {
  const corners = [
    applyMatrix(matrix, [x0, y0]),
    applyMatrix(matrix, [x1, y0]),
    applyMatrix(matrix, [x1, y1]),
    applyMatrix(matrix, [x0, y1]),
  ];
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Where two boxes overlap. Boxes that do not meet give one with no width or no height. */
export function intersectBoxes(a: Box, b: Box): Box {
  const x0 = Math.max(a[0], b[0]);
  const y0 = Math.max(a[1], b[1]);
  return [x0, y0, Math.max(x0, Math.min(a[2], b[2])), Math.max(y0, Math.min(a[3], b[3]))];
}

function asBox(value: unknown): Box | null {
  if (value === null || typeof value !== 'object') return null;
  const n = Array.from(value as ArrayLike<unknown>);
  return n.length === 4 && n.every((v) => typeof v === 'number' && Number.isFinite(v))
    ? (n as unknown as Box)
    : null;
}

function asMatrix(value: unknown): Matrix | null {
  if (value === null || typeof value !== 'object') return null;
  const numbers = Array.from(value as ArrayLike<unknown>);
  return numbers.length === 6 && numbers.every((n) => typeof n === 'number' && Number.isFinite(n))
    ? (numbers as unknown as Matrix)
    : null;
}

/** A picture with no area on the page has nothing to click. */
function hasArea([a, b, c, d]: Matrix): boolean {
  return Math.abs(a * d - b * c) > 1e-6;
}

export function findPagePictures(operators: PageOperators, ops: PictureOps): PagePictures {
  const pictures: PagePicture[] = [];
  let unsupported = 0;
  let current: Matrix = IDENTITY;
  // Clipping is followed as a box: the bounds of the clipping path, not its exact outline.
  let clip: Box | undefined;
  let clipNext = false;
  const saved: { matrix: Matrix; clip: Box | undefined }[] = [];
  const save = (): void => {
    saved.push({ matrix: current, clip });
  };
  const restore = (): void => {
    const state = saved.pop();
    current = state?.matrix ?? IDENTITY;
    clip = state?.clip;
  };
  const cut = (box: Box): void => {
    const placed = transformBox(current, box);
    clip = clip ? intersectBoxes(clip, placed) : placed;
  };

  for (let i = 0; i < operators.fnArray.length; i += 1) {
    const fn = operators.fnArray[i];
    const args = (operators.argsArray[i] ?? []) as unknown[];
    if (fn === ops.save) save();
    else if (fn === ops.restore || fn === ops.paintFormXObjectEnd || fn === ops.endAnnotation) {
      restore();
    } else if (fn === ops.transform) {
      const next = asMatrix(args);
      if (next) current = multiply(current, next);
    } else if (fn === ops.paintFormXObjectBegin) {
      save();
      const next = asMatrix(args[0]);
      if (next) current = multiply(current, next);
      const bounds = asBox(args[1]);
      if (bounds) cut(bounds);
    } else if (fn === ops.clip || fn === ops.eoClip) {
      clipNext = true;
    } else if (fn === ops.constructPath) {
      // The arguments end with the path's bounds.
      const bounds = clipNext ? asBox(args[2]) : null;
      clipNext = false;
      if (bounds) cut(bounds);
    } else if (fn === ops.beginAnnotation) {
      // Stamps and form fields are not pictures on the page; keep their transforms from leaking.
      save();
    } else if (fn === ops.paintImageXObject || fn === ops.paintInlineImageXObject) {
      if (hasArea(current)) {
        const objectId = fn === ops.paintImageXObject && typeof args[0] === 'string' ? args[0] : null;
        pictures.push({ order: i, objectId, matrix: current, ...(clip ? { clip } : {}) });
      } else unsupported += 1;
    } else if (fn === ops.paintImageXObjectRepeat || fn === ops.paintImageMaskXObjectRepeat) {
      // Arguments end with a flat list of x, y positions: one drawing for each pair.
      const positions = args[args.length - 1] as ArrayLike<number> | undefined;
      unsupported += Math.max(1, Math.floor((positions?.length ?? 0) / 2));
    } else if (fn === ops.paintInlineImageXObjectGroup) {
      const map = args[1] as ArrayLike<unknown> | undefined;
      unsupported += Math.max(1, map?.length ?? 0);
    } else if (fn === ops.paintImageMaskXObjectGroup) {
      const masks = args[0] as ArrayLike<unknown> | undefined;
      unsupported += Math.max(1, masks?.length ?? 0);
    } else if (fn === ops.paintImageMaskXObject || fn === ops.paintSolidColorImageMask) {
      // A mask is a stencil filled with a colour: it has no picture of its own to save.
      unsupported += 1;
    }
  }
  return { pictures, unsupported };
}

/**
 * The four corners of a picture on screen. `viewport` is PDF.js's `viewport.transform`, which already
 * carries the zoom and the page's rotation.
 */
export function pictureCorners(picture: PagePicture, viewport: Matrix): Point[] {
  const onScreen = multiply(viewport, picture.matrix);
  const unit: Point[] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  return unit.map((corner) => applyMatrix(onScreen, corner));
}

/**
 * Every picture under a point, topmost first. The point is measured from the drawn page's top left
 * corner (pointer position minus the canvas's bounding box), so scrolling needs no separate handling.
 */
export function picturesAt(
  pictures: readonly PagePicture[],
  viewport: Matrix,
  [x, y]: Point,
): PagePicture[] {
  const hits = pictures.filter((picture) => {
    const [a, b, c, d, e, f] = multiply(viewport, picture.matrix);
    const determinant = a * d - b * c;
    if (determinant === 0) return false;
    // Back into the unit square the picture was drawn in.
    const u = (d * (x - e) - c * (y - f)) / determinant;
    const v = (a * (y - f) - b * (x - e)) / determinant;
    return u >= 0 && u <= 1 && v >= 0 && v <= 1;
  });
  return hits.sort((left, right) => right.order - left.order);
}
