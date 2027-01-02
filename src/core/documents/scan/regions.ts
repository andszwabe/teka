/**
 * Suggests where the pictures are on a scanned page. A picture is a solid patch unlike the paper;
 * lettering is thin strokes, which wearing the patches down removes. Suggestions only: nothing here
 * saves. No Electron, no OpenCV.
 */
import sharp from 'sharp';

const WORK_SIZE = 1000;
/** How far from the paper's grey a pixel must be to count as ink. */
const INK = 16;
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

/** Pictures on the page in reading order: top to bottom, then left to right. */
export async function findPictureRegions(image: Uint8Array): Promise<PictureRegion[]> {
  const { data, info } = await sharp(image)
    .rotate()
    .flatten({ background: '#ffffff' })
    .greyscale()
    .resize(WORK_SIZE, WORK_SIZE, { fit: 'inside', withoutEnlargement: true })
    .median(3)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const grey = new Uint8Array(width * height);
  for (let i = 0; i < grey.length; i += 1) grey[i] = data[i * channels];
  const paper = paperGrey(grey, width, height);
  if (paper === null) return [];
  const ink = grey.map((value) => (Math.abs(value - paper) > INK ? 1 : 0));
  const solid = square(square(ink, width, height, true), width, height, false);

  const regions: PictureRegion[] = [];
  const stack: number[] = [];
  for (let start = 0; start < solid.length; start += 1) {
    if (!solid[start]) continue;
    let [x0, y0, x1, y1, count] = [width, height, 0, 0, 0];
    solid[start] = 0;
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
        if (next >= 0 && next < solid.length && solid[next]) {
          solid[next] = 0;
          stack.push(next);
        }
      }
    }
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
