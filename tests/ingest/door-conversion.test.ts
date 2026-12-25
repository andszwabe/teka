import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { transformRgb16ToLinearSrgb } from '../../src/core/imaging/color-pipeline';
import { getHeicFallbackStats, runWithRasterFallback } from '../../src/core/imaging/decode';
import {
  buildAdobeRgbIccV2,
  parseIccProfile,
} from '../../src/core/imaging/icc-profiles';
import { confirmImport } from '../../src/core/import-session/copy';
import { createSession, setSource } from '../../src/core/import-session/service';
import { ImportRefusalError } from '../../src/core/import-session/types';
import {
  convertUnwritableDeliveryToJpeg,
  DOOR_CONVERSION_CHROMA_SUBSAMPLING,
  DOOR_CONVERSION_JPEG_QUALITY,
  planDoorDelivery,
  SESSION_LOG_FILENAME,
  type DoorDeliveryInput,
} from '../../src/core/ingest/door-conversion';
import {
  executeIngestPlan,
  planIngest,
  scanIncomingFolder,
} from '../../src/core/ingest/ingest-engine';
import { extractCaptureDateIso } from '../../src/core/ingest/source-hints';
import { parseDualLayerMetadata } from '../../src/core/metadata/dual-layer';
import {
  PersistentExifToolEngine,
  type ExifToolEngine,
} from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  isDoorConvertibleExtension,
  isReadOnlyMasterExtension,
} from '../../src/core/scanner/classify';
import type { ImportContext } from '../../src/shared/import-context';
import {
  cleanupTempDir,
  createTempDir,
  isNormalizationInsensitiveFs,
  make16BitTiffBuffer,
  makeJpegBuffer,
  makePlateJpegBuffer,
  makePlateTiffBuffer,
  makeSyntheticCr3Buffer,
} from '../fixtures/helpers';

const SESSION_DATE = '2026-06-15T10:00:00.000Z';

function makeImportContext(): ImportContext {
  return {
    captureType: 'studio',
    photographer: 'Anna Nowak',
    eventName: '',
    credit: '',
    year: '2026',
    venue: '',
    city: '',
    country: '',
    curator: '',
    untitledWord: 'untitled',
    withArtists: [],
  };
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function walkFiles(root: string): string[] {
  if (!fs.existsSync(root)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(fullPath));
    else if (entry.isFile()) out.push(fullPath);
  }
  return out.sort();
}

function relativePosix(root: string, filePath: string): string {
  return path.relative(root, filePath).split(path.sep).join('/');
}

/**
 * Parses the main JPEG SOF0/SOF1/SOF2 frame header (`0xFFC0`..`0xFFC2`) and returns
 * each component's sampling-factor byte (`(H << 4) | V`). For 4:4:4 YCbCr, every
 * component has `0x11` (H=1, V=1).
 */
function parseJpegSofSamplingFactors(jpegBuffer: Buffer): {
  marker: number;
  width: number;
  height: number;
  samplingFactors: number[];
} {
  if (jpegBuffer.length < 4 || jpegBuffer[0] !== 0xff || jpegBuffer[1] !== 0xd8) {
    throw new Error('Not a valid JPEG (missing SOI marker)');
  }
  let offset = 2;
  while (offset + 1 < jpegBuffer.length) {
    if (jpegBuffer[offset] !== 0xff) {
      throw new Error(`Expected JPEG marker prefix 0xFF at offset ${offset}`);
    }
    while (offset < jpegBuffer.length && jpegBuffer[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= jpegBuffer.length) break;
    const marker = jpegBuffer[offset];
    offset += 1;

    // Standalone markers with no length field (RST0..RST7, SOI, EOI, TEM, stuffed 0x00)
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      continue;
    }
    // SOS starts entropy-coded scan data; main SOF always precedes SOS
    if (marker === 0xda) {
      break;
    }
    if (offset + 2 > jpegBuffer.length) break;
    const segmentLength = jpegBuffer.readUInt16BE(offset);
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const frameOffset = offset + 2;
      const height = jpegBuffer.readUInt16BE(frameOffset + 1);
      const width = jpegBuffer.readUInt16BE(frameOffset + 3);
      const componentCount = jpegBuffer[frameOffset + 5];
      const samplingFactors: number[] = [];
      for (let i = 0; i < componentCount; i += 1) {
        samplingFactors.push(jpegBuffer[frameOffset + 6 + i * 3 + 1]);
      }
      return { marker, width, height, samplingFactors };
    }
    offset += segmentLength;
  }
  throw new Error('No JPEG SOF0/SOF1/SOF2 frame header found');
}

function encodeSrgbChannel(linear: number): number {
  const c = linear <= 0 ? 0 : linear >= 1 ? 1 : linear;
  const srgb = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(srgb * 255);
}

describe('door conversion at ingest', () => {
  let suiteRoot: string;
  let engine: PersistentExifToolEngine;
  const perTestDirs: string[] = [];

  beforeAll(() => {
    suiteRoot = createTempDir('teka-door-suite-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterEach(() => {
    for (const dir of perTestDirs.splice(0)) {
      cleanupTempDir(dir);
    }
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(suiteRoot);
  });

  function makeTestDir(prefix: string): string {
    const dir = createTempDir(prefix);
    perTestDirs.push(dir);
    return dir;
  }

  function makeConfirmSession(root: string): {
    vault: string;
    importsRoot: string;
    sessionId: string;
    sessionDir: string;
  } {
    const vault = path.join(root, 'vault');
    fs.mkdirSync(vault, { recursive: true });
    const record = createSession({
      vault,
      branch: 'studio',
      context: makeImportContext(),
      dateIso: SESSION_DATE,
    });
    const importsRoot = path.join(vault, 'imports');
    return {
      vault,
      importsRoot,
      sessionId: record.id,
      sessionDir: path.join(importsRoot, record.folderName),
    };
  }

  describe('1. Allowlist & refusal', () => {
    it('recognizes .heic/.heif case-insensitively and excludes writable rasters, RAWs, and documents', () => {
      for (const ext of ['.heic', '.heif', '.HEIC', '.Heif']) {
        expect(isDoorConvertibleExtension(ext), ext).toBe(true);
      }
      for (const ext of ['.jpg', '.jpeg', '.tif', '.png', '.cr3', '.nef', '.dng', '.pdf', '.txt']) {
        expect(isDoorConvertibleExtension(ext), ext).toBe(false);
      }
      expect(isReadOnlyMasterExtension('.heic')).toBe(true);
      expect(isReadOnlyMasterExtension('.heif')).toBe(true);
    });

    it('refuses .pdf and .cr3 in convertUnwritableDeliveryToJpeg without touching sources or creating output', async () => {
      const workDir = makeTestDir('teka-door-refuse-');
      const pdfPath = path.join(workDir, 'notes.pdf');
      const cr3Path = path.join(workDir, 'IMG_0001.cr3');
      fs.writeFileSync(pdfPath, Buffer.from('%PDF-1.4\n%test\n'));
      fs.writeFileSync(cr3Path, await makeSyntheticCr3Buffer(160, 120));

      const pdfBefore = { sha: sha256File(pdfPath), mtimeMs: fs.statSync(pdfPath).mtimeMs };
      const cr3Before = { sha: sha256File(cr3Path), mtimeMs: fs.statSync(cr3Path).mtimeMs };

      const pdfOut = path.join(workDir, 'out', 'notes.jpeg');
      const cr3Out = path.join(workDir, 'out', 'IMG_0001.jpeg');

      await expect(
        convertUnwritableDeliveryToJpeg({ sourcePath: pdfPath, outputJpegPath: pdfOut }),
      ).rejects.toThrow(/unsupported extension.*\.pdf/i);
      await expect(
        convertUnwritableDeliveryToJpeg({ sourcePath: cr3Path, outputJpegPath: cr3Out }),
      ).rejects.toThrow(/unsupported extension.*\.cr3/i);

      expect(fs.existsSync(pdfOut)).toBe(false);
      expect(fs.existsSync(cr3Out)).toBe(false);
      expect(sha256File(pdfPath)).toBe(pdfBefore.sha);
      expect(fs.statSync(pdfPath).mtimeMs).toBe(pdfBefore.mtimeMs);
      expect(sha256File(cr3Path)).toBe(cr3Before.sha);
      expect(fs.statSync(cr3Path).mtimeMs).toBe(cr3Before.mtimeMs);
    });
  });

  describe('2. Conversion quality, full resolution, 4:4:4 subsampling, and ICC conversion', () => {
    it.each(['.heic', '.heif'] as const)(
      'converts 2600x1200 Adobe RGB (1998) %s to full-res 4:4:4 sRGB JPEG without altering source',
      async (ext) => {
        const workDir = makeTestDir(`teka-door-icc-${ext.slice(1)}-`);
        const adobeIcc = buildAdobeRgbIccV2();
        const adobeIccPath = path.join(workDir, 'adobe-rgb-1998.icc');
        fs.writeFileSync(adobeIccPath, adobeIcc);

        // Two-band 2600x1200 image: top half saturated pure green (0, 220, 0),
        // bottom half in-gamut Adobe RGB green (150, 220, 80) whose R & B shift
        // significantly when transformed to sRGB (proving actual pixel conversion).
        const width = 2600;
        const height = 1200;
        const raw = Buffer.alloc(width * height * 3);
        const halfY = height / 2;
        for (let y = 0; y < height; y += 1) {
          const [r, g, b] = y < halfY ? [0, 220, 0] : [150, 220, 80];
          for (let x = 0; x < width; x += 1) {
            const idx = (y * width + x) * 3;
            raw[idx] = r;
            raw[idx + 1] = g;
            raw[idx + 2] = b;
          }
        }

        const srcPath = path.join(workDir, `SAMPLE_ADOBE${ext}`);
        await sharp(raw, { raw: { width, height, channels: 3 } })
          .withIccProfile(adobeIccPath)
          .png()
          .toFile(srcPath);

        const srcStatBefore = fs.statSync(srcPath);
        const srcShaBefore = sha256File(srcPath);

        const outPath = path.join(workDir, 'out', 'SAMPLE_ADOBE.jpeg');
        const result = await convertUnwritableDeliveryToJpeg({
          sourcePath: srcPath,
          outputJpegPath: outPath,
          stagingRootDir: path.join(workDir, 'staging'),
        });

        expect(result.outputPath).toBe(outPath);
        expect(result.width).toBe(width);
        expect(result.height).toBe(height);
        expect(fs.existsSync(outPath)).toBe(true);

        const outBytes = fs.readFileSync(outPath);
        const outMeta = await sharp(outBytes).metadata();
        expect(outMeta.format).toBe('jpeg');
        expect(outMeta.width).toBe(width);
        expect(outMeta.height).toBe(height);
        expect(outMeta.chromaSubsampling).toBe(DOOR_CONVERSION_CHROMA_SUBSAMPLING);
        expect(DOOR_CONVERSION_JPEG_QUALITY).toBe(95);

        // Verify SOF0/SOF2 sampling factors directly from JPEG bytes (all 0x11 => 4:4:4)
        const sof = parseJpegSofSamplingFactors(outBytes);
        expect(sof.width).toBe(width);
        expect(sof.height).toBe(height);
        expect(sof.samplingFactors).toEqual([0x11, 0x11, 0x11]);

        // Verify embedded ICC profile is sRGB IEC61966-2.1
        expect(outMeta.icc).toBeDefined();
        const parsedOutIcc = parseIccProfile(outMeta.icc!);
        expect(parsedOutIcc.description).toBe('sRGB IEC61966-2.1');

        // Verify pixels were color-converted from Adobe RGB to sRGB (not merely profile-assigned)
        const { data: outRgb } = await sharp(outBytes)
          .raw()
          .toBuffer({ resolveWithObject: true });

        // Top band center pixel (1300, 300): saturated Adobe RGB (0, 220, 0)
        const topOffset = (300 * width + 1300) * 3;
        expect(outRgb[topOffset]).toBeLessThanOrEqual(5);
        expect(outRgb[topOffset + 1]).toBeGreaterThanOrEqual(215);
        expect(outRgb[topOffset + 2]).toBeLessThanOrEqual(5);

        // Bottom band center pixel (1300, 900): Adobe RGB (150, 220, 80) -> sRGB
        const adobeProfile = parseIccProfile(adobeIcc);
        const rgb16Sample = new Uint16Array([
          Math.round((150 / 255) * 65535),
          Math.round((220 / 255) * 65535),
          Math.round((80 / 255) * 65535),
        ]);
        const expectedLinear = transformRgb16ToLinearSrgb(rgb16Sample, adobeProfile);
        const expectedR = encodeSrgbChannel(expectedLinear.linearSrgb[0]);
        const expectedG = encodeSrgbChannel(expectedLinear.linearSrgb[1]);
        const expectedB = encodeSrgbChannel(expectedLinear.linearSrgb[2]);

        const bottomOffset = (900 * width + 1300) * 3;
        const actualR = outRgb[bottomOffset];
        const actualG = outRgb[bottomOffset + 1];
        const actualB = outRgb[bottomOffset + 2];

        // Proves real ICC pixel conversion occurred (R drops by ~42 vs source R=150)
        expect(Math.abs(actualR - 150)).toBeGreaterThanOrEqual(30);
        expect(Math.abs(actualR - expectedR)).toBeLessThanOrEqual(4);
        expect(Math.abs(actualG - expectedG)).toBeLessThanOrEqual(4);
        expect(Math.abs(actualB - expectedB)).toBeLessThanOrEqual(4);

        // Source untouched
        expect(sha256File(srcPath)).toBe(srcShaBefore);
        expect(fs.statSync(srcPath).mtimeMs).toBe(srcStatBefore.mtimeMs);
      },
      60_000,
    );

    it('preserves EXIF capture date, camera info, GPS, credit, and resets orientation while keeping sRGB ICC', async () => {
      const workDir = makeTestDir('teka-door-meta-');
      const baseJpg = path.join(workDir, 'base.jpg');
      fs.writeFileSync(baseJpg, await makeJpegBuffer(400, 200, { r: 160, g: 110, b: 85 }));

      const taggedJpg = path.join(workDir, 'tagged.jpg');
      await engine.writeMetadataToStaging(baseJpg, taggedJpg, [
        '-EXIF:DateTimeOriginal=2025:04:18 14:22:09',
        '-EXIF:Make=Apple',
        '-EXIF:Model=iPhone 15 Pro',
        '-EXIF:Orientation#=6',
        '-XMP-tiff:Orientation#=6',
        '-GPSLatitude=52.2297',
        '-GPSLatitudeRef=N',
        '-GPSLongitude=21.0122',
        '-GPSLongitudeRef=E',
        '-XMP-photoshop:Credit=Photo by Marcel Broodthaers',
        '-IPTC:By-line=Marcel Broodthaers',
      ]);
      const srcPath = path.join(workDir, 'SAMPLE_META.heic');
      fs.renameSync(taggedJpg, srcPath);

      const srcStatBefore = fs.statSync(srcPath);
      const srcShaBefore = sha256File(srcPath);

      const outDir = path.join(workDir, 'out');
      const outPath = path.join(outDir, 'SAMPLE_META.jpeg');
      const result = await convertUnwritableDeliveryToJpeg({
        sourcePath: srcPath,
        outputJpegPath: outPath,
        stagingRootDir: path.join(workDir, 'staging'),
        exiftool: engine,
      });

      // Orientation 6 (Rotate 90 CW) is baked into pixels -> 400x200 becomes 200x400.
      expect(result.width).toBe(200);
      expect(result.height).toBe(400);

      const outMeta = await sharp(outPath).metadata();
      expect(outMeta.orientation).toBe(1);
      expect(outMeta.chromaSubsampling).toBe('4:4:4');
      expect(outMeta.icc).toBeDefined();
      expect(parseIccProfile(outMeta.icc!).description).toBe('sRGB IEC61966-2.1');

      const outTags = await engine.readRawTags(outPath);
      expect(outTags['ExifIFD:DateTimeOriginal']).toBe('2025:04:18 14:22:09');
      expect(outTags['IFD0:Make']).toBe('Apple');
      expect(outTags['IFD0:Model']).toBe('iPhone 15 Pro');
      expect(outTags['IFD0:Orientation']).toBe('Horizontal (normal)');
      expect(outTags['XMP-tiff:Orientation']).toBeUndefined();
      expect(outTags['GPS:GPSLatitude']).toBeTruthy();
      expect(outTags['GPS:GPSLongitude']).toBeTruthy();
      expect(outTags['XMP-photoshop:Credit']).toBe('Photo by Marcel Broodthaers');
      expect(outTags['IPTC:By-line']).toBe('Marcel Broodthaers');
      expect(outTags['ICC_Profile:ProfileDescription']).toBe('sRGB IEC61966-2.1');

      // Source untouched
      expect(sha256File(srcPath)).toBe(srcShaBefore);
      expect(fs.statSync(srcPath).mtimeMs).toBe(srcStatBefore.mtimeMs);
    }, 60_000);

    it('rejects conversion and cleans up temp files when capture-date verification fails', async () => {
      const workDir = makeTestDir('teka-door-date-fail-');
      const baseJpg = path.join(workDir, 'base.jpg');
      fs.writeFileSync(baseJpg, await makeJpegBuffer(320, 200, { r: 120, g: 130, b: 140 }));

      const taggedJpg = path.join(workDir, 'tagged.jpg');
      await engine.writeMetadataToStaging(baseJpg, taggedJpg, [
        '-EXIF:DateTimeOriginal=2025:04:18 14:22:09',
      ]);
      const srcPath = path.join(workDir, 'SAMPLE_DATE.heic');
      fs.renameSync(taggedJpg, srcPath);

      const droppingEngine: ExifToolEngine = {
        getVersion: () => engine.getVersion(),
        verifyConfigLoaded: () => engine.verifyConfigLoaded(),
        validateFile: (p) => engine.validateFile(p),
        verifyWrittenFile: (p) => engine.verifyWrittenFile(p),
        extractEmbeddedPreview: (p) => engine.extractEmbeddedPreview(p),
        readRawTags: (p) => engine.readRawTags(p),
        readRawTagsBatch: (ps) => engine.readRawTagsBatch(ps),
        writeMetadataToStaging: (source, stagingOut, args, json, opts) =>
          engine.writeMetadataToStaging(
            source,
            stagingOut,
            [...args, '-EXIF:DateTimeOriginal=', '-EXIF:CreateDate='],
            json,
            opts,
          ),
        close: () => Promise.resolve(),
      };

      const outDir = path.join(workDir, 'out');
      const outPath = path.join(outDir, 'SAMPLE_DATE.jpeg');
      await expect(
        convertUnwritableDeliveryToJpeg({
          sourcePath: srcPath,
          outputJpegPath: outPath,
          stagingRootDir: path.join(workDir, 'staging'),
          exiftool: droppingEngine,
        }),
      ).rejects.toThrow(/capture-date verification/i);

      expect(fs.existsSync(outPath)).toBe(false);
      const leftover = fs.existsSync(outDir) ? fs.readdirSync(outDir) : [];
      expect(leftover.filter((name) => name.startsWith('.teka-tmp-door-'))).toEqual([]);
    }, 60_000);
  });

  describe('3. Same-stem collision & skip rules (planDoorDelivery + confirmImport)', () => {
    function makeInput(relativePath: string, family: DoorDeliveryInput['family'] = 'raster'): DoorDeliveryInput {
      const ext = path.extname(relativePath).toLowerCase();
      return {
        fsPath: `/delivery/${relativePath}`,
        relativePath,
        extension: ext,
        family,
      };
    }

    it('planDoorDelivery enforces allowlist, same-folder stem priority, subfolder separation, and RAW independence', () => {
      // Lone HEIC -> converted
      const lone = planDoorDelivery([makeInput('IMG_4891.HEIC')]);
      expect(lone.skipped).toHaveLength(0);
      expect(lone.kept).toHaveLength(1);
      expect(lone.kept[0].doorConvert).toBe(true);
      expect(lone.kept[0].targetRelativePath).toBe('IMG_4891.jpeg');

      // HEIC + JPEG in same folder -> JPEG kept, HEIC skipped
      const withJpeg = planDoorDelivery([
        makeInput('IMG_4891.HEIC'),
        makeInput('IMG_4891.jpeg'),
      ]);
      expect(withJpeg.kept).toHaveLength(1);
      expect(withJpeg.kept[0].doorConvert).toBe(false);
      expect(withJpeg.kept[0].targetRelativePath).toBe('IMG_4891.jpeg');
      expect(withJpeg.skipped).toHaveLength(1);
      expect(withJpeg.skipped[0].code).toBe('unwritable-superseded-by-supported');
      expect(withJpeg.skipped[0].item.relativePath).toBe('IMG_4891.HEIC');
      expect(withJpeg.skipped[0].keptRelativePath).toBe('IMG_4891.jpeg');

      // HEIC + TIF in same folder -> TIF kept, HEIC skipped
      const withTif = planDoorDelivery([
        makeInput('IMG_4891.HEIC'),
        makeInput('IMG_4891.tif'),
      ]);
      expect(withTif.kept).toHaveLength(1);
      expect(withTif.kept[0].item.relativePath).toBe('IMG_4891.tif');
      expect(withTif.skipped).toHaveLength(1);
      expect(withTif.skipped[0].code).toBe('unwritable-superseded-by-supported');

      // HEIC + HEIF in same folder -> sorted first (.HEIC) converted, .HEIF skipped
      const heicAndHeif = planDoorDelivery([
        makeInput('IMG_4891.HEIF'),
        makeInput('IMG_4891.HEIC'),
      ]);
      expect(heicAndHeif.kept).toHaveLength(1);
      expect(heicAndHeif.kept[0].doorConvert).toBe(true);
      expect(heicAndHeif.kept[0].item.relativePath).toBe('IMG_4891.HEIC');
      expect(heicAndHeif.kept[0].targetRelativePath).toBe('IMG_4891.jpeg');
      expect(heicAndHeif.skipped).toHaveLength(1);
      expect(heicAndHeif.skipped[0].code).toBe('unwritable-duplicate-stem');
      expect(heicAndHeif.skipped[0].item.relativePath).toBe('IMG_4891.HEIF');
      expect(heicAndHeif.skipped[0].keptRelativePath).toBe('IMG_4891.HEIC');

      // Different subfolders -> both kept
      const splitFolders = planDoorDelivery([
        makeInput('subA/IMG_4891.HEIC'),
        makeInput('subB/IMG_4891.jpeg'),
      ]);
      expect(splitFolders.skipped).toHaveLength(0);
      expect(splitFolders.kept).toHaveLength(2);
      expect(splitFolders.kept.map((k) => k.targetRelativePath).sort()).toEqual([
        'subA/IMG_4891.jpeg',
        'subB/IMG_4891.jpeg',
      ]);

      // HEIC + CR3 -> both kept (RAW is family 'raw', not superseded)
      const withCr3 = planDoorDelivery([
        makeInput('IMG_4891.HEIC', 'raster'),
        makeInput('IMG_4891.CR3', 'raw'),
      ]);
      expect(withCr3.skipped).toHaveLength(0);
      expect(withCr3.kept).toHaveLength(2);
      expect(withCr3.kept.find((k) => k.item.relativePath === 'IMG_4891.HEIC')?.doorConvert).toBe(
        true,
      );
      expect(withCr3.kept.find((k) => k.item.relativePath === 'IMG_4891.CR3')?.doorConvert).toBe(
        false,
      );
    });

    it('lone IMG_4891.HEIC converts to edited/IMG_4891.jpeg with zero .heic in session and source untouched', async () => {
      const root = makeTestDir('teka-door-lone-');
      const source = path.join(root, 'delivery');
      fs.mkdirSync(source, { recursive: true });
      const heicSrc = path.join(source, 'IMG_4891.HEIC');
      fs.writeFileSync(heicSrc, await makeJpegBuffer(320, 240, { r: 40, g: 130, b: 200 }));
      const shaBefore = sha256File(heicSrc);

      const { importsRoot, sessionId, sessionDir } = makeConfirmSession(root);
      setSource(importsRoot, sessionId, source, 'folder');

      const result = await confirmImport(importsRoot, sessionId);
      expect(result.convertedCount).toBe(1);
      expect(result.doorSkippedCount).toBe(0);

      const editedFiles = walkFiles(result.editedDir);
      expect(editedFiles.map((f) => relativePosix(result.editedDir, f))).toEqual(['IMG_4891.jpeg']);
      expect(editedFiles.some((f) => /\.heic$/i.test(f))).toBe(false);
      expect(sha256File(heicSrc)).toBe(shaBefore);

      const logContent = fs.readFileSync(path.join(sessionDir, SESSION_LOG_FILENAME), 'utf8');
      expect(logContent).toContain('IMG_4891.HEIC');
      expect(logContent).toContain('IMG_4891.jpeg');
    }, 60_000);

    it('IMG_4891.HEIC + IMG_4891.jpeg in same folder skips .HEIC and logs both', async () => {
      const root = makeTestDir('teka-door-heic-jpeg-');
      const source = path.join(root, 'delivery');
      fs.mkdirSync(source, { recursive: true });

      const heicSrc = path.join(source, 'IMG_4891.HEIC');
      const jpegSrc = path.join(source, 'IMG_4891.jpeg');
      const jpegBytes = await makeJpegBuffer(400, 300, { r: 200, g: 90, b: 50 });
      fs.writeFileSync(heicSrc, await makeJpegBuffer(400, 300, { r: 20, g: 40, b: 210 }));
      fs.writeFileSync(jpegSrc, jpegBytes);
      const jpegSha = sha256File(jpegSrc);

      const confirmRoot = path.join(root, 'confirm');
      const { importsRoot, sessionId, sessionDir } = makeConfirmSession(confirmRoot);
      setSource(importsRoot, sessionId, source, 'folder');

      const confirmRes = await confirmImport(importsRoot, sessionId);
      expect(confirmRes.doorSkippedCount).toBe(1);
      expect(confirmRes.convertedCount).toBe(0);
      expect(walkFiles(confirmRes.editedDir).map((f) => path.basename(f))).toEqual(['IMG_4891.jpeg']);
      expect(sha256File(path.join(confirmRes.editedDir, 'IMG_4891.jpeg'))).toBe(jpegSha);

      const confirmLog = fs.readFileSync(path.join(sessionDir, SESSION_LOG_FILENAME), 'utf8');
      expect(confirmLog).toContain('[door-skip]');
      expect(confirmLog).toContain('IMG_4891.HEIC');
      expect(confirmLog).toContain('IMG_4891.jpeg');
      expect(confirmLog).toContain('shares stem with supported file');
    }, 60_000);

    it('IMG_4891.HEIC + IMG_4891.tif keeps .tif and skips + logs .HEIC', async () => {
      const root = makeTestDir('teka-door-heic-tif-');
      const source = path.join(root, 'delivery');
      fs.mkdirSync(source, { recursive: true });
      fs.writeFileSync(path.join(source, 'IMG_4891.HEIC'), await makeJpegBuffer(200, 150));
      const tifBytes = await make16BitTiffBuffer(300, 225, { r: 30, g: 140, b: 90 });
      fs.writeFileSync(path.join(source, 'IMG_4891.tif'), tifBytes);

      const { importsRoot, sessionId, sessionDir } = makeConfirmSession(root);
      setSource(importsRoot, sessionId, source, 'folder');

      const res = await confirmImport(importsRoot, sessionId);
      expect(res.doorSkippedCount).toBe(1);
      expect(res.convertedCount).toBe(0);
      expect(walkFiles(res.editedDir).map((f) => path.basename(f))).toEqual(['IMG_4891.tif']);

      const logContent = fs.readFileSync(path.join(sessionDir, SESSION_LOG_FILENAME), 'utf8');
      expect(logContent).toContain('[door-skip]');
      expect(logContent).toContain('IMG_4891.HEIC');
      expect(logContent).toContain('IMG_4891.tif');
    }, 60_000);

    it('IMG_4891.HEIC + IMG_4891.HEIF converts first to edited/IMG_4891.jpeg, skips second, and logs both', async () => {
      const root = makeTestDir('teka-door-heic-heif-');
      const source = path.join(root, 'delivery');
      fs.mkdirSync(source, { recursive: true });
      fs.writeFileSync(
        path.join(source, 'IMG_4891.HEIC'),
        await makeJpegBuffer(320, 240, { r: 100, g: 120, b: 140 }),
      );
      fs.writeFileSync(
        path.join(source, 'IMG_4891.HEIF'),
        await makeJpegBuffer(320, 240, { r: 200, g: 80, b: 60 }),
      );

      const { importsRoot, sessionId, sessionDir } = makeConfirmSession(root);
      setSource(importsRoot, sessionId, source, 'folder');

      const res = await confirmImport(importsRoot, sessionId);
      expect(res.convertedCount).toBe(1);
      expect(res.doorSkippedCount).toBe(1);
      expect(walkFiles(res.editedDir).map((f) => path.basename(f))).toEqual(['IMG_4891.jpeg']);

      const logContent = fs.readFileSync(path.join(sessionDir, SESSION_LOG_FILENAME), 'utf8');
      expect(logContent).toContain('IMG_4891.HEIC');
      expect(logContent).toContain('IMG_4891.HEIF');
      expect(logContent).toContain('IMG_4891.jpeg');
    }, 60_000);

    it('subA/IMG_4891.HEIC + subB/IMG_4891.jpeg keeps both in their respective folders', async () => {
      const root = makeTestDir('teka-door-subfolders-');
      const source = path.join(root, 'delivery');
      fs.mkdirSync(path.join(source, 'subA'), { recursive: true });
      fs.mkdirSync(path.join(source, 'subB'), { recursive: true });

      fs.writeFileSync(
        path.join(source, 'subA', 'IMG_4891.HEIC'),
        await makeJpegBuffer(300, 200, { r: 50, g: 160, b: 90 }),
      );
      const subBJpeg = await makeJpegBuffer(300, 200, { r: 190, g: 70, b: 40 });
      fs.writeFileSync(path.join(source, 'subB', 'IMG_4891.jpeg'), subBJpeg);

      const { importsRoot, sessionId } = makeConfirmSession(root);
      setSource(importsRoot, sessionId, source, 'folder');

      const res = await confirmImport(importsRoot, sessionId);
      expect(res.convertedCount).toBe(1);
      expect(res.doorSkippedCount).toBe(0);
      expect(
        walkFiles(res.editedDir).map((f) => relativePosix(res.editedDir, f)),
      ).toEqual(['subA/IMG_4891.jpeg', 'subB/IMG_4891.jpeg']);
    }, 60_000);

    it('IMG_4891.HEIC + IMG_4891.CR3 keeps raw/IMG_4891.CR3 byte-identical and converts edited/IMG_4891.jpeg', async () => {
      const root = makeTestDir('teka-door-heic-cr3-');
      const source = path.join(root, 'delivery');
      fs.mkdirSync(source, { recursive: true });

      const cr3Bytes = await makeSyntheticCr3Buffer(320, 240);
      const cr3Path = path.join(source, 'IMG_4891.CR3');
      fs.writeFileSync(cr3Path, cr3Bytes);
      fs.writeFileSync(
        path.join(source, 'IMG_4891.HEIC'),
        await makeJpegBuffer(320, 240, { r: 70, g: 110, b: 170 }),
      );

      const { importsRoot, sessionId } = makeConfirmSession(root);
      setSource(importsRoot, sessionId, source, 'folder');

      const res = await confirmImport(importsRoot, sessionId);
      expect(res.convertedCount).toBe(1);
      expect(res.doorSkippedCount).toBe(0);
      expect(walkFiles(res.rawDir).map((f) => path.basename(f))).toEqual(['IMG_4891.CR3']);
      expect(walkFiles(res.editedDir).map((f) => path.basename(f))).toEqual(['IMG_4891.jpeg']);
      expect(Buffer.compare(fs.readFileSync(path.join(res.rawDir, 'IMG_4891.CR3')), cr3Bytes)).toBe(
        0,
      );
    }, 60_000);

    it('deduplicates byte-identical IMG_4891.jpg + IMG_4891.jpeg in same folder to 1 placed file and logs', async () => {
      const root = makeTestDir('teka-door-ident-stem-');
      const source = path.join(root, 'delivery');
      fs.mkdirSync(source, { recursive: true });

      const sharedBytes = await makeJpegBuffer(320, 240, { r: 140, g: 95, b: 60 });
      fs.writeFileSync(path.join(source, 'IMG_4891.jpg'), sharedBytes);
      fs.writeFileSync(path.join(source, 'IMG_4891.jpeg'), sharedBytes);

      const confirmRoot = path.join(root, 'confirm');
      const { importsRoot, sessionId, sessionDir } = makeConfirmSession(confirmRoot);
      setSource(importsRoot, sessionId, source, 'folder');

      const confirmRes = await confirmImport(importsRoot, sessionId);
      expect(walkFiles(confirmRes.editedDir)).toHaveLength(1);
      expect(confirmRes.placed).toHaveLength(1);
      const confirmLog = fs.readFileSync(path.join(sessionDir, SESSION_LOG_FILENAME), 'utf8');
      expect(confirmLog).toContain('[door-dedup]');
      expect(confirmLog).toContain('IMG_4891.jpg');
      expect(confirmLog).toContain('IMG_4891.jpeg');
    }, 60_000);

    // Skipped where NFC and NFD names are one disk entry: the two source files cannot both exist.
    it.skipIf(isNormalizationInsensitiveFs())('keeps both NFC and NFD same-target-filename files with different content, suffixing the second and logging', async () => {
      const root = makeTestDir('teka-door-nfc-nfd-');
      const source = path.join(root, 'delivery');
      fs.mkdirSync(source, { recursive: true });

      const nfcBytes = await makeJpegBuffer(280, 200, { r: 210, g: 50, b: 40 });
      const nfdBytes = await makeJpegBuffer(280, 200, { r: 40, g: 50, b: 210 });
      fs.writeFileSync(path.join(source, 'caf\u00e9.jpg'), nfcBytes);
      fs.writeFileSync(path.join(source, 'cafe\u0301.jpg'), nfdBytes);

      const { importsRoot, sessionId, sessionDir } = makeConfirmSession(root);
      setSource(importsRoot, sessionId, source, 'folder');

      const res = await confirmImport(importsRoot, sessionId);
      const placedNames = walkFiles(res.editedDir).map((f) => path.basename(f)).sort();
      expect(placedNames).toEqual(['caf\u00e9.jpg', 'caf\u00e9_02.jpg'].sort());

      const logContent = fs.readFileSync(path.join(sessionDir, SESSION_LOG_FILENAME), 'utf8');
      expect(logContent).toContain('[door-suffix]');
      expect(logContent).toContain('caf\u00e9_02.jpg');
    }, 60_000);

    it('keeps both IMG_4891.tif and IMG_4891.jpg when content differs', async () => {
      const root = makeTestDir('teka-door-diff-ext-');
      const source = path.join(root, 'delivery');
      fs.mkdirSync(source, { recursive: true });

      fs.writeFileSync(
        path.join(source, 'IMG_4891.tif'),
        await make16BitTiffBuffer(360, 240, { r: 45, g: 120, b: 95 }),
      );
      fs.writeFileSync(
        path.join(source, 'IMG_4891.jpg'),
        await makeJpegBuffer(240, 160, { r: 45, g: 120, b: 95 }),
      );

      const { importsRoot, sessionId } = makeConfirmSession(root);
      setSource(importsRoot, sessionId, source, 'folder');

      const res = await confirmImport(importsRoot, sessionId);
      expect(walkFiles(res.editedDir).map((f) => path.basename(f)).sort()).toEqual([
        'IMG_4891.jpg',
        'IMG_4891.tif',
      ]);
    }, 60_000);

    // Skipped for the same reason as the different-content NFC/NFD case above.
    it.skipIf(isNormalizationInsensitiveFs())('deduplicates NFC and NFD same-target-filename files with identical bytes and logs', async () => {
      const root = makeTestDir('teka-door-nfc-nfd-ident-');
      const source = path.join(root, 'delivery');
      fs.mkdirSync(source, { recursive: true });

      const sharedBytes = await makeJpegBuffer(280, 200, { r: 90, g: 160, b: 120 });
      fs.writeFileSync(path.join(source, 'caf\u00e9.jpg'), sharedBytes);
      fs.writeFileSync(path.join(source, 'cafe\u0301.jpg'), sharedBytes);

      const { importsRoot, sessionId, sessionDir } = makeConfirmSession(root);
      setSource(importsRoot, sessionId, source, 'folder');

      const res = await confirmImport(importsRoot, sessionId);
      expect(walkFiles(res.editedDir).map((f) => path.basename(f))).toEqual(['caf\u00e9.jpg']);

      const logContent = fs.readFileSync(path.join(sessionDir, SESSION_LOG_FILENAME), 'utf8');
      expect(logContent).toContain('[door-dedup]');
    }, 60_000);
  });

  describe('4. Resume & tamper verification in confirmImport', () => {
    it('skips an already-converted edited/IMG_4891.jpeg on resume and throws COPY_VERIFY_FAILED when tampered', async () => {
      const root = makeTestDir('teka-door-resume-');
      const source = path.join(root, 'delivery');
      fs.mkdirSync(source, { recursive: true });
      fs.writeFileSync(
        path.join(source, 'IMG_4891.HEIC'),
        await makeJpegBuffer(320, 240, { r: 110, g: 150, b: 90 }),
      );

      const { importsRoot, sessionId } = makeConfirmSession(root);
      setSource(importsRoot, sessionId, source, 'folder');

      const first = await confirmImport(importsRoot, sessionId);
      expect(first.copiedCount).toBe(1);
      expect(first.skippedCount).toBe(0);
      const placedJpeg = path.join(first.editedDir, 'IMG_4891.jpeg');
      expect(fs.existsSync(placedJpeg)).toBe(true);

      const second = await confirmImport(importsRoot, sessionId);
      expect(second.skippedCount).toBe(1);
      expect(second.copiedCount).toBe(0);

      fs.writeFileSync(placedJpeg, Buffer.from('tampered-jpeg-payload'));
      const caught = await confirmImport(importsRoot, sessionId).catch((err) => err);
      expect(caught).toBeInstanceOf(ImportRefusalError);
      expect((caught as ImportRefusalError).code).toBe('COPY_VERIFY_FAILED');
    }, 60_000);
  });

  describe('5. Ordinary delivered-raster downstream path', () => {
    it('plans embed_and_copy for converted edited/IMG_4891.jpeg, writes Dual-Layer XMP with PreservedFileName, and leaves zero .heic', async () => {
      const root = makeTestDir('teka-door-downstream-');
      const source = path.join(root, 'delivery');
      const vaultTarget = path.join(root, 'archive-vault');
      const cacheDir = path.join(root, 'cache');
      fs.mkdirSync(source, { recursive: true });
      fs.mkdirSync(vaultTarget, { recursive: true });

      fs.writeFileSync(
        path.join(source, 'IMG_4891.HEIC'),
        await makeJpegBuffer(400, 300, { r: 80, g: 140, b: 190 }),
      );

      const { importsRoot, sessionId } = makeConfirmSession(root);
      setSource(importsRoot, sessionId, source, 'folder');
      const copyRes = await confirmImport(importsRoot, sessionId);
      expect(walkFiles(copyRes.editedDir).map((f) => path.basename(f))).toEqual(['IMG_4891.jpeg']);

      const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
      const cards = await scanIncomingFolder(copyRes.editedDir, platform);
      expect(cards).toHaveLength(1);
      expect(cards[0].files).toHaveLength(1);
      expect(cards[0].files[0].extension).toBe('.jpeg');

      const plan = await planIngest(
        {
          branch: 'studio',
          inputFolder: copyRes.editedDir,
          targetArchiveRoot: vaultTarget,
          studio: {
            year: '2026',
            photographer: 'Anna Nowak',
            credit: 'Fot. Anna Nowak',
            artistName: 'Anna Nowak',
            defaultMedium: 'Oil on canvas',
            defaultCopyright: '© Anna Nowak',
          },
          items: [
            {
              cardId: cards[0].cardId,
              classification: 'artwork',
              artwork: {
                invNo: '',
                title: 'Converted Door Scan',
                creator: 'Anna Nowak',
                year: '2026',
                medium: 'Oil on canvas',
                heightCm: 50,
                widthCm: 40,
                depthCm: null,
                dimensionsRaw: '50 × 40 cm',
                copyright: null,
              },
              shotVariant: 'wall',
            },
          ],
        },
        cards,
      );

      expect(plan.validation.valid).toBe(true);
      const copyOps = plan.operations.filter((op) => op.cardId === cards[0].cardId);
      expect(copyOps.some((op) => op.action === 'embed_and_copy')).toBe(true);
      expect(copyOps.some((op) => op.action === 'copy_readonly')).toBe(false);

      const execRes = await executeIngestPlan(plan, {
        platform,
        exiftool: engine,
        stagingRootDir: path.join(cacheDir, 'staging'),
      });
      expect(execRes.filesWritten).toBeGreaterThanOrEqual(1);

      const vaultFiles = walkFiles(vaultTarget);
      expect(vaultFiles.some((f) => /\.heic$/i.test(f))).toBe(false);
      expect(walkFiles(copyRes.editedDir).some((f) => /\.heic$/i.test(f))).toBe(false);

      const archivedJpeg = vaultFiles.find((f) => f.endsWith('.jpeg'));
      expect(archivedJpeg).toBeDefined();

      const tags = await engine.readRawTags(archivedJpeg!);
      const parsed = parseDualLayerMetadata(tags);
      expect(parsed.artworks[0]?.title).toBe('Converted Door Scan');
      expect(tags['XMP-xmpMM:PreservedFileName']).toBe('IMG_4891.jpeg');
      expect(parsed.preservedFileName).toBe('IMG_4891.jpeg');
    }, 60_000);

    it('assigns master to larger IMG_4891.tif and web to smaller converted IMG_4891.jpeg in scanIncomingFolder', async () => {
      const root = makeTestDir('teka-door-pair-role-');
      const incoming = path.join(root, 'incoming');
      const cacheDir = path.join(root, 'cache');
      fs.mkdirSync(incoming, { recursive: true });

      const heicSrc = path.join(root, 'IMG_4891.HEIC');
      fs.writeFileSync(heicSrc, await makePlateJpegBuffer(640, 480, 42));
      await convertUnwritableDeliveryToJpeg({
        sourcePath: heicSrc,
        outputJpegPath: path.join(incoming, 'IMG_4891.jpeg'),
        stagingRootDir: path.join(cacheDir, 'staging'),
      });

      fs.writeFileSync(
        path.join(incoming, 'IMG_4891.tif'),
        await makePlateTiffBuffer(1600, 1200, 42),
      );

      const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
      const cards = await scanIncomingFolder(incoming, platform);
      expect(cards).toHaveLength(1);
      const tiffFile = cards[0].files.find((f) => f.extension === '.tif');
      const jpegFile = cards[0].files.find((f) => f.extension === '.jpeg');
      expect(tiffFile?.imageRole).toBe('master');
      expect(jpegFile?.imageRole).toBe('web');
    }, 60_000);
  });

  // A camera HEIC cannot be generated here. A path that is set but wrong fails when it is read.
  const realHeicFixture = process.env.TEKA_HEIC_FIXTURE?.trim();

  describe('6. Real camera HEIC conversion (only when TEKA_HEIC_FIXTURE is set)', () => {
    it.skipIf(!realHeicFixture)(
      'converts real camera HEIC via WASM decode to full-res 4:4:4 sRGB JPEG in confirmImport without touching source',
      async () => {
        const root = makeTestDir('teka-door-real-heic-');
        const source = path.join(root, 'delivery');
        fs.mkdirSync(source, { recursive: true });

        const copiedHeic = path.join(source, path.basename(realHeicFixture!));
        fs.copyFileSync(realHeicFixture!, copiedHeic);
        const srcShaBefore = sha256File(copiedHeic);
        const srcMtimeBefore = fs.statSync(copiedHeic).mtimeMs;

        // Read expected oriented full resolution via the WASM fallback path
        const expectedOriented = await runWithRasterFallback(
          copiedHeic,
          { failOn: 'none', sequentialRead: true, limitInputPixels: false },
          (input) => input.rotate().toBuffer({ resolveWithObject: true }),
        );
        const wasmCountBefore = getHeicFallbackStats().count;

        const { importsRoot, sessionId } = makeConfirmSession(root);
        setSource(importsRoot, sessionId, source, 'folder');

        const res = await confirmImport(importsRoot, sessionId);
        expect(getHeicFallbackStats().count).toBeGreaterThan(wasmCountBefore);
        expect(res.convertedCount).toBe(1);

        const editedFiles = walkFiles(res.editedDir);
        expect(editedFiles).toHaveLength(1);
        expect(editedFiles.some((f) => /\.heic$/i.test(f))).toBe(false);

        const outPath = editedFiles[0];
        expect(path.extname(outPath)).toBe('.jpeg');

        const outBytes = fs.readFileSync(outPath);
        const outMeta = await sharp(outBytes).metadata();
        expect(outMeta.format).toBe('jpeg');
        expect(outMeta.width).toBe(expectedOriented.info.width);
        expect(outMeta.height).toBe(expectedOriented.info.height);
        expect(outMeta.chromaSubsampling).toBe('4:4:4');
        expect(parseJpegSofSamplingFactors(outBytes).samplingFactors).toEqual([0x11, 0x11, 0x11]);
        expect(outMeta.icc).toBeDefined();
        expect(parseIccProfile(outMeta.icc!).description).toBe('sRGB IEC61966-2.1');
        expect(outMeta.orientation).toBe(1);

        const [srcTags, outTags] = await Promise.all([
          engine.readRawTags(copiedHeic),
          engine.readRawTags(outPath),
        ]);
        const srcCaptureDate = extractCaptureDateIso(srcTags);
        // A fixture without these three would prove nothing: it must be a real camera file.
        expect(srcCaptureDate).not.toBeNull();
        expect(srcTags['IFD0:Make']).toEqual(expect.any(String));
        expect(srcTags['IFD0:Model']).toEqual(expect.any(String));
        expect(extractCaptureDateIso(outTags)).toBe(srcCaptureDate);
        expect(outTags['IFD0:Make']).toBe(srcTags['IFD0:Make']);
        expect(outTags['IFD0:Model']).toBe(srcTags['IFD0:Model']);
        expect(outTags['IFD0:Orientation']).toBe('Horizontal (normal)');

        expect(sha256File(copiedHeic)).toBe(srcShaBefore);
        expect(fs.statSync(copiedHeic).mtimeMs).toBe(srcMtimeBefore);
      },
      120_000,
    );
  });
});
