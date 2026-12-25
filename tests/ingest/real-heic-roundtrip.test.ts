/**
 * The full check of a real camera HEIC. The door conversion suite uses the same file for its one real-file case.
 *
 * A `.heic` cannot be synthesised here (no x265 encoder on the build machines), so a synthetic container would prove
 * nothing about Apple's actual layout. The test therefore runs only when `TEKA_HEIC_FIXTURE` points at a real file —
 * a photo of your own, kept outside the repository.
 *
 * Unset, it skips with an example path in the message rather than passing silently.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { convertMasterToJpeg } from '../../src/core/imaging/color-pipeline';
import { getHeicFallbackStats, runWithRasterFallback } from '../../src/core/imaging/decode';
import { parseIccProfile } from '../../src/core/imaging/icc-profiles';
import { computePdqForFile, VERIFIED_MAX_HAMMING } from '../../src/core/ingest/stacking/verify';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { minDihedralHamming } from '../../src/core/provenance/pdq';
import {
  classifyMediaFamily,
  isReadOnlyMasterExtension,
  metadataWriteStrategy,
} from '../../src/core/scanner/classify';

const FIXTURE = process.env.TEKA_HEIC_FIXTURE ?? '';
const EXAMPLE_FIXTURE = 'path/to/your/IMG_0001.heic';

const sha256 = (buffer: Buffer): string => createHash('sha256').update(buffer).digest('hex');

describe.skipIf(!FIXTURE)(
  `a real camera HEIC, end to end through the parts that decide usability${
    FIXTURE ? '' : ` — set TEKA_HEIC_FIXTURE, e.g. ${EXAMPLE_FIXTURE}`
  }`,
  () => {
  it('is a read-only master raster, decodes, previews at both tiers, reads tags, and is never modified', async () => {
    const before = sha256(readFileSync(FIXTURE));

    // 1. Classification: the extension decides the family and the write strategy.
    expect(classifyMediaFamily('.heic', false)).toBe('raster');
    expect(metadataWriteStrategy('.heic')).toBe('refused');
    expect(isReadOnlyMasterExtension('.heic')).toBe(true);

    // 2. Decode: sharp cannot decode HEVC, so the helper must fall back to the WASM decoder and still yield pixels.
    const meta = await sharp(FIXTURE).metadata();
    expect(meta.format).toBe('heif');
    expect(meta.width ?? 0).toBeGreaterThan(1000);
    expect(meta.height ?? 0).toBeGreaterThan(1000);

    const aspect = (meta.width ?? 1) / (meta.height ?? 1);

    // 3. Both preview tiers the app serves (thumb:// default 420, view 2400) must encode *through the fallback*.
    for (const edge of [420, 2400]) {
      const started = Date.now();
      const info = await runWithRasterFallback(FIXTURE, { failOn: 'none' }, (input) =>
        input
          .rotate()
          .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 82 })
          .toBuffer({ resolveWithObject: true }),
      );
      const elapsed = Date.now() - started;
      expect(info.info.width).toBeGreaterThan(0);
      expect(info.info.width).toBeLessThanOrEqual(edge);
      expect(info.info.height).toBeLessThanOrEqual(edge);
      expect(info.data.byteLength).toBeGreaterThan(1024);
      expect(Math.abs(info.info.width / info.info.height - aspect) / aspect).toBeLessThan(0.01);
      console.log(`tier ${edge}: ${info.info.width}x${info.info.height}, ${info.data.byteLength} bytes, ${elapsed} ms`);
    }
    console.log('fallback stats', JSON.stringify(getHeicFallbackStats()));

    // 4. Metadata read: exiftool must see the container, which is what fills the index for a read-only master file.
    const engine = new PersistentExifToolEngine({ maxWorkers: 1 });
    try {
      const tags = await engine.readRawTagsBatch([FIXTURE]);
      const entry = tags.get(path.resolve(FIXTURE));
      expect(entry).toBeTruthy();
      const asText = JSON.stringify(entry);
      expect(asText.length).toBeGreaterThan(20);
    } finally {
      await engine.close?.();
    }

    // 5. Nothing above may touch the original.
    expect(sha256(readFileSync(FIXTURE))).toBe(before);
    expect(os.tmpdir()).not.toBe(path.dirname(FIXTURE));
  }, 120_000);

  it(
    'generates a color-accurate sRGB _web.jpg derivative and consistent PDQ hash via WASM fallback',
    async () => {
      const before = sha256(readFileSync(FIXTURE));
      const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'teka-real-heic-'));
      const outputJpegPath = path.join(tmpDir, 'IMG_0001_web.jpg');
      const engine = new PersistentExifToolEngine({ maxWorkers: 1 });

      try {
        const converted = await convertMasterToJpeg({
          masterPath: FIXTURE,
          outputJpegPath,
          exiftool: engine,
          maxLongEdge: 2400,
        });

        const meta = await sharp(FIXTURE).metadata();
        const swapsAxes = Boolean(meta.orientation && meta.orientation >= 5 && meta.orientation <= 8);
        const srcWidth = swapsAxes ? (meta.height ?? 1) : (meta.width ?? 1);
        const srcHeight = swapsAxes ? (meta.width ?? 1) : (meta.height ?? 1);
        const expectedAspect = srcWidth / srcHeight;
        const convertedAspect = converted.width / converted.height;

        expect(Math.max(converted.width, converted.height)).toBeLessThanOrEqual(2400);
        expect(Math.abs(convertedAspect - expectedAspect)).toBeLessThan(0.01);

        const outMeta = await sharp(outputJpegPath).metadata();
        expect(outMeta.format).toBe('jpeg');
        expect(outMeta.icc).toBeDefined();
        expect(parseIccProfile(outMeta.icc!).description).toBe('sRGB IEC61966-2.1');

        const heicPdq = await computePdqForFile(FIXTURE);
        const webPdq = await computePdqForFile(outputJpegPath);
        expect(heicPdq).not.toBeNull();
        expect(webPdq).not.toBeNull();
        expect(heicPdq!.quality).toBeGreaterThanOrEqual(50);
        expect(webPdq!.quality).toBeGreaterThanOrEqual(50);
        expect(minDihedralHamming(heicPdq!.pdq, webPdq!.pdq)).toBeLessThanOrEqual(
          VERIFIED_MAX_HAMMING,
        );
      } finally {
        await engine.close?.();
        rmSync(tmpDir, { recursive: true, force: true });
      }

      expect(sha256(readFileSync(FIXTURE))).toBe(before);
    },
    120_000,
  );
});
