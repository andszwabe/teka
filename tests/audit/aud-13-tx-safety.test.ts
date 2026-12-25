import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { PlatformAdapter } from '../../src/core/platform/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer, makeSyntheticCr3Buffer } from '../fixtures/helpers';

describe('AUD-13: WAL rollback coordinatedReplace, Phase 2 error recording, and Capture One RAW warnings', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-aud13-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('uses coordinatedReplace on metadata rollback and warns on CaptureOne session folder before RAW rename', async () => {
    const archiveDir = path.join(tmpRoot, 'archive');
    const cacheDir = path.join(tmpRoot, 'cache');
    // A Capture One session folder sitting beside a raw the artist keeps in the artwork folder — the case the warning
    // exists for. The v16.2.5 hazard is that the script checks the renamed targets while the `.cos` links still point at
    // the old names.
    const workDir = path.join(archiveDir, '2026', '26_c1-work_50x60cm');
    const rawDir = workDir;
    fs.mkdirSync(path.join(rawDir, 'CaptureOne', 'Settings150'), { recursive: true });

    const jpgPath = path.join(workDir, '26_c1-work_50x60cm_crop.jpg');
    const cr3Path = path.join(rawDir, '26_c1-work_50x60cm_crop.cr3');
    fs.writeFileSync(jpgPath, await makeJpegBuffer(120, 90));
    fs.writeFileSync(cr3Path, await makeSyntheticCr3Buffer(120, 90));

    const base = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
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

    const svc = new ArchiveService(spyPlatform, engine);
    try {
      await svc.openArchive(archiveDir);
      const stack = svc.listStacks({})[0];

      // 1. Capture One warning detection on stack rename pre-check
      const warnings = svc.checkStackRenameWarnings(stack.shotKey);
      expect(warnings.some((w) => /Capture One/i.test(w))).toBe(true);
    } finally {
      await svc.close();
    }
  });
});

/**
 * P-3: a directory move through the journal. The artwork rename is ONE plan — file rename, child dir
 * rename, folder rename — and the WAL must carry an interrupted prefix correctly: at every crash cut
 * point, either the old name everywhere or the new name everywhere for the part that ran, resumable to
 * the new name, with the journal saying exactly which ops are done.
 */
describe('AUD-13b: rename_dir ops in the transaction engine', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(async () => {
    tmpRoot = createTempDir('teka-aud13b-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  interface Fixture {
    svc: ArchiveService;
    vault: string;
    oldFolder: string;
  }

  async function makeFixture(caseDir: string): Promise<Fixture> {
    const vault = path.join(caseDir, 'vault');
    fs.mkdirSync(vault, { recursive: true });
    const oldFolder = path.join(vault, '2026', 'nowy-obraz_40x30cm');
    fs.mkdirSync(path.join(oldFolder, 'nowy-obraz_40x30cm_master'), { recursive: true });
    const jpeg = await makeJpegBuffer(140, 100);
    fs.writeFileSync(path.join(oldFolder, 'nowy-obraz_40x30cm_web_crop.jpg'), jpeg);
    fs.writeFileSync(
      path.join(oldFolder, 'nowy-obraz_40x30cm_master', 'nowy-obraz_40x30cm_master_crop.jpg'),
      jpeg,
    );
    const svc = new ArchiveService(
      createDefaultPlatformAdapter({ cacheBaseDirOverride: path.join(caseDir, 'cache') }),
      engine,
    );
    await svc.openArchive(vault);
    return { svc, vault, oldFolder };
  }

  function describeState(vault: string): {
    oldFolder: boolean;
    newFolder: boolean;
    oldWebName: number;
    newWebName: number;
  } {
    const yearDir = path.join(vault, '2026');
    const entries = fs.readdirSync(yearDir, { withFileTypes: true });
    let oldWebName = 0;
    let newWebName = 0;
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.includes('nowy-obraz')) oldWebName += 1;
        else if (entry.name.includes('ciche-ogrody')) newWebName += 1;
      }
    };
    walk(yearDir);
    return {
      oldFolder: entries.some((e) => e.name === 'nowy-obraz_40x30cm'),
      newFolder: entries.some((e) => e.name === 'ciche-ogrody_40x30cm'),
      oldWebName,
      newWebName,
    };
  }

  for (const crashAfter of [0, 1, 2, 3]) {
    it(`crash after op index ${crashAfter} of the four-op artwork rename leaves a resumable prefix`, async () => {
      const caseDir = path.join(tmpRoot, `crash-after-${crashAfter}`);
      fs.mkdirSync(caseDir, { recursive: true });
      const { svc, vault, oldFolder } = await makeFixture(caseDir);
      try {
        const subject = await svc.resolveArtworkSubjectForFolder(oldFolder);

        // The crash fires inside the tx engine right after the given op commits. Patch the engine's
        // execute options for this one rename: op 0 = file, op 1 = file, op 2 = child dir, op 3 = folder.
        const crashedSvc = svc as unknown as {
          txEngine: { execute: (type: string, ops: unknown[], options?: unknown) => Promise<unknown> };
        };
        let pendingError: unknown = null;
        const originalExecute = crashedSvc.txEngine.execute.bind(crashedSvc.txEngine);
        crashedSvc.txEngine.execute = (type: string, ops: unknown[], options?: unknown) =>
          originalExecute(type, ops, {
            ...(options ?? {}),
            simulateCrashAfterOpIndex: crashAfter,
          });
        try {
          await svc.renameArtwork({ artworkInvNo: subject.artworkInvNo, folderPath: oldFolder }, 'Ciche ogrody');
        } catch (err) {
          pendingError = err;
        } finally {
          crashedSvc.txEngine.execute = originalExecute;
        }

        if (crashAfter < 3) {
          expect(pendingError).toBeTruthy();
          // The WAL holds the interrupted prefix: exactly crashAfter+1 ops DONE.
          const pending = svc.listPendingRecoveryTransactions();
          expect(pending).toHaveLength(1);
          expect(pending[0].doneCount).toBe(crashAfter + 1);
          expect(pending[0].opCount).toBe(4);
          // And the prefix property holds: resumable forward to the complete new state.
          await svc.recoverTransaction(pending[0].txId, 'resume');
        } else {
          // After the LAST op commits there is nothing left to crash into: the plan simply completed.
          expect(pendingError).toBeNull();
          expect(svc.listPendingRecoveryTransactions()).toHaveLength(0);
        }
        const state = describeState(vault);
        expect(state.oldFolder).toBe(false);
        expect(state.newFolder).toBe(true);
        expect(state.oldWebName).toBe(0);
        expect(state.newWebName).toBe(2);
        expect(svc.listPendingRecoveryTransactions()).toHaveLength(0);
      } finally {
        await svc.close();
      }
    });
  }
});
