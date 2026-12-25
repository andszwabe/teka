import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import {
  DEFAULT_CSV_FILENAME,
  DEFAULT_SHARE_ZIP_FILENAME,
  exportTypeKeyForPack,
  resolveExportDestination,
} from '../../src/shared/export-destination';
import { generateArtworkInvNo } from '../../src/core/metadata/dual-layer';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

function snapshotFilesRelative(rootDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(path.relative(rootDir, full).replace(/\\/g, '/'));
    }
  };
  if (fs.existsSync(rootDir)) walk(rootDir);
  return out.sort();
}

describe('Phase 2 Task 4: Export destination resolver & safe export integration', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-p2-t4-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  describe('resolveExportDestination unit tests', () => {
    const vaultRoot = '/home/artist/Drive/KatarzynaVault';

    it('defaults to <activeVaultRoot>/_exports for folder outputs and <activeVaultRoot>/_exports/<name> for file outputs', () => {
      expect(
        resolveExportDestination({
          activeVaultRoot: vaultRoot,
          kind: 'folder',
        }),
      ).toBe('/home/artist/Drive/KatarzynaVault/_exports');

      expect(
        resolveExportDestination({
          activeVaultRoot: vaultRoot,
          kind: 'file',
          defaultFileName: DEFAULT_CSV_FILENAME,
        }),
      ).toBe('/home/artist/Drive/KatarzynaVault/_exports/teka-inventory.csv');

      expect(
        resolveExportDestination({
          activeVaultRoot: vaultRoot,
          kind: 'file',
          defaultFileName: DEFAULT_SHARE_ZIP_FILENAME,
        }),
      ).toBe('/home/artist/Drive/KatarzynaVault/_exports/teka-share-pack.zip');
    });

    it('uses rememberedDir when present instead of default _exports', () => {
      expect(
        resolveExportDestination({
          activeVaultRoot: vaultRoot,
          kind: 'folder',
          rememberedDir: '/tmp/press-deliveries/',
        }),
      ).toBe('/tmp/press-deliveries');

      expect(
        resolveExportDestination({
          activeVaultRoot: vaultRoot,
          kind: 'file',
          defaultFileName: 'pack-website.zip',
          rememberedDir: '/tmp/press-deliveries',
        }),
      ).toBe('/tmp/press-deliveries/pack-website.zip');
    });

    it('explicit overridePath wins over both rememberedDir and default', () => {
      expect(
        resolveExportDestination({
          activeVaultRoot: vaultRoot,
          kind: 'file',
          defaultFileName: DEFAULT_CSV_FILENAME,
          rememberedDir: '/tmp/remembered',
          overridePath: '/tmp/one-off/custom-export.csv',
        }),
      ).toBe('/tmp/one-off/custom-export.csv');

      expect(
        resolveExportDestination({
          activeVaultRoot: vaultRoot,
          kind: 'folder',
          rememberedDir: '/tmp/remembered',
          overridePath: '/tmp/one-off-dir',
        }),
      ).toBe('/tmp/one-off-dir');
    });
  });

  it('integration: exports to explicit destination, remembers destination only when requested, rejects artwork tree writes, and ignores _exports during scan', async () => {
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const vaultDir = path.join(tmpRoot, 'vault');
    const artworkDir = path.join(vaultDir, '2026', '26_brzeg_80x100cm');
    const explicitDestDir = path.join(tmpRoot, 'explicit-export-target');
    fs.mkdirSync(artworkDir, { recursive: true });
    fs.writeFileSync(path.join(artworkDir, '26_brzeg_80x100cm_crop.jpg'), await makeJpegBuffer(160, 120));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.addVault({ path: vaultDir, label: 'Main Vault' });
      const stack = svc.listStacks({ viewMode: 'artworks' })[0];

      await svc.saveStackMetadata(stack.shotKey, {
        assetType: 'artwork',
        shotVariant: 'crop',
        artworks: [
          {
            invNo: generateArtworkInvNo('2026'),
            title: 'Brzeg',
            creator: 'Katarzyna Kobro',
            year: '2026',
            medium: 'Olej na płótnie',
            heightCm: 80,
            widthCm: 100,
            depthCm: null,
            dimensionsRaw: '80 × 100 cm',
            copyright: '© Katarzyna Kobro',
          },
        ],
        eventTitle: null,
        eventKind: null,
        showKind: null,
        venue: null,
        city: null,
        country: null,
        curator: null,
        photographer: null,
        credit: null,
        copyright: null,
        destinations: ['website'],
        autoGeneratedJpeg: false,
        captionExtra: null,
        documentId: null,
        instanceId: null,
      });

      const artworkTreeBefore = snapshotFilesRelative(path.join(vaultDir, '2026'));

      // 1. Export CSV to an explicit destination (one-off run: rememberDestination = false)
      const explicitCsv = path.join(explicitDestDir, 'custom-inventory.csv');
      const csvRes = await svc.exportCsv(null, explicitCsv, false);
      expect(csvRes.outputPath).toBe(explicitCsv);
      expect(fs.existsSync(explicitCsv)).toBe(true);
      expect(svc.getExportDestinations()).toEqual({});

      // 2. Export pack to explicit destination with rememberDestination = true
      const packRes = await svc.exportPack('website', null, explicitDestDir, true);
      expect(packRes.outputPath).toBe(path.join(explicitDestDir, 'pack-website'));
      expect(fs.existsSync(path.join(explicitDestDir, 'pack-website', 'captions.csv'))).toBe(true);
      expect(fs.existsSync(path.join(explicitDestDir, 'pack-website', '26_brzeg_80x100cm_crop.jpg'))).toBe(true);
      expect(svc.getExportDestinations()[exportTypeKeyForPack('website')]).toBe(
        path.resolve(explicitDestDir),
      );

      // Assert NOTHING was written inside the vault's artwork tree
      const artworkTreeAfter = snapshotFilesRelative(path.join(vaultDir, '2026'));
      expect(artworkTreeAfter).toEqual(artworkTreeBefore);
      expect(fs.existsSync(path.join(vaultDir, '_exports'))).toBe(false);

      // 3. Attempting to export directly inside an artwork folder is refused
      await expect(
        svc.exportCsv(null, path.join(artworkDir, 'forbidden.csv')),
      ).rejects.toThrow(/cannot be inside the vault's artwork folders/i);
      expect(fs.existsSync(path.join(artworkDir, 'forbidden.csv'))).toBe(false);

      // 4. Exporting to default <vault>/_exports succeeds and scanner ignores _exports so totalStacks stays 1
      const defaultCsv = resolveExportDestination({
        activeVaultRoot: vaultDir,
        kind: 'file',
        defaultFileName: DEFAULT_CSV_FILENAME,
      });
      await svc.exportCsv(null, defaultCsv);
      expect(fs.existsSync(defaultCsv)).toBe(true);
      const rescanned = await svc.rescanArchive();
      expect(rescanned.totalStacks).toBe(1);
      expect(snapshotFilesRelative(path.join(vaultDir, '2026'))).toEqual(artworkTreeBefore);
    } finally {
      await svc.close();
    }
  });
});
