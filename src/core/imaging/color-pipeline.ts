import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { ColorInspectionResult, SourceProfileChoice } from '../../shared/types';
import type { ExifToolEngine } from '../metadata/exiftool-adapter';
import { TEKA_PROPERTIES } from '../metadata/namespace';
import type { PlatformAdapter } from '../platform/types';
import {
  buildAdobeRgbIccV2,
  buildCompactSrgbIccV2,
  buildProPhotoRgbIccV2,
  evalTrc,
  getBundledCompactSrgbProfilePath,
  multiply3x3,
  parseIccProfile,
  type ParsedIccProfile,
  XYZ_D50_TO_SRGB,
} from './icc-profiles';
import { runWithRasterFallback } from './decode';

export interface LinearTransformResult {
  linearSrgb: Float32Array;
  outOfGamutMask: Uint8Array;
  outOfGamutCount: number;
}

/**
 * Exact 16-bit/float64 ICC matrix+TRC transform to linear sRGB IEC61966-2.1
 * (INTENT_RELATIVE_COLORIMETRIC + Black Point Compensation + NO 33x33x33 CLUT optimization).
 *
 * Precomputes exact 65536-entry 1D float64 LUTs for source rTRC/gTRC/bTRC and evaluates
 * the exact 3x3 D50-adapted matrix M = XYZ_D50_to_sRGB * M_src in double precision,
 * eliminating LittleCMS2's 33^3 3D CLUT drift on ProPhoto RGB (gamma 1.8) completely.
 */
export function transformRgb16ToLinearSrgb(
  rgb16: Uint16Array,
  sourceProfile: ParsedIccProfile,
): LinearTransformResult {
  if (!sourceProfile.isMatrixRgb || !sourceProfile.rXYZ || !sourceProfile.gXYZ || !sourceProfile.bXYZ) {
    throw new Error('Source ICC profile is not an RGB matrix+TRC profile.');
  }

  const srcMatrix: [
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ] = [
    [sourceProfile.rXYZ[0], sourceProfile.gXYZ[0], sourceProfile.bXYZ[0]],
    [sourceProfile.rXYZ[1], sourceProfile.gXYZ[1], sourceProfile.bXYZ[1]],
    [sourceProfile.rXYZ[2], sourceProfile.gXYZ[2], sourceProfile.bXYZ[2]],
  ];

  // Black Point Compensation scaling in D50 PCS (when source bkpt > 0)
  const bk = sourceProfile.bkpt ?? [0, 0, 0];
  const bpcScaleY = bk[1] > 1e-6 && bk[1] < 0.5 ? 1 / (1 - bk[1]) : 1;
  const bpcOffsetY = bk[1] > 1e-6 && bk[1] < 0.5 ? bk[1] : 0;

  const m = multiply3x3(XYZ_D50_TO_SRGB, srcMatrix);
  const m00 = m[0][0], m01 = m[0][1], m02 = m[0][2];
  const m10 = m[1][0], m11 = m[1][1], m12 = m[1][2];
  const m20 = m[2][0], m21 = m[2][1], m22 = m[2][2];

  // Build exact 65536-entry linearization tables per channel
  const rLut = new Float64Array(65536);
  const gLut = new Float64Array(65536);
  const bLut = new Float64Array(65536);
  const sameTrc = sourceProfile.rTRC === sourceProfile.gTRC && sourceProfile.gTRC === sourceProfile.bTRC;

  for (let i = 0; i < 65536; i++) {
    const x = i / 65535;
    const rl = evalTrc(sourceProfile.rTRC!, x);
    rLut[i] = bpcOffsetY > 0 ? Math.max(0, (rl - bpcOffsetY) * bpcScaleY) : rl;
    if (sameTrc) {
      gLut[i] = rLut[i];
      bLut[i] = rLut[i];
    } else {
      const gl = evalTrc(sourceProfile.gTRC!, x);
      const bl = evalTrc(sourceProfile.bTRC!, x);
      gLut[i] = bpcOffsetY > 0 ? Math.max(0, (gl - bpcOffsetY) * bpcScaleY) : gl;
      bLut[i] = bpcOffsetY > 0 ? Math.max(0, (bl - bpcOffsetY) * bpcScaleY) : bl;
    }
  }

  const pixelCount = rgb16.length / 3;
  const linearSrgb = new Float32Array(rgb16.length);
  const outOfGamutMask = new Uint8Array(pixelCount);
  let outOfGamutCount = 0;
  const OOG_EPS = 0.002; // ignore numerical rounding noise at gamut boundary

  for (let p = 0; p < pixelCount; p++) {
    const idx = p * 3;
    const lr = rLut[rgb16[idx]];
    const lg = gLut[rgb16[idx + 1]];
    const lb = bLut[rgb16[idx + 2]];

    const sr = m00 * lr + m01 * lg + m02 * lb;
    const sg = m10 * lr + m11 * lg + m12 * lb;
    const sb = m20 * lr + m21 * lg + m22 * lb;

    linearSrgb[idx] = sr;
    linearSrgb[idx + 1] = sg;
    linearSrgb[idx + 2] = sb;

    if (
      sr < -OOG_EPS ||
      sr > 1 + OOG_EPS ||
      sg < -OOG_EPS ||
      sg > 1 + OOG_EPS ||
      sb < -OOG_EPS ||
      sb > 1 + OOG_EPS
    ) {
      outOfGamutMask[p] = 1;
      outOfGamutCount++;
    }
  }

  return { linearSrgb, outOfGamutMask, outOfGamutCount };
}

function encodeSrgbTransfer(linear: number): number {
  const c = Math.max(0, Math.min(1, linear));
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

let srgbTransferLut: Float64Array | null = null;

function getSrgbTransferLut(): Float64Array {
  if (!srgbTransferLut) {
    const lut = new Float64Array(65536);
    for (let v = 0; v < 65536; v++) {
      lut[v] = encodeSrgbTransfer(v / 65535);
    }
    srgbTransferLut = lut;
  }
  return srgbTransferLut;
}

/**
 * Deterministic fast PRNG (xorshift32) for reproducible TPDF dithering in tests & exports.
 */
function nextTpdfNoise(state: { s: number }): number {
  let x = state.s;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  const u1 = (x >>> 0) / 4294967296;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  const u2 = (x >>> 0) / 4294967296;
  state.s = x || 1;
  return u1 - u2; // Triangular PDF in [-1, 1]
}

function resolveAssignedProfile(choice: SourceProfileChoice): ParsedIccProfile {
  if (choice === 'prophoto') return parseIccProfile(buildProPhotoRgbIccV2());
  if (choice === 'adobe-rgb') return parseIccProfile(buildAdobeRgbIccV2());
  return parseIccProfile(buildCompactSrgbIccV2());
}

/**
 * Inspects an image's color space, embedded ICC profile, alpha channel, and potential warnings
 * (untagged TIFF, CMYK / profile-channel mismatch, alpha flattening notice).
 */
export async function inspectImageColorProfile(filePath: string): Promise<ColorInspectionResult> {
  const meta = await sharp(filePath, { failOn: 'none', sequentialRead: true }).metadata();
  const warnings: string[] = [];

  const space = meta.space ?? 'unknown';
  const hasAlpha = Boolean(meta.hasAlpha);
  const isCmyk = space === 'cmyk';
  const iccBuf = meta.icc;
  let profileDescription: string | null = null;
  let profileColorSpace: string | null = null;
  const isUntagged = !iccBuf || iccBuf.length < 132;

  if (!isUntagged && iccBuf) {
    try {
      const parsed = parseIccProfile(iccBuf);
      profileDescription = parsed.description || null;
      profileColorSpace = parsed.colorSpace.trim();
      if (isCmyk && profileColorSpace !== 'CMYK') {
        warnings.push(
          `Channel/profile mismatch: CMYK image carries a ${profileColorSpace} ICC profile.`,
        );
      } else if (!isCmyk && profileColorSpace === 'CMYK') {
        warnings.push(
          `Channel/profile mismatch: RGB image carries a CMYK ICC profile.`,
        );
      }
    } catch {
      warnings.push('Embedded ICC profile header could not be parsed.');
    }
  } else {
    if (isCmyk) {
      warnings.push(
        'Untagged CMYK file detected — assign FOGRA39 (ISO Coated v2) or confirm source profile before converting to sRGB.',
      );
    } else {
      warnings.push(
        'Untagged image detected (missing ICC profile) — confirm whether to assign sRGB (default), Adobe RGB, or ProPhoto RGB before converting.',
      );
    }
  }

  if (hasAlpha) {
    warnings.push('Alpha channel detected — transparency will be flattened cleanly onto white.');
  }

  return {
    width: meta.width ?? 0,
    height: meta.height ?? 0,
    space,
    depth: meta.depth ?? 'unknown',
    hasAlpha,
    isCmyk,
    isUntagged,
    profileDescription,
    profileColorSpace,
    warnings,
  };
}

export interface ConvertMasterOptions {
  masterPath: string;
  outputJpegPath: string;
  maxLongEdge?: number;
  quality?: number;
  enableTpdfDither?: boolean;
  assignSourceProfile?: SourceProfileChoice;
  overwriteExistingJpeg?: boolean;
  preservedFileName?: string;
  derivedFromFilePath?: string;
  exiftool: ExifToolEngine;
  platform?: PlatformAdapter;
  stagingRootDir?: string;
}

export interface ConvertMasterResult {
  outputPath: string;
  width: number;
  height: number;
  outOfGamutPercent: number;
  warnings: string[];
}

/**
 * Verified 16-bit Master -> 8-bit sRGB MozJPEG 4:4:4 web-file pipeline:
 *   1. Never overwrites photographer-delivered JPEGs unless explicitly allowed.
 *   2. Decodes Master in full 16-bit precision, bakes EXIF orientation, flattens alpha onto white.
 *   3. Converts ICC profile to linear sRGB in float64 (NOOPTIMIZE + BPC, Relative Colorimetric).
 *   4. Resizes in 16-bit linear precision (Lanczos3, preserving aspect ratio, never cropping).
 *   5. Applies exact sRGB IEC61966-2.1 TRC + optional TPDF dithering -> quantizes to 8-bit.
 *   6. Encodes MozJPEG 4:4:4 (chromaSubsampling: '4:4:4', Q=90) + embeds compact (<3 KB) sRGB ICC v2.
 *   7. Copies whitelist Dual-Layer IPTC/XMP + core `XMP-teka:*` properties (excluding
 *      provenance/seal fields) and records `XMP-xmpMM:DerivedFrom` with fresh
 *      `DocumentID`/`InstanceID` while stripping GPS, camera serials, EXIF thumbnails,
 *      and xmpMM:History.
 */
export async function convertMasterToJpeg(
  options: ConvertMasterOptions,
): Promise<ConvertMasterResult> {
  const {
    masterPath,
    outputJpegPath,
    maxLongEdge = 2400,
    quality = 90,
    enableTpdfDither = false,
    assignSourceProfile = 'srgb',
    overwriteExistingJpeg = false,
    preservedFileName,
    derivedFromFilePath,
    exiftool,
    platform,
    stagingRootDir,
  } = options;

  if (!overwriteExistingJpeg && fs.existsSync(outputJpegPath)) {
    throw new Error(
      `Refusing to overwrite existing photographer-delivered JPEG: ${path.basename(outputJpegPath)} already exists.`,
    );
  }

  const inspection = await inspectImageColorProfile(masterPath);
  const srcMeta = await sharp(masterPath, { failOn: 'none', sequentialRead: true }).metadata();

  const tmpBase = stagingRootDir ?? os.tmpdir();
  const tmpDir = path.join(tmpBase, `teka-color-${crypto.randomUUID()}`);
  await fs.promises.mkdir(tmpDir, { recursive: true });

  let srgbIccPath = getBundledCompactSrgbProfilePath();
  if (!fs.existsSync(srgbIccPath)) {
    // Write fallback compact profile into writable staging temp dir (never into read-only app.asar)
    srgbIccPath = path.join(tmpDir, 'sRGB-v2-compact.icc');
    await fs.promises.writeFile(srgbIccPath, buildCompactSrgbIccV2());
  }
  const rawEncodedJpg = path.join(tmpDir, 'encoded.jpg');

  try {
    let outWidth: number;
    let outHeight: number;
    let outOfGamutPercent = 0;

    let sourceProfile: ParsedIccProfile | null = null;
    let hasNonMatrixEmbeddedIcc = false;
    if (srcMeta.icc && srcMeta.icc.length >= 132) {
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
    if (!sourceProfile && !hasNonMatrixEmbeddedIcc && !inspection.isCmyk) {
      sourceProfile = resolveAssignedProfile(assignSourceProfile);
    }

    if (sourceProfile && sourceProfile.isMatrixRgb && !inspection.isCmyk) {
      // Exact 16-bit/float64 NOOPTIMIZE ICC matrix+TRC path
      const { data: rawBuf, info } = await runWithRasterFallback(
        masterPath,
        {
          failOn: 'none',
          sequentialRead: true,
          limitInputPixels: false,
          ignoreIcc: true,
        },
        (input) => {
          let decodePipe = input.rotate();
          if (inspection.hasAlpha) {
            decodePipe = decodePipe.flatten({ background: { r: 255, g: 255, b: 255 } });
          }
          return decodePipe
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
      const pixelCount = info.width * info.height;
      outOfGamutPercent = pixelCount > 0 ? (transformed.outOfGamutCount / pixelCount) * 100 : 0;

      // Clamp to [0, 1] linear sRGB and convert to 16-bit linear for high-precision Lanczos3 resize
      const linear16 = new Uint16Array(transformed.linearSrgb.length);
      for (let i = 0; i < transformed.linearSrgb.length; i++) {
        const c = transformed.linearSrgb[i];
        linear16[i] = c <= 0 ? 0 : c >= 1 ? 65535 : Math.round(c * 65535);
      }

      let resizedLinear16 = linear16;
      outWidth = info.width;
      outHeight = info.height;

      if (Math.max(info.width, info.height) > maxLongEdge) {
        const resized = await sharp(linear16, {
          raw: { width: info.width, height: info.height, channels: 3 },
        })
          .toColorspace('rgb16')
          .resize({
            width: maxLongEdge,
            height: maxLongEdge,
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

      // Encode exact sRGB IEC61966-2.1 transfer + optional TPDF dithering -> 8-bit
      const out8 = Buffer.allocUnsafe(resizedLinear16.length);
      const lut = getSrgbTransferLut();
      const rng = { s: 0x54454b41 }; // deterministic seed 'TEKA'
      const sliceSamples = 262144 * 3; // 262,144 RGB pixels per event-loop slice
      for (let start = 0; start < resizedLinear16.length; start += sliceSamples) {
        if (start > 0) {
          await new Promise<void>((r) => setImmediate(r));
        }
        const end = Math.min(start + sliceSamples, resizedLinear16.length);
        for (let i = start; i < end; i++) {
          const srgbFloat = lut[resizedLinear16[i]];
          const val = enableTpdfDither
            ? srgbFloat * 255 + nextTpdfNoise(rng)
            : srgbFloat * 255;
          out8[i] = val <= 0 ? 0 : val >= 255 ? 255 : Math.round(val);
        }
      }

      // Encode MozJPEG 4:4:4 + embed compact < 3 KB sRGB ICC v2 profile
      await sharp(out8, { raw: { width: outWidth, height: outHeight, channels: 3 } })
        .withIccProfile(srgbIccPath)
        .jpeg({
          quality,
          mozjpeg: true,
          chromaSubsampling: '4:4:4',
        })
        .toFile(rawEncodedJpg);
    } else {
      // CLUT / CMYK fallback via libvips ICC transform -> 4:4:4 MozJPEG + compact sRGB ICC v2
      const info = await runWithRasterFallback(
        masterPath,
        { failOn: 'none', sequentialRead: true },
        (input) => {
          let pipe = input.rotate();
          if (inspection.hasAlpha) {
            pipe = pipe.flatten({ background: { r: 255, g: 255, b: 255 } });
          }
          return pipe
            .resize({
              width: maxLongEdge,
              height: maxLongEdge,
              fit: 'inside',
              withoutEnlargement: true,
              kernel: 'lanczos3',
            })
            .toColorspace('srgb')
            .withIccProfile(srgbIccPath)
            .jpeg({
              quality,
              mozjpeg: true,
              chromaSubsampling: '4:4:4',
            })
            .toFile(rawEncodedJpg);
        },
      );
      outWidth = info.width;
      outHeight = info.height;
    }

    // Metadata whitelist pass via ExifTool staging:
    // Copy IPTC Core + Extension + Dublin Core + Photoshop credits + core XMP-teka:* properties
    // (explicitly excluding provenance/seal fields that bind to the master's DocumentID),
    // record xmpMM:DerivedFrom + fresh DocumentID/InstanceID,
    // and strip GPS, camera serial numbers, redundant EXIF thumbnails, and xmpMM:History.
    await fs.promises.mkdir(path.dirname(outputJpegPath), { recursive: true });
    const stagedFinalJpg = path.join(tmpDir, 'final.jpg');
    const newDocumentId = `xmp.did:${crypto.randomUUID()}`;
    const newInstanceId = `xmp.iid:${crypto.randomUUID()}`;
    const masterBasename = derivedFromFilePath?.trim() || path.basename(masterPath);
    const exifArgs = [
      '-TagsFromFile',
      masterPath,
      '-XMP-iptcExt:All',
      '-XMP-iptcCore:All',
      '-XMP-dc:All',
      '-XMP-photoshop:All',
      // StackOrder is a legacy tag; shot order lives in `.teka/presentation.json`.
      ...TEKA_PROPERTIES.filter((prop) => prop !== 'StackOrder').map((prop) => `-XMP-teka:${prop}`),
      '-IPTC:All',
      '-XMP-xmpMM:DerivedFromDocumentID<XMP-xmpMM:DocumentID',
      '-XMP-xmpMM:DerivedFromInstanceID<XMP-xmpMM:InstanceID',
      '-XMP-xmpMM:DerivedFromOriginalDocumentID<XMP-xmpMM:OriginalDocumentID',
      `-XMP-xmpMM:DerivedFromFilePath=${masterBasename}`,
      `-XMP-xmpMM:DocumentID=${newDocumentId}`,
      `-XMP-xmpMM:InstanceID=${newInstanceId}`,
      '-GPS:All=',
      '-EXIF:SerialNumber=',
      '-EXIF:BodySerialNumber=',
      '-EXIF:LensSerialNumber=',
      '-XMP-aux:SerialNumber=',
      '-ThumbnailImage=',
      '-XMP-xmpMM:History=',
    ];
    if (preservedFileName?.trim()) {
      exifArgs.push(`-XMP-xmpMM:PreservedFileName=${preservedFileName.trim()}`);
    }
    await exiftool.writeMetadataToStaging(rawEncodedJpg, stagedFinalJpg, exifArgs);

    if (platform) {
      await platform.coordinatedReplace(stagedFinalJpg, outputJpegPath);
    } else {
      await fs.promises.copyFile(stagedFinalJpg, outputJpegPath);
    }

    return {
      outputPath: outputJpegPath,
      width: outWidth,
      height: outHeight,
      outOfGamutPercent,
      warnings: inspection.warnings,
    };
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export interface GamutOverlayResult {
  overlayPng: Buffer;
  outOfGamutPercent: number;
  width: number;
  height: number;
}

/**
 * Generates a transparent RGBA PNG overlay highlighting pixels outside linear sRGB [0, 1]
 * (e.g., Phthalo Green PG7, Cadmium Yellow PY35) for the Loupe Gamut Warning toggle.
 */
export async function computeGamutWarningOverlay(
  filePath: string,
  maxDim = 1200,
): Promise<GamutOverlayResult> {
  const meta = await sharp(filePath, { failOn: 'none', sequentialRead: true }).metadata();
  let sourceProfile: ParsedIccProfile | null = null;
  if (meta.icc && meta.icc.length >= 132) {
    try {
      const parsed = parseIccProfile(meta.icc);
      if (parsed.isMatrixRgb) sourceProfile = parsed;
    } catch {
      sourceProfile = null;
    }
  }

  const { data: rawBuf, info } = await runWithRasterFallback(
    filePath,
    { failOn: 'none', sequentialRead: true, ignoreIcc: true },
    (input) => {
      let pipe = input
        .rotate()
        .resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true });
      if (meta.hasAlpha) {
        pipe = pipe.flatten({ background: { r: 255, g: 255, b: 255 } });
      }
      return pipe
        .toColorspace('rgb16')
        .removeAlpha()
        .raw({ depth: 'ushort' })
        .toBuffer({ resolveWithObject: true });
    },
  );

  const pixelCount = info.width * info.height;
  const overlayRgba = Buffer.alloc(pixelCount * 4, 0);
  let oogCount = 0;

  if (sourceProfile && sourceProfile.isMatrixRgb) {
    const rgb16 = new Uint16Array(
      rawBuf.buffer,
      rawBuf.byteOffset,
      rawBuf.byteLength / Uint16Array.BYTES_PER_ELEMENT,
    );
    const transformed = transformRgb16ToLinearSrgb(rgb16, sourceProfile);
    oogCount = transformed.outOfGamutCount;

    for (let p = 0; p < pixelCount; p++) {
      if (transformed.outOfGamutMask[p] === 1) {
        // Functional gamut-warning highlight (magenta warning tint, 72% alpha)
        overlayRgba[p * 4] = 220;
        overlayRgba[p * 4 + 1] = 38;
        overlayRgba[p * 4 + 2] = 127;
        overlayRgba[p * 4 + 3] = 185;
      }
    }
  }

  const overlayPng = await sharp(overlayRgba, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();

  return {
    overlayPng,
    outOfGamutPercent: pixelCount > 0 ? (oogCount / pixelCount) * 100 : 0,
    width: info.width,
    height: info.height,
  };
}
