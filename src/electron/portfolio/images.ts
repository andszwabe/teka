import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import sharp, { type JpegOptions } from 'sharp';
import {
  buildCompactSrgbIccV2,
  getBundledCompactSrgbProfilePath,
  parseIccProfile,
  type ParsedIccProfile,
} from '../../core/imaging/icc-profiles';
import {
  inspectImageColorProfile,
  transformRgb16ToLinearSrgb,
} from '../../core/imaging/color-pipeline';
import { runWithRasterFallback } from '../../core/imaging/decode';
import { extractRawEmbeddedPreview } from '../../core/imaging/raw-preview';
import { isConflictCopy, trustedFiles } from '../../core/identity/conflict-copy';
import type { ExifToolEngine } from '../../core/metadata/exiftool-adapter';
import { deriveImageKey } from '../../core/portfolio/snapshot';
import { resolveShotIds } from '../../core/portfolio/ids';
import type {
  Deck,
  ShotIdentityFile,
  ShotIdentityRef,
} from '../../core/portfolio/types';
import type { DualLayerMetadata, FileRecord, ImageRole, ImageStack } from '../../shared/types';

export const PORTFOLIO_SCHEME = 'teka-portfolio';
export const PORTFOLIO_PREVIEW_MAX_EDGE = 1200;
export const PORTFOLIO_EXPORT_MAX_EDGE = 2400;

const PORTFOLIO_IMAGE_KEY_RE = /^img_[0-9a-f]{16}$/;
const PORTFOLIO_DOC_TOKEN_RE = /^[0-9a-f]{32}$/;
const DISPLAY_IMAGE_ROLES = new Set<ImageRole>(['web', 'master', 'raw']);
const FILE_TIER_PRIORITY: Record<ImageRole, number> = {
  web: 0,
  master: 1,
  raw: 2,
  other: 3,
  sidecar: 4,
};
const METADATA_ROLE_PRIORITY: Record<ImageRole, number> = {
  master: 0,
  web: 1,
  raw: 2,
  other: 3,
  sidecar: 4,
};

// libvips/sharp mozjpeg hangs inside Electron's main process on Linux; fall back to standard libjpeg there.
const USE_MOZJPEG = !(Boolean(process.versions.electron) && process.platform === 'linux');

export type PortfolioImageSize = 'preview' | 'export';

export interface PortfolioMissingImageWarning {
  shotId: string;
  imageKey: string;
  reason: 'missing' | 'cloud_only' | 'unsupported' | 'invalid_key';
  message: string;
}

export type PrepareImageResult =
  | { status: 'ready'; path: string; mimeType: 'image/jpeg'; width?: number; height?: number }
  | { status: 'cloud_only'; reason: string }
  | { status: 'missing'; reason: string }
  | { status: 'unsupported'; reason: string }
  | { status: 'invalid_key'; reason: string };

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createSolidPngDataUri(r: number, g: number, b: number): string {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); // width = 1
  ihdr.writeUInt32BE(1, 4); // height = 1
  ihdr[8] = 8; // bit depth = 8
  ihdr[9] = 2; // color type = truecolor RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  const rawScanline = Buffer.from([0, r & 0xff, g & 0xff, b & 0xff]);
  const idat = zlib.deflateSync(rawScanline);
  const png = Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

/** Valid 1x1 neutral light-grey raster PNG data URI (SVG is blocked by Layout security). */
export const MISSING_IMAGE_PLACEHOLDER_DATA_URI = createSolidPngDataUri(0xe5, 0xe5, 0xe5);

/** Strictly validates a content-keyed portfolio image handle (`img_<16hex>`). */
export function isSafePortfolioImageKey(key: string): boolean {
  if (typeof key !== 'string') return false;
  if (key.includes('\0') || key.includes('..') || key.includes('/') || key.includes('\\')) {
    return false;
  }
  return PORTFOLIO_IMAGE_KEY_RE.test(key);
}

/** Strictly validates a path resolves inside `baseDir` without escaping via `..` or absolute paths. */
export function isPathStrictlyInside(baseDir: string, candidatePath: string): boolean {
  const resolvedBase = path.resolve(baseDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const rel = path.relative(resolvedBase, resolvedCandidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function maxEdgeForSize(size: PortfolioImageSize): number {
  return size === 'export' ? PORTFOLIO_EXPORT_MAX_EDGE : PORTFOLIO_PREVIEW_MAX_EDGE;
}

function encodeSrgbChannel(linear: number): number {
  const c = Math.max(0, Math.min(1, linear));
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

let cachedSrgbLut: Uint8Array | null = null;

function getSrgb8Lut(): Uint8Array {
  if (!cachedSrgbLut) {
    const lut = new Uint8Array(65536);
    for (let i = 0; i < 65536; i += 1) {
      lut[i] = Math.max(0, Math.min(255, Math.round(encodeSrgbChannel(i / 65535) * 255)));
    }
    cachedSrgbLut = lut;
  }
  return cachedSrgbLut;
}

function buildJpegOptions(): JpegOptions {
  return USE_MOZJPEG
    ? { quality: 90, chromaSubsampling: '4:4:4', mozjpeg: true }
    : { quality: 90, chromaSubsampling: '4:4:4' };
}

async function resolveSrgbProfilePath(tmpDir: string): Promise<string> {
  const bundled = getBundledCompactSrgbProfilePath();
  if (fs.existsSync(bundled)) return bundled;
  const fallback = path.join(tmpDir, 'sRGB-v2-compact.icc');
  if (!fs.existsSync(fallback)) {
    await fs.promises.writeFile(fallback, buildCompactSrgbIccV2());
  }
  return fallback;
}

function hasHighPrecisionDepth(depth: string): boolean {
  return depth === 'ushort' || depth === 'short' || depth === 'float' || depth === 'double';
}

function extractMatrixRgbProfile(iccBuf: Buffer | undefined): ParsedIccProfile | null {
  if (!iccBuf || iccBuf.length < 132) return null;
  try {
    const parsed = parseIccProfile(iccBuf);
    return parsed.isMatrixRgb ? parsed : null;
  } catch {
    return null;
  }
}

export interface PrepareMetadataFreeWebImageParams {
  imageKey: string;
  file: FileRecord;
  cacheDir: string;
  maxEdge: number;
  exiftool?: ExifToolEngine;
}

/**
 * Generates or reuses a metadata-free sRGB JPEG (4:4:4, Q90, compact sRGB ICC v2)
 * strictly inside `cacheDir` (outside the user vault).
 *
 * Strips all EXIF, GPS, IPTC, XMP, camera serials, thumbnails, and history by never
 * requesting metadata preservation on the sharp output pipeline.
 */
export async function prepareMetadataFreeWebImage(
  params: PrepareMetadataFreeWebImageParams,
): Promise<PrepareImageResult> {
  const { imageKey, file, cacheDir, exiftool } = params;
  const maxEdge = Math.max(64, Math.min(PORTFOLIO_EXPORT_MAX_EDGE, Math.floor(params.maxEdge)));

  if (!isSafePortfolioImageKey(imageKey)) {
    return { status: 'invalid_key', reason: 'The requested image handle is not valid.' };
  }

  if (file.isDataless) {
    return {
      status: 'cloud_only',
      reason: 'This photo is stored in the cloud and not downloaded yet.',
    };
  }

  if (file.imageRole === 'other' || file.imageRole === 'sidecar') {
    return {
      status: 'unsupported',
      reason: 'This file cannot be used as a portfolio image.',
    };
  }

  const safeMtime = Number.isFinite(file.stMtimeMs) ? Math.floor(file.stMtimeMs) : 0;
  const safeSize = Number.isFinite(file.stSize) ? Math.floor(file.stSize) : 0;
  const fileName = `${imageKey}_${maxEdge}_${safeSize}_${safeMtime}.jpg`;
  const resolvedCacheDir = path.resolve(cacheDir);
  const cachedPath = path.join(resolvedCacheDir, fileName);

  if (!isPathStrictlyInside(resolvedCacheDir, cachedPath)) {
    return { status: 'invalid_key', reason: 'The image cache path is not valid.' };
  }

  if (fs.existsSync(cachedPath)) {
    return { status: 'ready', path: cachedPath, mimeType: 'image/jpeg' };
  }

  if (!fs.existsSync(file.rawFsPath)) {
    return {
      status: 'missing',
      reason: 'This photo could not be found on disk.',
    };
  }

  await fs.promises.mkdir(resolvedCacheDir, { recursive: true });
  const tmpId = `${process.pid}.${crypto.randomUUID()}`;
  const tmpPath = path.join(resolvedCacheDir, `.${fileName}.${tmpId}.tmp`);
  const tmpProfileDir = path.join(os.tmpdir(), `teka-portfolio-icc-${tmpId}`);
  const jpegOptions = buildJpegOptions();

  try {
    let srgbIccPath = getBundledCompactSrgbProfilePath();
    if (!fs.existsSync(srgbIccPath)) {
      await fs.promises.mkdir(tmpProfileDir, { recursive: true });
      srgbIccPath = await resolveSrgbProfilePath(tmpProfileDir);
    }

    if (file.imageRole === 'raw') {
      if (!exiftool) {
        return {
          status: 'unsupported',
          reason: 'A preview could not be read from this camera original right now.',
        };
      }
      const previewBuf = await extractRawEmbeddedPreview(file.rawFsPath, exiftool);
      if (!previewBuf) {
        return {
          status: 'unsupported',
          reason: 'This camera original does not contain an embedded preview image.',
        };
      }
      await sharp(previewBuf, { failOn: 'none' })
        .rotate()
        .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
        .toColorspace('srgb')
        .withIccProfile(srgbIccPath)
        .jpeg(jpegOptions)
        .toFile(tmpPath);
    } else {
      const inspection = await inspectImageColorProfile(file.rawFsPath);
      const srcMeta = await sharp(file.rawFsPath, { failOn: 'none', sequentialRead: true }).metadata();
      const sourceProfile =
        file.imageRole === 'master' && !inspection.isCmyk && hasHighPrecisionDepth(inspection.depth)
          ? extractMatrixRgbProfile(srcMeta.icc)
          : null;

      if (sourceProfile) {
        // Exact 16-bit/float64 matrix+TRC transform to linear sRGB (no 3D CLUT drift on ProPhoto/Adobe RGB).
        const { data: rawBuf, info } = await runWithRasterFallback(
          file.rawFsPath,
          { failOn: 'none', sequentialRead: true, limitInputPixels: false, ignoreIcc: true },
          (input) => {
            let pipe = input.rotate();
            if (inspection.hasAlpha) {
              pipe = pipe.flatten({ background: { r: 255, g: 255, b: 255 } });
            }
            return pipe
              .toColorspace('rgb16')
              .removeAlpha()
              .raw({ depth: 'ushort' })
              .toBuffer({ resolveWithObject: true });
          },
        );

        const rgb16 = new Uint16Array(
          rawBuf.buffer,
          rawBuf.byteOffset,
          rawBuf.byteLength / Uint16Array.BYTES_PER_ELEMENT,
        );
        const transformed = transformRgb16ToLinearSrgb(rgb16, sourceProfile);
        const linear16 = new Uint16Array(transformed.linearSrgb.length);
        for (let i = 0; i < transformed.linearSrgb.length; i += 1) {
          const c = transformed.linearSrgb[i];
          linear16[i] = c <= 0 ? 0 : c >= 1 ? 65535 : Math.round(c * 65535);
        }

        let resizedLinear16 = linear16;
        let outWidth = info.width;
        let outHeight = info.height;
        if (Math.max(info.width, info.height) > maxEdge) {
          const resized = await sharp(linear16, {
            raw: { width: info.width, height: info.height, channels: 3 },
          })
            .toColorspace('rgb16')
            .resize({
              width: maxEdge,
              height: maxEdge,
              fit: 'inside',
              withoutEnlargement: true,
              kernel: 'lanczos3',
            })
            .raw({ depth: 'ushort' })
            .toBuffer({ resolveWithObject: true });
          resizedLinear16 = new Uint16Array(
            resized.data.buffer,
            resized.data.byteOffset,
            resized.data.byteLength / Uint16Array.BYTES_PER_ELEMENT,
          );
          outWidth = resized.info.width;
          outHeight = resized.info.height;
        }

        const lut = getSrgb8Lut();
        const out8 = Buffer.allocUnsafe(resizedLinear16.length);
        for (let i = 0; i < resizedLinear16.length; i += 1) {
          out8[i] = lut[resizedLinear16[i]];
        }

        await sharp(out8, { raw: { width: outWidth, height: outHeight, channels: 3 } })
          .withIccProfile(srgbIccPath)
          .jpeg(jpegOptions)
          .toFile(tmpPath);
      } else {
        await runWithRasterFallback(
          file.rawFsPath,
          { failOn: 'none', sequentialRead: true, limitInputPixels: false },
          (input) => {
            let pipe = input.rotate();
            if (inspection.hasAlpha) {
              pipe = pipe.flatten({ background: { r: 255, g: 255, b: 255 } });
            }
            return pipe
              .resize({
                width: maxEdge,
                height: maxEdge,
                fit: 'inside',
                withoutEnlargement: true,
              })
              .toColorspace('srgb')
              .withIccProfile(srgbIccPath)
              .jpeg(jpegOptions)
              .toFile(tmpPath);
          },
        );
      }
    }

    await fs.promises.rename(tmpPath, cachedPath);
    return { status: 'ready', path: cachedPath, mimeType: 'image/jpeg' };
  } catch (err) {
    await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
    const detail = err instanceof Error ? err.message : 'image preparation failed';
    return {
      status: 'unsupported',
      reason: `Could not prepare "${file.fileNameNfc}" for the portfolio (${detail}).`,
    };
  } finally {
    await fs.promises.rm(tmpProfileDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function parseFileMetadata(file: FileRecord): Partial<DualLayerMetadata> | null {
  if (!file.metadataJson) return null;
  try {
    const parsed: unknown = JSON.parse(file.metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Partial<DualLayerMetadata>;
  } catch {
    return null;
  }
}

function readStackMetadata(stack: ImageStack): Partial<DualLayerMetadata> | null {
  if (stack.metadata) return stack.metadata;
  const candidates = trustedFiles(stack.files);
  const sorted = [...candidates].sort(
    (a, b) => METADATA_ROLE_PRIORITY[a.imageRole] - METADATA_ROLE_PRIORITY[b.imageRole],
  );
  for (const file of sorted) {
    const parsed = parseFileMetadata(file);
    if (parsed) return parsed;
  }
  return null;
}

function stackOriginalDocId(
  file: FileRecord,
  stackMeta: Partial<DualLayerMetadata> | null,
): string | null {
  const fileMeta = parseFileMetadata(file);
  return fileMeta?.derivedFrom?.originalDocumentId?.trim() || stackMeta?.derivedFrom?.originalDocumentId?.trim() || null;
}

function pixelArea(file: FileRecord): number {
  const w = file.pixelWidth ?? 0;
  const h = file.pixelHeight ?? 0;
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? w * h : 0;
}

function hasRawTraversalMarkers(rawUrl: string): boolean {
  const lower = rawUrl.toLowerCase();
  return (
    rawUrl.includes('\0') ||
    rawUrl.includes('..') ||
    rawUrl.includes('\\') ||
    lower.includes('%2e') ||
    lower.includes('%5c') ||
    lower.includes('%00')
  );
}

function parseFileMetadataForPdq(file: FileRecord): Partial<DualLayerMetadata> | null {
  if (!file.metadataJson) return null;
  try {
    const parsed: unknown = JSON.parse(file.metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Partial<DualLayerMetadata>;
  } catch {
    return null;
  }
}

/** A stack's durable identity files, as used to resolve and anchor its `ShotId`. */
export function buildStackIdentityFiles(
  stack: ImageStack,
  pdqByFileId?: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): ShotIdentityFile[] {
  const stackMeta = readStackMetadata(stack);
  return stack.files.map((file) => {
    const mapped =
      pdqByFileId instanceof Map
        ? pdqByFileId.get(file.fileId)
        : pdqByFileId && Object.prototype.hasOwnProperty.call(pdqByFileId, file.fileId)
          ? (pdqByFileId as Readonly<Record<string, string>>)[file.fileId]
          : undefined;
    return {
      imageRole: file.imageRole,
      imageDataHash: file.imageDataHash,
      headTailHash: file.headTailHash,
      xmpDocId: file.xmpDocId,
      originalDocumentId: stackOriginalDocId(file, stackMeta),
      pdq:
        mapped ??
        file.pdq ??
        parseFileMetadataForPdq(file)?.provenance?.assetPdq ??
        stackMeta?.provenance?.assetPdq ??
        null,
    };
  });
}

export interface RegisterVaultImagesParams {
  stacks: readonly ImageStack[];
  cacheDir: string;
  exiftool?: ExifToolEngine;
  shotRefs?: Readonly<Record<string, ShotIdentityRef>>;
  pdqByFileId?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
}

export interface ResolvedDeckImages {
  deck: Deck;
  missingImages: PortfolioMissingImageWarning[];
}

interface RegisteredEntry {
  file: FileRecord;
  cacheDir: string;
  exiftool?: ExifToolEngine;
}

/**
 * In-memory registry mapping allowlisted content handles (`img_<16hex>`) to local `FileRecord`s
 * and ephemeral HTML document tokens for the hidden Chromium renderer.
 * Never exposes absolute filesystem paths to the renderer or Layout templates.
 */
export class PortfolioImageRegistry {
  private readonly entries = new Map<string, RegisteredEntry>();
  private readonly docs = new Map<string, string>();
  private activeCacheDir: string | null = null;
  private activeExiftool: ExifToolEngine | undefined;

  clear(): void {
    this.entries.clear();
    this.activeCacheDir = null;
    this.activeExiftool = undefined;
  }

  registerImageFile(
    imageKey: string,
    file: FileRecord,
    cacheDir: string,
    exiftool?: ExifToolEngine,
  ): void {
    if (!isSafePortfolioImageKey(imageKey)) {
      throw new Error(`Invalid portfolio image key "${imageKey}".`);
    }
    this.entries.set(imageKey, { file, cacheDir: path.resolve(cacheDir), exiftool });
    this.activeCacheDir = path.resolve(cacheDir);
    if (exiftool) this.activeExiftool = exiftool;
  }

  /**
   * Re-indexes all displayable files from the open vault's stacks under their
   * `deriveImageKey(...)` handles so every `SnapshotShot.imageKey` resolves safely.
   */
  registerVaultImages(params: RegisterVaultImagesParams): void {
    const resolvedCacheDir = path.resolve(params.cacheDir);
    this.entries.clear();
    this.activeCacheDir = resolvedCacheDir;
    this.activeExiftool = params.exiftool;

    const recordCandidate = (key: string, file: FileRecord): void => {
      if (!isSafePortfolioImageKey(key)) return;
      const existing = this.entries.get(key);
      if (!existing) {
        this.entries.set(key, {
          file,
          cacheDir: resolvedCacheDir,
          exiftool: params.exiftool,
        });
        return;
      }
      // Prefer local over cloud-only, then web > master > raw, then larger pixel area.
      if (existing.file.isDataless && !file.isDataless) {
        this.entries.set(key, { file, cacheDir: resolvedCacheDir, exiftool: params.exiftool });
        return;
      }
      if (!existing.file.isDataless && file.isDataless) return;
      const roleDiff = FILE_TIER_PRIORITY[file.imageRole] - FILE_TIER_PRIORITY[existing.file.imageRole];
      if (roleDiff < 0 || (roleDiff === 0 && pixelArea(file) > pixelArea(existing.file))) {
        this.entries.set(key, { file, cacheDir: resolvedCacheDir, exiftool: params.exiftool });
      }
    };

    const eligibleStacks = params.stacks.filter(
      (stack) => stack.assetRole !== 'accompanying_text' && !isConflictCopy(stack),
    );
    const resolvedIds = resolveShotIds(
      eligibleStacks.map((stack) => ({
        key: stack.shotKey,
        files: buildStackIdentityFiles(stack, params.pdqByFileId),
      })),
      params.shotRefs,
    );

    for (const stack of eligibleStacks) {
      const stackMeta = readStackMetadata(stack);
      const shotId = resolvedIds.get(stack.shotKey) ?? null;

      const displayable = stack.files.filter((file) => DISPLAY_IMAGE_ROLES.has(file.imageRole));
      if (displayable.length === 0) continue;

      const sortedLocal = [...displayable]
        .filter((f) => !f.isDataless)
        .sort(
          (a, b) =>
            FILE_TIER_PRIORITY[a.imageRole] - FILE_TIER_PRIORITY[b.imageRole] ||
            pixelArea(b) - pixelArea(a) ||
            b.stSize - a.stSize,
        );
      const bestLocal = sortedLocal[0] ?? null;

      for (const file of displayable) {
        const key = deriveImageKey(file, stackOriginalDocId(file, stackMeta), shotId);
        if (!key) continue;
        recordCandidate(key, file.isDataless && bestLocal ? bestLocal : file);
      }
    }
  }

  getEntry(imageKey: string): RegisteredEntry | null {
    if (!isSafePortfolioImageKey(imageKey)) return null;
    return this.entries.get(imageKey) ?? null;
  }

  getCacheDir(): string | null {
    return this.activeCacheDir;
  }

  getExifTool(): ExifToolEngine | undefined {
    return this.activeExiftool;
  }

  registerHtmlDocument(html: string): string {
    const token = crypto.randomBytes(16).toString('hex');
    this.docs.set(token, html);
    return token;
  }

  unregisterHtmlDocument(token: string): void {
    this.docs.delete(token);
  }

  buildDocumentUrl(token: string): string {
    return `${PORTFOLIO_SCHEME}://doc/${token}`;
  }

  buildImageUrl(imageKey: string, size: PortfolioImageSize): string {
    return `${PORTFOLIO_SCHEME}://img/${imageKey}?size=${size}`;
  }

  /**
   * Rewrites `DeckImage.src` from content handles (`img_<16hex>`) to `teka-portfolio://img/<key>?size=...`
   * URLs, or substitutes the raster PNG placeholder with a plain-English warning for missing,
   * cloud-only, or invalid keys. Does not mutate the input `Deck`.
   */
  resolveDeckImageSources(deck: Deck, size: PortfolioImageSize): ResolvedDeckImages {
    const missingImages: PortfolioMissingImageWarning[] = [];
    const seen = new Set<string>();

    const recordWarning = (warning: PortfolioMissingImageWarning): void => {
      const dedupeKey = `${warning.shotId}:${warning.imageKey}:${warning.reason}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      missingImages.push(warning);
    };

    const slides = deck.slides.map((slide) => ({
      ...slide,
      images: slide.images.map((img) => {
        const key = img.src;
        if (key.startsWith('data:image/')) {
          return { ...img };
        }
        if (!isSafePortfolioImageKey(key)) {
          recordWarning({
            shotId: img.shotId,
            imageKey: key,
            reason: 'invalid_key',
            message: 'One photo reference could not be verified and was replaced with a placeholder.',
          });
          return { ...img, src: MISSING_IMAGE_PLACEHOLDER_DATA_URI };
        }
        const entry = this.entries.get(key);
        if (!entry) {
          recordWarning({
            shotId: img.shotId,
            imageKey: key,
            reason: 'missing',
            message: 'One photo could not be found in the open vault and was replaced with a placeholder.',
          });
          return { ...img, src: MISSING_IMAGE_PLACEHOLDER_DATA_URI };
        }
        if (entry.file.isDataless) {
          recordWarning({
            shotId: img.shotId,
            imageKey: key,
            reason: 'cloud_only',
            message: 'One photo is stored in the cloud and not downloaded yet, so a placeholder is shown.',
          });
          return { ...img, src: MISSING_IMAGE_PLACEHOLDER_DATA_URI };
        }
        if (!fs.existsSync(entry.file.rawFsPath)) {
          recordWarning({
            shotId: img.shotId,
            imageKey: key,
            reason: 'missing',
            message: 'One photo could not be found on disk and was replaced with a placeholder.',
          });
          return { ...img, src: MISSING_IMAGE_PLACEHOLDER_DATA_URI };
        }
        return { ...img, src: this.buildImageUrl(key, size) };
      }),
    }));

    return { deck: { ...deck, slides }, missingImages };
  }

  /**
   * Resolves image URLs AND pre-generates every referenced metadata-free cached web image
   * so PDF export (and eager previews) fail cleanly per image instead of aborting halfway.
   */
  async prepareDeckImages(deck: Deck, size: PortfolioImageSize): Promise<ResolvedDeckImages> {
    const resolved = this.resolveDeckImageSources(deck, size);
    const missingImages = [...resolved.missingImages];
    const maxEdge = maxEdgeForSize(size);
    const keyStatus = new Map<string, PrepareImageResult>();

    const prefix = `${PORTFOLIO_SCHEME}://img/`;
    for (const slide of resolved.deck.slides) {
      for (const img of slide.images) {
        if (!img.src.startsWith(prefix)) continue;
        const parsed = new URL(img.src);
        const key = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
        if (!keyStatus.has(key)) {
          const entry = this.entries.get(key);
          if (!entry) {
            keyStatus.set(key, {
              status: 'missing',
              reason: 'This photo could not be found in the open vault.',
            });
          } else {
            keyStatus.set(
              key,
              await prepareMetadataFreeWebImage({
                imageKey: key,
                file: entry.file,
                cacheDir: entry.cacheDir,
                maxEdge,
                exiftool: entry.exiftool,
              }),
            );
          }
        }
      }
    }

    const seen = new Set(missingImages.map((w) => `${w.shotId}:${w.imageKey}:${w.reason}`));
    const slides = resolved.deck.slides.map((slide) => ({
      ...slide,
      images: slide.images.map((img) => {
        if (!img.src.startsWith(prefix)) return img;
        const parsed = new URL(img.src);
        const key = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
        const status = keyStatus.get(key);
        if (status?.status === 'ready') return img;
        const reason: PortfolioMissingImageWarning['reason'] =
          status?.status === 'cloud_only'
            ? 'cloud_only'
            : status?.status === 'invalid_key'
              ? 'invalid_key'
              : status?.status === 'missing'
                ? 'missing'
                : 'unsupported';
        const dedupeKey = `${img.shotId}:${key}:${reason}`;
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey);
          missingImages.push({
            shotId: img.shotId,
            imageKey: key,
            reason,
            message:
              status && 'reason' in status
                ? status.reason
                : 'One photo could not be prepared and was replaced with a placeholder.',
          });
        }
        return { ...img, src: MISSING_IMAGE_PLACEHOLDER_DATA_URI };
      }),
    }));

    return { deck: { ...resolved.deck, slides }, missingImages };
  }

  /**
   * Handles `teka-portfolio://img/<imageKey>?size=preview|export` and
   * `teka-portfolio://doc/<token>` requests safely with strict traversal checks.
   */
  async handleProtocolRequest(request: Request): Promise<Response> {
    try {
      const rawUrl = request.url;
      if (hasRawTraversalMarkers(rawUrl)) {
        return new Response('Forbidden path', { status: 403 });
      }

      let url: URL;
      try {
        url = new URL(rawUrl);
      } catch {
        return new Response('Invalid URL', { status: 400 });
      }

      if (url.protocol !== `${PORTFOLIO_SCHEME}:`) {
        return new Response('Forbidden protocol', { status: 403 });
      }

      if (url.hostname === 'doc') {
        const token = url.pathname.replace(/^\/+/, '');
        if (!PORTFOLIO_DOC_TOKEN_RE.test(token)) {
          return new Response('Invalid document token', { status: 400 });
        }
        const html = this.docs.get(token);
        if (html === undefined) {
          return new Response('Document not found', { status: 404 });
        }
        return new Response(html, {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        });
      }

      if (url.hostname === 'img') {
        const rawPath = url.pathname.replace(/^\/+/, '');
        let imageKey: string;
        try {
          imageKey = decodeURIComponent(rawPath);
        } catch {
          return new Response('Invalid image key', { status: 400 });
        }
        if (hasRawTraversalMarkers(imageKey) || !isSafePortfolioImageKey(imageKey)) {
          return new Response('Forbidden image key', { status: 403 });
        }

        const entry = this.entries.get(imageKey);
        if (!entry) {
          return new Response('Image not found', { status: 404 });
        }

        const sizeParam = url.searchParams.get('size');
        const size: PortfolioImageSize = sizeParam === 'export' ? 'export' : 'preview';
        const result = await prepareMetadataFreeWebImage({
          imageKey,
          file: entry.file,
          cacheDir: entry.cacheDir,
          maxEdge: maxEdgeForSize(size),
          exiftool: entry.exiftool,
        });

        if (result.status !== 'ready') {
          return new Response(result.reason, {
            status: result.status === 'invalid_key' ? 403 : 404,
            headers: {
              'X-Teka-Status': result.status,
            },
          });
        }

        const bytes = await fs.promises.readFile(result.path);
        return new Response(new Uint8Array(bytes), {
          status: 200,
          headers: {
            'Content-Type': 'image/jpeg',
            'Content-Length': String(bytes.byteLength),
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'private, max-age=3600',
          },
        });
      }

      return new Response('Not found', { status: 404 });
    } catch {
      return new Response('Portfolio image error', { status: 500 });
    }
  }
}
