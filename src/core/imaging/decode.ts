/**
 * The one place a raster file becomes a sharp pipeline for thumbnails, previews, web-file conversion, and PDQ/provenance decoding.
 *
 * sharp's prebuilt libvips ships libheif without an HEVC decoder: `sharp(heic).metadata()` reads the container
 * header, but decoding pixels fails with "... HEVC (a suitable decoder plugin is libde265)". Only the pixel decode
 * raises it, so it surfaces when the pipeline is executed, not when it is built — hence the helper takes the whole
 * pipeline as a callback. On that error — or when libvips turns one of its HEIC decode warnings into an error
 * before the codec message surfaces — the file is decoded by `heic-decode` (libheif-js: WASM + libde265, no
 * system libraries) and the same callback runs again over the raw RGBA pixels.
 *
 * - Every other format, and every other error, stays on the plain sharp path and is rethrown untouched.
 * - The WASM is loaded lazily, on the first HEIC that needs it; nothing here runs at import time.
 * - Memory: the decoded RGBA buffer (~4 bytes/px, ~48 MB at 12 MP) is wrapped for sharp without a copy and dropped
 *   as soon as the callback settles. A global semaphore caps concurrent fallback decodes, so at most
 *   `MAX_CONCURRENT_HEIC_DECODES` decoded buffers exist at once, whatever the caller's own concurrency.
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp, { type Sharp, type SharpOptions } from 'sharp';

/** Messages libvips/libheif raise when HEVC (the HEIC codec) cannot be decoded. */
const HEVC_UNSUPPORTED = /HEVC|libde265/i;

/**
 * sharp's default `failOn: 'warning'` turns a libvips warning into an error. On a HEIC whose HEVC
 * payload this libvips build cannot decode, libheif also emits per-tile warnings ("bad seek",
 * "error in tile") while looking for the codec; under load that warning can surface before the
 * plugin error, so the thrown message names the warning and never mentions HEVC. The payload is
 * the same undecodable HEVC frame, so it takes the same WASM fallback.
 */
const WARNING_AS_ERROR = /Warning treated as error due to failOn setting/i;

function isHeifContainer(filePath: string): boolean {
  const extension = path.extname(filePath).toLowerCase();
  return extension === '.heic' || extension === '.heif';
}

const MAX_CONCURRENT_HEIC_DECODES = 2;

export interface HeicFallbackStats {
  /** How many decodes went through the WASM fallback. */
  count: number;
  /** Wall time (ms) of the last WASM decode. */
  lastDecodeMs: number;
  /** Largest decoded RGBA buffer held so far (bytes). */
  peakBufferBytes: number;
}

const stats: HeicFallbackStats = { count: 0, lastDecodeMs: 0, peakBufferBytes: 0 };

export function getHeicFallbackStats(): Readonly<HeicFallbackStats> {
  return { ...stats };
}

type HeicDecode = (input: { buffer: Uint8Array }) => Promise<{
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}>;

let decoderPromise: Promise<HeicDecode> | null = null;

function loadDecoder(): Promise<HeicDecode> {
  decoderPromise ??= import('heic-decode').then((mod) => {
    const candidate = (mod as { default?: unknown }).default ?? mod;
    return candidate as HeicDecode;
  });
  return decoderPromise;
}

let activeDecodes = 0;
const waiting: Array<() => void> = [];

async function acquireDecodeSlot(): Promise<void> {
  if (activeDecodes >= MAX_CONCURRENT_HEIC_DECODES) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    activeDecodes++;
  }
}

function releaseDecodeSlot(): void {
  const next = waiting.shift();
  if (next) {
    next(); // the slot passes straight to the next waiter
  } else {
    activeDecodes--;
  }
}

export function isHevcUnsupportedError(err: unknown): boolean {
  return err instanceof Error && HEVC_UNSUPPORTED.test(err.message);
}

/**
 * Runs `run` over `sharp(filePath, options)`. If sharp cannot decode the HEVC payload, runs it again over the pixels
 * decoded by the WASM fallback. `run` must build and execute the full pipeline (resize, encode, toBuffer/toFile).
 */
export async function runWithRasterFallback<T>(
  filePath: string,
  options: SharpOptions,
  run: (input: Sharp) => Promise<T>,
): Promise<T> {
  try {
    return await run(sharp(filePath, options));
  } catch (err) {
    const warningAsError =
      isHeifContainer(filePath) &&
      err instanceof Error &&
      WARNING_AS_ERROR.test(err.message);
    if (!isHevcUnsupportedError(err) && !warningAsError) throw err;
  }

  const format = path.extname(filePath).replace(/^\./, '').toLowerCase() || 'heif';
  await acquireDecodeSlot();
  try {
    let decoded: { width: number; height: number; data: Uint8ClampedArray | Uint8Array } | null;
    const started = performance.now();
    try {
      const decode = await loadDecoder();
      decoded = await decode({ buffer: await fs.promises.readFile(filePath) });
    } catch {
      throw new Error(`Cannot decode ${path.basename(filePath)}: ${format} pixels are unreadable`);
    }

    stats.count++;
    stats.lastDecodeMs = Math.round(performance.now() - started);
    stats.peakBufferBytes = Math.max(stats.peakBufferBytes, decoded.data.byteLength);
    console.debug(
      `[imaging/decode] ${format} via wasm fallback #${stats.count}: ${decoded.width}x${decoded.height}, ` +
        `${stats.lastDecodeMs} ms, ${decoded.data.byteLength} bytes`,
    );

    const rgba = Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength);
    const rawOptions: SharpOptions = {
      raw: { width: decoded.width, height: decoded.height, channels: 4 },
      ...(options.limitInputPixels !== undefined ? { limitInputPixels: options.limitInputPixels } : {}),
    };
    decoded = null;
    try {
      return await run(sharp(rgba, rawOptions));
    } catch {
      throw new Error(`Cannot decode ${path.basename(filePath)}: ${format} pixels could not be encoded`);
    }
  } finally {
    releaseDecodeSlot();
  }
}
