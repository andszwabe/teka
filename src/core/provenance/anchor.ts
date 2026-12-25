/**
 * Import-time anchor extraction for proprietary camera RAW files (D-67).
 *
 * Measured extraction order from `docs/65_CALIBRATION-EXPERIMENTS.md`:
 *   1. LibRaw thumbnail (`unpack_thumb`) — NOT YET AVAILABLE in this repository
 *      (no Node/N-API LibRaw binding is installed in Phase 2A). Because of this gap,
 *      `extractRawAnchor` starts directly at step 2 (`extractWithExiftool`).
 *   2. ExifTool binary tags in order: `-PreviewImage`, `-JpgFromRaw`, `-ThumbnailImage`.
 *      Each payload is decoded via `sharp(...).metadata()` and accepted only if its
 *      long edge is >= 640 px (rejecting small cropped thumbnails).
 *   3. Fallback: `{ source: 'unsupported', reason: 'no_decodable_preview' | 'preview_too_small' }`.
 *      Demosaicing is intentionally deferred past Phase 2A.
 *
 * Strictly read-only: never modifies or writes sidecars for RAW files.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import sharp from 'sharp';
import {
  resolveExifToolPaths,
  type PersistentExifToolOptions,
} from '../metadata/exiftool-adapter';

const execFileAsync = promisify(execFile);

export type RawAnchorTag = '-PreviewImage' | '-JpgFromRaw' | '-ThumbnailImage';
export type RawAnchorSource = 'preview' | 'jpgfromraw' | 'thumbnail' | 'unsupported';
export type AnchorUnsupportedReason = 'no_decodable_preview' | 'preview_too_small';

export type AnchorResult =
  | {
      buffer: Buffer;
      width: number;
      height: number;
      source: 'preview' | 'jpgfromraw' | 'thumbnail';
      reason?: undefined;
    }
  | {
      buffer: null;
      width: 0;
      height: 0;
      source: 'unsupported';
      reason: AnchorUnsupportedReason;
    };

export interface ExtractAnchorOptions {
  exiftoolOptions?: PersistentExifToolOptions;
  /** Minimum acceptable long edge in pixels (default 640). */
  minLongEdgePx?: number;
  /** Optional tag extractor override for unit testing without spawning Perl/ExifTool. */
  extractTag?: (rawPath: string, tag: RawAnchorTag) => Promise<Buffer | null>;
  /** Optional diagnostic logger for tag source and dimensions. */
  log?: (message: string) => void;
}

const DEFAULT_MIN_LONG_EDGE_PX = 640;

const TAG_ORDER: ReadonlyArray<{
  tag: RawAnchorTag;
  source: 'preview' | 'jpgfromraw' | 'thumbnail';
}> = [
  { tag: '-PreviewImage', source: 'preview' },
  { tag: '-JpgFromRaw', source: 'jpgfromraw' },
  { tag: '-ThumbnailImage', source: 'thumbnail' },
];

/**
 * Extracts a raw binary embedded preview payload from `rawPath` using ExifTool `-b <tag>`.
 * Strictly read-only; never spawns a shell and never writes to the RAW file.
 */
export async function extractWithExiftool(
  rawPath: string,
  tag: RawAnchorTag,
  options: PersistentExifToolOptions = {},
): Promise<Buffer | null> {
  await fs.promises.access(rawPath, fs.constants.R_OK);
  const { perlPath, exiftoolPath } = resolveExifToolPaths(options);

  try {
    const { stdout } = await execFileAsync(
      perlPath,
      [exiftoolPath, '-b', tag, rawPath],
      { encoding: 'buffer', maxBuffer: 50 * 1024 * 1024 },
    );
    if (Buffer.isBuffer(stdout) && stdout.length > 0) {
      return stdout;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Produces an anchor image buffer from a RAW path following the measured D-67 order:
 *   1. LibRaw thumbnail (not available in 2A; falls through to ExifTool and logs gap).
 *   2. ExifTool `-PreviewImage` -> `-JpgFromRaw` -> `-ThumbnailImage`, validating each
 *      payload via `sharp().metadata()` and requiring long edge >= 640 px.
 *   3. Fallback `{ source: 'unsupported', reason: 'no_decodable_preview' | 'preview_too_small' }`.
 */
export async function extractRawAnchor(
  rawPath: string,
  options: ExtractAnchorOptions = {},
): Promise<AnchorResult> {
  const minLongEdgePx = options.minLongEdgePx ?? DEFAULT_MIN_LONG_EDGE_PX;
  const extractTag =
    options.extractTag ??
    ((p: string, tag: RawAnchorTag) => extractWithExiftool(p, tag, options.exiftoolOptions));
  const log = options.log ?? (() => undefined);

  let sawTooSmall = false;

  for (const { tag, source } of TAG_ORDER) {
    let payload: Buffer | null;
    try {
      payload = await extractTag(rawPath, tag);
    } catch {
      payload = null;
    }

    if (!payload || payload.length === 0) {
      continue;
    }

    let width: number;
    let height: number;
    try {
      const meta = await sharp(payload, { failOn: 'error' }).metadata();
      width = typeof meta.width === 'number' ? meta.width : 0;
      height = typeof meta.height === 'number' ? meta.height : 0;
    } catch {
      log(`[anchor] ${tag} payload (${payload.length} B) failed image decode for ${rawPath}`);
      continue;
    }

    if (width <= 0 || height <= 0) {
      log(`[anchor] ${tag} payload decoded with invalid dimensions (${width}x${height}) for ${rawPath}`);
      continue;
    }

    const longEdge = Math.max(width, height);
    if (longEdge < minLongEdgePx) {
      sawTooSmall = true;
      log(
        `[anchor] ${tag} rejected (${width}x${height}, long edge ${longEdge} < ${minLongEdgePx}) for ${rawPath}`,
      );
      continue;
    }

    log(`[anchor] ${tag} selected (${width}x${height}) for ${rawPath}`);
    return {
      buffer: payload,
      width,
      height,
      source,
    };
  }

  return {
    buffer: null,
    width: 0,
    height: 0,
    source: 'unsupported',
    reason: sawTooSmall ? 'preview_too_small' : 'no_decodable_preview',
  };
}
