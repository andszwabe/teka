import fs from 'node:fs';
import sharp from 'sharp';
import type { MediaFamily } from '../../shared/types';
import { runWithRasterFallback } from './decode';

export interface MeasuredDimensions {
  width: number | null;
  height: number | null;
}

const HEADER_PROBE_BYTES = 64 * 1024;

function parsePngDimensions(buf: Buffer): MeasuredDimensions | null {
  // PNG signature + IHDR chunk (width at offset 16, height at offset 20)
  if (buf.length < 24) return null;
  if (
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47 ||
    buf[4] !== 0x0d ||
    buf[5] !== 0x0a ||
    buf[6] !== 0x1a ||
    buf[7] !== 0x0a
  ) {
    return null;
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function parseGifDimensions(buf: Buffer): MeasuredDimensions | null {
  if (buf.length < 10) return null;
  const sig = buf.subarray(0, 6).toString('ascii');
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return null;
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  return width > 0 && height > 0 ? { width, height } : null;
}

function parseBmpDimensions(buf: Buffer): MeasuredDimensions | null {
  if (buf.length < 26) return null;
  if (buf[0] !== 0x42 || buf[1] !== 0x4d) return null;
  const width = Math.abs(buf.readInt32LE(18));
  const height = Math.abs(buf.readInt32LE(22));
  return width > 0 && height > 0 ? { width, height } : null;
}

function parsePsdDimensions(buf: Buffer): MeasuredDimensions | null {
  if (buf.length < 22) return null;
  if (buf.subarray(0, 4).toString('ascii') !== '8BPS') return null;
  const height = buf.readUInt32BE(14);
  const width = buf.readUInt32BE(18);
  return width > 0 && height > 0 ? { width, height } : null;
}

function parseWebpDimensions(buf: Buffer): MeasuredDimensions | null {
  if (buf.length < 30) return null;
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF') return null;
  if (buf.subarray(8, 12).toString('ascii') !== 'WEBP') return null;
  const chunk = buf.subarray(12, 16).toString('ascii');
  if (chunk === 'VP8X') {
    const width = 1 + buf.readUIntLE(24, 3);
    const height = 1 + buf.readUIntLE(27, 3);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === 'VP8 ' && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === 'VP8L' && buf[20] === 0x2f) {
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  return null;
}

function parseJpegDimensions(buf: Buffer): MeasuredDimensions | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= buf.length) {
    while (offset < buf.length && buf[offset] !== 0xff) offset++;
    while (offset < buf.length && buf[offset] === 0xff) offset++;
    if (offset >= buf.length) break;

    const marker = buf[offset++];
    // Standalone markers without length
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (marker === 0xda) {
      // Reached Start of Scan without finding SOF in probed bytes
      return null;
    }
    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2) break;

    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && offset + 7 <= buf.length) {
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      if (width > 0 && height > 0) return { width, height };
    }
    offset += segLen;
  }
  return null;
}

function parseIsoBmffIspeDimensions(buf: Buffer): MeasuredDimensions | null {
  if (buf.length < 24) return null;
  if (buf.subarray(4, 8).toString('ascii') !== 'ftyp') return null;
  // Locate ISO BMFF `ispe` (Image Spatial Extents) full-box: 4-byte size (20) + 'ispe' + 4-byte ver/flags + u32 width + u32 height
  let idx = 8;
  let best: MeasuredDimensions | null = null;
  let bestArea = 0;
  while (idx < buf.length - 16) {
    const pos = buf.indexOf('ispe', idx, 'ascii');
    if (pos < 4 || pos + 16 > buf.length) break;
    const boxSize = buf.readUInt32BE(pos - 4);
    if (boxSize === 20 && buf[pos + 4] === 0) {
      const width = buf.readUInt32BE(pos + 8);
      const height = buf.readUInt32BE(pos + 12);
      if (width > 0 && height > 0 && width <= 100000 && height <= 100000) {
        const area = width * height;
        if (area > bestArea) {
          bestArea = area;
          best = { width, height };
        }
      }
    }
    idx = pos + 4;
  }
  return best;
}

function parseIfdDimensions(buf: Buffer): MeasuredDimensions | null {
  // Classic 32-bit IFD header (little-endian II*0 or big-endian MM0*)
  if (buf.length < 16) return null;
  const le = buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00;
  const be = buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a;
  if (!le && !be) return null;

  const readU16 = (off: number) => (le ? buf.readUInt16LE(off) : buf.readUInt16BE(off));
  const readU32 = (off: number) => (le ? buf.readUInt32LE(off) : buf.readUInt32BE(off));

  const ifdOffset = readU32(4);
  if (ifdOffset < 8 || ifdOffset + 2 > buf.length) return null;
  const entryCount = readU16(ifdOffset);
  let width: number | null = null;
  let height: number | null = null;

  for (let i = 0; i < entryCount; i++) {
    const entryOff = ifdOffset + 2 + i * 12;
    if (entryOff + 12 > buf.length) break;
    const tag = readU16(entryOff);
    if (tag !== 256 && tag !== 257) continue;
    const type = readU16(entryOff + 2);
    const val = type === 3 ? readU16(entryOff + 8) : readU32(entryOff + 8);
    if (tag === 256 && val > 0) width = val;
    if (tag === 257 && val > 0) height = val;
    if (width && height) return { width, height };
  }
  return null;
}

function parseHeaderBuffer(buf: Buffer): MeasuredDimensions | null {
  return (
    parseJpegDimensions(buf) ??
    parsePngDimensions(buf) ??
    parseIfdDimensions(buf) ??
    parseWebpDimensions(buf) ??
    parseIsoBmffIspeDimensions(buf) ??
    parsePsdDimensions(buf) ??
    parseGifDimensions(buf) ??
    parseBmpDimensions(buf)
  );
}

/**
 * Probes image pixel dimensions strictly from headers (no full pixel decode unless header is
 * unreadable), and NEVER opens `SF_DATALESS` cloud-only files.
 */
export async function probeImageDimensions(
  rawFsPath: string,
  options: { isDataless: boolean; mediaFamily: MediaFamily },
): Promise<MeasuredDimensions> {
  if (options.isDataless || options.mediaFamily !== 'raster') {
    return { width: null, height: null };
  }

  // Fast pure-Node 64 KB header probe (microseconds; supports JPEG, PNG, IFD/TIFF, WebP, HEIC/AVIF, PSD, GIF, BMP)
  try {
    const handle = await fs.promises.open(rawFsPath, 'r');
    try {
      const buf = Buffer.allocUnsafe(HEADER_PROBE_BYTES);
      const { bytesRead } = await handle.read(buf, 0, HEADER_PROBE_BYTES, 0);
      const parsed = parseHeaderBuffer(buf.subarray(0, bytesRead));
      if (parsed && parsed.width && parsed.height) {
        return parsed;
      }
    } finally {
      await handle.close();
    }
  } catch {
    return { width: null, height: null };
  }

  // Fallback 1: libvips metadata header read (handles large APP1/ICC segments before SOF, BigTIFF, JXL, etc.)
  try {
    const meta = await sharp(rawFsPath, {
      failOn: 'none',
      sequentialRead: true,
      limitInputPixels: false,
    }).metadata();
    if (meta.width && meta.height) {
      return { width: meta.width, height: meta.height };
    }
  } catch {
    // Fall through to decode fallback
  }

  // Fallback 2: Decode only when header metadata is unreadable
  try {
    const { info } = await runWithRasterFallback(
      rawFsPath,
      {
        failOn: 'none',
        limitInputPixels: false,
      },
      (input) => input.raw().toBuffer({ resolveWithObject: true }),
    );
    if (info.width > 0 && info.height > 0) {
      return { width: info.width, height: info.height };
    }
  } catch {
    // Unreadable/corrupt raster — return null dimensions safely
  }

  return { width: null, height: null };
}

/**
 * Finds the offset of the top-level JPEG Start-Of-Scan (0xFFDA) marker by walking marker lengths.
 * Everything from SOS to EOI is untouched when ExifTool writes XMP/IPTC metadata segments.
 */
