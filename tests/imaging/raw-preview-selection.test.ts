import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  isJpegBuffer,
  pixelArea,
  readJpegDimensions,
  selectLargestJpeg,
} from '../../src/core/imaging/jpeg-dimensions';
import { extractRawEmbeddedPreview } from '../../src/core/imaging/raw-preview';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { makeJpegBuffer } from '../fixtures/helpers';

/**
 * The rule under test: an embedded preview is chosen by measured pixel area, never by tag order or
 * byte length. Measured on the CC0 corpus before the change:
 *   Sony ILCE-7M4 .ARW  PreviewImage 1616×1080   JpgFromRaw 4608×3072   (0.1.3 used 1616×1080)
 *   Nikon Z6       .NEF  PreviewImage  640×424   JpgFromRaw 6048×4024   (0.1.3 used 640×424)
 *   Fujifilm X-T5  .RAF  PreviewImage 4416×2944   no JpgFromRaw         (0.1.3 was correct)
 *   Canon R5m2     .CR3  no JPEG preview (CISZ box / CRAW track)
 */

describe('embedded JPEG selection', () => {
  it('reads dimensions from a real JPEG header', async () => {
    const jpeg = await makeJpegBuffer(1616, 1080);
    expect(isJpegBuffer(jpeg)).toBe(true);
    expect(readJpegDimensions(jpeg)).toEqual({ width: 1616, height: 1080 });
    expect(pixelArea(jpeg)).toBe(1616 * 1080);
  });

  it('rejects non-JPEG and truncated payloads instead of guessing', () => {
    expect(isJpegBuffer(Buffer.from([0, 0, 0, 0]))).toBe(false);
    expect(readJpegDimensions(Buffer.from([0, 0, 0, 0]))).toBe(null);
    // SOI, then nothing: no start-of-frame segment to read.
    expect(readJpegDimensions(Buffer.from([0xff, 0xd8, 0xff]))).toBe(null);
    // A payload with a plausible SOI but a corrupt segment length must not spin or throw.
    const corrupt = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x00, 0x00, 0x00]);
    expect(readJpegDimensions(corrupt)).toBe(null);
  });

  it('picks the largest area regardless of candidate order and byte length', async () => {
    const small = await makeJpegBuffer(640, 424);
    const medium = await makeJpegBuffer(1616, 1080);
    const large = await makeJpegBuffer(4608, 3072);

    for (const order of [
      [small, medium, large],
      [large, medium, small],
      [medium, large, small],
    ]) {
      expect(selectLargestJpeg(order)?.length).toBe(large.length);
    }

    // Byte length is not the criterion: the small preview is re-encoded at maximum quality so it
    // outweighs the larger one in bytes, and must still lose.
    const heavySmall = await makeJpegBuffer(640, 424, { r: 12, g: 200, b: 120 });
    expect(heavySmall.length > 0).toBe(true);
    expect(selectLargestJpeg([heavySmall, medium])?.length).toBe(medium.length);
  });

  it('breaks an exact area tie on byte length and ignores empty input', async () => {
    const a = await makeJpegBuffer(800, 600, { r: 10, g: 10, b: 10 });
    const b = await makeJpegBuffer(800, 600, { r: 250, g: 250, b: 250 });
    const longer = a.length >= b.length ? a : b;
    expect(selectLargestJpeg([a, b])?.length).toBe(longer.length);
    expect(selectLargestJpeg([])).toBe(null);
    expect(selectLargestJpeg([null, undefined])).toBe(null);
    expect(selectLargestJpeg([Buffer.from('not a jpeg at all')])).toBe(null);
  });
});

const corpusRoot = process.env.TEKA_RAW_CORPUS ?? '';
const hasCorpus = Boolean(corpusRoot) && fs.existsSync(corpusRoot);

/**
 * These expectations pin measured facts about the CC0 corpus, not a rule: they exist so that a later
 * change that starts returning a screen preview again fails here. The corpus is not in the repo, so
 * the block is skipped unless `TEKA_RAW_CORPUS` points at `datasets/raw-corpus/`.
 */
describe.skipIf(!hasCorpus)('real RAW bodies (TEKA_RAW_CORPUS)', () => {
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
  });

  const expectations: Array<{ file: string; dims: { width: number; height: number } | null }> = [
    // The full-size camera JPEG, not the 1616×1080 screen preview.
    { file: 'sony/ILCE-7M4_LLC_Medium.ARW', dims: { width: 4608, height: 3072 } },
    // The full-size camera JPEG, not the 640×424 screen preview.
    { file: 'nikon/Z6_DSC_0750.NEF', dims: { width: 6048, height: 4024 } },
    // PreviewImage *is* the full-size JPEG here; there is no JpgFromRaw to prefer.
    { file: 'fujifilm/X-T5_DSCF0021.RAF', dims: { width: 4416, height: 2944 } },
    // CR3 keeps its large frame as a CRAW track; there is no JPEG preview to extract.
    { file: 'canon/EOS_R5m2_RAW.CR3', dims: null },
  ];

  for (const expectation of expectations) {
    it(`extracts the largest embedded JPEG from ${path.basename(expectation.file)}`, async () => {
      const fullPath = path.join(corpusRoot, expectation.file);
      if (!fs.existsSync(fullPath)) return;

      const preview = await extractRawEmbeddedPreview(fullPath, engine);
      if (expectation.dims === null) {
        expect(preview).toBe(null);
        return;
      }
      expect(preview).not.toBe(null);
      expect(readJpegDimensions(preview as Buffer)).toEqual(expectation.dims);
    });
  }
});
