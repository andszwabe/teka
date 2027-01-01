import sharp, { type Sharp } from 'sharp';
import { randomFrom } from './labels';

/** Pixel work on 8-bit sRGB frames: synthetic works and the changes a version or a re-take makes. */

export interface Frame {
  data: Buffer;
  width: number;
  height: number;
}

export const toSharp = ({ data, width, height }: Frame): Sharp =>
  sharp(data, { raw: { width, height, channels: 3 } });

export async function toFrame(image: Sharp): Promise<Frame> {
  const { data, info } = await image
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  if (channels === 3) return { data, width, height };
  // A grey picture can come out with one channel; every frame here has three.
  const colour = Buffer.alloc(width * height * 3);
  for (let at = 0; at < width * height; at += 1) colour.fill(data[at * channels], at * 3, at * 3 + 3);
  return { data: colour, width, height };
}

export function loadFrame(file: string, longSide: number): Promise<Frame> {
  return toFrame(
    sharp(file)
      .rotate()
      .flatten({ background: '#ffffff' })
      .resize(longSide, longSide, { fit: 'inside', withoutEnlargement: true }),
  );
}

export function blank(width: number, height: number, colour: readonly number[]): Frame {
  const data = Buffer.alloc(width * height * 3);
  for (let at = 0; at < data.length; at += 1) data[at] = colour[at % 3];
  return { data, width, height };
}

export function fill(
  frame: Frame,
  box: { left: number; top: number; width: number; height: number },
  colour: readonly number[],
): void {
  const right = Math.min(frame.width, Math.round(box.left + box.width));
  const bottom = Math.min(frame.height, Math.round(box.top + box.height));
  for (let y = Math.max(0, Math.round(box.top)); y < bottom; y += 1) {
    for (let x = Math.max(0, Math.round(box.left)); x < right; x += 1) {
      frame.data.set(colour, (y * frame.width + x) * 3);
    }
  }
}

const colourFrom = (random: () => number): number[] =>
  [0, 1, 2].map(() => Math.round(30 + random() * 200));

/** A plain or minimal work: one field of colour with a single band. */
export function flatWork(key: string, longSide: number): Frame {
  const random = randomFrom(key);
  const frame = blank(longSide, Math.round(longSide * 0.75), colourFrom(random));
  const top = frame.height * (0.2 + random() * 0.6);
  fill(frame, { left: 0, top, width: frame.width, height: frame.height * 0.06 }, colourFrom(random));
  return frame;
}

/** A painting of an interior: a room inside a work, which must stay an artwork and not a room. */
export function interiorPainting(key: string, longSide: number): Frame {
  const random = randomFrom(key);
  const frame = blank(longSide, Math.round(longSide * 0.8), colourFrom(random));
  const { width: w, height: h } = frame;
  fill(frame, { left: 0, top: h * 0.72, width: w, height: h * 0.28 }, colourFrom(random));
  for (let at = 0; at < 3; at += 1) {
    const box = {
      left: w * (0.08 + at * 0.3 + random() * 0.04),
      top: h * (0.15 + random() * 0.2),
      width: w * (0.14 + random() * 0.08),
      height: h * (0.18 + random() * 0.18),
    };
    fill(frame, box, [40, 32, 28]);
    const inner = {
      left: box.left + 6,
      top: box.top + 6,
      width: box.width - 12,
      height: box.height - 12,
    };
    fill(frame, inner, colourFrom(random));
  }
  fill(frame, { left: w * 0.4, top: h * 0.62, width: w * 0.25, height: h * 0.2 }, colourFrom(random));
  return frame;
}

/** Another work of the same series: the same ground with its own painted areas. */
export function seriesSibling(source: Frame, key: string): Frame {
  const random = randomFrom(key);
  const frame = { ...source, data: Buffer.from(source.data) };
  for (let at = 0; at < 3; at += 1) {
    const box = {
      left: frame.width * random() * 0.7,
      top: frame.height * random() * 0.7,
      width: frame.width * (0.15 + random() * 0.2),
      height: frame.height * (0.15 + random() * 0.2),
    };
    fill(frame, box, colourFrom(random));
  }
  return frame;
}

/** A second exposure of the same work: framing, light and noise differ a little. */
export function retake(source: Frame, key: string): Promise<Frame> {
  const random = randomFrom(key);
  const dx = Math.max(2, Math.round(source.width * (0.008 + random() * 0.012)));
  const dy = Math.max(2, Math.round(source.height * (0.008 + random() * 0.012)));
  const data = Buffer.alloc(source.data.length);
  const gain = 0.96 + random() * 0.08;
  for (let y = 0; y < source.height; y += 1) {
    for (let x = 0; x < source.width; x += 1) {
      const from =
        (Math.min(source.height - 1, y + dy) * source.width + Math.min(source.width - 1, x + dx)) * 3;
      const noise = (random() - 0.5) * 8;
      for (let c = 0; c < 3; c += 1) {
        const value = source.data[from + c] * gain + noise;
        data[(y * source.width + x) * 3 + c] = Math.max(0, Math.min(255, Math.round(value)));
      }
    }
  }
  return Promise.resolve({ data, width: source.width, height: source.height });
}

/** Keeps `share` of each side, from a position given as fractions of the margin. */
export function crop(source: Frame, share: number, x = 0.5, y = 0.5): Promise<Frame> {
  const width = Math.round(source.width * share);
  const height = Math.round(source.height * share);
  return toFrame(
    toSharp(source).extract({
      left: Math.round((source.width - width) * x),
      top: Math.round((source.height - height) * y),
      width,
      height,
    }),
  );
}

export const scale = (source: Frame, factor: number): Promise<Frame> =>
  toFrame(toSharp(source).resize(Math.max(1, Math.round(source.width * factor))));

export const regrade = (source: Frame): Promise<Frame> =>
  toFrame(toSharp(source).modulate({ saturation: 0.8, brightness: 1.06 }));

export const blackAndWhite = (source: Frame): Promise<Frame> =>
  toFrame(toSharp(source).greyscale());

export const quarterTurn = (source: Frame): Promise<Frame> => toFrame(toSharp(source).rotate(90));

/** A spot cleaned from a neighbouring patch. */
export function retouch(source: Frame): Promise<Frame> {
  const frame = { ...source, data: Buffer.from(source.data) };
  const side = Math.max(2, Math.round(Math.min(frame.width, frame.height) * 0.06));
  const left = Math.round(frame.width * 0.6);
  const top = Math.round(frame.height * 0.3);
  for (let y = 0; y < side; y += 1) {
    const from = ((top + y) * frame.width + left - side) * 3;
    source.data.copy(frame.data, ((top + y) * frame.width + left) * 3, from, from + side * 3);
  }
  return Promise.resolve(frame);
}
