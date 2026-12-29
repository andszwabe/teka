import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { generateArtworkInvNo } from '../../src/core/metadata/write-plan';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  scanArchiveDirectory,
  type ExistingScannedFileHint,
} from '../../src/core/scanner/scanner';
import { ArchiveWatcher } from '../../src/core/watcher/archive-watcher';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('P-9 & P-10: scan hash reuse, late self-write suppression, watcher paths, and drain resilience', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-p9-p10-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('reuses cached hashes and dimensions when stat (size, mtime, dev, ino) matches, and recomputes on change', async () => {
    const vault = path.join(tmpRoot, 'vault-hash-reuse');
    const dir = path.join(vault, '2026', 'sample-work');
    fs.mkdirSync(dir, { recursive: true });
    const imgPath = path.join(dir, 'sample-work_master.jpg');
    fs.writeFileSync(imgPath, await makeJpegBuffer(320, 240, { r: 20, g: 50, b: 90 }));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache-hash-reuse'),
    });
    const first = await scanArchiveDirectory(vault, platform);
    expect(first).toHaveLength(1);
    const rec = first[0];

    const hints = new Map<string, ExistingScannedFileHint>([
      [
        rec.canonicalNfcPath,
        {
          stDev: rec.stDev,
          stIno: rec.stIno,
          stSize: rec.stSize,
          stMtimeMs: rec.stMtimeMs,
          headTailHash: rec.headTailHash,
          imageDataHash: 'jpeg-scan:cached-sentinel',
          pixelWidth: 9999,
          pixelHeight: 8888,
        },
      ],
    ]);

    const reused = await scanArchiveDirectory(vault, platform, undefined, {
      existingFilesByPath: hints,
    });
    expect(reused).toHaveLength(1);
    // head/tail bytes are the change detector and are always re-read (AUD-RESCAN-METADATA); only decode work is cached.
    expect(reused[0].headTailHash).toBe(rec.headTailHash);
    expect(reused[0].imageDataHash).toBe('jpeg-scan:cached-sentinel');
    expect(reused[0].pixelWidth).toBe(9999);
    expect(reused[0].pixelHeight).toBe(8888);

    // Modify file on disk (different bytes -> different size/mtime) -> must recompute.
    fs.writeFileSync(imgPath, await makeJpegBuffer(640, 480, { r: 180, g: 20, b: 40 }));
    const recomputed = await scanArchiveDirectory(vault, platform, undefined, {
      existingFilesByPath: hints,
    });
    expect(recomputed).toHaveLength(1);
    expect(recomputed[0].headTailHash).not.toBe(rec.headTailHash);
    expect(recomputed[0].imageDataHash).not.toBe('jpeg-scan:cached-sentinel');
    expect(recomputed[0].pixelWidth).toBe(640);
    expect(recomputed[0].pixelHeight).toBe(480);
  });

  it('suppresses late watcher events for TEKA self-writes after save returns, but rescans external files', async () => {
    const vault = path.join(tmpRoot, 'vault-late-selfwrite');
    const workDir = path.join(vault, '2026', 'broodthaers-test_40x30cm');
    fs.mkdirSync(workDir, { recursive: true });
    const masterPath = path.join(workDir, 'broodthaers-test_40x30cm_master.jpg');
    fs.writeFileSync(masterPath, await makeJpegBuffer(600, 400, { r: 30, g: 60, b: 90 }));
    const webPath = path.join(workDir, 'broodthaers-test_40x30cm_web.jpg');
    await sharp(masterPath).resize(300).jpeg({ quality: 85 }).toFile(webPath);

    const svc = new ArchiveService(
      createDefaultPlatformAdapter({
        cacheBaseDirOverride: path.join(tmpRoot, 'cache-late-selfwrite'),
      }),
      engine,
    );
    try {
      await svc.openArchive(vault);
      const stack = svc.listStacks({})[0];

      await svc.saveStackMetadata(stack.shotKey, {
        assetType: 'artwork',
        shotVariant: null,
        artworks: [
          {
            invNo: generateArtworkInvNo('2026'),
            title: 'Broodthaers Test',
            creator: 'Marcel Broodthaers',
            year: '2026',
            medium: 'Oil on canvas',
            heightCm: 40,
            widthCm: 30,
            depthCm: null,
            dimensionsRaw: '40 × 30 cm',
            copyright: '© Marcel Broodthaers',
          },
        ],
        eventTitle: null,
        eventKind: null,
        showKind: null,
        venue: null,
        city: null,
        country: null,
        curator: null,
        photographer: 'Marcel Broodthaers',
        credit: 'Photo: Marcel Broodthaers',
        copyright: '© Marcel Broodthaers',
        destinations: ['website'],
        autoGeneratedJpeg: false,
        captionExtra: null,
        documentId: null,
        instanceId: null,
      });

      expect(
        (svc as unknown as { internalMutationDepth: number }).internalMutationDepth,
      ).toBe(0);

      const rescanSpy = vi.spyOn(svc, 'rescanArchive');
      const notify = (root: string, changedPaths?: readonly string[] | null) =>
        (
          svc as unknown as {
            notifyExternalChange: (root: string, changedPaths?: readonly string[] | null) => void;
          }
        ).notifyExternalChange(root, changedPaths);

      // Late watcher notification for the exact files TEKA just wrote (after save already returned).
      // A mark is raised and its drain started synchronously, so no mark and no drain is final: there
      // is no later rescan to wait for.
      const { checkPass } = svc as unknown as {
        checkPass: { pendingCount: () => number; timesDrained: () => number };
      };
      expect(checkPass.pendingCount()).toBe(0);
      const drainedBefore = checkPass.timesDrained();
      notify(vault, [masterPath, webPath]);
      expect(checkPass.pendingCount()).toBe(0);
      expect(checkPass.timesDrained()).toBe(drainedBefore);
      expect(rescanSpy).not.toHaveBeenCalled();

      // An external file arrives -> must rescan once.
      const externalPath = path.join(workDir, 'external_addition.jpg');
      fs.writeFileSync(externalPath, await makeJpegBuffer(300, 200, { r: 10, g: 40, b: 80 }));
      notify(vault, [externalPath]);
      expect(checkPass.timesDrained()).toBe(drainedBefore + 1);
      await new Promise((r) => setTimeout(r, 80));
      expect(rescanSpy).toHaveBeenCalledTimes(1);

      rescanSpy.mockRestore();
    } finally {
      await svc.close();
    }
  });

  it('ArchiveWatcher ignores .teka-tmp-* files and forwards normalized paths for real files', async () => {
    const watchDir = path.join(tmpRoot, 'watcher-paths');
    fs.mkdirSync(watchDir, { recursive: true });

    const received: Array<readonly string[] | null | undefined> = [];
    const watcher = new ArchiveWatcher(30);
    watcher.start(watchDir, (paths) => {
      received.push(paths);
    });
    try {
      // macOS FSEvents may deliver wildcard or watch-dir batches at any time; only the paths matter.
      const forwarded = () => received.flatMap((batch) => batch ?? []);
      const forwardedTemps = () =>
        forwarded().filter((p) => path.basename(p).startsWith('.teka-tmp-'));

      fs.writeFileSync(path.join(watchDir, '.teka-tmp-123'), 'temp');
      await new Promise((r) => setTimeout(r, 120));
      expect(forwardedTemps()).toEqual([]);

      // A wildcard in the same debounce window replaces the whole batch, so write again until seen.
      const added = path.join(watchDir, 'added.jpg');
      const sawAdded = () => forwarded().some((p) => p.endsWith('added.jpg'));
      for (let i = 0; i < 40 && !sawAdded(); i++) {
        fs.writeFileSync(added, 'img');
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(sawAdded()).toBe(true);
      expect(forwardedTemps()).toEqual([]);
    } finally {
      watcher.stop();
    }
  }, 15_000);

  it('re-marks the archive when a scan is discarded due to indexGeneration mismatch and catches drain rejections', async () => {
    const vault = path.join(tmpRoot, 'vault-p10-rescan');
    fs.mkdirSync(vault, { recursive: true });
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache-p10-rescan'),
    });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(vault);
      const checkPass = (
        svc as unknown as {
          checkPass: { pendingCount: () => number; take: () => { fresh: unknown[] } };
        }
      ).checkPass;
      checkPass.take();

      // Bump indexGeneration mid-scan so rescanArchive discards its snapshot.
      // S6-25: the vault folder is checked before the scan begins, so bump from the scan's first call.
      const scanStart = vi
        .spyOn(platform, 'disableDatalessMaterializationForThread')
        .mockImplementationOnce(() => {
          (svc as unknown as { indexGeneration: number }).indexGeneration += 1;
        });
      await svc.rescanArchive();
      expect(scanStart).toHaveBeenCalled();
      scanStart.mockRestore();
      expect(checkPass.pendingCount()).toBeGreaterThan(0);
      checkPass.take();

      // Ensure a rejected background drain does not surface as an unhandledRejection.
      const unhandled: unknown[] = [];
      const onUnhandled = (err: unknown) => unhandled.push(err);
      process.on('unhandledRejection', onUnhandled);
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const rescanSpy = vi
        .spyOn(svc, 'rescanArchive')
        .mockRejectedValueOnce(new Error('simulated rescan failure'));
      try {
        (
          svc as unknown as {
            notifyExternalChange: (root: string, changedPaths?: readonly string[] | null) => void;
          }
        ).notifyExternalChange(vault, [path.join(vault, 'external.jpg')]);
        await new Promise((r) => setTimeout(r, 80));
        expect(unhandled).toEqual([]);
        expect(errorSpy).toHaveBeenCalled();
      } finally {
        process.off('unhandledRejection', onUnhandled);
        errorSpy.mockRestore();
        rescanSpy.mockRestore();
      }
    } finally {
      await svc.close();
    }
  });
});
