import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { generateArtworkInvNo } from '../../src/core/metadata/dual-layer';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { validateDestinationPaths } from '../../src/core/naming/engine';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { readAppVersionFromPackageJson, setAppVersion } from '../../src/core/app-version';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('B6c core regressions (P-36, P-50, P-17)', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-b6c-core-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    setAppVersion(null);
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('P-36: checkStackExternalConflict compares against expected loaded-draft baseline even after rescan', async () => {
    const archiveDir = path.join(tmpRoot, 'p36-archive');
    const cacheDir = path.join(tmpRoot, 'p36-cache');
    const workDir = path.join(archiveDir, '2026', '26_baseline_40x50cm');
    fs.mkdirSync(workDir, { recursive: true });
    const filePath = path.join(workDir, '26_baseline_40x50cm_wall.jpg');
    fs.writeFileSync(filePath, await makeJpegBuffer(120, 100, { r: 80, g: 90, b: 100 }));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      const initialStack = svc.listStacks({})[0];
      const initialFile = initialStack.files[0];
      const expectedFiles = [
        {
          fileId: initialFile.fileId,
          fileNameNfc: initialFile.fileNameNfc,
          stMtimeMs: initialFile.stMtimeMs,
          stSize: initialFile.stSize,
          headTailHash: initialFile.headTailHash,
        },
      ];

      // External edit modifies file on disk, then watcher rescans so index == disk.
      fs.writeFileSync(filePath, await makeJpegBuffer(120, 100, { r: 220, g: 40, b: 40 }));
      const future = new Date(Date.now() + 5000);
      fs.utimesSync(filePath, future, future);
      await svc.rescanArchive();

      // Without baseline, index and disk agree.
      const withoutBaseline = await svc.checkStackExternalConflict(initialStack.shotKey);
      expect(withoutBaseline.hasConflict).toBe(false);

      // With loaded-draft baseline, the conflict is caught!
      const withBaseline = await svc.checkStackExternalConflict(
        initialStack.shotKey,
        expectedFiles,
      );
      expect(withBaseline.hasConflict).toBe(true);
      expect(withBaseline.files).toContain(initialFile.fileNameNfc);
    } finally {
      await svc.close();
    }
  });

  it('P-50: ignores foreign package.json in process.cwd() and honors injected app version', () => {
    const foreignDir = path.join(tmpRoot, 'foreign-cwd');
    fs.mkdirSync(foreignDir, { recursive: true });
    fs.writeFileSync(
      path.join(foreignDir, 'package.json'),
      JSON.stringify({ name: 'other-app', version: '99.88.77' }),
    );
    const repoPkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8'),
    ) as { version: string };

    const origCwd = process.cwd();
    try {
      process.chdir(foreignDir);
      setAppVersion(null);
      expect(readAppVersionFromPackageJson()).toBe(repoPkg.version);
      expect(readAppVersionFromPackageJson()).not.toBe('99.88.77');

      setAppVersion('2.4.6');
      expect(readAppVersionFromPackageJson()).toBe('2.4.6');
    } finally {
      process.chdir(origCwd);
      setAppVersion(null);
    }
  });

  it('P-17: validates only segments below rootDir and allows saving & renaming inside "Art & Photos #1 {+}%"', async () => {
    const specialParent = path.join(tmpRoot, 'Art & Photos #1 {+}%');
    const vaultRoot = path.join(specialParent, 'vault');
    expect(
      validateDestinationPaths([path.join(vaultRoot, '2026', '26_work', '26_work_master.jpg')], {
        rootDir: vaultRoot,
      }),
    ).toEqual({ valid: true, errors: [] });

    expect(
      validateDestinationPaths([path.join(vaultRoot, '2026', 'CON', '26_work_master.jpg')], {
        rootDir: vaultRoot,
      }).valid,
    ).toBe(false);

    expect(
      validateDestinationPaths([path.join(vaultRoot, '2026', 'bad?dir', '26_work_master.jpg')], {
        rootDir: vaultRoot,
      }).valid,
    ).toBe(false);

    const cacheDir = path.join(tmpRoot, 'p17-cache');
    const workDir = path.join(vaultRoot, '2026', '26_special_30x40cm');
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(
      path.join(workDir, '26_special_30x40cm_wall.jpg'),
      await makeJpegBuffer(120, 100, { r: 60, g: 120, b: 180 }),
    );

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(vaultRoot);
      const stack = svc.listStacks({})[0];
      await svc.saveStackMetadata(stack.shotKey, {
        assetType: 'artwork',
        shotVariant: 'wall',
        artworks: [
          {
            invNo: generateArtworkInvNo('2026'),
            title: 'Special Parent Test',
            creator: 'Marcel Broodthaers',
            creators: ['Marcel Broodthaers'],
            year: '2026',
            medium: 'Ink on paper',
            heightCm: 30,
            widthCm: 40,
            depthCm: null,
            dimensionsRaw: '30 × 40 cm',
            copyright: null,
          },
        ],
        eventTitle: null,
        venue: null,
        city: null,
        country: null,
        curator: null,
        photographer: null,
        credit: null,
        copyright: null,
        destinations: [],
        autoGeneratedJpeg: false,
        captionExtra: null,
        documentId: null,
        instanceId: null,
      });

      const afterSave = svc.listStacks({})[0];
      expect(afterSave.metadata?.artworks[0]?.title).toBe('Special Parent Test');

      await svc.renameShotImages(afterSave.shotKey, '26_special-renamed_30x40cm');
      const afterRename = svc.listStacks({})[0];
      expect(afterRename.baseName).toBe('26_special-renamed_30x40cm');
    } finally {
      await svc.close();
    }
  });
});
