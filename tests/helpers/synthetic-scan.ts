/**
 * Draws pages as a scanner would deliver them: one picture holding the words and the works, clean at
 * 300 dpi or poor (low resolution, tilted, blurred, on tinted paper). Everything is made up.
 */
import sharp from 'sharp';
import { PAGE_HEIGHT, PAGE_WIDTH } from './synthetic-layout-pdf';

/** Places and sizes are in points from the top left corner of an A4 page. */
export interface ScanText {
  x: number;
  /** The baseline. */
  y: number;
  text: string;
  size?: number;
  bold?: boolean;
}

export interface ScanWork {
  x: number;
  y: number;
  width: number;
  height: number;
  tone?: number;
}

export interface ScanPage {
  texts?: ScanText[];
  works?: ScanWork[];
}

export interface ScanRaster {
  width: number;
  height: number;
  data: Buffer;
}

const escape = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function drawing(page: ScanPage, paper: string): Buffer {
  const works = (page.works ?? []).map(({ x, y, width, height, tone = 90 }, i) => {
    const colour = (v: number): string => `rgb(${v},${v},${v})`;
    return (
      `<linearGradient id="w${i}"><stop offset="0" stop-color="${colour(tone)}"/>` +
      `<stop offset="1" stop-color="${colour(tone + 50)}"/></linearGradient>` +
      `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="url(#w${i})"/>`
    );
  });
  const texts = (page.texts ?? []).map(
    ({ x, y, text, size = 11, bold }) =>
      `<text x="${x}" y="${y}" font-family="DejaVu Serif, Liberation Serif, serif" font-size="${size}"` +
      `${bold ? ' font-weight="bold"' : ''} fill="#151515">${escape(text)}</text>`,
  );
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE_WIDTH}" height="${PAGE_HEIGHT}" viewBox="0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}">` +
      `<rect width="100%" height="100%" fill="${paper}"/>${works.join('')}${texts.join('')}</svg>`,
  );
}

/** The page as a PNG file at the dots per inch given. */
export async function scanPng(page: ScanPage, quality: 'clean' | 'poor'): Promise<Buffer> {
  if (quality === 'clean') {
    return sharp(drawing(page, '#ffffff'), { density: 300 }).greyscale().png().toBuffer();
  }
  const paper = '#dedacd';
  const drawn = await sharp(drawing(page, paper), { density: 300 }).png().toBuffer();
  const tilted = await sharp(drawn).rotate(0.6, { background: paper }).png().toBuffer();
  const rough = await sharp(tilted)
    .resize({ width: Math.round((PAGE_WIDTH / 72) * 130) })
    .blur(0.8)
    .greyscale()
    .jpeg({ quality: 40 })
    .toBuffer();
  return sharp(rough).png().toBuffer();
}

/** The same page as grey samples, ready to be placed in a fixture PDF. */
export async function scanSamples(
  page: ScanPage,
  quality: 'clean' | 'poor',
): Promise<ScanRaster> {
  const { data, info } = await sharp(await scanPng(page, quality))
    .toColourspace('b-w')
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
}
