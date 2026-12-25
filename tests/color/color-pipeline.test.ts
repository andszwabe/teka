import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  deltaE2000,
  linearSrgbToLabD50,
  srgb8ToLabD50,
} from '../../src/core/imaging/ciede2000';
import {
  computeGamutWarningOverlay,
  convertMasterToJpeg,
  inspectImageColorProfile,
  transformRgb16ToLinearSrgb,
} from '../../src/core/imaging/color-pipeline';
import {
  buildAdobeRgbIccV2,
  buildCompactSrgbIccV2,
  buildProPhotoRgbIccV2,
  getBundledCompactSrgbProfileBuffer,
  parseIccProfile,
  proPhotoLinearToLinearSrgb,
  adobeRgbLinearToLinearSrgb,
} from '../../src/core/imaging/icc-profiles';
import { parseDualLayerMetadata } from '../../src/core/metadata/dual-layer';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

/**
 * Computes exact analytical reference linear sRGB from 16-bit ProPhoto RGB code values
 * (ROMM RGB gamma 1.8 with linear toe 1/512, D50 Bradford -> sRGB D65).
 */
function analyticalProPhoto16ToLinearSrgb(r16: number, g16: number, b16: number): [number, number, number] {
  const decode = (v16: number): number => {
    const v = v16 / 65535;
    const et = 1 / 512;
    return v < 16 * et ? v / 16 : Math.pow(v, 1.8);
  };
  return proPhotoLinearToLinearSrgb(decode(r16), decode(g16), decode(b16));
}

function analyticalAdobeRgb16ToLinearSrgb(r16: number, g16: number, b16: number): [number, number, number] {
  const decode = (v16: number): number => Math.pow(v16 / 65535, 563 / 256);
  return adobeRgbLinearToLinearSrgb(decode(r16), decode(g16), decode(b16));
}

function linearSrgbTo8BitCode(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  const encoded =
    clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(encoded * 255);
}

describe('Milestone 5 Acceptance Criteria — Verified 16-bit Color Pipeline & CIEDE2000', () => {
  let rootTmp: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    rootTmp = createTempDir('teka-m5-color-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(rootTmp);
  });

  it('bundles a compact (< 3 KB) valid sRGB IEC61966-2.1 ICC v2 profile', () => {
    const icc = getBundledCompactSrgbProfileBuffer();
    expect(icc.length).toBeGreaterThan(300);
    expect(icc.length).toBeLessThan(3072);
    const parsed = parseIccProfile(icc);
    expect(parsed.description).toBe('sRGB IEC61966-2.1');
    expect(parsed.colorSpace).toBe('RGB ');
    expect(parsed.versionMajor).toBe(2);
  });

  it('passes strict CIEDE2000 accuracy thresholds on 33^3 ProPhoto RGB + Adobe RGB cubes, L* 0.5-25 shadow ramp, and 5 fine-art pigments', () => {
    const proPhotoProfile = parseIccProfile(buildProPhotoRgbIccV2());
    const adobeProfile = parseIccProfile(buildAdobeRgbIccV2());

    // 1. 33^3 = 35,937 patches in ProPhoto RGB
    const n = 33;
    const total = n * n * n;
    const proPhoto16 = new Uint16Array(total * 3);
    const adobe16 = new Uint16Array(total * 3);
    let idx = 0;
    for (let r = 0; r < n; r++) {
      for (let g = 0; g < n; g++) {
        for (let b = 0; b < n; b++) {
          const rv = Math.round((r / (n - 1)) * 65535);
          const gv = Math.round((g / (n - 1)) * 65535);
          const bv = Math.round((b / (n - 1)) * 65535);
          proPhoto16[idx] = rv;
          proPhoto16[idx + 1] = gv;
          proPhoto16[idx + 2] = bv;
          adobe16[idx] = rv;
          adobe16[idx + 1] = gv;
          adobe16[idx + 2] = bv;
          idx += 3;
        }
      }
    }

    const ppOut = transformRgb16ToLinearSrgb(proPhoto16, proPhotoProfile);
    const abOut = transformRgb16ToLinearSrgb(adobe16, adobeProfile);

    const evaluateCube = (
      src16: Uint16Array,
      convertedLinear: Float32Array,
      refFn: (r: number, g: number, b: number) => [number, number, number],
    ) => {
      const des: number[] = [];
      let maxInGamutCodeDiff = 0;
      for (let i = 0; i < total; i++) {
        const [rr, rg, rb] = refFn(src16[i * 3], src16[i * 3 + 1], src16[i * 3 + 2]);
        const inGamut = rr >= 0 && rr <= 1 && rg >= 0 && rg <= 1 && rb >= 0 && rb <= 1;

        const cr = Math.max(0, Math.min(1, convertedLinear[i * 3]));
        const cg = Math.max(0, Math.min(1, convertedLinear[i * 3 + 1]));
        const cb = Math.max(0, Math.min(1, convertedLinear[i * 3 + 2]));

        const refR = Math.max(0, Math.min(1, rr));
        const refG = Math.max(0, Math.min(1, rg));
        const refB = Math.max(0, Math.min(1, rb));

        const labActual = srgb8ToLabD50(
          linearSrgbTo8BitCode(cr),
          linearSrgbTo8BitCode(cg),
          linearSrgbTo8BitCode(cb),
        );
        const labRef = linearSrgbToLabD50(refR, refG, refB);
        des.push(deltaE2000(labActual, labRef));

        if (inGamut) {
          const dR = Math.abs(linearSrgbTo8BitCode(cr) - linearSrgbTo8BitCode(refR));
          const dG = Math.abs(linearSrgbTo8BitCode(cg) - linearSrgbTo8BitCode(refG));
          const dB = Math.abs(linearSrgbTo8BitCode(cb) - linearSrgbTo8BitCode(refB));
          maxInGamutCodeDiff = Math.max(maxInGamutCodeDiff, dR, dG, dB);
        }
      }
      des.sort((a, b) => a - b);
      const mean = des.reduce((a, b) => a + b, 0) / des.length;
      const p99 = des[Math.floor(des.length * 0.99)];
      const max = des[des.length - 1];
      return { mean, p99, max, maxInGamutCodeDiff };
    };

    const ppStats = evaluateCube(proPhoto16, ppOut.linearSrgb, analyticalProPhoto16ToLinearSrgb);
    const abStats = evaluateCube(adobe16, abOut.linearSrgb, analyticalAdobeRgb16ToLinearSrgb);

    expect(ppStats.mean).toBeLessThan(0.2);
    expect(ppStats.p99).toBeLessThan(0.75);
    expect(ppStats.max).toBeLessThan(1.5);
    expect(ppStats.maxInGamutCodeDiff).toBeLessThanOrEqual(1);

    expect(abStats.mean).toBeLessThan(0.2);
    expect(abStats.p99).toBeLessThan(0.75);
    expect(abStats.max).toBeLessThan(1.5);
    expect(abStats.maxInGamutCodeDiff).toBeLessThanOrEqual(1);

    // 2. Shadow ramp (L* 0.5 - 25) in 16-bit ProPhoto RGB
    const rampCount = 100;
    const ramp16 = new Uint16Array(rampCount * 3);
    for (let i = 0; i < rampCount; i++) {
      const lStar = 0.5 + (i / (rampCount - 1)) * 24.5;
      const fy = (lStar + 16) / 116;
      const y = fy > 6 / 29 ? Math.pow(fy, 3) : (fy - 16 / 116) / 7.787;
      // Neutral gray in ProPhoto RGB linear equals Y
      const encoded = y < 1 / 512 ? 16 * y : Math.pow(y, 1 / 1.8);
      const v16 = Math.round(encoded * 65535);
      ramp16[i * 3] = v16;
      ramp16[i * 3 + 1] = v16;
      ramp16[i * 3 + 2] = v16;
    }
    const rampOut = transformRgb16ToLinearSrgb(ramp16, proPhotoProfile);
    let maxShadowDe = 0;
    for (let i = 0; i < rampCount; i++) {
      const [rr, rg, rb] = analyticalProPhoto16ToLinearSrgb(
        ramp16[i * 3],
        ramp16[i * 3 + 1],
        ramp16[i * 3 + 2],
      );
      const de = deltaE2000(
        srgb8ToLabD50(
          linearSrgbTo8BitCode(rampOut.linearSrgb[i * 3]),
          linearSrgbTo8BitCode(rampOut.linearSrgb[i * 3 + 1]),
          linearSrgbTo8BitCode(rampOut.linearSrgb[i * 3 + 2]),
        ),
        linearSrgbToLabD50(rr, rg, rb),
      );
      maxShadowDe = Math.max(maxShadowDe, de);
    }
    expect(maxShadowDe).toBeLessThan(0.75);

    // 3. Five fine-art pigments in 16-bit ProPhoto RGB (3 in-sRGB-gamut + 2 out-of-sRGB PG7 & PY35)
    const pigments: Array<{ name: string; rgb16: [number, number, number]; expectOog: boolean }> = [
      { name: 'Cadmium Red PR108 (in-gamut midtone)', rgb16: [38000, 20000, 16000], expectOog: false },
      { name: 'Ultramarine Blue PB29 (in-gamut)', rgb16: [22000, 24000, 42000], expectOog: false },
      { name: 'Burnt Umber PBr7 (in-gamut)', rgb16: [26000, 18500, 14000], expectOog: false },
      { name: 'Phthalo Green PG7 (out-of-sRGB)', rgb16: [4000, 46000, 26000], expectOog: true },
      { name: 'Cadmium Yellow PY35 (out-of-sRGB)', rgb16: [59000, 56000, 2000], expectOog: true },
    ];
    const pigBuf = new Uint16Array(pigments.length * 3);
    pigments.forEach((p, i) => {
      pigBuf[i * 3] = p.rgb16[0];
      pigBuf[i * 3 + 1] = p.rgb16[1];
      pigBuf[i * 3 + 2] = p.rgb16[2];
    });
    const pigOut = transformRgb16ToLinearSrgb(pigBuf, proPhotoProfile);
    pigments.forEach((p, i) => {
      expect(pigOut.outOfGamutMask[i] === 1).toBe(p.expectOog);
      if (!p.expectOog) {
        const [rr, rg, rb] = analyticalProPhoto16ToLinearSrgb(...p.rgb16);
        const de = deltaE2000(
          srgb8ToLabD50(
            linearSrgbTo8BitCode(pigOut.linearSrgb[i * 3]),
            linearSrgbTo8BitCode(pigOut.linearSrgb[i * 3 + 1]),
            linearSrgbTo8BitCode(pigOut.linearSrgb[i * 3 + 2]),
          ),
          linearSrgbToLabD50(rr, rg, rb),
        );
        expect(de).toBeLessThan(0.5);
      }
    });
  });

  it('converts 16-bit ProPhoto TIFF to 4:4:4 MozJPEG with compact sRGB ICC v2, strips GPS/serials/History, embeds xmpMM:DerivedFrom, and leaves photographer JPEGs untouched', async () => {
    const proPhotoIccPath = path.join(rootTmp, 'prophoto.icc');
    fs.writeFileSync(proPhotoIccPath, buildProPhotoRgbIccV2());

    // Build a 16-bit ProPhoto RGB TIFF containing Cadmium Red & Phthalo Green bands
    const width = 320;
    const height = 240;
    const raw16 = new Uint16Array(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3;
        if (x < width / 2) {
          // In-gamut Cadmium Red PR108 midtone
          raw16[i] = 38000;
          raw16[i + 1] = 20000;
          raw16[i + 2] = 16000;
        } else {
          // Out-of-sRGB Phthalo Green PG7
          raw16[i] = 4000;
          raw16[i + 1] = 46000;
          raw16[i + 2] = 26000;
        }
      }
    }

    const rawTiffPath = path.join(rootTmp, 'master_raw.tif');
    await sharp(raw16, { raw: { width, height, channels: 3 } })
      .toColorspace('rgb16')
      .tiff({ compression: 'none' })
      .toFile(rawTiffPath);

    // Embed ProPhoto ICC without altering pixels, plus sensitive EXIF GPS + camera serial + xmpMM:History + valid IPTC credits
    const masterTiffPath = path.join(rootTmp, '26_pigment-test_100x120cm_crop.tif');
    await engine.writeMetadataToStaging(rawTiffPath, masterTiffPath, [
      `-ICC_Profile<=${proPhotoIccPath}`,
      '-GPSLatitude=52.2297',
      '-GPSLatitudeRef=N',
      '-GPSLongitude=21.0122',
      '-GPSLongitudeRef=E',
      '-EXIF:SerialNumber=SECRET-CAM-9999',
      '-XMP-dc:Title=Test Pigmentów',
      '-XMP-dc:Creator=Marcel Broodthaers',
      '-IPTC:By-line=Marcel Broodthaers',
      '-XMP-photoshop:Credit=Fot. Marcel Broodthaers',
      '-XMP-xmpMM:HistoryAction=saved',
    ]);

    // Check Gamut Warning overlay highlights ~50% out-of-sRGB pixels (Phthalo Green half)
    const gamut = await computeGamutWarningOverlay(masterTiffPath, 320);
    expect(gamut.outOfGamutPercent).toBeGreaterThan(45);
    expect(gamut.outOfGamutPercent).toBeLessThan(55);
    expect(gamut.overlayPng.length).toBeGreaterThan(100);

    // Run full 16-bit -> 8-bit 4:4:4 MozJPEG conversion with TPDF dithering enabled
    const outputJpg = path.join(rootTmp, '26_pigment-test_100x120cm_crop.jpg');
    const result = await convertMasterToJpeg({
      masterPath: masterTiffPath,
      outputJpegPath: outputJpg,
      maxLongEdge: 2400,
      quality: 90,
      enableTpdfDither: true,
      exiftool: engine,
    });
    expect(result.outputPath).toBe(outputJpg);

    // Verify end-to-end converted JPEG pixels match analytical ProPhoto -> sRGB (no double conversion)
    const { data: outPixels, info: outInfo } = await sharp(outputJpg, { ignoreIcc: true })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const samplePixel = (x: number, y: number): [number, number, number] => {
      const offset = (y * outInfo.width + x) * outInfo.channels;
      return [outPixels[offset], outPixels[offset + 1], outPixels[offset + 2]];
    };

    const leftLinear = analyticalProPhoto16ToLinearSrgb(38000, 20000, 16000);
    const leftExpected = leftLinear.map(linearSrgbTo8BitCode);
    const leftActual = samplePixel(Math.floor(width / 4), Math.floor(height / 2));
    expect(Math.abs(leftActual[0] - leftExpected[0])).toBeLessThanOrEqual(3);
    expect(Math.abs(leftActual[1] - leftExpected[1])).toBeLessThanOrEqual(3);
    expect(Math.abs(leftActual[2] - leftExpected[2])).toBeLessThanOrEqual(3);
    expect(
      deltaE2000(srgb8ToLabD50(...leftActual), linearSrgbToLabD50(...leftLinear)),
    ).toBeLessThan(1.5);

    const rightLinear = analyticalProPhoto16ToLinearSrgb(4000, 46000, 26000);
    const rightExpected = rightLinear.map(linearSrgbTo8BitCode);
    const rightActual = samplePixel(Math.floor((3 * width) / 4), Math.floor(height / 2));
    expect(Math.abs(rightActual[0] - rightExpected[0])).toBeLessThanOrEqual(4);
    expect(Math.abs(rightActual[1] - rightExpected[1])).toBeLessThanOrEqual(4);
    expect(Math.abs(rightActual[2] - rightExpected[2])).toBeLessThanOrEqual(4);

    // ExifTool verification of output JPEG
    const tags = await engine.readRawTags(outputJpg);
    expect(tags['ICC_Profile:ProfileDescription']).toBe('sRGB IEC61966-2.1');
    expect(String(tags['File:YCbCrSubSampling'])).toContain('4:4:4');
    // GPS, camera serial, and xmpMM:History MUST be stripped
    expect(tags['GPS:GPSLatitude']).toBeUndefined();
    expect(tags['EXIF:SerialNumber']).toBeUndefined();
    expect(tags['XMP-xmpMM:History']).toBeUndefined();
    // Credits + xmpMM:DerivedFrom MUST be present (never teka:auto-jpeg in keywords or filename!)
    expect(tags['XMP-dc:Title']).toBe('Test Pigmentów');
    expect(tags['IPTC:By-line']).toBe('Marcel Broodthaers');
    expect(tags['XMP-xmpMM:DerivedFrom']).toBeTruthy();
    expect(parseDualLayerMetadata(tags).autoGeneratedJpeg).toBe(true);
    const subjectList = Array.isArray(tags['XMP-dc:Subject'])
      ? tags['XMP-dc:Subject']
      : tags['XMP-dc:Subject']
        ? [tags['XMP-dc:Subject']]
        : [];
    const iptcList = Array.isArray(tags['IPTC:Keywords'])
      ? tags['IPTC:Keywords']
      : tags['IPTC:Keywords']
        ? [tags['IPTC:Keywords']]
        : [];
    expect(subjectList).not.toContain('teka:auto-jpeg');
    expect(iptcList).not.toContain('teka:auto-jpeg');
    expect(path.basename(outputJpg)).not.toContain('auto');

    // Verify untagged TIFF + alpha detection triggers explicit warnings
    const untaggedTiff = path.join(rootTmp, 'untagged.tif');
    const rgbaBuf = Buffer.alloc(64 * 64 * 4, 180);
    await sharp(rgbaBuf, { raw: { width: 64, height: 64, channels: 4 } })
      .tiff({ compression: 'none' })
      .toFile(untaggedTiff);
    const inspection = await inspectImageColorProfile(untaggedTiff);
    expect(inspection.isUntagged).toBe(true);
    expect(inspection.hasAlpha).toBe(true);
    expect(inspection.warnings.length).toBeGreaterThanOrEqual(2);

    // Smart Hybrid Guard: photographer-delivered JPEG must remain 100% untouched!
    const photoJpgPath = path.join(rootTmp, 'photographer_delivered.jpg');
    const photoBytes = await makeJpegBuffer(200, 150, { r: 120, g: 80, b: 60 });
    fs.writeFileSync(photoJpgPath, photoBytes);
    const shaBefore = crypto.createHash('sha256').update(photoBytes).digest('hex');

    await expect(
      convertMasterToJpeg({
        masterPath: masterTiffPath,
        outputJpegPath: photoJpgPath,
        exiftool: engine,
        overwriteExistingJpeg: false,
      }),
    ).rejects.toThrow(/already exists/i);

    const shaAfter = crypto.createHash('sha256').update(fs.readFileSync(photoJpgPath)).digest('hex');
    expect(shaAfter).toBe(shaBefore);

    // Ensure compact sRGB builder matches bundled profile
    expect(buildCompactSrgbIccV2().length).toBeLessThan(3072);
  });

  it('converts 8-bit Adobe RGB TIFF without double conversion and routes non-matrix CLUT RGB ICC through libvips', async () => {
    // 1. 8-bit Adobe RGB TIFF (left half in-gamut, right half out-of-sRGB)
    const adobeIccPath = path.join(rootTmp, 'adobe-rgb.icc');
    fs.writeFileSync(adobeIccPath, buildAdobeRgbIccV2());

    const width = 160;
    const height = 120;
    const raw8 = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3;
        if (x < width / 2) {
          raw8[i] = 150;
          raw8[i + 1] = 220;
          raw8[i + 2] = 80;
        } else {
          raw8[i] = 0;
          raw8[i + 1] = 220;
          raw8[i + 2] = 0;
        }
      }
    }

    const untaggedAdobeTiff = path.join(rootTmp, 'adobe8_raw.tif');
    await sharp(raw8, { raw: { width, height, channels: 3 } })
      .tiff({ compression: 'none' })
      .toFile(untaggedAdobeTiff);

    const adobeTiffPath = path.join(rootTmp, 'adobe8_tagged.tif');
    await engine.writeMetadataToStaging(untaggedAdobeTiff, adobeTiffPath, [
      `-ICC_Profile<=${adobeIccPath}`,
    ]);

    const adobeGamut = await computeGamutWarningOverlay(adobeTiffPath, width);
    expect(adobeGamut.outOfGamutPercent).toBeGreaterThan(45);
    expect(adobeGamut.outOfGamutPercent).toBeLessThan(55);

    const adobeOutJpg = path.join(rootTmp, 'adobe8_out.jpg');
    await convertMasterToJpeg({
      masterPath: adobeTiffPath,
      outputJpegPath: adobeOutJpg,
      maxLongEdge: 2400,
      quality: 90,
      enableTpdfDither: false,
      exiftool: engine,
    });

    const { data: adobePixels, info: adobeInfo } = await sharp(adobeOutJpg, { ignoreIcc: true })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const getAdobePx = (x: number, y: number): [number, number, number] => {
      const off = (y * adobeInfo.width + x) * adobeInfo.channels;
      return [adobePixels[off], adobePixels[off + 1], adobePixels[off + 2]];
    };

    const leftRefLinear = analyticalAdobeRgb16ToLinearSrgb(150 * 257, 220 * 257, 80 * 257);
    const leftRef = leftRefLinear.map(linearSrgbTo8BitCode);
    const leftPx = getAdobePx(40, 60);
    // Double conversion would collapse R from ~108 toward ~0.
    expect(leftPx[0]).toBeGreaterThan(80);
    expect(Math.abs(leftPx[0] - leftRef[0])).toBeLessThanOrEqual(3);
    expect(Math.abs(leftPx[1] - leftRef[1])).toBeLessThanOrEqual(3);
    expect(Math.abs(leftPx[2] - leftRef[2])).toBeLessThanOrEqual(3);
    expect(deltaE2000(srgb8ToLabD50(...leftPx), linearSrgbToLabD50(...leftRefLinear))).toBeLessThan(
      1.5,
    );

    const rightRef = analyticalAdobeRgb16ToLinearSrgb(0, 220 * 257, 0).map(linearSrgbTo8BitCode);
    const rightPx = getAdobePx(120, 60);
    expect(Math.abs(rightPx[0] - rightRef[0])).toBeLessThanOrEqual(4);
    expect(Math.abs(rightPx[1] - rightRef[1])).toBeLessThanOrEqual(4);
    expect(Math.abs(rightPx[2] - rightRef[2])).toBeLessThanOrEqual(4);

    // 2. Non-matrix RGB CLUT (A2B0 mft2) profile: pure red (255, 0, 0) swaps to blue via libvips
    const s15Fixed16 = (v: number): Buffer => {
      const b = Buffer.alloc(4);
      b.writeInt32BE(Math.round(v * 65536), 0);
      return b;
    };
    const pad4 = (b: Buffer): Buffer => {
      const rem = b.length % 4;
      return rem === 0 ? b : Buffer.concat([b, Buffer.alloc(4 - rem)]);
    };
    const makeDesc = (text: string): Buffer => {
      const ascii = Buffer.from(`${text}\0`, 'ascii');
      const header = Buffer.alloc(12);
      header.write('desc', 0, 4, 'ascii');
      header.writeUInt32BE(ascii.length, 8);
      return Buffer.concat([header, ascii, Buffer.alloc(8 + 2 + 1 + 67)]);
    };
    const makeText = (text: string): Buffer =>
      Buffer.concat([Buffer.from('text', 'ascii'), Buffer.alloc(4), Buffer.from(`${text}\0`, 'ascii')]);
    const makeXyz = (xyz: readonly [number, number, number]): Buffer =>
      Buffer.concat([Buffer.from('XYZ ', 'ascii'), Buffer.alloc(4), s15Fixed16(xyz[0]), s15Fixed16(xyz[1]), s15Fixed16(xyz[2])]);

    const rXyz: [number, number, number] = [0.4360747, 0.2225045, 0.0139322];
    const gXyz: [number, number, number] = [0.3850649, 0.7168786, 0.0971045];
    const bXyz: [number, number, number] = [0.1430804, 0.0606169, 0.7141733];
    const mft2 = Buffer.alloc(124);
    mft2.write('mft2', 0, 4, 'ascii');
    mft2[8] = 3; // input channels
    mft2[9] = 3; // output channels
    mft2[10] = 2; // 2x2x2 CLUT
    mft2.writeInt32BE(65536, 12);
    mft2.writeInt32BE(65536, 28);
    mft2.writeInt32BE(65536, 44);
    mft2.writeUInt16BE(2, 48); // input table entries
    mft2.writeUInt16BE(2, 50); // output table entries
    // Input 1D identity tables (3 channels x 2 entries)
    for (let ch = 0; ch < 3; ch++) {
      mft2.writeUInt16BE(0, 52 + ch * 4);
      mft2.writeUInt16BE(65535, 52 + ch * 4 + 2);
    }
    // 2x2x2 CLUT mapping R->Blue, G->Green, B->Red (u1Fixed15 encoding: 1.0 -> 32768)
    let clutOff = 64;
    for (let r = 0; r <= 1; r++) {
      for (let g = 0; g <= 1; g++) {
        for (let b = 0; b <= 1; b++) {
          const x = r * bXyz[0] + g * gXyz[0] + b * rXyz[0];
          const y = r * bXyz[1] + g * gXyz[1] + b * rXyz[1];
          const z = r * bXyz[2] + g * gXyz[2] + b * rXyz[2];
          mft2.writeUInt16BE(Math.min(65535, Math.round(x * 32768)), clutOff);
          mft2.writeUInt16BE(Math.min(65535, Math.round(y * 32768)), clutOff + 2);
          mft2.writeUInt16BE(Math.min(65535, Math.round(z * 32768)), clutOff + 4);
          clutOff += 6;
        }
      }
    }
    // Output 1D identity tables (3 channels x 2 entries)
    for (let ch = 0; ch < 3; ch++) {
      mft2.writeUInt16BE(0, 112 + ch * 4);
      mft2.writeUInt16BE(65535, 112 + ch * 4 + 2);
    }

    const clutTags: Array<{ sig: string; data: Buffer }> = [
      { sig: 'desc', data: makeDesc('Test RB Swap CLUT') },
      { sig: 'cprt', data: makeText('Public Domain') },
      { sig: 'wtpt', data: makeXyz([0.9642, 1.0, 0.8249]) },
      { sig: 'A2B0', data: mft2 },
    ];
    const tableSize = 4 + clutTags.length * 12;
    let curOff = 128 + tableSize;
    const tagTable = Buffer.alloc(tableSize);
    tagTable.writeUInt32BE(clutTags.length, 0);
    const bodyChunks: Buffer[] = [];
    clutTags.forEach((t, idx) => {
      const padded = pad4(t.data);
      tagTable.write(t.sig, 4 + idx * 12, 4, 'ascii');
      tagTable.writeUInt32BE(curOff, 4 + idx * 12 + 4);
      tagTable.writeUInt32BE(t.data.length, 4 + idx * 12 + 8);
      bodyChunks.push(padded);
      curOff += padded.length;
    });
    const header = Buffer.alloc(128);
    header.writeUInt32BE(curOff, 0);
    header.write('lcms', 4, 4, 'ascii');
    header[8] = 2;
    header[9] = 0x10;
    header.write('mntr', 12, 4, 'ascii');
    header.write('RGB ', 16, 4, 'ascii');
    header.write('XYZ ', 20, 4, 'ascii');
    header.writeUInt16BE(2026, 24);
    header.writeUInt16BE(1, 26);
    header.writeUInt16BE(1, 28);
    header.write('acsp', 36, 4, 'ascii');
    header.write('APPL', 40, 4, 'ascii');
    s15Fixed16(0.9642).copy(header, 68);
    s15Fixed16(1.0).copy(header, 72);
    s15Fixed16(0.8249).copy(header, 76);

    const clutIcc = Buffer.concat([header, tagTable, ...bodyChunks]);
    expect(parseIccProfile(clutIcc).isMatrixRgb).toBe(false);
    const clutIccPath = path.join(rootTmp, 'rb-swap-clut.icc');
    fs.writeFileSync(clutIccPath, clutIcc);

    const untaggedRedTiff = path.join(rootTmp, 'clut_red_raw.tif');
    await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 255, g: 0, b: 0 } } })
      .tiff({ compression: 'none' })
      .toFile(untaggedRedTiff);

    const clutTiffPath = path.join(rootTmp, 'clut_red_tagged.tif');
    await engine.writeMetadataToStaging(untaggedRedTiff, clutTiffPath, [
      `-ICC_Profile<=${clutIccPath}`,
    ]);

    const clutOutJpg = path.join(rootTmp, 'clut_red_out.jpg');
    await convertMasterToJpeg({
      masterPath: clutTiffPath,
      outputJpegPath: clutOutJpg,
      maxLongEdge: 2400,
      quality: 95,
      exiftool: engine,
    });

    const { data: clutPixels, info: clutInfo } = await sharp(clutOutJpg, { ignoreIcc: true })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const centerOff = (32 * clutInfo.width + 32) * clutInfo.channels;
    expect(clutPixels[centerOff]).toBeLessThan(15);
    expect(clutPixels[centerOff + 1]).toBeLessThan(15);
    expect(clutPixels[centerOff + 2]).toBeGreaterThan(240);
  });
});
