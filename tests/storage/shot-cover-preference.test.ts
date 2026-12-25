import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  cleanupTempDir,
  createTempDir,
  make16BitTiffBuffer,
  makeJpegBuffer,
} from '../fixtures/helpers';

/**
 * D-147 part 2 (S14b-2): the cover of a shot is the owner's choice of which file presents it.
 * Stored by the photo's own identity (tests/storage/presentation.test.ts), never a photo edit.
 */
describe('S14b-2: shot cover preference', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;
  const openedServices: ArchiveService[] = [];
  let archiveCounter = 0;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-shot-cover-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterEach(async () => {
    for (const svc of openedServices.splice(0)) {
      await svc.closeArchive();
    }
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  async function makeArchive(): Promise<{
    archiveDir: string;
    cacheDir: string;
    configDir: string;
    masterPath: string;
  }> {
    archiveCounter += 1;
    const archiveDir = path.join(tmpRoot, `archive-${archiveCounter}`);
    const cacheDir = path.join(tmpRoot, `cache-${archiveCounter}`);
    const configDir = path.join(tmpRoot, `config-${archiveCounter}`);
    const workDir = path.join(archiveDir, '2026', '26_alpha');
    fs.mkdirSync(workDir, { recursive: true });

    const masterPath = path.join(workDir, '26_alpha_master.tif');
    fs.writeFileSync(masterPath, await make16BitTiffBuffer(400, 300));
    fs.writeFileSync(path.join(workDir, '26_alpha_web.jpg'), await makeJpegBuffer(240, 180));
    // A third file in the same shot: the master's own sidecar, which groups under the same shotKey.
    fs.writeFileSync(
      path.join(workDir, '26_alpha_master.xmp'),
      '<x:xmpmeta xmlns:x="adobe:ns:meta/"></x:xmpmeta>',
    );

    return { archiveDir, cacheDir, configDir, masterPath };
  }

  function openService(cacheDir: string, configDir: string): ArchiveService {
    const svc = new ArchiveService(
      createDefaultPlatformAdapter({
        cacheBaseDirOverride: cacheDir,
        configBaseDirOverride: configDir,
      }),
      engine,
    );
    openedServices.push(svc);
    return svc;
  }

  function findAlphaStack(svc: ArchiveService) {
    const stack = svc.listStacks({}).find((item) => item.baseName === '26_alpha');
    expect(stack).toBeDefined();
    return stack!;
  }

  it('persists the chosen cover across a close and reopen', async () => {
    const { archiveDir, cacheDir, configDir } = await makeArchive();
    const svc = openService(cacheDir, configDir);
    await svc.openArchive(archiveDir);

    const stack = findAlphaStack(svc);
    expect(stack.files).toHaveLength(3);
    const master = stack.files.find((file) => file.extension === '.tif')!;
    const web = stack.files.find((file) => file.extension === '.jpg')!;
    const sidecar = stack.files.find((file) => file.extension === '.xmp')!;

    // Today's automatic pick: the web tier.
    expect(stack.previewFile?.fileId).toBe(web.fileId);
    // A sidecar is not an image and can never present the shot.
    expect(() => svc.setShotCover(stack.shotKey, sidecar.fileId)).toThrow(/sidecar/i);
    expect(findAlphaStack(svc).previewFile?.fileId).toBe(web.fileId);

    const updated = svc.setShotCover(stack.shotKey, master.fileId);
    expect(updated?.previewFile?.fileId).toBe(master.fileId);
    await svc.closeArchive();

    const reopened = openService(cacheDir, configDir);
    await reopened.openArchive(archiveDir);
    const afterReopen = findAlphaStack(reopened);
    expect(afterReopen.previewFile?.fileId).toBe(master.fileId);
    expect(afterReopen.files.map((file) => file.fileId)).toContain(master.fileId);
  });

  it('falls back to the automatic pick when the chosen file is deleted, and never throws', async () => {
    const { archiveDir, cacheDir, configDir, masterPath } = await makeArchive();
    const svc = openService(cacheDir, configDir);
    await svc.openArchive(archiveDir);

    const stack = findAlphaStack(svc);
    const master = stack.files.find((file) => file.extension === '.tif')!;
    expect(svc.setShotCover(stack.shotKey, master.fileId)?.previewFile?.fileId).toBe(master.fileId);

    fs.rmSync(masterPath);

    await expect(svc.rescanArchive()).resolves.toBeDefined();
    const afterDelete = findAlphaStack(svc);
    expect(afterDelete.previewFile).not.toBeNull();
    expect(afterDelete.previewFile?.extension).toBe('.jpg');
    expect(afterDelete.previewFile?.fileId).not.toBe(master.fileId);
  });

  it('writes no metadata, creates no history entry and leaves the file untouched on disk', async () => {
    const { archiveDir, cacheDir, configDir } = await makeArchive();
    const svc = openService(cacheDir, configDir);
    await svc.openArchive(archiveDir);

    const stack = findAlphaStack(svc);
    const master = stack.files.find((file) => file.extension === '.tif')!;
    const web = stack.files.find((file) => file.extension === '.jpg')!;

    const beforeStatus = await svc.getMetadataHistoryStatus();
    const beforeMtime = fs.statSync(master.rawFsPath).mtimeMs;
    const beforeSize = fs.statSync(master.rawFsPath).size;
    const workDir = path.dirname(master.rawFsPath);
    const beforeEntries = fs.readdirSync(workDir).sort();

    svc.setShotCover(stack.shotKey, master.fileId);
    svc.setShotCover(stack.shotKey, web.fileId);

    const afterStatus = await svc.getMetadataHistoryStatus();
    expect(afterStatus.undoDepth).toBe(beforeStatus.undoDepth);
    expect(afterStatus.canUndo).toBe(beforeStatus.canUndo);

    const afterStats = fs.statSync(master.rawFsPath);
    expect(afterStats.mtimeMs).toBe(beforeMtime);
    expect(afterStats.size).toBe(beforeSize);
    // No sidecar, no staging file, no renamed file: the folder listing is byte-for-byte the same names.
    expect(fs.readdirSync(workDir).sort()).toEqual(beforeEntries);
  });
});
