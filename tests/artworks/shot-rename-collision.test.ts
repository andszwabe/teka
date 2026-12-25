import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { TxOpInput } from '../../src/core/transactions/tx-engine';
import { cleanupTempDir, createTempDir, make16BitTiffBuffer, makeJpegBuffer } from '../fixtures/helpers';

/** P-2: a rename must never replace a file that the same batch has not already moved out of the way. */
describe('Renaming a shot never replaces another file', () => {
  const BASE = 'nowy-obraz_40x30cm';
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;
  let caseCounter = 0;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-shot-collision-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  interface Fixture {
    svc: ArchiveService;
    folder: string;
    execute: (ops: TxOpInput[]) => Promise<unknown>;
  }

  async function withTwoShots(run: (fixture: Fixture) => Promise<void>): Promise<void> {
    caseCounter += 1;
    const caseDir = path.join(tmpRoot, `case-${caseCounter}`);
    const vault = path.join(caseDir, 'vault');
    const folder = path.join(vault, '2026', BASE);
    fs.mkdirSync(folder, { recursive: true });
    const red = { r: 200, g: 30, b: 30 };
    const blue = { r: 30, g: 30, b: 200 };
    fs.writeFileSync(path.join(folder, `${BASE}_web_crop.jpg`), await makeJpegBuffer(80, 60, red));
    fs.writeFileSync(path.join(folder, `${BASE}_master_crop.tif`), await make16BitTiffBuffer(160, 120));
    fs.writeFileSync(path.join(folder, `${BASE}_web_wall.jpg`), await makeJpegBuffer(80, 60, blue));
    fs.writeFileSync(path.join(folder, `${BASE}_master_wall.tif`), await make16BitTiffBuffer(200, 120));

    const svc = new ArchiveService(
      createDefaultPlatformAdapter({
        cacheBaseDirOverride: path.join(caseDir, 'cache'),
        configBaseDirOverride: path.join(caseDir, 'config'),
      }),
      engine,
    );
    try {
      await svc.openArchive(vault);
      const { txEngine } = svc as unknown as {
        txEngine: { execute: (type: string, ops: TxOpInput[]) => Promise<unknown> };
      };
      await run({ svc, folder, execute: (ops) => txEngine.execute('test_rename', ops) });
    } finally {
      await svc.close();
    }
  }

  function snapshot(folder: string): Record<string, string> {
    return Object.fromEntries(
      fs
        .readdirSync(folder)
        .sort()
        .map((name) => [name, fs.readFileSync(path.join(folder, name)).toString('base64')]),
    );
  }

  function shotKeyOf(svc: ArchiveService, fileName: string): string {
    const stack = svc.listStacks({}).find((s) => s.files.some((f) => f.fileNameNfc === fileName));
    if (!stack) throw new Error(`No shot holds ${fileName}.`);
    return stack.shotKey;
  }

  it('refuses to rename shot A onto the base name of shot B and leaves both shots intact', async () => {
    await withTwoShots(async ({ svc, folder }) => {
      const before = snapshot(folder);
      expect(Object.keys(before)).toHaveLength(4);

      await expect(
        svc.renameShotImages(shotKeyOf(svc, `${BASE}_web_crop.jpg`), `${BASE}_wall`),
      ).rejects.toThrow(/Refusing to rename over an existing file/);

      expect(snapshot(folder)).toEqual(before);
      // Refused before the archive was touched, so there is nothing to recover.
      expect(svc.listPendingRecoveryTransactions()).toEqual([]);
    });
  });

  it.each(['../escaped', 'sub/name', 'sub\\name', '..'])(
    'refuses the base name %j',
    async (newBaseName) => {
      await withTwoShots(async ({ svc, folder }) => {
        const before = snapshot(folder);
        await expect(
          svc.renameShotImages(shotKeyOf(svc, `${BASE}_web_crop.jpg`), newBaseName),
        ).rejects.toThrow(/not a usable file name/);
        expect(snapshot(folder)).toEqual(before);
      });
    },
  );

  it('allows a target only when an earlier rename in the batch has vacated it', async () => {
    await withTwoShots(async ({ folder, execute }) => {
      const crop = path.join(folder, `${BASE}_web_crop.jpg`);
      const wall = path.join(folder, `${BASE}_web_wall.jpg`);
      const verso = path.join(folder, `${BASE}_web_verso.jpg`);
      const before = snapshot(folder);
      const cropToWall: TxOpInput = { opType: 'rename', sourcePath: crop, targetPath: wall };
      const wallToVerso: TxOpInput = { opType: 'rename', sourcePath: wall, targetPath: verso };

      // The occupant would only move after it had been replaced.
      await expect(execute([cropToWall, wallToVerso])).rejects.toThrow(/over an existing file/);
      expect(snapshot(folder)).toEqual(before);

      await execute([wallToVerso, cropToWall]);
      const after = snapshot(folder);
      expect(after[path.basename(verso)]).toBe(before[path.basename(wall)]);
      expect(after[path.basename(wall)]).toBe(before[path.basename(crop)]);
      expect(after[path.basename(crop)]).toBeUndefined();
    });
  });

  it('refuses a directory rename onto an existing directory, even an empty one', async () => {
    await withTwoShots(async ({ folder, execute }) => {
      const target = path.join(path.dirname(folder), 'zajety_10x10cm');
      fs.mkdirSync(target);
      const before = snapshot(folder);
      await expect(
        execute([{ opType: 'rename_dir', sourcePath: folder, targetPath: target }]),
      ).rejects.toThrow(/over an existing file/);
      expect(snapshot(folder)).toEqual(before);
      expect(fs.readdirSync(target)).toEqual([]);
    });
  });

  it('does not overwrite a file that appeared at the target while a crashed rename waited for resume', async () => {
    await withTwoShots(async ({ svc, folder }) => {
      await expect(
        svc.renameShotImages(shotKeyOf(svc, `${BASE}_web_crop.jpg`), `${BASE}_verso`, {
          simulateCrashAt: 'mid_committing',
        }),
      ).rejects.toThrow('SIMULATED_CRASH_MID_COMMITTING');

      const targets = [`${BASE}_web_verso.jpg`, `${BASE}_master_verso.tif`];
      const missing = targets.filter((name) => !fs.existsSync(path.join(folder, name)));
      expect(missing).toHaveLength(1);
      const intruder = path.join(folder, missing[0]);
      fs.writeFileSync(intruder, 'somebody else');

      const [pending] = svc.listPendingRecoveryTransactions();
      await expect(svc.recoverTransaction(pending.txId, 'resume')).rejects.toThrow(
        /Recovery conflict: another file already exists/,
      );
      expect(fs.readFileSync(intruder, 'utf8')).toBe('somebody else');

      await svc.recoverTransaction(pending.txId, 'rollback');
      expect(fs.readFileSync(intruder, 'utf8')).toBe('somebody else');
      expect(fs.existsSync(path.join(folder, `${BASE}_web_crop.jpg`))).toBe(true);
      expect(fs.existsSync(path.join(folder, `${BASE}_master_crop.tif`))).toBe(true);
    });
  });
});
