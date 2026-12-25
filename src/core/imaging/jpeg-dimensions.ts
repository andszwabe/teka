/**
 * Minimal JPEG header inspection, used to choose the best embedded preview out of a raw file.
 *
 * A raw container can carry several JPEG payloads (a full-size `JpgFromRaw`, a screen-sized
 * `PreviewImage`, a 160 px `ThumbnailImage`), and their tag order differs per manufacturer and per
 * camera body. Byte length is not a proxy for usefulness either: a high-quality small preview can
 * outweigh a large low-quality one. So the only reliable rule is measured pixel area, which is what
 * the SOF segment states.
 *
 * No decoding, no dependency: walk the marker chain until a start-of-frame segment appears.
 */

const SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

export interface JpegDimensions {
  width: number;
  height: number;
}

/** True when the buffer starts with an SOI marker, i.e. it could be a JPEG payload at all. */
export function isJpegBuffer(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

/**
 * Reads width and height from the first start-of-frame segment.
 * Returns `null` for anything that is not a parseable JPEG — callers treat that as "no candidate",
 * never as a zero-size image.
 */
export function readJpegDimensions(buf: Buffer): JpegDimensions | null {
  if (!isJpegBuffer(buf)) return null;

  let offset = 2;
  // Bounded walk: a malformed or truncated header must not spin.
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) return null;
    let marker = buf[offset + 1];
    // Fill bytes (0xFF padding) before a marker are legal.
    while (marker === 0xff && offset + 2 < buf.length) {
      offset += 1;
      marker = buf[offset + 1];
    }
    offset += 2;

    // Standalone markers carry no length field.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (marker === 0xd9) return null;
    if (offset + 2 > buf.length) return null;

    const segmentLength = buf.readUInt16BE(offset);
    if (segmentLength < 2) return null;

    if (SOF_MARKERS.has(marker)) {
      if (offset + 5 > buf.length) return null;
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      if (width <= 0 || height <= 0) return null;
      return { width, height };
    }

    offset += segmentLength;
  }

  return null;
}

/** Pixel area, or 0 when the payload is not a parseable JPEG. */
export function pixelArea(buf: Buffer): number {
  const dims = readJpegDimensions(buf);
  return dims ? dims.width * dims.height : 0;
}

/**
 * Picks the largest preview by pixel area, breaking ties on byte length.
 * Repeated candidates for the same payload are harmless; unparseable ones are dropped.
 */
export function selectLargestJpeg(candidates: readonly (Buffer | null | undefined)[]): Buffer | null {
  let best: Buffer | null = null;
  let bestArea = 0;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const area = pixelArea(candidate);
    if (area === 0) continue;
    if (area > bestArea || (area === bestArea && best !== null && candidate.length > best.length)) {
      best = candidate;
      bestArea = area;
    }
  }
  return best;
}
