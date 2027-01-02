/**
 * Suggests where the pictures are on a scanned page. A picture is a solid patch unlike the paper;
 * lettering is thin strokes, which wearing the patches down removes. A patch clearly unlike the
 * paper is then followed into its pale parts, as far as this page's paper is even enough to tell them
 * apart. Suggestions only: nothing here saves. No Electron, no OpenCV.
 */
import sharp from 'sharp';

const WORK_SIZE = 1000;
/** How far from the paper a pixel must be for a patch to count as a picture at all. */
const INK = 16;
/** The nearest to the paper that pale parts are ever told from it, on the smoothest page. */
const FAINTEST = 3;
/** Half the width of the square that lettering cannot hold, in working pixels. */
const WEAR = 7;
const MIN_AREA = 0.012;
const MIN_SIDE = 0.06;
const MIN_FILL = 0.6;

export interface PictureRegion {
  /** Left, top, right, bottom as parts of the page, from 0 to 1. */
  box: [number, number, number, number];
  /** How much of the box is solid, from 0 to 1. */
  confidence: number;
  method: 'cv';
}

/** 1 where the whole square around a pixel (`all`) or any of it (`!all`) is set. */
function square(mask: Uint8Array, width: number, height: number, all: boolean): Uint8Array {
  const sums = new Int32Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1) {
      row += mask[y * width + x];
      sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row;
    }
  }
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - WEAR);
    const y1 = Math.min(height, y + WEAR + 1);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - WEAR);
      const x1 = Math.min(width, x + WEAR + 1);
      const set =
        sums[y1 * (width + 1) + x1] -
        sums[y0 * (width + 1) + x1] -
        sums[y1 * (width + 1) + x0] +
        sums[y0 * (width + 1) + x0];
      out[y * width + x] = (all ? set === (x1 - x0) * (y1 - y0) : set > 0) ? 1 : 0;
    }
  }
  return out;
}

/** Paper is light, and a page with margins shows mostly paper along its edge. */
const DARKEST_PAPER = 170;
const PAPER_EDGE = 0.75;

/**
 * The commonest grey along the page's edge, or null when the edge is no paper margin: a picture that
 * fills the page is left whole rather than cut into parts of itself.
 */
function paperGrey(grey: Uint8Array, width: number, height: number): number | null {
  const counts = new Array<number>(256).fill(0);
  const edge = Math.max(2, Math.round(Math.min(width, height) * 0.03));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x < edge || y < edge || x >= width - edge || y >= height - edge) {
        counts[grey[y * width + x]] += 1;
      }
    }
  }
  const paper = counts.indexOf(Math.max(...counts));
  const total = counts.reduce((sum, n) => sum + n, 0);
  const alike = counts.slice(Math.max(0, paper - INK), paper + INK + 1).reduce((a, b) => a + b, 0);
  return paper >= DARKEST_PAPER && alike >= total * PAPER_EDGE ? paper : null;
}

/**
 * How far each pixel is from the paper's colour, and how far the paper itself strays from it along
 * the margin. Colour counts too: a pale tone can be as light as tinted paper and still not be it.
 */
function fromPaper(
  rgb: Uint8Array,
  grey: Uint8Array,
  paper: number,
  width: number,
  height: number,
): { distance: Uint8Array; uneven: number } {
  const edge = Math.max(2, Math.round(Math.min(width, height) * 0.03));
  const margin: number[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x >= edge && y >= edge && x < width - edge && y < height - edge) continue;
      const at = y * width + x;
      if (Math.abs(grey[at] - paper) <= INK) margin.push(at);
    }
  }
  const colour = [0, 1, 2].map((channel) => {
    const values = margin.map((at) => rgb[at * 3 + channel]).sort((a, b) => a - b);
    return values[values.length >> 1];
  });
  const distance = new Uint8Array(grey.length);
  for (let at = 0; at < distance.length; at += 1) {
    distance[at] = Math.max(
      Math.abs(rgb[at * 3] - colour[0]),
      Math.abs(rgb[at * 3 + 1] - colour[1]),
      Math.abs(rgb[at * 3 + 2] - colour[2]),
    );
  }
  const strays = margin.map((at) => distance[at]).sort((a, b) => a - b);
  return { distance, uneven: strays[Math.floor(strays.length * 0.99)] };
}

/** The patches of `distance` beyond `tolerance` that lettering cannot hold. */
function patches(distance: Uint8Array, width: number, height: number, tolerance: number): Uint8Array {
  const ink = distance.map((value) => (value > tolerance ? 1 : 0));
  return square(square(ink, width, height, true), width, height, false);
}

interface Patch {
  /** One of its pixels. */
  start: number;
  /** Left, top, right, bottom in working pixels. */
  box: [number, number, number, number];
  count: number;
}

/** The joined-up patches of a mask, and for each pixel the number (from 1) of the patch it is in. */
function connected(
  mask: Uint8Array,
  width: number,
  height: number,
): { found: Patch[]; labels: Int32Array } {
  const labels = new Int32Array(mask.length);
  const found: Patch[] = [];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || labels[start]) continue;
    const label = found.length + 1;
    let [x0, y0, x1, y1, count] = [width, height, 0, 0, 0];
    labels[start] = label;
    stack.push(start);
    while (stack.length > 0) {
      const at = stack.pop() as number;
      const x = at % width;
      const y = (at - x) / width;
      [x0, y0, x1, y1] = [
        Math.min(x0, x),
        Math.min(y0, y),
        Math.max(x1, x + 1),
        Math.max(y1, y + 1),
      ];
      count += 1;
      for (const next of [
        x > 0 ? at - 1 : -1,
        x < width - 1 ? at + 1 : -1,
        at - width,
        at + width,
      ]) {
        if (next >= 0 && next < mask.length && mask[next] && !labels[next]) {
          labels[next] = label;
          stack.push(next);
        }
      }
    }
    found.push({ start, box: [x0, y0, x1, y1], count });
  }
  return { found, labels };
}

/** A picture is a rectangle with an edge along its sides; paper that is merely brighter has neither. */
const SQUARE_ENOUGH = 0.9;
const EDGED = 0.75;
/** How far either side of a patch's side the two tones are compared, and how much they must differ. */
const REACH = 5;
const STEP = 2;

function isPicture(
  { box: [x0, y0, x1, y1], count }: Patch,
  distance: Uint8Array,
  width: number,
  height: number,
): boolean {
  if (count < (x1 - x0) * (y1 - y0) * SQUARE_ENOUGH) return false;
  let [edged, looked] = [0, 0];
  const compare = (x: number, y: number, dx: number, dy: number): void => {
    const [outX, outY] = [x + dx * REACH, y + dy * REACH];
    // A picture running off the page has no side there to look at.
    if (outX < 0 || outY < 0 || outX >= width || outY >= height) return;
    const inside = distance[(y - dy * REACH) * width + x - dx * REACH];
    looked += 1;
    if (Math.abs(inside - distance[outY * width + outX]) >= STEP) edged += 1;
  };
  for (let x = x0; x < x1; x += 1) {
    compare(x, y0, 0, -1);
    compare(x, y1 - 1, 0, 1);
  }
  for (let y = y0; y < y1; y += 1) {
    compare(x0, y, -1, 0);
    compare(x1 - 1, y, 1, 0);
  }
  return edged >= looked * EDGED;
}

/** Pictures on the page in reading order: top to bottom, then left to right. */
export async function findPictureRegions(image: Uint8Array): Promise<PictureRegion[]> {
  const { data, info } = await sharp(image)
    .rotate()
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .resize(WORK_SIZE, WORK_SIZE, { fit: 'inside', withoutEnlargement: true })
    .median(3)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const rgb = new Uint8Array(width * height * 3);
  const grey = new Uint8Array(width * height);
  for (let i = 0; i < grey.length; i += 1) {
    const [r, g, b] = [data[i * channels], data[i * channels + 1], data[i * channels + 2]];
    rgb.set([r, g, b], i * 3);
    grey[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }
  const paper = paperGrey(grey, width, height);
  if (paper === null) return [];
  const { distance, uneven } = fromPaper(rgb, grey, paper, width, height);
  const sure = patches(distance, width, height, INK);
  const faint = patches(distance, width, height, Math.min(INK, Math.max(FAINTEST, uneven + 2)));

  // Every sure patch lies inside one faint patch, which may show more of the same picture.
  const { found: grown, labels } = connected(faint, width, height);
  const within = new Map<number, Patch[]>();
  for (const patch of connected(sure, width, height).found) {
    const label = labels[patch.start];
    within.set(label, [...(within.get(label) ?? []), patch]);
  }
  const chosen = grown.flatMap((patch, i) => {
    const inside = within.get(i + 1);
    // A patch that is pale all over is more likely a stain or a shadow than a picture.
    if (!inside) return [];
    return isPicture(patch, distance, width, height) ? [patch] : inside;
  });

  const regions: PictureRegion[] = [];
  for (const { box, count } of chosen) {
    const [x0, y0, x1, y1] = box;
    const [w, h] = [x1 - x0, y1 - y0];
    const fill = count / (w * h);
    if (w * h < MIN_AREA * width * height || fill < MIN_FILL) continue;
    if (w < MIN_SIDE * width || h < MIN_SIDE * height) continue;
    regions.push({
      box: [x0 / width, y0 / height, x1 / width, y1 / height],
      confidence: fill,
      method: 'cv',
    });
  }
  return regions.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
}
