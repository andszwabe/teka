import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { cleanupTempDir, createTempDir, make16BitTiffBuffer, makeJpegBuffer } from '../fixtures/helpers';

describe('Phase 1 Task 2: web -> jpeg rename with backward compatibility for legacy archives', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-p1-t2-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('resolves existing *_web.jpg files on disk without renaming them and stacks them with matching Masters', async () => {
    const archiveDir = path.join(tmpRoot, 'legacy-web-suffix-archive');
    const cacheDir = path.join(tmpRoot, 'legacy-web-suffix-cache');
    const workDir = path.join(archiveDir, '2026', '26_stary-obraz_100x120cm');
    fs.mkdirSync(workDir, { recursive: true });

    const masterPath = path.join(workDir, '26_stary-obraz_100x120cm_crop.tif');
    const legacyWebJpgPath = path.join(workDir, '26_stary-obraz_100x120cm_crop_web.jpg');
    const standaloneWebJpgPath = path.join(workDir, '26_stary-obraz_100x120cm_wall_web.jpg');

    fs.writeFileSync(masterPath, await make16BitTiffBuffer(160, 120));
    fs.writeFileSync(legacyWebJpgPath, await makeJpegBuffer(160, 120));
    fs.writeFileSync(standaloneWebJpgPath, await makeJpegBuffer(160, 120));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: path.join(tmpRoot, 'config'),
    });
    const svc = new ArchiveService(platform, engine);
    try {
      const summary = await svc.openArchive(archiveDir);
      // Master + _web.jpg paired into 1 stack; standalone _web.jpg is 2nd stack -> 2 stacks total, 0 missing JPEGs
      expect(summary.totalStacks).toBe(2);
      expect(summary.missingJpegCount).toBe(0);

      const stacks = svc.listStacks({});
      const cropStack = stacks.find((s) => s.baseName === '26_stary-obraz_100x120cm_crop');
      expect(cropStack).toBeDefined();
      expect(cropStack!.hasMaster).toBe(true);
      expect(cropStack!.hasJpeg).toBe(true);
      expect(cropStack!.files.length).toBe(2);
      expect(cropStack!.previewFile?.imageRole).toBe('web');
      expect(cropStack!.previewFile?.fileNameNfc).toBe('26_stary-obraz_100x120cm_crop_web.jpg');

      const wallStack = stacks.find((s) => s.baseName === '26_stary-obraz_100x120cm_wall');
      expect(wallStack).toBeDefined();
      expect(wallStack!.hasJpeg).toBe(true);
      expect(wallStack!.assetRole).toBe('work_stack');

      // Existing _web.jpg files on disk are NEVER renamed
      expect(fs.existsSync(legacyWebJpgPath)).toBe(true);
      expect(fs.existsSync(standaloneWebJpgPath)).toBe(true);

      // Thumbnail generation works seamlessly on the legacy _web.jpg file
      const thumb = await svc.getThumbnail(cropStack!.previewFile!.fileId, 'grid');
      expect(thumb.status).toBe('ready');
    } finally {
      await svc.close();
    }
  });

  it('reads legacy preferences.json with webJpegLongEdge', async () => {
    const cacheDir = path.join(tmpRoot, 'legacy-prefs-cache');
    const configDir = path.join(tmpRoot, 'legacy-prefs-config');
    fs.mkdirSync(cacheDir, { recursive: true });

    // Seed legacy preferences.json with webJpegLongEdge
    fs.writeFileSync(
      path.join(cacheDir, 'preferences.json'),
      JSON.stringify({ appSettings: { webJpegLongEdge: 3000, enableTpdfDither: true } }),
      'utf8',
    );

    // ArchiveService reads legacy webJpegLongEdge into jpegLongEdge and writes new key on save (migrated to configDir)
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      const settings = svc.getAppSettings();
      expect(settings.jpegLongEdge).toBe(3000);
      expect(settings.enableTpdfDither).toBe(true);
      svc.saveAppSettings({ ...settings, jpegLongEdge: 2800 });
      const rawPrefs = JSON.parse(
        fs.readFileSync(path.join(configDir, 'preferences.json'), 'utf8'),
      ) as { appSettings: Record<string, unknown> };
      expect(rawPrefs.appSettings.jpegLongEdge).toBe(2800);
      expect(rawPrefs.appSettings.webJpegLongEdge).toBeUndefined();
      expect(fs.existsSync(path.join(cacheDir, 'preferences.json'))).toBe(false);
    } finally {
      await svc.close();
    }
  });
});
