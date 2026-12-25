import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { extractYearFromRawTags } from '../../src/core/ingest/source-hints';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  applySourceDetectedHints,
  createDefaultBatchDefaults,
} from '../../src/shared/ingest-draft';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('Task 2: Prefill ingest year from photo capture date (EXIF -> mtime)', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-year-prefill-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  async function writeJpegWithExif(
    filePath: string,
    width: number,
    height: number,
    tags: Record<string, string>,
  ): Promise<void> {
    const tmpSrc = `${filePath}.raw.jpg`;
    fs.writeFileSync(tmpSrc, await makeJpegBuffer(width, height));
    const args = Object.entries(tags).map(([k, v]) => `-${k}=${v}`);
    await engine.writeMetadataToStaging(tmpSrc, filePath, args);
    fs.rmSync(tmpSrc, { force: true });
  }

  it('prefills 2026 from EXIF:DateTimeOriginal on disk', async () => {
    const deliveryDir = path.join(tmpRoot, 'delivery-2026');
    const cacheDir = path.join(tmpRoot, 'cache-2026');
    const configDir = path.join(tmpRoot, 'config-2026');
    fs.mkdirSync(deliveryDir, { recursive: true });

    const imgPath = path.join(deliveryDir, 'IMG_001.jpg');
    await writeJpegWithExif(imgPath, 800, 600, {
      'EXIF:DateTimeOriginal': '2026:09:22 14:15:00',
    });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      const summary = await svc.prepareIncomingSource(deliveryDir, 'folder');
      expect(summary.detectedYear).toBe('2026');
      expect(summary.detectedYearSource).toBe('exif');

      const hinted = applySourceDetectedHints(createDefaultBatchDefaults(), {}, summary);
      expect(hinted.defaults.year).toBe('2026');
      expect(hinted.yearHint).toBe('from photos');
    } finally {
      await svc.close();
    }
  });

  it('picks the most common year across stacks (5 stacks in 2025 vs 1 in 2026) and reads the largest raster per stack', async () => {
    const deliveryDir = path.join(tmpRoot, 'delivery-mixed-years');
    const fullDir = path.join(deliveryDir, 'FULL');
    const smallDir = path.join(deliveryDir, 'WEB');
    const cacheDir = path.join(tmpRoot, 'cache-mixed');
    const configDir = path.join(tmpRoot, 'config-mixed');
    fs.mkdirSync(fullDir, { recursive: true });
    fs.mkdirSync(smallDir, { recursive: true });

    for (let i = 1; i <= 5; i++) {
      const masterPath = path.join(fullDir, `SHOT_0${i}.jpg`);
      const derivPath = path.join(smallDir, `SHOT_0${i}.jpg`);
      await writeJpegWithExif(masterPath, 1600, 1200, {
        'EXIF:DateTimeOriginal': '2025:11:10 10:00:00',
      });
      // Smaller derivative intentionally stamped 2027 to prove only the largest raster is read
      await writeJpegWithExif(derivPath, 400, 300, {
        'EXIF:DateTimeOriginal': '2027:01:01 10:00:00',
      });
    }

    await writeJpegWithExif(path.join(fullDir, 'SHOT_06.jpg'), 1600, 1200, {
      'EXIF:DateTimeOriginal': '2026:01:05 11:00:00',
    });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      const summary = await svc.prepareIncomingSource(deliveryDir, 'folder');
      expect(summary.stackCount).toBe(6);
      expect(summary.detectedYear).toBe('2025');
      expect(summary.detectedYearSource).toBe('exif');
    } finally {
      await svc.close();
    }
  });

  it('falls back to CreateDate, then MediaCreateDate, then file mtime when no EXIF exists', async () => {
    const deliveryCreate = path.join(tmpRoot, 'delivery-create-date');
    const deliveryMtime = path.join(tmpRoot, 'delivery-mtime');
    fs.mkdirSync(deliveryCreate, { recursive: true });
    fs.mkdirSync(deliveryMtime, { recursive: true });

    await writeJpegWithExif(path.join(deliveryCreate, 'A.jpg'), 600, 400, {
      'EXIF:CreateDate': '2024:05:12 09:30:00',
    });
    const mtimeFile = path.join(deliveryMtime, 'C.jpg');
    fs.writeFileSync(mtimeFile, await makeJpegBuffer(600, 400));
    const targetDate = new Date('2023-04-15T12:00:00Z');
    fs.utimesSync(mtimeFile, targetDate, targetDate);

    // MediaCreateDate fallback and strict precedence DateTimeOriginal -> CreateDate -> MediaCreateDate
    expect(
      extractYearFromRawTags({
        'EXIF:DateTimeOriginal': '2026:09:22 10:00:00',
        'EXIF:CreateDate': '2024:05:12 09:30:00',
        'QuickTime:MediaCreateDate': '2022:08:01 08:00:00',
      }),
    ).toBe('2026');
    expect(
      extractYearFromRawTags({
        'EXIF:CreateDate': '2024:05:12 09:30:00',
        'QuickTime:MediaCreateDate': '2022:08:01 08:00:00',
      }),
    ).toBe('2024');
    expect(
      extractYearFromRawTags({
        'QuickTime:MediaCreateDate': '2022:08:01 08:00:00',
      }),
    ).toBe('2022');

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache-fb'),
      configBaseDirOverride: path.join(tmpRoot, 'config-fb'),
    });
    const svc = new ArchiveService(platform, engine);
    try {
      const resCreate = await svc.prepareIncomingSource(deliveryCreate, 'folder');
      expect(resCreate.detectedYear).toBe('2024');
      expect(resCreate.detectedYearSource).toBe('exif');

      const resMtime = await svc.prepareIncomingSource(deliveryMtime, 'folder');
      expect(resMtime.detectedYear).toBe('2023');
      expect(resMtime.detectedYearSource).toBe('mtime');

      const hintedMtime = applySourceDetectedHints(createDefaultBatchDefaults(), {}, resMtime);
      expect(hintedMtime.defaults.year).toBe('2023');
      expect(hintedMtime.yearHint).toBe('from file dates');
    } finally {
      await svc.close();
    }
  });

  it('never overwrites a year already typed by the artist across a re-scan', async () => {
    const deliveryDir = path.join(tmpRoot, 'delivery-rescan');
    fs.mkdirSync(deliveryDir, { recursive: true });
    await writeJpegWithExif(path.join(deliveryDir, 'R.jpg'), 800, 600, {
      'EXIF:DateTimeOriginal': '2025:06:10 10:00:00',
    });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache-rescan'),
      configBaseDirOverride: path.join(tmpRoot, 'config-rescan'),
    });
    const svc = new ArchiveService(platform, engine);
    try {
      const firstScan = await svc.prepareIncomingSource(deliveryDir, 'folder');
      expect(firstScan.detectedYear).toBe('2025');

      // Artist manually edits year to 2021
      const editedDefaults = { ...createDefaultBatchDefaults(), year: '2021' };
      const rescan = await svc.prepareIncomingSource(deliveryDir, 'folder');
      const afterRescan = applySourceDetectedHints(editedDefaults, { year: true }, rescan);

      expect(afterRescan.defaults.year).toBe('2021');
      expect(afterRescan.yearHint).toBeNull();
    } finally {
      await svc.close();
    }
  });
});
