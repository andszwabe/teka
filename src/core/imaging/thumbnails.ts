import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp, { type JpegOptions } from 'sharp';
import type { FileRecord, ThumbnailResult, ThumbnailVariant } from '../../shared/types';
import type { ExifToolEngine } from '../metadata/exiftool-adapter';
import { runWithRasterFallback } from './decode';
import { extractRawEmbeddedPreview } from './raw-preview';

const VARIANT_MAX_DIM: Record<ThumbnailVariant, number> = {
  grid: 420,
  loupe: 1800,
};

const VARIANT_QUALITY: Record<ThumbnailVariant, number> = {
  grid: 82,
  loupe: 90,
};

// libvips/sharp mozjpeg hangs inside Electron's main process on Linux; fall back to standard libjpeg there.
const USE_MOZJPEG = !(Boolean(process.versions.electron) && process.platform === 'linux');

/**
 * Fast, bounded-concurrency thumbnail service following color-and-imaging.md §4:
 *   1. SF_DATALESS -> cloud_only (never opens or downloads the file)
 *   2. JPEG -> sharp shrink-on-load
 *   3. Master TIFF/PNG -> sharp sequentialRead streaming + sRGB conversion
 *   4. RAW -> ExifTool embedded JPEG preview extraction -> sharp resize
 */
export class ThumbnailService {
  private readonly thumbsDir: string;
  private readonly exiftool: ExifToolEngine;
  private readonly inFlight = new Map<string, Promise<ThumbnailResult>>();
  private readonly maxConcurrency: number;
  private activeCount = 0;
  private readonly queue: Array<() => void> = [];

  constructor(thumbsDir: string, exiftool: ExifToolEngine, maxConcurrency?: number) {
    this.thumbsDir = thumbsDir;
    this.exiftool = exiftool;
    this.maxConcurrency = maxConcurrency ?? Math.max(2, Math.min(4, os.cpus().length));
    fs.mkdirSync(this.thumbsDir, { recursive: true });
  }

  private cacheKey(file: FileRecord, variant: ThumbnailVariant): string {
    return `${file.fileId}_${file.stMtimeMs}_${file.stSize}_${variant}.jpg`;
  }

  /** A preview made earlier, without touching the photo; null when there is none. */
  getCached(file: FileRecord, variant: ThumbnailVariant): ThumbnailResult | null {
    const cachedPath = path.join(this.thumbsDir, this.cacheKey(file, variant));
    if (!fs.existsSync(cachedPath)) return null;
    return { status: 'ready', path: cachedPath, mimeType: 'image/jpeg' };
  }

  async getOrGenerate(file: FileRecord, variant: ThumbnailVariant): Promise<ThumbnailResult> {
    if (file.isDataless) {
      return { status: 'cloud_only' };
    }

    if (file.imageRole === 'other' || file.imageRole === 'sidecar') {
      return { status: 'unsupported', reason: `No image preview for ${file.imageRole}` };
    }

    const cached = this.getCached(file, variant);
    if (cached) return cached;
    const cacheKey = this.cacheKey(file, variant);
    const cachedPath = path.join(this.thumbsDir, cacheKey);

    const existingPromise = this.inFlight.get(cacheKey);
    if (existingPromise) return existingPromise;

    const promise = this.enqueue(() => this.generateThumbnail(file, variant, cachedPath)).finally(
      () => {
        this.inFlight.delete(cacheKey);
      },
    );

    this.inFlight.set(cacheKey, promise);
    return promise;
  }

  private async enqueue<T>(task: () => Promise<T>): Promise<T> {
    if (this.activeCount >= this.maxConcurrency) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.activeCount++;
    try {
      return await task();
    } finally {
      this.activeCount--;
      const next = this.queue.shift();
      if (next) next();
    }
  }

  private async generateThumbnail(
    file: FileRecord,
    variant: ThumbnailVariant,
    cachedPath: string,
  ): Promise<ThumbnailResult> {
    const maxDim = VARIANT_MAX_DIM[variant];
    const quality = VARIANT_QUALITY[variant];
    const jpegOptions: JpegOptions = USE_MOZJPEG ? { quality, mozjpeg: true } : { quality };
    const tmpPath = `${cachedPath}.${process.pid}.${Date.now()}.tmp`;

    try {
      await fs.promises.mkdir(this.thumbsDir, { recursive: true });

      if (file.imageRole === 'web') {
        // Fast JPEG shrink-on-load path
        await runWithRasterFallback(file.rawFsPath, { failOn: 'none' }, (input) =>
          input
            .rotate()
            .resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true })
            .toColorspace('srgb')
            .jpeg(jpegOptions)
            .toFile(tmpPath),
        );
      } else if (file.imageRole === 'master') {
        // Streaming TIFF/PNG fallback with sRGB ICC conversion
        await runWithRasterFallback(
          file.rawFsPath,
          { sequentialRead: true, failOn: 'none', limitInputPixels: false },
          (input) =>
            input
              .rotate()
              .resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true })
              .toColorspace('srgb')
              .withIccProfile('srgb')
              .jpeg(jpegOptions)
              .toFile(tmpPath),
        );
      } else if (file.imageRole === 'raw') {
        // Pre-edit RAW: extract embedded JPEG preview first via ExifTool
        const previewBuf = await extractRawEmbeddedPreview(file.rawFsPath, this.exiftool);
        if (!previewBuf) {
          return { status: 'unsupported', reason: 'No embedded JPEG preview in RAW' };
        }
        await sharp(previewBuf, { failOn: 'none' })
          .rotate()
          .resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true })
          .toColorspace('srgb')
          .jpeg(jpegOptions)
          .toFile(tmpPath);
      } else {
        return { status: 'unsupported', reason: 'Unsupported tier' };
      }

      await fs.promises.rename(tmpPath, cachedPath);
      return { status: 'ready', path: cachedPath, mimeType: 'image/jpeg' };
    } catch (err) {
      await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
      return {
        status: 'unsupported',
        reason: `Cannot read ${file.fileNameNfc}: ${err instanceof Error ? err.message : 'thumbnail generation failed'}`,
      };
    }
  }
}
