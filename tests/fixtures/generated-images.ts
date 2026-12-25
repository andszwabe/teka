import fs from 'node:fs';
import sharp from 'sharp';

/**
 * Generated test pictures. Nothing here is, or is derived from, a photograph.
 *
 * A picture is a 12×12 grid of random colour blocks. The hard block edges carry energy across the
 * whole 16×16 PDQ coefficient range, so one seed keeps the same hash at any size and compression,
 * two seeds are two unrelated pictures, and PDQ quality stays far above the matching threshold.
 */

const GRID = 12;

export const GENERATED_WIDTH = 960;
export const GENERATED_HEIGHT = 640;

export interface GeneratedPixels {
  /** RGB24, row by row. */
  data: Buffer;
  width: number;
  height: number;
}

export interface GeneratedJpegOptions {
  width?: number;
  height?: number;
  quality?: number;
}

/** mulberry32: small, deterministic, and even in its low bits. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** The raw picture for one seed. The same arguments always give the same bytes. */
export function generatedPixels(
  seed: number,
  width: number = GENERATED_WIDTH,
  height: number = GENERATED_HEIGHT,
): GeneratedPixels {
  const random = seededRandom(seed);
  const colours = Buffer.alloc(GRID * GRID * 3);
  for (let index = 0; index < colours.length; index += 1) {
    colours[index] = Math.floor(random() * 256);
  }

  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    const row = Math.floor((y * GRID) / height);
    for (let x = 0; x < width; x += 1) {
      const cell = (row * GRID + Math.floor((x * GRID) / width)) * 3;
      const offset = (y * width + x) * 3;
      data[offset] = colours[cell];
      data[offset + 1] = colours[cell + 1];
      data[offset + 2] = colours[cell + 2];
    }
  }
  return { data, width, height };
}

export async function generatedJpegBuffer(
  seed: number,
  options: GeneratedJpegOptions = {},
): Promise<Buffer> {
  const { data, width, height } = generatedPixels(seed, options.width, options.height);
  return sharp(data, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: options.quality ?? 92 })
    .toBuffer();
}

export async function writeGeneratedJpeg(
  filePath: string,
  seed: number,
  options: GeneratedJpegOptions = {},
): Promise<void> {
  fs.writeFileSync(filePath, await generatedJpegBuffer(seed, options));
}
