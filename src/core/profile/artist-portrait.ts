import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp, { type JpegOptions, type Sharp } from 'sharp';
import { ARTIST_PORTRAIT_RELATIVE_PATH } from '../../shared/artist-info';
import { hashImageData } from '../identity';
import { runWithRasterFallback } from '../imaging/decode';
import { extractRawEmbeddedPreview } from '../imaging/raw-preview';
import type { ExifToolEngine } from '../metadata/exiftool-adapter';
import { ensureDirInVault } from '../vault/root-guard';

export const ARTIST_PORTRAIT_MAX_EDGE = 960;
export const ARTIST_PORTRAIT_JPEG_QUALITY = 86;

// libvips/sharp mozjpeg hangs inside Electron's main process on Linux; fall back to standard libjpeg there.
const USE_MOZJPEG = !(Boolean(process.versions.electron) && process.platform === 'linux');

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f]/;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;

export type ArtistPortraitErrorCode = 'SOURCE_NOT_FOUND' | 'UNREADABLE_IMAGE';

export class ArtistPortraitError extends Error {
  readonly code: ArtistPortraitErrorCode;

  constructor(code: ArtistPortraitErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'ArtistPortraitError';
    this.code = code;
  }
}

/**
 * Resolves a vault-relative portrait path safely inside `vaultRoot`, rejecting traversal,
 * leading separators, backslashes, drive prefixes, and control characters.
 */
export function resolveArtistPortraitPath(vaultRoot: string, relativePath: string): string | null {
  if (!relativePath || CONTROL_CHAR_RE.test(relativePath)) return null;
  if (relativePath.includes('\\') || relativePath.startsWith('/')) return null;
  if (WINDOWS_DRIVE_RE.test(relativePath)) return null;
  const segments = relativePath.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..')) return null;

  const baseDir = path.resolve(vaultRoot);
  const resolved = path.resolve(baseDir, ...segments);
  const prefix = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
  if (!resolved.startsWith(prefix)) return null;
  return resolved;
}

export function artistPortraitMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

export interface ProcessArtistPortraitOptions {
  isRaw?: boolean;
  exiftool?: ExifToolEngine;
}

function fsyncFileSync(filePath: string): void {
  const fd = fs.openSync(filePath, 'r+');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Decodes, rotates, flattens alpha onto white, resizes to fit within `ARTIST_PORTRAIT_MAX_EDGE`
 * (never enlarging), converts to sRGB, strips all EXIF/XMP/IPTC/ICC metadata, writes to a
 * temp file inside `targetDir`, fsyncs it, and returns the temp path and its `imageDataHash`.
 */
export async function processArtistPortraitToTemp(
  sourcePath: string,
  targetDir: string,
  options: ProcessArtistPortraitOptions = {},
): Promise<{ tmpPath: string; imageDataHash: string }> {
  const baseName = path.basename(sourcePath);
  if (!fs.existsSync(sourcePath)) {
    throw new ArtistPortraitError(
      'SOURCE_NOT_FOUND',
      `Could not find “${baseName}”. Choose another picture and try again.`,
    );
  }

  const tmpPath = path.join(targetDir, `.artist-portrait.jpg.tmp-${crypto.randomUUID()}`);
  const jpegOptions: JpegOptions = USE_MOZJPEG
    ? { quality: ARTIST_PORTRAIT_JPEG_QUALITY, mozjpeg: true }
    : { quality: ARTIST_PORTRAIT_JPEG_QUALITY };

  const buildPipeline = (input: Sharp) =>
    input
      .rotate()
      .flatten({ background: '#ffffff' })
      .resize({
        width: ARTIST_PORTRAIT_MAX_EDGE,
        height: ARTIST_PORTRAIT_MAX_EDGE,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .toColorspace('srgb')
      .jpeg(jpegOptions)
      .toFile(tmpPath);

  try {
    if (options.isRaw) {
      if (!options.exiftool) {
        throw new ArtistPortraitError(
          'UNREADABLE_IMAGE',
          `TEKA could not read “${baseName}” as an image. Choose a JPEG, PNG, TIFF, WebP, or HEIC picture and try again.`,
        );
      }
      const previewBuf = await extractRawEmbeddedPreview(sourcePath, options.exiftool);
      if (!previewBuf) {
        throw new ArtistPortraitError(
          'UNREADABLE_IMAGE',
          `TEKA could not find a preview inside “${baseName}”. Choose another picture and try again.`,
        );
      }
      await buildPipeline(sharp(previewBuf, { failOn: 'none', limitInputPixels: false }));
    } else {
      await runWithRasterFallback(
        sourcePath,
        { failOn: 'none', limitInputPixels: false },
        buildPipeline,
      );
    }

    fsyncFileSync(tmpPath);
    const imageDataHash = await hashImageData(tmpPath, 'raster');
    return { tmpPath, imageDataHash };
  } catch (err) {
    await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
    if (err instanceof ArtistPortraitError) throw err;

    const nodeCode = (err as NodeJS.ErrnoException | null)?.code;
    if (nodeCode === 'ENOENT') {
      throw new ArtistPortraitError(
        'SOURCE_NOT_FOUND',
        `Could not find “${baseName}”. Choose another picture and try again.`,
        err,
      );
    }

    throw new ArtistPortraitError(
      'UNREADABLE_IMAGE',
      `TEKA could not read “${baseName}” as an image. Choose a JPEG, PNG, TIFF, WebP, or HEIC picture and try again.`,
      err,
    );
  }
}

/**
 * Atomically replaces `<vault>/.teka/artist-portrait.jpg` with `tmpPath`.
 * Returns the previous file's bytes (or `null` if none existed) so a failed `artist.json` write
 * can roll the file back.
 */
export function commitArtistPortraitFile(vaultRoot: string, tmpPath: string): Buffer | null {
  const targetPath = resolveArtistPortraitPath(vaultRoot, ARTIST_PORTRAIT_RELATIVE_PATH)!;
  ensureDirInVault(vaultRoot, path.dirname(targetPath));

  let previousBytes: Buffer | null = null;
  try {
    previousBytes = fs.readFileSync(targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }

  fs.renameSync(tmpPath, targetPath);
  return previousBytes;
}

/** Restores previous portrait bytes atomically, or removes the newly committed file. */
export function restoreOrRemoveArtistPortraitFile(
  vaultRoot: string,
  previousBytes: Buffer | null,
): void {
  const targetPath = resolveArtistPortraitPath(vaultRoot, ARTIST_PORTRAIT_RELATIVE_PATH);
  if (!targetPath) return;
  if (previousBytes === null) {
    fs.rmSync(targetPath, { force: true });
    return;
  }
  const tmpPath = path.join(path.dirname(targetPath), `.artist-portrait.jpg.tmp-${crypto.randomUUID()}`);
  let fd: number | null = null;
  let renamed = false;
  try {
    fd = fs.openSync(tmpPath, 'w');
    fs.writeFileSync(fd, previousBytes);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, targetPath);
    renamed = true;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Best effort.
      }
    }
    if (!renamed) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // Best effort.
      }
    }
  }
}

/** Removes the stored portrait file only when it is TEKA's own `.teka/artist-portrait.jpg`. */
export function removeStoredArtistPortraitFile(
  vaultRoot: string,
  previousRelativePath: string | null | undefined,
): void {
  if (previousRelativePath !== ARTIST_PORTRAIT_RELATIVE_PATH) return;
  const targetPath = resolveArtistPortraitPath(vaultRoot, ARTIST_PORTRAIT_RELATIVE_PATH);
  if (!targetPath) return;
  fs.rmSync(targetPath, { force: true });
}
