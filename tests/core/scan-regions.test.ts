/** Picture splitting on generated scanned pages whose picture places are known. */
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { findPictureRegions } from '../../src/core/documents/scan/regions';

const WIDTH = 2480;
const HEIGHT = 3508;

type Box = [number, number, number, number];

/** Rectangles in page pixels: one, two side by side, stacked, a grid of four, uneven pairs. */
const LAYOUTS: Box[][] = [
  [[300, 300, 2180, 2000]],
  [
    [200, 400, 1200, 1700],
    [1280, 400, 2280, 1700],
  ],
  [
    [400, 250, 2000, 1450],
    [400, 1800, 2000, 3000],
  ],
  [
    [220, 250, 1180, 1250],
    [1300, 250, 2260, 1250],
    [220, 1600, 1180, 2600],
    [1300, 1600, 2260, 2600],
  ],
  [
    [250, 300, 1500, 2300],
    [1650, 1500, 2250, 2300],
  ],
  [[900, 900, 1500, 1600]],
];

/** Word-sized dark bars in rows: stands in for lettering without needing a font. */
function lettering(top: number, rows = 4, pitch = 60): string {
  let bars = '';
  for (let row = 0; row < rows; row += 1) {
    for (let x = 300, i = 0; x < 2000; i += 1) {
      const width = 60 + ((i * 37 + row * 53) % 140);
      for (let stroke = 0; stroke < width; stroke += 22) {
        bars += `<rect x="${x + stroke}" y="${top + row * pitch}" width="7" height="32" fill="#222"/>`;
      }
      x += width + 30;
    }
  }
  return bars;
}

/** What a scanner does to a poor page: half size, soft, and saved small. */
const roughen = (image: Buffer): Promise<Buffer> =>
  sharp(image).resize({ width: 1240 }).blur(1.2).jpeg({ quality: 35 }).toBuffer();

/** Paper grain: every pixel moved up or down by up to `strength`, the same way on every run. */
async function grained(image: Uint8Array, strength: number): Promise<Buffer> {
  const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
  let seed = 1;
  for (let at = 0; at < data.length; at += info.channels) {
    seed = (seed * 48271) % 2147483647;
    const shift = (seed % (2 * strength + 1)) - strength;
    for (let c = 0; c < info.channels; c += 1) {
      data[at + c] = Math.min(255, Math.max(0, data[at + c] + shift));
    }
  }
  return sharp(data, { raw: info }).jpeg({ quality: 60 }).toBuffer();
}

async function page(boxes: Box[], tone: number, poor: boolean): Promise<Uint8Array> {
  const shapes = boxes
    .map(([x0, y0, x1, y1], i) => {
      const dark = tone + i * 12;
      return (
        `<linearGradient id="g${i}"><stop offset="0" stop-color="rgb(${dark},${dark},${dark})"/>` +
        `<stop offset="1" stop-color="rgb(${dark + 40},${dark + 30},${dark + 20})"/></linearGradient>` +
        `<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" fill="url(#g${i})"/>`
      );
    })
    .join('');
  const paper = poor ? '#e4e0d4' : '#ffffff';
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">` +
      `<rect width="100%" height="100%" fill="${paper}"/>${shapes}${lettering(3150)}</svg>`,
  );
  if (!poor) return sharp(svg).png().toBuffer();
  return roughen(await sharp(svg).rotate(0.8, { background: paper }).png().toBuffer());
}

function overlap(a: Box, b: Box): number {
  const area = ([x0, y0, x1, y1]: Box): number => Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const shared = area([
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1]),
    Math.min(a[2], b[2]),
    Math.min(a[3], b[3]),
  ]);
  return shared / (area(a) + area(b) - shared);
}

/** A page is split correctly when it gives one region per picture, each on its picture. */
async function splitShare(poor: boolean, minimum: number, grain = 0): Promise<number> {
  let right = 0;
  let total = 0;
  for (const boxes of LAYOUTS) {
    for (const tone of [40, 110, 170]) {
      const scanned = await page(boxes, tone, poor);
      const regions = await findPictureRegions(grain ? await grained(scanned, grain) : scanned);
      const matched = boxes.every(([x0, y0, x1, y1]) =>
        regions.some(
          ({ box }) =>
            overlap(box, [x0 / WIDTH, y0 / HEIGHT, x1 / WIDTH, y1 / HEIGHT]) >= minimum,
        ),
      );
      total += 1;
      if (matched && regions.length === boxes.length) right += 1;
      else {
        const found = regions.map(({ box }) =>
          box.map((v, i) => Math.round(v * (i % 2 ? HEIGHT : WIDTH))),
        );
        console.info(`  missed: ${boxes.length} pictures, tone ${tone}`, JSON.stringify(found));
      }
    }
  }
  const kind = `${poor ? 'poor' : 'clean'}${grain ? `, grain ${grain}` : ''}`;
  console.info(`${kind} scans: ${right}/${total} pages split correctly`);
  return right / total;
}

describe('findPictureRegions', () => {
  it('splits clean 300 dpi pages', async () => {
    expect(await splitShare(false, 0.9)).toBeGreaterThanOrEqual(0.9);
  }, 60_000);

  // The one page missed holds a picture that shades through the paper's own tone.
  it('splits poor scans: tinted, tilted, blurred, half size', async () => {
    expect(await splitShare(true, 0.85)).toBeGreaterThanOrEqual(0.9);
  }, 60_000);

  it.each([3, 7])('keeps splitting poor scans on grainy paper (%i)', async (grain) => {
    expect(await splitShare(true, 0.85, grain)).toBeGreaterThanOrEqual(0.9);
  }, 60_000);

  it.each([
    [48, 0],
    [60, 3],
  ])('takes no block of lettering for a picture (line step %i, grain %i)', async (pitch, grain) => {
    const svg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">` +
        `<rect width="100%" height="100%" fill="#e4e0d4"/>${lettering(300, 55, pitch)}</svg>`,
    );
    const rough = await roughen(await sharp(svg).png().toBuffer());
    expect(await findPictureRegions(grain ? await grained(rough, grain) : rough)).toEqual([]);
  });

  it('does not grow a picture into its caption or into light that falls unevenly', async () => {
    const svg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">` +
        '<radialGradient id="light"><stop offset="0" stop-color="#eeeade"/>' +
        '<stop offset="1" stop-color="#dcd8cc"/></radialGradient>' +
        '<rect width="100%" height="100%" fill="url(#light)"/>' +
        `<rect x="500" y="500" width="1400" height="1600" fill="#556"/>${lettering(2160)}</svg>`,
    );
    const found = await findPictureRegions(await roughen(await sharp(svg).png().toBuffer()));
    expect(found).toHaveLength(1);
    const box: Box = [500 / WIDTH, 500 / HEIGHT, 1900 / WIDTH, 2100 / HEIGHT];
    expect(overlap(found[0].box, box)).toBeGreaterThanOrEqual(0.95);
  });

  it('suggests nothing for a faint stain', async () => {
    const svg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">` +
        '<rect width="100%" height="100%" fill="#e4e0d4"/>' +
        '<ellipse cx="1200" cy="1500" rx="600" ry="450" fill="#dad5c8"/></svg>',
    );
    expect(await findPictureRegions(await sharp(svg).png().toBuffer())).toEqual([]);
  });

  it.each([-5, -3, 3, 5, 90, 180])('finds four pictures on a page turned %i degrees', async (turn) => {
    const straight = await page(LAYOUTS[3], 60, false);
    const turned = await sharp(straight).rotate(turn, { background: '#ffffff' }).png().toBuffer();
    expect(await findPictureRegions(turned)).toHaveLength(4);
  });

  it('keeps the two sides of a scanned spread apart, gutter shadow and all', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="4960" height="3508">' +
        '<linearGradient id="gutter"><stop offset="0" stop-color="#fff"/>' +
        '<stop offset="0.5" stop-color="#999"/><stop offset="1" stop-color="#fff"/></linearGradient>' +
        '<rect width="100%" height="100%" fill="#fff"/>' +
        '<rect x="2420" width="120" height="3508" fill="url(#gutter)"/>' +
        '<rect x="400" y="500" width="1700" height="2200" fill="#456"/>' +
        '<rect x="2860" y="500" width="1700" height="2200" fill="#654"/></svg>',
    );
    const found = await findPictureRegions(await sharp(svg).png().toBuffer());
    expect(found.map(({ box }) => [box[0] < 0.5, box[2] < 0.5])).toEqual([
      [true, true],
      [false, false],
    ]);
  });

  it('suggests nothing for a page of lettering only', async () => {
    expect(await findPictureRegions(await page([], 0, false))).toEqual([]);
  });
});
