/**
 * Wiring + accuracy tests for the HEIC fallback. Both sharp (only for `activeHeicPath`) and
 * heic-decode are mocked so routing and downstream pixel/color/PDQ/provenance behavior are
 * provable on any machine without requiring system libde265.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Sharp } from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExifToolEngine } from '../../src/core/metadata/exiftool-adapter';

type SharpConstructor = typeof import('sharp').default;

type Stage = 'file' | 'raw';
const calls: Stage[] = [];

let fileOutcome: 'hevc' | 'warning' | 'other' = 'hevc';
let decoderOutcome: 'ok' | 'fail' = 'ok';
let metadataOutcome: 'ok' | 'empty' | 'fail' = 'ok';
let activeHeicPath = '';
let simulatedIcc: Buffer | undefined;
let simulatedDecoded: { width: number; height: number; data: Uint8Array } = {
  width: 4,
  height: 4,
  data: new Uint8Array(4 * 4 * 4),
};

interface MockSharpChain {
  rotate: () => MockSharpChain;
  resize: () => MockSharpChain;
  flatten: () => MockSharpChain;
  toColorspace: () => MockSharpChain;
  toColourspace: () => MockSharpChain;
  removeAlpha: () => MockSharpChain;
  grayscale: () => MockSharpChain;
  withIccProfile: () => MockSharpChain;
  jpeg: () => MockSharpChain;
  png: () => MockSharpChain;
  raw: () => MockSharpChain;
  metadata: () => Promise<{
    format: string;
    width?: number;
    height?: number;
    space: string;
    channels: number;
    depth: string;
    hasAlpha: boolean;
    icc: Buffer | undefined;
  }>;
  toBuffer: () => Promise<never>;
  toFile: () => Promise<never>;
}

vi.mock('sharp', async () => {
  const actualMod = await vi.importActual<{ default: SharpConstructor }>('sharp');
  const actualSharp = actualMod.default;
  return {
    default: (
      input: unknown,
      options?: { raw?: { width: number; height: number; channels: number } },
    ) => {
      if (typeof input === 'string' && activeHeicPath && input === activeHeicPath) {
        const rejectFile = (): Promise<never> => {
          calls.push('file');
          return Promise.reject(
            new Error(
              fileOutcome === 'hevc'
                ? 'heif: Error while loading plugin: HEVC (a suitable decoder plugin is libde265)'
                : fileOutcome === 'warning'
                  ? 'Warning treated as error due to failOn setting\nerror in tile 0 x 0'
                  : 'Input file is missing',
            ),
          );
        };
        const chain: MockSharpChain = {
          rotate: () => chain,
          resize: () => chain,
          flatten: () => chain,
          toColorspace: () => chain,
          toColourspace: () => chain,
          removeAlpha: () => chain,
          grayscale: () => chain,
          withIccProfile: () => chain,
          jpeg: () => chain,
          png: () => chain,
          raw: () => chain,
          metadata: async () => {
            if (metadataOutcome === 'fail') {
              throw new Error('heif: metadata header unreadable');
            }
            return {
              format: 'heif',
              width: metadataOutcome === 'empty' ? undefined : simulatedDecoded.width,
              height: metadataOutcome === 'empty' ? undefined : simulatedDecoded.height,
              space: 'srgb',
              channels: 3,
              depth: 'uchar',
              hasAlpha: false,
              icc: simulatedIcc,
            };
          },
          toBuffer: rejectFile,
          toFile: rejectFile,
        };
        return chain;
      }

      if (options?.raw) {
        calls.push('raw');
      }
      return actualSharp(
        input as Parameters<typeof actualSharp>[0],
        options as Parameters<typeof actualSharp>[1],
      );
    },
  };
});

vi.mock('heic-decode', () => ({
  default: async () => {
    if (decoderOutcome === 'fail') throw new Error('libheif: unreadable');
    return simulatedDecoded;
  },
}));

const { default: sharpForTest } = await vi.importActual<{ default: SharpConstructor }>('sharp');
const { generatedPixels } = await import('../fixtures/generated-images');
const { getHeicFallbackStats, runWithRasterFallback } = await import('../../src/core/imaging/decode');
const { hashImageData } = await import('../../src/core/identity');
const { probeImageDimensions } = await import('../../src/core/imaging/dimensions');
const { computeGamutWarningOverlay, convertMasterToJpeg, transformRgb16ToLinearSrgb } =
  await import('../../src/core/imaging/color-pipeline');
const { buildAdobeRgbIccV2, parseIccProfile } = await import('../../src/core/imaging/icc-profiles');
const { computePdqForFile, VERIFIED_MAX_HAMMING } = await import(
  '../../src/core/ingest/stacking/verify'
);
const { minDihedralHamming } = await import('../../src/core/provenance/pdq');
const { ProvenanceService } = await import('../../src/core/provenance/provenance-service');
const { CacheDb } = await import('../../src/core/db/database');
const { resolveArchiveCachePaths } = await import('../../src/core/db/paths');

function makeSolidRgba(width: number, height: number, r: number, g: number, b: number): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const offset = i * 4;
    out[offset] = r;
    out[offset + 1] = g;
    out[offset + 2] = b;
    out[offset + 3] = 255;
  }
  return out;
}

/** A generated picture as RGBA, the pixel layout `heic-decode` returns. */
function makeSampleRgba(): { width: number; height: number; data: Uint8Array } {
  const { data: rgb, width, height } = generatedPixels(1);
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = rgb[i * 3];
    data[i * 4 + 1] = rgb[i * 3 + 1];
    data[i * 4 + 2] = rgb[i * 3 + 2];
    data[i * 4 + 3] = 255;
  }
  return { width, height, data };
}

function encodeSrgbTransfer(linear: number): number {
  const c = Math.max(0, Math.min(1, linear));
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

function insertTestFileRow(db: InstanceType<typeof CacheDb>, fileId: string, filePath: string): void {
  const fileName = path.basename(filePath);
  const ext = path.extname(filePath).toLowerCase();
  db.db
    .prepare(
      `INSERT INTO files (
        file_id, raw_fs_path, canonical_nfc_path, relative_nfc_path,
        parent_dir_nfc, logical_parent_dir_nfc, file_name_nfc, extension,
        shot_key, asset_role, image_role, st_dev, st_ino, st_size, st_mtime_ms, indexed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'work_stack', 'web', 1, 1, 100, 1000, 1000)`,
    )
    .run(
      fileId,
      filePath,
      filePath,
      fileName,
      path.dirname(filePath),
      path.dirname(filePath),
      fileName,
      ext,
      `::${fileId}`,
    );
}

const run = (input: Sharp): Promise<Buffer> => input.jpeg().toBuffer();

describe('runWithRasterFallback', () => {
  let dir: string;
  let heicPath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-heic-fallback-'));
    heicPath = path.join(dir, 'IMG_0001.heic');
    fs.writeFileSync(heicPath, Buffer.from('not really a heic, the mocks do not care'));
    calls.length = 0;
    fileOutcome = 'hevc';
    decoderOutcome = 'ok';
    metadataOutcome = 'ok';
    activeHeicPath = heicPath;
    simulatedIcc = undefined;
    simulatedDecoded = { width: 4, height: 4, data: new Uint8Array(4 * 4 * 4) };
  });

  afterEach(() => {
    activeHeicPath = '';
    metadataOutcome = 'ok';
    simulatedIcc = undefined;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('falls back to the wasm decoder on the HEVC error and runs the pipeline over the raw pixels', async () => {
    const before = getHeicFallbackStats().count;
    const out = await runWithRasterFallback(heicPath, { failOn: 'none' }, (input) => run(input));

    expect(out[0]).toBe(0xff);
    expect(out[1]).toBe(0xd8);
    expect(calls).toEqual(['file', 'raw']);
    expect(getHeicFallbackStats().count).toBe(before + 1);
    expect(getHeicFallbackStats().peakBufferBytes).toBeGreaterThanOrEqual(64);
  });

  it('falls back when libvips turns a HEIC warning into an error before the HEVC message', async () => {
    fileOutcome = 'warning';
    const before = getHeicFallbackStats().count;
    const out = await runWithRasterFallback(heicPath, {}, (input) => run(input));

    expect(out[0]).toBe(0xff);
    expect(out[1]).toBe(0xd8);
    expect(calls).toEqual(['file', 'raw']);
    expect(getHeicFallbackStats().count).toBe(before + 1);
  });

  it('does not touch the fallback for any other error, and rethrows it unchanged', async () => {
    fileOutcome = 'other';
    await expect(runWithRasterFallback(heicPath, {}, (input) => run(input))).rejects.toThrow(
      'Input file is missing',
    );
    expect(calls).toEqual(['file']);
  });

  it('names the file and the format when the wasm decoder also fails', async () => {
    decoderOutcome = 'fail';
    await expect(runWithRasterFallback(heicPath, {}, (input) => run(input))).rejects.toThrow(
      'Cannot decode IMG_0001.heic: heic pixels are unreadable',
    );
    expect(calls).toEqual(['file']);
  });
});

describe('HEIC fallback wiring in color-pipeline, verify, and provenance', () => {
  let dir: string;
  let heicPath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-heic-wiring-'));
    heicPath = path.join(dir, 'IMG_0001.heic');
    fs.writeFileSync(heicPath, Buffer.from('not really a heic, the mocks do not care'));
    calls.length = 0;
    fileOutcome = 'hevc';
    decoderOutcome = 'ok';
    metadataOutcome = 'ok';
    activeHeicPath = heicPath;
    simulatedIcc = undefined;
    simulatedDecoded = { width: 4, height: 4, data: new Uint8Array(4 * 4 * 4) };
  });

  afterEach(() => {
    activeHeicPath = '';
    metadataOutcome = 'ok';
    simulatedIcc = undefined;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('routes convertMasterToJpeg through HEIC fallback and applies Adobe RGB to sRGB conversion', async () => {
    const adobeIcc = buildAdobeRgbIccV2();
    simulatedIcc = adobeIcc;
    simulatedDecoded = {
      width: 32,
      height: 32,
      data: makeSolidRgba(32, 32, 80, 180, 80),
    };

    const outputJpegPath = path.join(dir, 'output.jpg');
    const exiftool = {
      writeMetadataToStaging: async (src: string, dst: string) => {
        await fs.promises.copyFile(src, dst);
      },
    } as unknown as ExifToolEngine;

    const before = getHeicFallbackStats().count;
    await convertMasterToJpeg({ masterPath: heicPath, outputJpegPath, exiftool });

    expect(getHeicFallbackStats().count).toBe(before + 1);
    expect(calls).toContain('file');
    expect(calls).toContain('raw');

    const outMeta = await sharpForTest(outputJpegPath).metadata();
    expect(outMeta.icc).toBeDefined();
    if (!outMeta.icc) {
      throw new Error('Expected output JPEG to contain embedded sRGB ICC profile');
    }
    expect(parseIccProfile(outMeta.icc).description).toBe('sRGB IEC61966-2.1');

    const rgb16 = new Uint16Array([
      Math.round((80 / 255) * 65535),
      Math.round((180 / 255) * 65535),
      Math.round((80 / 255) * 65535),
    ]);
    const { linearSrgb } = transformRgb16ToLinearSrgb(rgb16, parseIccProfile(adobeIcc));
    const expectedR = Math.round(encodeSrgbTransfer(linearSrgb[0]) * 255);
    const expectedG = Math.round(encodeSrgbTransfer(linearSrgb[1]) * 255);
    const expectedB = Math.round(encodeSrgbTransfer(linearSrgb[2]) * 255);

    const { data: rawPixels, info } = await sharpForTest(outputJpegPath)
      .raw()
      .toBuffer({ resolveWithObject: true });
    const cx = Math.floor(info.width / 2);
    const cy = Math.floor(info.height / 2);
    const offset = (cy * info.width + cx) * info.channels;
    const actualR = rawPixels[offset];
    const actualG = rawPixels[offset + 1];
    const actualB = rawPixels[offset + 2];

    expect(Math.abs(actualR - expectedR)).toBeLessThanOrEqual(4);
    expect(Math.abs(actualG - expectedG)).toBeLessThanOrEqual(4);
    expect(Math.abs(actualB - expectedB)).toBeLessThanOrEqual(4);
    expect(Math.abs(actualR - 80)).toBeGreaterThan(30);
  });

  it('routes computeGamutWarningOverlay through HEIC fallback and detects out-of-gamut Adobe RGB green', async () => {
    simulatedIcc = buildAdobeRgbIccV2();
    simulatedDecoded = {
      width: 16,
      height: 16,
      data: makeSolidRgba(16, 16, 0, 255, 0),
    };

    const before = getHeicFallbackStats().count;
    const res = await computeGamutWarningOverlay(heicPath, 1200);

    expect(getHeicFallbackStats().count).toBe(before + 1);
    expect(res.outOfGamutPercent).toBeGreaterThan(90);
    expect(res.width).toBe(16);
    expect(res.height).toBe(16);
    expect(res.overlayPng.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });

  it('routes computePdqForFile through HEIC fallback, matches JPEG derivative, and returns null on failure', async () => {
    const sample = makeSampleRgba();
    simulatedDecoded = sample;

    const before = getHeicFallbackStats().count;
    const heicPdq = await computePdqForFile(heicPath);

    expect(heicPdq).not.toBeNull();
    if (!heicPdq) {
      throw new Error('Expected non-null PDQ result for HEIC');
    }
    expect(heicPdq.pdq.length).toBe(32);
    expect(heicPdq.quality).toBeGreaterThanOrEqual(50);
    expect(getHeicFallbackStats().count).toBe(before + 1);

    const jpgPath = path.join(dir, 'pattern.jpg');
    await sharpForTest(Buffer.from(sample.data), {
      raw: { width: sample.width, height: sample.height, channels: 4 },
    })
      .removeAlpha()
      .jpeg({ quality: 92 })
      .toFile(jpgPath);

    const jpgPdq = await computePdqForFile(jpgPath);
    expect(jpgPdq).not.toBeNull();
    if (!jpgPdq) {
      throw new Error('Expected non-null PDQ result for JPEG');
    }
    expect(minDihedralHamming(heicPdq.pdq, jpgPdq.pdq)).toBeLessThanOrEqual(VERIFIED_MAX_HAMMING);

    decoderOutcome = 'fail';
    expect(await computePdqForFile(heicPath)).toBeNull();
  });

  it('routes ProvenanceService.fingerprintAsset and findSource through HEIC fallback', async () => {
    const sample = makeSampleRgba();
    simulatedDecoded = sample;

    const archiveDir = path.join(dir, 'archive');
    const cacheDir = path.join(dir, 'cache');
    fs.mkdirSync(archiveDir, { recursive: true });

    const jpgPath = path.join(archiveDir, 'pattern.jpg');
    await sharpForTest(Buffer.from(sample.data), {
      raw: { width: sample.width, height: sample.height, channels: 4 },
    })
      .removeAlpha()
      .jpeg({ quality: 92 })
      .toFile(jpgPath);

    const cachePaths = resolveArchiveCachePaths(cacheDir, archiveDir);
    const db = new CacheDb(cachePaths.dbPath, cachePaths.archiveCacheDir);
    try {
      insertTestFileRow(db, 'heic-1', heicPath);
      insertTestFileRow(db, 'jpg-1', jpgPath);

      const service = new ProvenanceService({ db: db.db });
      const before = getHeicFallbackStats().count;

      const heicRow = await service.fingerprintAsset('heic-1', heicPath);
      await service.fingerprintAsset('jpg-1', jpgPath);

      expect(heicRow.anchorSource).toBe('preview');
      expect(heicRow.anchorWidth).toBe(sample.width);
      expect(heicRow.anchorHeight).toBe(sample.height);
      expect(heicRow.pdq.length).toBe(32);
      expect(heicRow.pdqQuality).toBeGreaterThanOrEqual(50);
      expect(getHeicFallbackStats().count).toBe(before + 1);

      const match = await service.findSource('jpg-1');
      expect(match.status).toBe('linked');
      expect(match.sourceAssetId).toBe('heic-1');
    } finally {
      db.close();
    }
  });
});

describe('HEIC fallback wiring in hashImageData and probeImageDimensions', () => {
  let dir: string;
  let heicPath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-heic-id-dims-'));
    heicPath = path.join(dir, 'IMG_0001.heic');
    fs.writeFileSync(heicPath, Buffer.from('not really a heic, the mocks do not care'));
    calls.length = 0;
    fileOutcome = 'hevc';
    decoderOutcome = 'ok';
    metadataOutcome = 'ok';
    activeHeicPath = heicPath;
    simulatedIcc = undefined;
    simulatedDecoded = { width: 4, height: 4, data: new Uint8Array(4 * 4 * 4) };
  });

  afterEach(() => {
    activeHeicPath = '';
    metadataOutcome = 'ok';
    simulatedIcc = undefined;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('routes hashImageData through HEIC fallback to produce a pixel-invariant raw-pixels hash', async () => {
    const pixelsA = makeSolidRgba(12, 8, 40, 120, 200);
    simulatedDecoded = { width: 12, height: 8, data: pixelsA };

    const expectedPxHash = crypto
      .createHash('sha256')
      .update('12x8x4:')
      .update(Buffer.from(pixelsA.buffer, pixelsA.byteOffset, pixelsA.byteLength))
      .digest('hex');

    const before = getHeicFallbackStats().count;
    const hash1 = await hashImageData(heicPath, 'raster');
    expect(hash1).toBe(`raw-pixels:${expectedPxHash}`);
    expect(calls).toEqual(['file', 'raw']);
    expect(getHeicFallbackStats().count).toBe(before + 1);

    // Changing container bytes while keeping decoded pixels identical must yield the exact same hash.
    fs.writeFileSync(heicPath, Buffer.from('different xmp/container bytes around identical hevc frame'));
    calls.length = 0;
    const hash2 = await hashImageData(heicPath, 'raster');
    expect(hash2).toBe(hash1);
    expect(calls).toEqual(['file', 'raw']);
    expect(getHeicFallbackStats().count).toBe(before + 2);

    // Changing pixel data must change the raw-pixels hash.
    simulatedDecoded = { width: 12, height: 8, data: makeSolidRgba(12, 8, 41, 120, 200) };
    const hash3 = await hashImageData(heicPath, 'raster');
    expect(hash3).toMatch(/^raw-pixels:[0-9a-f]{64}$/);
    expect(hash3).not.toBe(hash1);
  });

  it('falls back to file:<sha256> in hashImageData when WASM decode fails or sharp throws non-HEVC error', async () => {
    const rawBytes = Buffer.from('synthetic unreadable heic payload');
    fs.writeFileSync(heicPath, rawBytes);
    const expectedFileHash = `file:${crypto.createHash('sha256').update(rawBytes).digest('hex')}`;

    decoderOutcome = 'fail';
    const before = getHeicFallbackStats().count;
    expect(await hashImageData(heicPath, 'raster')).toBe(expectedFileHash);
    expect(calls).toEqual(['file']);
    expect(getHeicFallbackStats().count).toBe(before);

    decoderOutcome = 'ok';
    fileOutcome = 'other';
    calls.length = 0;
    expect(await hashImageData(heicPath, 'raster')).toBe(expectedFileHash);
    expect(calls).toEqual(['file']);
    expect(getHeicFallbackStats().count).toBe(before);
  });

  it('routes probeImageDimensions fallback 2 through HEIC fallback when header and metadata fail or omit dimensions', async () => {
    simulatedDecoded = { width: 24, height: 16, data: makeSolidRgba(24, 16, 10, 20, 30) };

    metadataOutcome = 'fail';
    const before = getHeicFallbackStats().count;
    const dimsOnThrow = await probeImageDimensions(heicPath, {
      isDataless: false,
      mediaFamily: 'raster',
    });
    expect(dimsOnThrow).toEqual({ width: 24, height: 16 });
    expect(calls).toEqual(['file', 'raw']);
    expect(getHeicFallbackStats().count).toBe(before + 1);

    calls.length = 0;
    metadataOutcome = 'empty';
    const dimsOnEmpty = await probeImageDimensions(heicPath, {
      isDataless: false,
      mediaFamily: 'raster',
    });
    expect(dimsOnEmpty).toEqual({ width: 24, height: 16 });
    expect(calls).toEqual(['file', 'raw']);
    expect(getHeicFallbackStats().count).toBe(before + 2);
  });

  it('returns null dimensions in probeImageDimensions on decode failure or dataless files', async () => {
    metadataOutcome = 'fail';
    decoderOutcome = 'fail';
    const before = getHeicFallbackStats().count;

    expect(
      await probeImageDimensions(heicPath, { isDataless: false, mediaFamily: 'raster' }),
    ).toEqual({ width: null, height: null });
    expect(calls).toEqual(['file']);
    expect(getHeicFallbackStats().count).toBe(before);

    calls.length = 0;
    decoderOutcome = 'ok';
    expect(
      await probeImageDimensions(heicPath, { isDataless: true, mediaFamily: 'raster' }),
    ).toEqual({ width: null, height: null });
    expect(calls).toEqual([]);
    expect(getHeicFallbackStats().count).toBe(before);
  });

  it('keeps non-HEIC raster hashing and dimension probing off the HEIC fallback', async () => {
    const tiffPath = path.join(dir, 'sample.tif');
    await sharpForTest(Buffer.from(makeSolidRgba(12, 10, 90, 140, 190)), {
      raw: { width: 12, height: 10, channels: 4 },
    })
      .tiff()
      .toFile(tiffPath);

    const before = getHeicFallbackStats().count;
    const tiffHash = await hashImageData(tiffPath, 'raster');
    const tiffDims = await probeImageDimensions(tiffPath, {
      isDataless: false,
      mediaFamily: 'raster',
    });

    expect(tiffHash).toMatch(/^raw-pixels:[0-9a-f]{64}$/);
    expect(tiffDims).toEqual({ width: 12, height: 10 });
    expect(getHeicFallbackStats().count).toBe(before);
  });
});
