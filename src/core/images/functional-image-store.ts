import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp, { type JpegOptions, type Sharp } from 'sharp';
import { foldToLatin } from '../../shared/name-key';
import { runWithRasterFallback } from '../imaging/decode';
import { extractRawEmbeddedPreview } from '../imaging/raw-preview';
import { readJson, writeJsonAtomic } from '../import-session/atomic-json';
import type { ExifToolEngine } from '../metadata/exiftool-adapter';

export const FUNCTIONAL_IMAGE_INDEX_VERSION = 1;
export const DEFAULT_COVER_WIDTH = 900;
export const DEFAULT_COVER_HEIGHT = 600;
export const DEFAULT_JPEG_QUALITY = 84;

// libvips/sharp mozjpeg hangs inside Electron's main process on Linux; fall back to standard libjpeg there.
const USE_MOZJPEG = !(Boolean(process.versions.electron) && process.platform === 'linux');

const CATEGORY_RE = /^[a-z0-9_-]+$/i;
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f]/;
const MAX_STEM_CHARS = 80;

export type FunctionalImageOrigin = 'auto' | 'teka' | 'disk';

export interface FunctionalImageSource {
  fileId?: string | null;
  documentId?: string | null;
  imageDataHash?: string | null;
  headTailHash?: string | null;
  relativePath?: string | null;
  diskPath?: string | null;
  eventId?: string | null;
  eventIds?: string[];
}

export interface FunctionalImageEntry {
  key: string;
  label: string;
  slot: string;
  fileName: string;
  origin: FunctionalImageOrigin;
  source: FunctionalImageSource;
  selectedAt: string;
  missing: boolean;
  revision: number;
  pendingRetry?: boolean;
}

export interface FunctionalImageIndex {
  schemaVersion: number;
  category: string;
  entries: Record<string, FunctionalImageEntry>;
}

export type FunctionalImageErrorCode =
  | 'INVALID_CATEGORY'
  | 'INVALID_FILE_NAME'
  | 'SOURCE_NOT_FOUND'
  | 'UNREADABLE_IMAGE'
  | 'UNREADABLE_INDEX';

export class FunctionalImageError extends Error {
  readonly code: FunctionalImageErrorCode;

  constructor(code: FunctionalImageErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'FunctionalImageError';
    this.code = code;
  }
}

export interface ProcessJpegOptions {
  width?: number;
  height?: number;
  quality?: number;
  isRaw?: boolean;
  exiftool?: ExifToolEngine;
}

function shortKeyHash(key: string, length: number): string {
  return crypto.createHash('sha256').update(key, 'utf8').digest('hex').slice(0, length);
}

/**
 * Derives a filesystem- and sync-safe stem from a display label using the app-wide `foldToLatin`
 * helper (D-168). Case is kept for readability (`Example Gallery` -> `Example-Gallery`,
 * `Galeria Łódzka` -> `Galeria-Lodzka`). Labels with no Latin characters fall back to a stable
 * key-based name so two distinct names never collide onto an empty stem.
 */
export function buildSafeFunctionalImageStem(
  label: string,
  fallbackPrefix: string,
  key: string,
): string {
  const safeFallback =
    foldToLatin(fallbackPrefix)
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean)
      .join('-')
      .toLowerCase() || 'item';

  const rawStem = foldToLatin(label)
    .replace(/\p{Cf}/gu, '')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .join('-');

  let stem = rawStem.slice(0, MAX_STEM_CHARS).replace(/-+$/g, '');
  if (!stem) {
    return `${safeFallback}-${shortKeyHash(key, 8)}`;
  }
  if (WINDOWS_RESERVED_RE.test(stem)) {
    stem = `${stem}-${shortKeyHash(key, 6)}`;
  }
  return stem;
}

/**
 * Allocates a stable filename `<Safe-Label>_<slot>.jpg` for an entry. An existing entry keeps
 * its filename so TEKA always looks in the same place. Collisions (checked case-insensitively
 * for APFS/macOS safety) receive a deterministic short hash suffix, never a random number.
 */
export function allocateFunctionalImageFileName(
  existingEntries: Readonly<Record<string, FunctionalImageEntry>>,
  key: string,
  label: string,
  slot: string,
  fallbackPrefix = 'item',
): string {
  const existing = existingEntries[key];
  if (existing?.fileName) {
    return existing.fileName;
  }

  const safeSlot =
    foldToLatin(slot)
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean)
      .join('-')
      .toLowerCase() || 'image';

  const used = new Set<string>();
  for (const [entryKey, entry] of Object.entries(existingEntries)) {
    if (entryKey === key || !entry.fileName) continue;
    used.add(entry.fileName.toLowerCase());
  }

  const stem = buildSafeFunctionalImageStem(label, fallbackPrefix, key);
  const primary = `${stem}_${safeSlot}.jpg`;
  if (!used.has(primary.toLowerCase())) {
    return primary;
  }

  const hashedStem = `${stem}-${shortKeyHash(key, 6)}`;
  const hashed = `${hashedStem}_${safeSlot}.jpg`;
  if (!used.has(hashed.toLowerCase())) {
    return hashed;
  }

  let n = 2;
  while (used.has(`${hashedStem}-${n}_${safeSlot}.jpg`.toLowerCase())) {
    n += 1;
  }
  return `${hashedStem}-${n}_${safeSlot}.jpg`;
}

function emptyIndex(category: string): FunctionalImageIndex {
  return {
    schemaVersion: FUNCTIONAL_IMAGE_INDEX_VERSION,
    category,
    entries: {},
  };
}

function parseEntry(raw: unknown): FunctionalImageEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.key !== 'string' || !obj.key) return null;
  if (typeof obj.fileName !== 'string' || !obj.fileName) return null;
  const origin = obj.origin;
  if (origin !== 'auto' && origin !== 'teka' && origin !== 'disk') return null;

  const rawSource = obj.source && typeof obj.source === 'object' ? (obj.source as Record<string, unknown>) : {};
  const source: FunctionalImageSource = {
    ...(typeof rawSource.fileId === 'string' ? { fileId: rawSource.fileId } : {}),
    ...(typeof rawSource.documentId === 'string' ? { documentId: rawSource.documentId } : {}),
    ...(typeof rawSource.imageDataHash === 'string' ? { imageDataHash: rawSource.imageDataHash } : {}),
    ...(typeof rawSource.headTailHash === 'string' ? { headTailHash: rawSource.headTailHash } : {}),
    ...(typeof rawSource.relativePath === 'string' ? { relativePath: rawSource.relativePath } : {}),
    ...(typeof rawSource.diskPath === 'string' ? { diskPath: rawSource.diskPath } : {}),
    ...(typeof rawSource.eventId === 'string' ? { eventId: rawSource.eventId } : {}),
    ...(Array.isArray(rawSource.eventIds)
      ? { eventIds: rawSource.eventIds.filter((id): id is string => typeof id === 'string') }
      : {}),
  };

  return {
    key: obj.key,
    label: typeof obj.label === 'string' ? obj.label : obj.key,
    slot: typeof obj.slot === 'string' && obj.slot ? obj.slot : 'cover',
    fileName: obj.fileName,
    origin,
    source,
    selectedAt: typeof obj.selectedAt === 'string' ? obj.selectedAt : '',
    missing: Boolean(obj.missing),
    revision: typeof obj.revision === 'number' && Number.isFinite(obj.revision) ? obj.revision : 0,
    ...(obj.pendingRetry ? { pendingRetry: true } : {}),
  };
}

/**
 * Generic, Electron-agnostic local store for machine-local functional UI images (venue covers,
 * future portraits or thumbnails). Lives in app data (`<data>/archives/<vaultId>/images/<category>/`),
 * strictly outside the synced vault.
 */
export class FunctionalImageStore {
  readonly category: string;
  readonly categoryDir: string;
  readonly indexPath: string;

  constructor(imagesRootDir: string, category: string) {
    if (!CATEGORY_RE.test(category)) {
      throw new FunctionalImageError(
        'INVALID_CATEGORY',
        `Invalid functional image category: ${category}`,
      );
    }
    this.category = category;
    this.categoryDir = path.join(path.resolve(imagesRootDir), category);
    this.indexPath = path.join(this.categoryDir, 'index.json');
  }

  /**
   * Empty only when there is no index yet. An index that cannot be read in full throws, so that
   * nothing is written over choices the person made.
   */
  readIndex(): FunctionalImageIndex {
    const unreadable = (cause?: unknown): FunctionalImageError =>
      new FunctionalImageError(
        'UNREADABLE_INDEX',
        'TEKA could not read its record of venue cover pictures, so it changed nothing. Restart TEKA and try again. If this keeps happening, update TEKA.',
        cause,
      );

    let raw: Record<string, unknown> | null;
    try {
      raw = readJson<Record<string, unknown>>(this.indexPath);
      // `readJson` also gives null for a file holding the word `null`.
      if (raw === null && !fs.existsSync(this.indexPath)) return emptyIndex(this.category);
    } catch (err) {
      throw unreadable(err);
    }

    if (
      !raw ||
      typeof raw.schemaVersion !== 'number' ||
      raw.schemaVersion > FUNCTIONAL_IMAGE_INDEX_VERSION ||
      !raw.entries ||
      typeof raw.entries !== 'object'
    ) {
      throw unreadable();
    }

    const entries: Record<string, FunctionalImageEntry> = {};
    for (const [k, v] of Object.entries(raw.entries)) {
      const parsed = parseEntry(v);
      if (!parsed || parsed.key !== k) throw unreadable();
      entries[k] = parsed;
    }
    return { schemaVersion: raw.schemaVersion, category: this.category, entries };
  }

  writeIndex(index: FunctionalImageIndex): void {
    writeJsonAtomic(
      this.indexPath,
      {
        schemaVersion: FUNCTIONAL_IMAGE_INDEX_VERSION,
        category: this.category,
        entries: index.entries,
      },
      { createDir: true },
    );
  }

  getEntry(key: string): FunctionalImageEntry | null {
    return this.readIndex().entries[key] ?? null;
  }

  upsertEntry(entry: FunctionalImageEntry): void {
    const index = this.readIndex();
    index.entries[entry.key] = entry;
    this.writeIndex(index);
  }

  /**
   * Resolves `fileName` inside this category directory, rejecting traversal, separators,
   * and control characters. Returns null if the name is unsafe.
   */
  resolveSafeFilePath(fileName: string): string | null {
    if (!fileName || fileName === '.' || fileName === '..') return null;
    if (fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) return null;
    if (CONTROL_CHAR_RE.test(fileName)) return null;
    const baseDir = path.resolve(this.categoryDir);
    const resolved = path.resolve(baseDir, fileName);
    const prefix = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
    if (!resolved.startsWith(prefix)) return null;
    return resolved;
  }

  hasFileOnDisk(fileName: string): boolean {
    const resolved = this.resolveSafeFilePath(fileName);
    if (!resolved) return false;
    try {
      return fs.statSync(resolved).isFile();
    } catch {
      return false;
    }
  }

  /**
   * Decodes, rotates, flattens alpha onto white, crops to `width x height` (default 900x600),
   * converts to sRGB, strips all EXIF/XMP/IPTC/ICC metadata, and writes an atomic JPEG to
   * `<categoryDir>/<fileName>`. Existing files are untouched if decoding fails.
   */
  async processAndWriteJpeg(
    sourcePath: string,
    fileName: string,
    options: ProcessJpegOptions = {},
  ): Promise<string> {
    const targetPath = this.resolveSafeFilePath(fileName);
    if (!targetPath) {
      throw new FunctionalImageError(
        'INVALID_FILE_NAME',
        'Could not save the picture because the file name was not valid.',
      );
    }

    const width = options.width ?? DEFAULT_COVER_WIDTH;
    const height = options.height ?? DEFAULT_COVER_HEIGHT;
    const quality = options.quality ?? DEFAULT_JPEG_QUALITY;
    const jpegOptions: JpegOptions = USE_MOZJPEG ? { quality, mozjpeg: true } : { quality };
    const baseName = path.basename(sourcePath);

    if (!fs.existsSync(sourcePath)) {
      throw new FunctionalImageError(
        'SOURCE_NOT_FOUND',
        `Could not find “${baseName}”. Choose another picture and try again.`,
      );
    }

    await fs.promises.mkdir(this.categoryDir, { recursive: true });
    const tmpPath = path.join(this.categoryDir, `.teka-tmp-${crypto.randomUUID()}.jpg`);

    const buildPipeline = (input: Sharp) =>
      input
        .rotate()
        .flatten({ background: '#ffffff' })
        .resize({ width, height, fit: 'cover', position: 'centre' })
        .toColorspace('srgb')
        .jpeg(jpegOptions)
        .toFile(tmpPath);

    try {
      if (options.isRaw) {
        if (!options.exiftool) {
          throw new FunctionalImageError(
            'UNREADABLE_IMAGE',
            `TEKA could not read “${baseName}” as an image. Choose a JPEG, PNG, TIFF, WebP, or HEIC picture and try again.`,
          );
        }
        const previewBuf = await extractRawEmbeddedPreview(sourcePath, options.exiftool);
        if (!previewBuf) {
          throw new FunctionalImageError(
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

      await fs.promises.rename(tmpPath, targetPath);
      return targetPath;
    } catch (err) {
      await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
      if (err instanceof FunctionalImageError) throw err;

      const nodeCode = (err as NodeJS.ErrnoException | null)?.code;
      if (nodeCode === 'ENOENT') {
        throw new FunctionalImageError(
          'SOURCE_NOT_FOUND',
          `Could not find “${baseName}”. Choose another picture and try again.`,
          err,
        );
      }

      throw new FunctionalImageError(
        'UNREADABLE_IMAGE',
        `TEKA could not read “${baseName}” as an image. Choose a JPEG, PNG, TIFF, WebP, or HEIC picture and try again.`,
        err,
      );
    }
  }

  /**
   * Moves an entry to a new key and label, renaming its JPEG file safely (including case-only
   * renames on case-insensitive filesystems).
   */
  async renameEntry(
    oldKey: string,
    newKey: string,
    newLabel: string,
    fallbackPrefix = 'item',
  ): Promise<FunctionalImageEntry | null> {
    const index = this.readIndex();
    const entry = index.entries[oldKey];
    if (!entry) return null;
    if (oldKey !== newKey && index.entries[newKey]) {
      return null;
    }

    const remaining: Record<string, FunctionalImageEntry> = {};
    for (const [k, v] of Object.entries(index.entries)) {
      if (k !== oldKey) remaining[k] = v;
    }

    const newFileName = allocateFunctionalImageFileName(
      remaining,
      newKey,
      newLabel,
      entry.slot,
      fallbackPrefix,
    );

    const oldPath = this.resolveSafeFilePath(entry.fileName);
    const newPath = this.resolveSafeFilePath(newFileName);

    if (oldPath && newPath && oldPath !== newPath && fs.existsSync(oldPath)) {
      if (oldPath.toLowerCase() === newPath.toLowerCase()) {
        const tmpPath = path.join(this.categoryDir, `.teka-tmp-${crypto.randomUUID()}.jpg`);
        await fs.promises.rename(oldPath, tmpPath);
        await fs.promises.rename(tmpPath, newPath);
      } else {
        await fs.promises.rename(oldPath, newPath);
      }
    }

    const updated: FunctionalImageEntry = {
      ...entry,
      key: newKey,
      label: newLabel,
      fileName: newFileName,
      revision: entry.revision + 1,
    };

    delete index.entries[oldKey];
    index.entries[newKey] = updated;
    this.writeIndex(index);
    return updated;
  }
}
