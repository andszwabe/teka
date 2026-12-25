/**
 * Fallback tests for `convertUnwritableDeliveryToJpeg` on HEIC/HEIF inputs when sharp's
 * prebuilt libheif lacks libde265. Matches the `vi.mock('sharp')` + `vi.mock('heic-decode')`
 * wiring pattern so routing, full-resolution output, 4:4:4 chroma subsampling, sRGB ICC
 * embedding, and Adobe RGB -> sRGB pixel conversion are verified without system libde265.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type SharpConstructor = typeof import('sharp').default;

type Stage = 'file' | 'raw';
const calls: Stage[] = [];

let fileOutcome: 'hevc' | 'other' = 'hevc';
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
const { getHeicFallbackStats } = await import('../../src/core/imaging/decode');
const { transformRgb16ToLinearSrgb } = await import('../../src/core/imaging/color-pipeline');
const { buildAdobeRgbIccV2, parseIccProfile } = await import('../../src/core/imaging/icc-profiles');
const { convertUnwritableDeliveryToJpeg } = await import('../../src/core/ingest/door-conversion');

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

function encodeSrgbTransfer(linear: number): number {
  const c = Math.max(0, Math.min(1, linear));
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

/**
 * Extracts component sampling-factor bytes from the JPEG SOF0 (0xC0) or SOF2 (0xC2) frame header.
 * For 4:4:4 YCbCr, all three components carry `0x11` (H=1, V=1).
 */
function parseJpegSofSamplingFactors(jpegBuf: Buffer): number[] {
  if (jpegBuf.length < 4 || jpegBuf[0] !== 0xff || jpegBuf[1] !== 0xd8) {
    throw new Error('Not a valid JPEG SOI stream');
  }
  let pos = 2;
  while (pos + 1 < jpegBuf.length) {
    while (pos < jpegBuf.length && jpegBuf[pos] !== 0xff) {
      pos++;
    }
    while (pos < jpegBuf.length && jpegBuf[pos] === 0xff) {
      pos++;
    }
    if (pos >= jpegBuf.length) break;
    const marker = jpegBuf[pos];
    pos++;

    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) {
      break;
    }
    if (pos + 2 > jpegBuf.length) break;
    const segmentLength = jpegBuf.readUInt16BE(pos);
    if (marker === 0xc0 || marker === 0xc2) {
      const numComponents = jpegBuf[pos + 7];
      const factors: number[] = [];
      for (let i = 0; i < numComponents; i++) {
        factors.push(jpegBuf[pos + 8 + i * 3 + 1]);
      }
      return factors;
    }
    pos += segmentLength;
  }
  throw new Error('No SOF0/SOF2 marker found in JPEG stream');
}

describe('convertUnwritableDeliveryToJpeg HEIC fallback', () => {
  let dir: string;
  let heicPath: string;
  let sourceBytes: Buffer;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-door-heic-fallback-'));
    heicPath = path.join(dir, 'IMG_0001.heic');
    sourceBytes = Buffer.from('simulated-heic-payload-untouched');
    fs.writeFileSync(heicPath, sourceBytes);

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

  it('converts an Adobe RGB HEIC at full resolution to 4:4:4 sRGB JPEG via heic-decode fallback', async () => {
    const width = 2560;
    const height = 8;
    const adobeIcc = buildAdobeRgbIccV2();
    simulatedIcc = adobeIcc;
    simulatedDecoded = {
      width,
      height,
      data: makeSolidRgba(width, height, 0, 220, 0),
    };

    const outputDir = path.join(dir, 'out');
    const outputJpegPath = path.join(outputDir, 'IMG_0001.jpeg');
    const sourceStatBefore = fs.statSync(heicPath);
    const fallbackCountBefore = getHeicFallbackStats().count;

    const result = await convertUnwritableDeliveryToJpeg({
      sourcePath: heicPath,
      outputJpegPath,
      stagingRootDir: dir,
    });

    // 1. Both 'file' and 'raw' sharp paths ran (runWithRasterFallback triggered heic-decode).
    expect(calls[0]).toBe('file');
    expect(calls).toContain('raw');

    // 2. Output file is a valid full-resolution JPEG (no downscale above 2400px),
    // 4:4:4 chroma subsampling (SOF0/SOF2 sampling factors 0x11 and sharp metadata),
    // embedded sRGB IEC61966-2.1 ICC profile, and Adobe RGB -> sRGB pixels matching transformRgb16ToLinearSrgb.
    const jpegBytes = fs.readFileSync(outputJpegPath);
    expect(jpegBytes[0]).toBe(0xff);
    expect(jpegBytes[1]).toBe(0xd8);
    expect(jpegBytes[jpegBytes.length - 2]).toBe(0xff);
    expect(jpegBytes[jpegBytes.length - 1]).toBe(0xd9);

    expect(result.outputPath).toBe(outputJpegPath);
    expect(result.width).toBe(width);
    expect(result.height).toBe(height);
    expect(result.size).toBe(jpegBytes.length);
    expect(result.sha256).toBe(crypto.createHash('sha256').update(jpegBytes).digest('hex'));

    expect(parseJpegSofSamplingFactors(jpegBytes)).toEqual([0x11, 0x11, 0x11]);

    const outMeta = await sharpForTest(outputJpegPath).metadata();
    expect(outMeta.format).toBe('jpeg');
    expect(outMeta.width).toBe(width);
    expect(outMeta.height).toBe(height);
    expect(outMeta.chromaSubsampling).toBe('4:4:4');
    expect(outMeta.icc).toBeDefined();
    if (!outMeta.icc) {
      throw new Error('Expected output JPEG to contain embedded sRGB ICC profile');
    }
    expect(parseIccProfile(outMeta.icc).description).toBe('sRGB IEC61966-2.1');

    const rgb16 = new Uint16Array([0, Math.round((220 / 255) * 65535), 0]);
    const { linearSrgb, outOfGamutCount } = transformRgb16ToLinearSrgb(
      rgb16,
      parseIccProfile(adobeIcc),
    );
    expect(outOfGamutCount).toBe(1);
    const expectedR = Math.round(encodeSrgbTransfer(linearSrgb[0]) * 255);
    const expectedG = Math.round(encodeSrgbTransfer(linearSrgb[1]) * 255);
    const expectedB = Math.round(encodeSrgbTransfer(linearSrgb[2]) * 255);

    const { data: rawPixels, info } = await sharpForTest(outputJpegPath)
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(info.width).toBe(width);
    expect(info.height).toBe(height);
    const cx = Math.floor(info.width / 2);
    const cy = Math.floor(info.height / 2);
    const offset = (cy * info.width + cx) * info.channels;
    const actualR = rawPixels[offset];
    const actualG = rawPixels[offset + 1];
    const actualB = rawPixels[offset + 2];

    expect(Math.abs(actualR - expectedR)).toBeLessThanOrEqual(4);
    expect(Math.abs(actualG - expectedG)).toBeLessThanOrEqual(4);
    expect(Math.abs(actualB - expectedB)).toBeLessThanOrEqual(4);

    // 3. Fallback counter incremented by 1 and source file was untouched.
    expect(getHeicFallbackStats().count).toBe(fallbackCountBefore + 1);
    expect(fs.readFileSync(heicPath)).toEqual(sourceBytes);
    expect(fs.statSync(heicPath).size).toBe(sourceStatBefore.size);
    expect(fs.readdirSync(outputDir)).toEqual(['IMG_0001.jpeg']);
  });

  it('shifts in-gamut Adobe RGB colors to sRGB (not a pass-through) via heic-decode fallback', async () => {
    const width = 120;
    const height = 80;
    const adobeIcc = buildAdobeRgbIccV2();
    simulatedIcc = adobeIcc;
    simulatedDecoded = {
      width,
      height,
      data: makeSolidRgba(width, height, 80, 180, 80),
    };

    const outputJpegPath = path.join(dir, 'out-shifted', 'IMG_0001.jpeg');
    const fallbackCountBefore = getHeicFallbackStats().count;

    await convertUnwritableDeliveryToJpeg({
      sourcePath: heicPath,
      outputJpegPath,
      stagingRootDir: dir,
    });

    expect(getHeicFallbackStats().count).toBe(fallbackCountBefore + 1);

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

  it('routes a valid non-matrix embedded ICC profile through the non-matrix sRGB branch via heic-decode fallback', async () => {
    const width = 120;
    const height = 80;
    const nonMatrixIcc = Buffer.alloc(132);
    nonMatrixIcc.write('RGB ', 16, 'ascii');
    nonMatrixIcc.write('acsp', 36, 'ascii');
    nonMatrixIcc.writeUInt32BE(0, 128);
    expect(parseIccProfile(nonMatrixIcc).isMatrixRgb).toBe(false);

    simulatedIcc = nonMatrixIcc;
    simulatedDecoded = {
      width,
      height,
      data: makeSolidRgba(width, height, 180, 90, 60),
    };

    const outputDir = path.join(dir, 'out-non-matrix');
    const outputJpegPath = path.join(outputDir, 'IMG_0001.jpeg');
    const fallbackCountBefore = getHeicFallbackStats().count;

    const result = await convertUnwritableDeliveryToJpeg({
      sourcePath: heicPath,
      outputJpegPath,
      stagingRootDir: dir,
    });

    expect(calls[0]).toBe('file');
    expect(calls).toContain('raw');
    expect(getHeicFallbackStats().count).toBe(fallbackCountBefore + 1);
    expect(result.width).toBe(width);
    expect(result.height).toBe(height);

    const jpegBytes = fs.readFileSync(outputJpegPath);
    expect(parseJpegSofSamplingFactors(jpegBytes)).toEqual([0x11, 0x11, 0x11]);

    const outMeta = await sharpForTest(outputJpegPath).metadata();
    expect(outMeta.format).toBe('jpeg');
    expect(outMeta.width).toBe(width);
    expect(outMeta.height).toBe(height);
    expect(outMeta.chromaSubsampling).toBe('4:4:4');
    expect(outMeta.icc).toBeDefined();
    expect(parseIccProfile(outMeta.icc!).description).toBe('sRGB IEC61966-2.1');

    expect(fs.readFileSync(heicPath)).toEqual(sourceBytes);
  });

  it('rethrows non-HEVC sharp errors without invoking heic-decode or leaving temp files', async () => {
    fileOutcome = 'other';
    simulatedIcc = buildAdobeRgbIccV2();
    const outputDir = path.join(dir, 'out-fail');
    const outputJpegPath = path.join(outputDir, 'IMG_0001.jpeg');
    const fallbackCountBefore = getHeicFallbackStats().count;

    await expect(
      convertUnwritableDeliveryToJpeg({
        sourcePath: heicPath,
        outputJpegPath,
        stagingRootDir: dir,
      }),
    ).rejects.toThrow('Input file is missing');

    expect(calls).toEqual(['file']);
    expect(getHeicFallbackStats().count).toBe(fallbackCountBefore);
    expect(fs.existsSync(outputJpegPath)).toBe(false);
    expect(fs.readdirSync(outputDir)).toEqual([]);
  });
});
