import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp, { type Metadata } from 'sharp';
import { transformRgb16ToLinearSrgb } from '../imaging/color-pipeline';
import { runWithRasterFallback } from '../imaging/decode';
import {
  buildCompactSrgbIccV2,
  getBundledCompactSrgbProfilePath,
  parseIccProfile,
  type ParsedIccProfile,
} from '../imaging/icc-profiles';
import { assertFilesLocal } from '../import-session/cloud-only';
import {
  PersistentExifToolEngine,
  type ExifToolEngine,
  type RawTagRecord,
} from '../metadata/exiftool-adapter';
import { toNfc } from '../naming/unicode';
import { createDefaultPlatformAdapter, type PlatformAdapter } from '../platform';
import {
  DOOR_CONVERSION_TARGET_EXTENSION,
  isDoorConvertibleExtension,
  isWritableMetadataExtension,
} from '../scanner/classify';
import { extractCaptureDateIso } from './source-hints';

export const DOOR_CONVERSION_JPEG_QUALITY = 95;
export const DOOR_CONVERSION_CHROMA_SUBSAMPLING = '4:4:4' as const;
export const SESSION_LOG_FILENAME = 'session.log';

export interface DoorDeliveryInput {
  fsPath: string;
  relativePath: string;
  extension: string;
  family: 'raw' | 'raster' | 'sidecar' | 'text' | 'other';
}

export interface DoorPlannedEntry<T extends DoorDeliveryInput> {
  item: T;
  doorConvert: boolean;
  targetRelativePath: string;
}

export type DoorSkipCode = 'unwritable-superseded-by-supported' | 'unwritable-duplicate-stem';

export interface DoorSkippedEntry<T extends DoorDeliveryInput> {
  item: T;
  code: DoorSkipCode;
  keptRelativePath: string;
  reason: string;
}

export interface DoorDeliveryPlan<T extends DoorDeliveryInput> {
  kept: Array<DoorPlannedEntry<T>>;
  skipped: Array<DoorSkippedEntry<T>>;
}

export type DoorLogKind = 'converted' | 'skipped' | 'dedup' | 'suffixed';

export interface DoorLogEntry {
  timestamp: string;
  kind: DoorLogKind;
  relativePath: string;
  targetRelativePath?: string;
  keptRelativePath?: string;
  reason: string;
}

export interface ConvertDeliveryAtDoorOptions {
  sourcePath: string;
  outputJpegPath: string;
  stagingRootDir?: string;
  exiftool?: ExifToolEngine;
  /** Asked whether the source is cloud-only before it is read. */
  platform?: PlatformAdapter;
}

export interface ConvertDeliveryAtDoorResult {
  outputPath: string;
  width: number;
  height: number;
  size: number;
  sha256: string;
}

function normalizeRelativePath(relativePath: string): string {
  return toNfc(relativePath.replace(/\\/g, '/'));
}

function compareItems<T extends DoorDeliveryInput>(a: T, b: T): number {
  const relA = normalizeRelativePath(a.relativePath);
  const relB = normalizeRelativePath(b.relativePath);
  if (relA < relB) return -1;
  if (relA > relB) return 1;
  if (a.fsPath < b.fsPath) return -1;
  if (a.fsPath > b.fsPath) return 1;
  return 0;
}

/**
 * Replaces only the filename extension of a relative delivery path while preserving
 * parent directories, stem casing, and Unicode NFC normalization.
 */
export function replaceRelativeExtension(relativePath: string, nextExt: string): string {
  const normalized = normalizeRelativePath(relativePath);
  const slash = normalized.lastIndexOf('/');
  const dirPrefix = slash >= 0 ? normalized.slice(0, slash + 1) : '';
  const name = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = nextExt.length === 0 || nextExt.startsWith('.') ? nextExt : `.${nextExt}`;
  return `${dirPrefix}${stem}${ext}`;
}

/**
 * Computes the normalized folder key and case-folded stem key used to match
 * same-folder raster deliveries before copy/conversion.
 */
function folderAndStemKey(relativePath: string): { dirKey: string; stemKey: string } {
  const normalized = normalizeRelativePath(relativePath);
  const slash = normalized.lastIndexOf('/');
  const dirKey = slash >= 0 ? normalized.slice(0, slash) : '';
  const name = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  const dot = name.lastIndexOf('.');
  const stemKey = (dot > 0 ? name.slice(0, dot) : name).toLowerCase();
  return { dirKey, stemKey };
}

/**
 * Plans which unwritable raster deliveries are converted to `.jpeg` at the door and
 * which are skipped because a supported raster or earlier convertible raster shares the stem.
 */
export function planDoorDelivery<T extends DoorDeliveryInput>(
  items: readonly T[],
): DoorDeliveryPlan<T> {
  interface IndexedItem {
    index: number;
    item: T;
  }

  const plannedByIndex = new Map<number, DoorPlannedEntry<T>>();
  const rasterGroups = new Map<string, IndexedItem[]>();

  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (item.family !== 'raster') {
      plannedByIndex.set(index, {
        item,
        doorConvert: false,
        targetRelativePath: item.relativePath,
      });
      continue;
    }

    const { dirKey, stemKey } = folderAndStemKey(item.relativePath);
    const groupKey = `${dirKey}\0${stemKey}`;
    let group = rasterGroups.get(groupKey);
    if (!group) {
      group = [];
      rasterGroups.set(groupKey, group);
    }
    group.push({ index, item });
  }

  const skipped: Array<DoorSkippedEntry<T>> = [];

  for (const group of rasterGroups.values()) {
    const supported: IndexedItem[] = [];
    const convertible: IndexedItem[] = [];
    const otherRasters: IndexedItem[] = [];

    for (const entry of group) {
      if (isWritableMetadataExtension(entry.item.extension)) {
        supported.push(entry);
      } else if (isDoorConvertibleExtension(entry.item.extension)) {
        convertible.push(entry);
      } else {
        otherRasters.push(entry);
      }
    }

    if (supported.length > 0) {
      const winner = [...supported].sort((a, b) => compareItems(a.item, b.item))[0];
      const keptRelativePath = normalizeRelativePath(winner.item.relativePath);

      for (const entry of [...supported, ...otherRasters]) {
        plannedByIndex.set(entry.index, {
          item: entry.item,
          doorConvert: false,
          targetRelativePath: entry.item.relativePath,
        });
      }

      const sortedConvertible = [...convertible].sort((a, b) => compareItems(a.item, b.item));
      for (const entry of sortedConvertible) {
        skipped.push({
          item: entry.item,
          code: 'unwritable-superseded-by-supported',
          keptRelativePath,
          reason: `unwritable delivery format (${entry.item.extension.toLowerCase()}) shares stem with supported file ${keptRelativePath}`,
        });
      }
    } else if (convertible.length > 0) {
      const sortedConv = [...convertible].sort((a, b) => compareItems(a.item, b.item));
      const first = sortedConv[0];
      const firstTargetRel = replaceRelativeExtension(
        first.item.relativePath,
        DOOR_CONVERSION_TARGET_EXTENSION,
      );

      plannedByIndex.set(first.index, {
        item: first.item,
        doorConvert: true,
        targetRelativePath: firstTargetRel,
      });

      for (const entry of otherRasters) {
        plannedByIndex.set(entry.index, {
          item: entry.item,
          doorConvert: false,
          targetRelativePath: entry.item.relativePath,
        });
      }

      const keptRelativePath = normalizeRelativePath(first.item.relativePath);
      for (const dup of sortedConv.slice(1)) {
        skipped.push({
          item: dup.item,
          code: 'unwritable-duplicate-stem',
          keptRelativePath,
          reason: `duplicate unwritable delivery format (${dup.item.extension.toLowerCase()}) shares stem with ${keptRelativePath} (converted to ${firstTargetRel})`,
        });
      }
    } else {
      for (const entry of otherRasters) {
        plannedByIndex.set(entry.index, {
          item: entry.item,
          doorConvert: false,
          targetRelativePath: entry.item.relativePath,
        });
      }
    }
  }

  const kept: Array<DoorPlannedEntry<T>> = [];
  for (let index = 0; index < items.length; index++) {
    const planned = plannedByIndex.get(index);
    if (planned) {
      kept.push(planned);
    }
  }

  return { kept, skipped };
}

function encodeSrgbTransferClamped(linear: number): number {
  const c = linear <= 0 ? 0 : linear >= 1 ? 1 : linear;
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Converts an unwritable delivery raster (such as `.heic` or `.heif`) to a full-resolution
 * 8-bit sRGB MozJPEG (Q=95, 4:4:4 chroma subsampling, embedded compact sRGB ICC v2) at
 * `outputJpegPath` without modifying `sourcePath` or its parent directory.
 */
export async function convertUnwritableDeliveryToJpeg(
  options: ConvertDeliveryAtDoorOptions,
): Promise<ConvertDeliveryAtDoorResult> {
  const { sourcePath, outputJpegPath, stagingRootDir } = options;
  const ext = path.extname(sourcePath);
  if (!isDoorConvertibleExtension(ext)) {
    throw new Error(
      `Refusing door conversion for unsupported extension "${ext || '(none)'}" (${path.basename(sourcePath)}).`,
    );
  }
  await assertFilesLocal(options.platform ?? createDefaultPlatformAdapter(), [sourcePath]);

  let srcMeta: Metadata | null;
  try {
    srcMeta = await sharp(sourcePath, { failOn: 'none', sequentialRead: true }).metadata();
  } catch {
    srcMeta = null;
  }

  const hasAlpha = Boolean(srcMeta?.hasAlpha);
  const isCmyk = srcMeta?.space === 'cmyk';

  let iccTempDir: string | null = null;
  let srgbIccPath = getBundledCompactSrgbProfilePath();

  let sourceProfile: ParsedIccProfile | null = null;
  let hasNonMatrixEmbeddedIcc = false;
  if (srcMeta?.icc && srcMeta.icc.length >= 132) {
    try {
      const parsed = parseIccProfile(srcMeta.icc);
      if (parsed.isMatrixRgb) {
        sourceProfile = parsed;
      } else {
        hasNonMatrixEmbeddedIcc = true;
      }
    } catch {
      sourceProfile = null;
    }
  }
  if (!sourceProfile && !hasNonMatrixEmbeddedIcc && !isCmyk) {
    sourceProfile = parseIccProfile(buildCompactSrgbIccV2());
  }

  await fs.promises.mkdir(path.dirname(outputJpegPath), { recursive: true });
  const tmpOut = path.join(path.dirname(outputJpegPath), `.teka-tmp-door-${crypto.randomUUID()}.jpg`);
  const tmpTagged = path.join(
    path.dirname(outputJpegPath),
    `.teka-tmp-door-meta-${crypto.randomUUID()}.jpg`,
  );
  let ownedExiftool: PersistentExifToolEngine | null = null;

  try {
    if (!fs.existsSync(srgbIccPath)) {
      iccTempDir = path.join(stagingRootDir ?? os.tmpdir(), `door-icc-${crypto.randomUUID()}`);
      await fs.promises.mkdir(iccTempDir, { recursive: true });
      srgbIccPath = path.join(iccTempDir, 'sRGB-v2-compact.icc');
      await fs.promises.writeFile(srgbIccPath, buildCompactSrgbIccV2());
    }

    let outWidth: number;
    let outHeight: number;

    if (sourceProfile && sourceProfile.isMatrixRgb && !isCmyk) {
      const { data: rawBuf, info } = await runWithRasterFallback(
        sourcePath,
        { failOn: 'none', sequentialRead: true, limitInputPixels: false },
        (input) => {
          let pipe = input.rotate();
          if (hasAlpha) {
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

      const out8 = Buffer.allocUnsafe(transformed.linearSrgb.length);
      for (let i = 0; i < transformed.linearSrgb.length; i++) {
        const val = Math.round(encodeSrgbTransferClamped(transformed.linearSrgb[i]) * 255);
        out8[i] = val <= 0 ? 0 : val >= 255 ? 255 : val;
      }

      await sharp(out8, { raw: { width: info.width, height: info.height, channels: 3 } })
        .withIccProfile(srgbIccPath)
        .jpeg({
          quality: DOOR_CONVERSION_JPEG_QUALITY,
          mozjpeg: true,
          chromaSubsampling: DOOR_CONVERSION_CHROMA_SUBSAMPLING,
        })
        .toFile(tmpOut);

      outWidth = info.width;
      outHeight = info.height;
    } else {
      const info = await runWithRasterFallback(
        sourcePath,
        { failOn: 'none', sequentialRead: true, limitInputPixels: false },
        (input) => {
          let pipe = input.rotate();
          if (hasAlpha) {
            pipe = pipe.flatten({ background: { r: 255, g: 255, b: 255 } });
          }
          return pipe
            .toColorspace('srgb')
            .withIccProfile(srgbIccPath)
            .jpeg({
              quality: DOOR_CONVERSION_JPEG_QUALITY,
              mozjpeg: true,
              chromaSubsampling: DOOR_CONVERSION_CHROMA_SUBSAMPLING,
            })
            .toFile(tmpOut);
        },
      );

      outWidth = info.width;
      outHeight = info.height;
    }

    const activeExiftool =
      options.exiftool ?? (ownedExiftool = new PersistentExifToolEngine({ maxWorkers: 1 }));
    let srcTags: RawTagRecord | null = null;
    try {
      const tags = await activeExiftool.readRawTags(sourcePath);
      if (!tags['ExifTool:Error'] && typeof tags['File:FileType'] === 'string') {
        srcTags = tags;
      }
    } catch {
      srcTags = null;
    }

    let finalTmp = tmpOut;
    if (srcTags !== null) {
      const expectedCaptureDate = extractCaptureDateIso(srcTags);
      const exifArgs = [
        '-TagsFromFile',
        sourcePath,
        '-EXIF:CreateDate<MediaCreateDate',
        '-EXIF:CreateDate<CreateDate',
        '-EXIF:DateTimeOriginal<DateTimeOriginal',
        '-EXIF:All',
        '-GPS:All',
        '-XMP:All',
        '-IPTC:All',
        '-EXIF:Orientation#=1',
        '-XMP-tiff:Orientation=',
        '-EXIF:ColorSpace#=1',
        `-EXIF:ExifImageWidth=${outWidth}`,
        `-EXIF:ExifImageHeight=${outHeight}`,
        '-ThumbnailImage=',
      ];
      await activeExiftool.writeMetadataToStaging(tmpOut, tmpTagged, exifArgs);

      if (expectedCaptureDate !== null) {
        const outTags = await activeExiftool.readRawTags(tmpTagged);
        const actualCaptureDate = extractCaptureDateIso(outTags);
        if (actualCaptureDate !== expectedCaptureDate) {
          throw new Error(
            `Door conversion failed capture-date verification for ${path.basename(sourcePath)}: expected ${expectedCaptureDate}, got ${actualCaptureDate ?? 'none'}.`,
          );
        }
      }
      finalTmp = tmpTagged;
    }

    const [sha256, st] = await Promise.all([computeFileSha256(finalTmp), fs.promises.stat(finalTmp)]);
    await fs.promises.rename(finalTmp, outputJpegPath);

    return {
      outputPath: outputJpegPath,
      width: outWidth,
      height: outHeight,
      size: st.size,
      sha256,
    };
  } finally {
    await fs.promises.rm(tmpOut, { force: true }).catch(() => undefined);
    await fs.promises.rm(tmpTagged, { force: true }).catch(() => undefined);
    if (ownedExiftool) {
      await ownedExiftool.close().catch(() => undefined);
    }
    if (iccTempDir) {
      await fs.promises.rm(iccTempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/**
 * Formats a single door-conversion, skip, deduplication, or suffixing event line
 * for the session log.
 */
export function formatDoorLogLine(entry: DoorLogEntry): string {
  switch (entry.kind) {
    case 'skipped':
      return `[${entry.timestamp}] [door-skip] skipped ${entry.relativePath}: ${entry.reason}`;
    case 'converted':
      return `[${entry.timestamp}] [door-convert] converted ${entry.relativePath} -> ${entry.targetRelativePath ?? ''}: ${entry.reason}`;
    case 'dedup':
      return `[${entry.timestamp}] [door-dedup] deduplicated ${entry.relativePath}: ${entry.reason}`;
    case 'suffixed':
      return `[${entry.timestamp}] [door-suffix] suffixed ${entry.relativePath} -> ${entry.targetRelativePath ?? ''}: ${entry.reason}`;
  }
}

/**
 * Appends formatted door-conversion log lines to `session.log` inside `sessionDir`.
 * Returns the log file path, or `null` when `entries` is empty. The folder is never created: a missing one
 * means the vault was moved away.
 */
export async function appendSessionLog(
  sessionDir: string,
  entries: readonly DoorLogEntry[],
): Promise<string | null> {
  if (entries.length === 0) return null;
  const logPath = path.join(sessionDir, SESSION_LOG_FILENAME);
  await fs.promises.appendFile(logPath, `${entries.map(formatDoorLogLine).join('\n')}\n`, 'utf8');
  return logPath;
}
