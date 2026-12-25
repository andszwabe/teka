import { describe, expect, it } from 'vitest';
import { collectShareFiles, selectLargestJpegInShot } from '../../src/core/export/exporter';
import type { FileRecord, ImageStack } from '../../src/shared/types';

/**
 * R-12, §8(b) option (a): a SHARE export prefers the shot's `web` JPEG; a lone delivered JPEG (which *is*
 * the master, D-90) only stands in when no web copy exists. The old area sort preferred a large JPEG master
 * over an existing smaller web copy — the exact file D-93 says must not leave. The PACK path keeps the
 * largest-JPEG (master) selection — that is its meaning, and the pack tests assert it.
 */
describe('Share JPEG selection prefers the web copy', () => {
  function file(overrides: Partial<FileRecord>): FileRecord {
    return {
      fileId: overrides.fileId ?? overrides.fileNameNfc!,
      fileNameNfc: overrides.fileNameNfc!,
      extension: '.jpg',
      imageRole: 'web',
      mediaFamily: 'raster',
      pixelWidth: 100,
      pixelHeight: 100,
      stSize: 1000,
      isDataless: false,
      imageDataHash: null,
      pdq: null,
      headTailHash: null,
      logicalParentDirNfc: '/v/2026/work',
      rawFsPath: `/v/2026/work/${overrides.fileNameNfc}`,
      ...overrides,
    } as FileRecord;
  }

  function stack(files: FileRecord[]): ImageStack {
    return {
      shotKey: 'k',
      files,
      variant: 'crop',
    } as unknown as ImageStack;
  }

  it('a share zip carries the web copy even when the JPEG master is larger', () => {
    const master = file({
      fileNameNfc: 'laka-noca_40x30cm_master.jpg',
      imageRole: 'master',
      pixelWidth: 4000,
      pixelHeight: 3000,
    });
    const web = file({
      fileNameNfc: 'laka-noca_40x30cm_web.jpg',
      pixelWidth: 2400,
      pixelHeight: 1800,
    });
    const entries = collectShareFiles([stack([master, web])], false);
    expect(entries.map((e) => e.entryName)).toEqual(['laka-noca_40x30cm_web.jpg']);
  });

  it('a lone delivered JPEG stands in when no web copy exists', () => {
    const master = file({ fileNameNfc: 'laka-noca_40x30cm_master.jpg', imageRole: 'master' });
    const entries = collectShareFiles([stack([master])], false);
    expect(entries.map((e) => e.entryName)).toEqual(['laka-noca_40x30cm_master.jpg']);
  });

  it('a TIFF master never leaves and never blocks the web copy', () => {
    const tiff = file({
      fileNameNfc: 'laka-noca_40x30cm_master.tif',
      imageRole: 'master',
      pixelWidth: 4000,
      pixelHeight: 3000,
      extension: '.tif',
    });
    const web = file({ fileNameNfc: 'laka-noca_40x30cm_web.jpg' });
    expect(collectShareFiles([stack([tiff, web])], false).map((e) => e.entryName)).toEqual([
      'laka-noca_40x30cm_web.jpg',
    ]);
    // And the pack selector refuses a JPEG-less shot outright.
    expect(selectLargestJpegInShot(stack([tiff]))).toBeNull();
  });

  it('the pack path still selects the master (D-93: pack ships _master)', () => {
    const master = file({
      fileNameNfc: 'laka-noca_40x30cm_master.jpg',
      imageRole: 'master',
      pixelWidth: 4000,
      pixelHeight: 3000,
    });
    const web = file({
      fileNameNfc: 'laka-noca_40x30cm_web.jpg',
      pixelWidth: 2400,
      pixelHeight: 1800,
    });
    expect(selectLargestJpegInShot(stack([master, web]))?.fileNameNfc).toBe(
      'laka-noca_40x30cm_master.jpg',
    );
  });
});
