import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { FsEntryStat, PlatformAdapter } from '../../src/core/platform/types';
import {
  cleanupTempDir,
  createTempDir,
  makeJpegBuffer,
  makeSyntheticCr3Buffer,
} from '../fixtures/helpers';

describe('AUD-05: thumb://incoming path allow-list, SF_DATALESS guard, and RAW preview', () => {
  let tmpRoot: string;
  let incomingDir: string;
  let outsideDir: string;
  let cacheDir: string;
  let outsideJpg: string;
  let allowedJpg: string;
  let allowedCr3: string;
  let datalessJpg: string;
  let symlinkEscape: string;

  beforeAll(async () => {
    tmpRoot = createTempDir('teka-aud05-');
    incomingDir = path.join(tmpRoot, 'incoming');
    outsideDir = path.join(tmpRoot, 'outside-secret');
    cacheDir = path.join(tmpRoot, 'cache');
    fs.mkdirSync(incomingDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });

    const jpgBuf = await makeJpegBuffer(200, 150, { r: 120, g: 80, b: 60 });
    const cr3Buf = await makeSyntheticCr3Buffer(200, 150);

    outsideJpg = path.join(outsideDir, 'secret.jpg');
    allowedJpg = path.join(incomingDir, 'DSC_0001.jpg');
    allowedCr3 = path.join(incomingDir, 'DSC_0002.cr3');
    datalessJpg = path.join(incomingDir, 'DSC_0003_cloud.jpg');
    symlinkEscape = path.join(incomingDir, 'escape-link.jpg');

    fs.writeFileSync(outsideJpg, jpgBuf);
    fs.writeFileSync(allowedJpg, jpgBuf);
    fs.writeFileSync(allowedCr3, cr3Buf);
    fs.writeFileSync(datalessJpg, jpgBuf);
    fs.symlinkSync(outsideJpg, symlinkEscape);
  });

  afterAll(() => {
    cleanupTempDir(tmpRoot);
  });

  it('rejects arbitrary paths and symlink escapes, skips SF_DATALESS, and previews allowed JPG + CR3', async () => {
    const basePlatform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const platform: PlatformAdapter = {
      platformName: basePlatform.platformName,
      getCacheBaseDir: () => basePlatform.getCacheBaseDir(),
      getDataBaseDir: () => basePlatform.getCacheBaseDir(),
      getConfigBaseDir: () => basePlatform.getConfigBaseDir(),
      disableDatalessMaterializationForThread: () =>
        basePlatform.disableDatalessMaterializationForThread(),
      coordinatedReplace: (s, t) => basePlatform.coordinatedReplace(s, t),
      coordinatedMove: (s, d) => basePlatform.coordinatedMove(s, d),
      async statEntry(rawFsPath: string): Promise<FsEntryStat> {
        const st = await basePlatform.statEntry(rawFsPath);
        if (path.resolve(rawFsPath) === path.resolve(datalessJpg)) {
          return { ...st, isDataless: true };
        }
        return st;
      },
    };

    const svc = new ArchiveService(platform);
    try {
      // Before any incoming folder is registered, even allowedJpg must be forbidden
      const beforeReg = await svc.getIncomingPreview(allowedJpg);
      expect(beforeReg.status).toBe('forbidden');

      // Scanning registers incomingDir on the allow-list
      await svc.scanIncomingFolder(incomingDir);

      // Outside file must be forbidden
      const outsideRes = await svc.getIncomingPreview(outsideJpg);
      expect(outsideRes.status).toBe('forbidden');

      // Symlink escaping incomingDir must be forbidden
      const symlinkRes = await svc.getIncomingPreview(symlinkEscape);
      expect(symlinkRes.status).toBe('forbidden');

      // SF_DATALESS cloud-only file inside incomingDir must return cloud_only
      const cloudRes = await svc.getIncomingPreview(datalessJpg);
      expect(cloudRes.status).toBe('cloud_only');

      // Valid JPG inside incomingDir returns JPEG bytes
      const jpgRes = await svc.getIncomingPreview(allowedJpg);
      expect(jpgRes.status).toBe('ready');
      if (jpgRes.status === 'ready') {
        expect(jpgRes.buffer[0]).toBe(0xff);
        expect(jpgRes.buffer[1]).toBe(0xd8);
      }

      // Valid RAW (.cr3) inside incomingDir extracts embedded preview JPEG bytes
      const cr3Res = await svc.getIncomingPreview(allowedCr3);
      expect(cr3Res.status).toBe('ready');
      if (cr3Res.status === 'ready') {
        expect(cr3Res.buffer[0]).toBe(0xff);
        expect(cr3Res.buffer[1]).toBe(0xd8);
      }
    } finally {
      await svc.close();
    }
  });
});
