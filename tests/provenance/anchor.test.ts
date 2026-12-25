import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { extractRawAnchor, type RawAnchorTag } from '../../src/core/provenance/anchor';
import { writeGeneratedJpeg } from '../fixtures/generated-images';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

async function makeJpeg(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 80, g: 120, b: 160 } },
  })
    .jpeg({ quality: 85 })
    .toBuffer();
}

describe('RAW anchor extraction (D-67 fallback order)', () => {
  it('selects -PreviewImage when decodable and >= 640 px long edge', async () => {
    const largeJpg = await makeJpeg(800, 600);
    const logs: string[] = [];
    const seenTags: RawAnchorTag[] = [];

    const res = await extractRawAnchor('/virtual/sample.nef', {
      extractTag: async (_path, tag) => {
        seenTags.push(tag);
        return tag === '-PreviewImage' ? largeJpg : null;
      },
      log: (msg) => logs.push(msg),
    });

    expect(seenTags).toEqual(['-PreviewImage']);
    expect(res.source).toBe('preview');
    expect(res.width).toBe(800);
    expect(res.height).toBe(600);
    expect(res.buffer).toEqual(largeJpg);
    expect(logs.some((l) => l.includes('-PreviewImage') && l.includes('800x600'))).toBe(true);
  });

  it('skips non-JPEG -PreviewImage (Canon CR3 pattern) and falls back to -JpgFromRaw', async () => {
    const largeJpg = await makeJpeg(1024, 683);
    const seenTags: RawAnchorTag[] = [];

    const res = await extractRawAnchor('/virtual/canon.cr3', {
      extractTag: async (_path, tag) => {
        seenTags.push(tag);
        if (tag === '-PreviewImage') return Buffer.from('not-a-valid-jpeg-payload');
        if (tag === '-JpgFromRaw') return largeJpg;
        return null;
      },
    });

    expect(seenTags).toEqual(['-PreviewImage', '-JpgFromRaw']);
    expect(res.source).toBe('jpgfromraw');
    expect(res.width).toBe(1024);
    expect(res.height).toBe(683);
  });

  it('rejects previews with long edge < 640 px and falls through to larger tags or returns preview_too_small', async () => {
    const tinyThumb = await makeJpeg(320, 213);
    const fullJpg = await makeJpeg(1200, 800);

    const rescued = await extractRawAnchor('/virtual/nikon-with-jpgfromraw.nef', {
      extractTag: async (_path, tag) => {
        if (tag === '-PreviewImage') return tinyThumb;
        if (tag === '-JpgFromRaw') return fullJpg;
        return null;
      },
    });
    expect(rescued.source).toBe('jpgfromraw');
    expect(rescued.width).toBe(1200);

    const tooSmallOnly = await extractRawAnchor('/virtual/tiny-only.nef', {
      extractTag: async (_path, tag) => (tag === '-ThumbnailImage' ? tinyThumb : null),
    });
    expect(tooSmallOnly).toEqual({
      buffer: null,
      width: 0,
      height: 0,
      source: 'unsupported',
      reason: 'preview_too_small',
    });
  });

  it('returns unsupported/no_decodable_preview when no tag yields a valid image', async () => {
    const seenTags: RawAnchorTag[] = [];
    const res = await extractRawAnchor('/virtual/empty.cr3', {
      extractTag: async (_path, tag) => {
        seenTags.push(tag);
        return tag === '-PreviewImage' ? Buffer.from([0x00, 0x01, 0x02]) : null;
      },
    });

    expect(seenTags).toEqual(['-PreviewImage', '-JpgFromRaw', '-ThumbnailImage']);
    expect(res).toEqual({
      buffer: null,
      width: 0,
      height: 0,
      source: 'unsupported',
      reason: 'no_decodable_preview',
    });
  });

  it('reports no preview when ExifTool reads a plain JPEG file from disk', async () => {
    const dir = createTempDir('teka-anchor-');
    try {
      // ExifTool has no -PreviewImage/-JpgFromRaw/-ThumbnailImage on a plain JPEG
      const plainJpeg = path.join(dir, 'plain.jpg');
      await writeGeneratedJpeg(plainJpeg, 1);
      const res = await extractRawAnchor(plainJpeg);
      expect(res.source).toBe('unsupported');
      expect(res.reason).toBe('no_decodable_preview');
    } finally {
      cleanupTempDir(dir);
    }
  });
});
