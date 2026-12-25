import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { convertMasterToJpeg } from '../../src/core/imaging/color-pipeline';
import {
  buildCompactSrgbIccV2,
  getBundledCompactSrgbProfilePath,
} from '../../src/core/imaging/icc-profiles';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { PlatformAdapter } from '../../src/core/platform/types';
import { cleanupTempDir, createTempDir, make16BitTiffBuffer } from '../fixtures/helpers';

describe('AUD-09: packaged ICC profile resourcesPath resolution and coordinatedReplace commit', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-aud09-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('resolves bundled ICC profile from resourcesPath/profiles/sRGB-v2-compact.icc', () => {
    const resDir = path.join(tmpRoot, 'resources');
    const iccFile = path.join(resDir, 'profiles', 'sRGB-v2-compact.icc');
    fs.mkdirSync(path.dirname(iccFile), { recursive: true });
    fs.writeFileSync(iccFile, buildCompactSrgbIccV2());

    const resolved = getBundledCompactSrgbProfilePath(resDir);
    expect(resolved).toBe(iccFile);
  });

  it('uses platform.coordinatedReplace and local stagingRootDir when generating JPEG', async () => {
    const masterPath = path.join(tmpRoot, '26_test_50x60cm_crop.tif');
    const outJpg = path.join(tmpRoot, '26_test_50x60cm_crop.jpg');
    const stagingDir = path.join(tmpRoot, 'local-staging');
    fs.writeFileSync(masterPath, await make16BitTiffBuffer(120, 90));

    const base = createDefaultPlatformAdapter({ cacheBaseDirOverride: path.join(tmpRoot, 'cache') });
    const replaceSpy = vi.fn(async (s: string, t: string) => base.coordinatedReplace(s, t));
    const spyPlatform: PlatformAdapter = {
      platformName: base.platformName,
      getCacheBaseDir: () => base.getCacheBaseDir(),
      getDataBaseDir: () => base.getCacheBaseDir(),
      getConfigBaseDir: () => base.getConfigBaseDir(),
      statEntry: (p) => base.statEntry(p),
      disableDatalessMaterializationForThread: () => base.disableDatalessMaterializationForThread(),
      coordinatedReplace: replaceSpy,
      coordinatedMove: (s, d) => base.coordinatedMove(s, d),
    };

    await convertMasterToJpeg({
      masterPath,
      outputJpegPath: outJpg,
      exiftool: engine,
      platform: spyPlatform,
      stagingRootDir: stagingDir,
    });

    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(replaceSpy.mock.calls[0][0].startsWith(stagingDir)).toBe(true);
    expect(replaceSpy.mock.calls[0][1]).toBe(outJpg);
    expect(fs.existsSync(outJpg)).toBe(true);
  });
});
