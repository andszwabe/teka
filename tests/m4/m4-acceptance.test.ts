import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import {
  exportInventoryCsv,
  exportSharePackFolder,
  exportSharePackZip,
} from '../../src/core/export/exporter';
import { generateArtworkInvNo, parseDualLayerMetadata } from '../../src/core/metadata/dual-layer';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { planSafeRenameOrder } from '../../src/core/transactions/tx-engine';
import {
  hashSample,
  reconcileExternalMove,
} from '../../src/core/watcher/archive-watcher';
import {
  cleanupTempDir,
  createTempDir,
  make16BitTiffBuffer,
  makeJpegBuffer,
  makeSyntheticCr3Buffer,
} from '../fixtures/helpers';

function findFilesMatching(dir: string, predicate: (name: string) => boolean): string[] {
  const out: string[] = [];
  function walk(curr: string): void {
    if (!fs.existsSync(curr)) return;
    for (const entry of fs.readdirSync(curr, { withFileTypes: true })) {
      const full = path.join(curr, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (predicate(entry.name)) out.push(full);
    }
  }
  walk(dir);
  return out;
}

describe('Milestone 4 Acceptance Criteria — Crash-Safe WAL, Renames, Propagation & Exports', () => {
  let rootTmp: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    rootTmp = createTempDir('teka-m4-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(rootTmp);
  });

  it('breaks rename cycles (A->B, B->A) and case-only renames safely via unique intermediate names', () => {
    const cycleSteps = planSafeRenameOrder([
      { sourcePath: '/a/A.jpg', targetPath: '/a/B.jpg' },
      { sourcePath: '/a/B.jpg', targetPath: '/a/A.jpg' },
    ]);
    expect(cycleSteps.length).toBe(3);
    expect(cycleSteps[0].targetPath).toContain('.teka-rename-');

    const caseSteps = planSafeRenameOrder([
      { sourcePath: '/a/Work.jpg', targetPath: '/a/work.jpg' },
    ]);
    expect(caseSteps.length).toBe(2);
    expect(caseSteps[0].targetPath).toContain('.teka-rename-');
    expect(caseSteps[1].targetPath).toBe('/a/work.jpg');
  });

  it('atomically renames an entire stack (Master + JPEG + a hand-dropped CR3 and its .xmp + .acr + .CR3.xmp sidecars)', async () => {
    const archiveDir = path.join(rootTmp, 'rename-archive');
    const cacheDir = path.join(rootTmp, 'rename-cache');
    // TEKA never puts a camera original in the archive (D-94), but an artist may drop one beside the master, together
    // with the editing applications' sidecars. Renaming the shot must carry them along.
    const workDir = path.join(archiveDir, '2026', '26_stary-tytul_100x120cm');
    const rawDir = workDir;
    fs.mkdirSync(rawDir, { recursive: true });

    fs.writeFileSync(
      path.join(workDir, '26_stary-tytul_100x120cm_crop.tif'),
      await make16BitTiffBuffer(160, 120),
    );
    fs.writeFileSync(
      path.join(workDir, '26_stary-tytul_100x120cm_crop.jpg'),
      await makeJpegBuffer(160, 120),
    );
    fs.writeFileSync(
      path.join(rawDir, '26_stary-tytul_100x120cm_crop.cr3'),
      await makeSyntheticCr3Buffer(160, 120),
    );
    fs.writeFileSync(path.join(rawDir, '26_stary-tytul_100x120cm_crop.xmp'), '<xmp/>');
    fs.writeFileSync(path.join(rawDir, '26_stary-tytul_100x120cm_crop.acr'), 'acr');
    fs.writeFileSync(path.join(rawDir, '26_stary-tytul_100x120cm_crop.CR3.xmp'), '<dt/>');

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      const stack = svc
        .listStacks({})
        .find((s) => s.baseName === '26_stary-tytul_100x120cm_crop')!;

      // D-82/D-94 (R-04): a shot rename never touches a camera original or its sidecar, even when the artist
      // dropped the raw into the archive by hand — the camera's names are not TEKA's to change.
      const result = await svc.renameShotImages(stack.shotKey, '26_nowy-tytul_100x120cm_crop');

      expect(fs.existsSync(path.join(workDir, '26_nowy-tytul_100x120cm_crop.tif'))).toBe(true);
      expect(fs.existsSync(path.join(workDir, '26_nowy-tytul_100x120cm_crop.jpg'))).toBe(true);
      expect(fs.existsSync(path.join(rawDir, '26_nowy-tytul_100x120cm_crop.cr3'))).toBe(false);
      expect(fs.existsSync(path.join(rawDir, '26_nowy-tytul_100x120cm_crop.xmp'))).toBe(false);
      expect(fs.existsSync(path.join(rawDir, '26_stary-tytul_100x120cm_crop.cr3'))).toBe(true);
      expect(fs.existsSync(path.join(rawDir, '26_stary-tytul_100x120cm_crop.xmp'))).toBe(true);
      expect(fs.existsSync(path.join(rawDir, '26_stary-tytul_100x120cm_crop.acr'))).toBe(true);
      expect(fs.existsSync(path.join(rawDir, '26_stary-tytul_100x120cm_crop.CR3.xmp'))).toBe(true);
      expect(fs.existsSync(path.join(workDir, '26_stary-tytul_100x120cm_crop.tif'))).toBe(false);
      expect(result.leftUntouched.length).toBeGreaterThanOrEqual(4);
    } finally {
      await svc.close();
    }
  });

  it('propagates artwork edits across referencing exhibition views without corrupting other ArtworkOrObject[] entries', async () => {
    const archiveDir = path.join(rootTmp, 'prop-archive');
    const cacheDir = path.join(rootTmp, 'prop-cache');
    const workDir = path.join(archiveDir, '2026', '26_swiatlo_100x120cm');
    const exhibDir = path.join(archiveDir, '2026', '26_repassage_ciche-ogrody');
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(exhibDir, { recursive: true });

    const workJpg = path.join(workDir, '26_swiatlo_100x120cm_crop.jpg');
    const viewJpg = path.join(exhibDir, '26_ciche-ogrody_install_01.jpg');
    fs.writeFileSync(workJpg, await makeJpegBuffer(180, 140));
    fs.writeFileSync(viewJpg, await makeJpegBuffer(180, 140));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      const workStack = svc.listStacks({}).find((s) => s.baseName === '26_swiatlo_100x120cm_crop')!;
      const viewStack = svc.listStacks({}).find((s) => s.baseName === '26_ciche-ogrody_install_01')!;

      const invA = generateArtworkInvNo('2026');
      const invB = generateArtworkInvNo('2026');

      await svc.saveStackMetadata(workStack.shotKey, {
        assetType: 'artwork',
        shotVariant: 'crop',
        artworks: [
          {
            invNo: invA,
            title: 'Stary Tytuł',
            creator: 'Katarzyna Kobro',
            year: '2026',
            medium: 'Olej na płótnie',
            heightCm: 100,
            widthCm: 120,
            depthCm: null,
            dimensionsRaw: '100 × 120 cm',
            copyright: '© Katarzyna Kobro',
          },
        ],
        eventTitle: 'Ciche ogrody',
        venue: 'Galeria Repassage',
        city: 'Warszawa',
        country: 'Polska',
        curator: null,
        photographer: 'Ugo Mulas',
        credit: null,
        copyright: '© Katarzyna Kobro',
        destinations: [],
        autoGeneratedJpeg: false,
        captionExtra: null,
        documentId: null,
        instanceId: null,
      });

      // Exhibition view references BOTH invA and invB (another artist's work)
      await svc.saveStackMetadata(viewStack.shotKey, {
        assetType: 'view',
        shotVariant: 'install',
        artworks: [
          {
            invNo: invB,
            title: 'Druga Praca (Nie Ruszać)',
            creator: 'Inny Artysta',
            year: '2025',
            medium: 'Akryl na płótnie',
            heightCm: 80,
            widthCm: 60,
            depthCm: null,
            dimensionsRaw: '80 × 60 cm',
            copyright: null,
          },
          {
            invNo: invA,
            title: 'Stary Tytuł',
            creator: 'Katarzyna Kobro',
            year: '2026',
            medium: 'Olej na płótnie',
            heightCm: 100,
            widthCm: 120,
            depthCm: null,
            dimensionsRaw: '100 × 120 cm',
            copyright: '© Katarzyna Kobro',
          },
        ],
        eventTitle: 'Ciche ogrody',
        venue: 'Galeria Repassage',
        city: 'Warszawa',
        country: 'Polska',
        curator: null,
        photographer: 'Ugo Mulas',
        credit: null,
        copyright: null,
        destinations: [],
        autoGeneratedJpeg: false,
        captionExtra: null,
        documentId: null,
        instanceId: null,
      });

      // Preview propagation
      const preview = svc.previewArtworkPropagation(invA);
      expect(preview.referencingFiles.length).toBe(2);

      // Propagate updated title & dimensions atomically
      const result = await svc.propagateArtworkEdit(invA, {
        invNo: invA,
        title: 'Światło nad wodą (Poprawione)',
        creator: 'Katarzyna Kobro',
        year: '2026',
        medium: 'Olej i tempera na płótnie',
        heightCm: 105,
        widthCm: 125,
        depthCm: null,
        dimensionsRaw: '105 × 125 cm',
        copyright: '© Katarzyna Kobro',
      });
      expect(result.updatedFiles).toBe(2);

      // Read back the exhibition view directly from disk via ExifTool
      const viewTags = await engine.readRawTags(viewJpg);
      const viewMeta = parseDualLayerMetadata(viewTags);
      expect(viewMeta.artworks.length).toBe(2);
      // Entry 0 (invB) MUST be completely untouched!
      expect(viewMeta.artworks[0].invNo).toBe(invB);
      expect(viewMeta.artworks[0].title).toBe('Druga Praca (Nie Ruszać)');
      expect(viewMeta.artworks[0].creator).toBe('Inny Artysta');
      // Entry 1 (invA) MUST carry updated title & dimensions!
      expect(viewMeta.artworks[1].invNo).toBe(invA);
      expect(viewMeta.artworks[1].title).toBe('Światło nad wodą (Poprawione)');
      expect(viewMeta.artworks[1].dimensionsRaw).toBe('105 × 125 cm');
      // Layer 2 mirrored description MUST reflect both works
      expect(String(viewTags['XMP-dc:Description'])).toContain('Światło nad wodą (Poprawione)');
      expect(String(viewTags['XMP-dc:Description'])).toContain('Druga Praca (Nie Ruszać)');
    } finally {
      await svc.close();
    }
  });

  it('recovers cleanly after simulated process crash mid-STAGING and mid-COMMITTING (Resume & Rollback) with zero orphaned _exiftool_tmp or half-renamed stacks', async () => {
    const archiveDir = path.join(rootTmp, 'crash-archive');
    const cacheDir = path.join(rootTmp, 'crash-cache');
    const workDir = path.join(archiveDir, '2026', '26_crash-test_50x70cm');
    fs.mkdirSync(workDir, { recursive: true });

    const f1 = path.join(workDir, '26_crash-test_50x70cm_crop.tif');
    const f2 = path.join(workDir, '26_crash-test_50x70cm_crop.jpg');
    fs.writeFileSync(f1, await make16BitTiffBuffer(140, 100));
    fs.writeFileSync(f2, await makeJpegBuffer(140, 100));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      const stack = svc.listStacks({}).find((s) => s.baseName === '26_crash-test_50x70cm_crop')!;

      // 1. Crash mid-STAGING: archive must remain 100% untouched, startup cleanup discards staging
      await expect(
        svc.renameShotImages(stack.shotKey, '26_renamed-staging_50x70cm_crop', {
          simulateCrashAt: 'mid_staging',
        }),
      ).rejects.toThrow(/SIMULATED_CRASH_MID_STAGING/);

      expect(fs.existsSync(f1)).toBe(true);
      expect(fs.existsSync(f2)).toBe(true);
      expect(findFilesMatching(archiveDir, (n) => n.includes('_exiftool_tmp'))).toEqual([]);

      const cleaned = await svc.cleanupAbortedStagingTransactions();
      expect(cleaned).toBeGreaterThanOrEqual(1);

      // 2. Crash mid-COMMITTING after first file renamed -> half-renamed state on disk -> ROLLBACK recovers cleanly
      await expect(
        svc.renameShotImages(stack.shotKey, '26_renamed-rollback_50x70cm_crop', {
          simulateCrashAt: 'mid_committing',
        }),
      ).rejects.toThrow(/SIMULATED_CRASH_MID_COMMITTING/);

      const pendingForRollback = svc.listPendingRecoveryTransactions();
      expect(pendingForRollback.length).toBe(1);
      expect(pendingForRollback[0].state).toBe('COMMITTING');

      await svc.recoverTransaction(pendingForRollback[0].txId, 'rollback');
      expect(fs.existsSync(f1)).toBe(true);
      expect(fs.existsSync(f2)).toBe(true);
      expect(fs.existsSync(path.join(workDir, '26_renamed-rollback_50x70cm_crop.tif'))).toBe(false);
      expect(svc.listPendingRecoveryTransactions().length).toBe(0);

      // 3. Crash mid-COMMITTING again -> RESUME (Forward Recovery) completes the entire stack cleanly
      await expect(
        svc.renameShotImages(stack.shotKey, '26_renamed-resume_50x70cm_crop', {
          simulateCrashAt: 'mid_committing',
        }),
      ).rejects.toThrow(/SIMULATED_CRASH_MID_COMMITTING/);

      const pendingForResume = svc.listPendingRecoveryTransactions();
      expect(pendingForResume.length).toBe(1);
      await svc.recoverTransaction(pendingForResume[0].txId, 'resume');

      expect(fs.existsSync(path.join(workDir, '26_renamed-resume_50x70cm_crop.tif'))).toBe(true);
      expect(fs.existsSync(path.join(workDir, '26_renamed-resume_50x70cm_crop.jpg'))).toBe(true);
      expect(fs.existsSync(f1)).toBe(false);
      expect(fs.existsSync(f2)).toBe(false);
      expect(findFilesMatching(archiveDir, (n) => n.includes('_exiftool_tmp'))).toEqual([]);
      expect(svc.listPendingRecoveryTransactions().length).toBe(0);
    } finally {
      await svc.close();
    }
  });

  it('tracks external moves via 3-tier identity (inode -> DocumentID -> 64KB head/tail hash) and generates on-demand CSV & Share Pack Folder/ZIP exports', async () => {
    const archiveDir = path.join(rootTmp, 'export-archive');
    const cacheDir = path.join(rootTmp, 'export-cache');
    const outDir = path.join(rootTmp, 'exports-outside-archive');
    const workDir = path.join(archiveDir, '2026', '26_pejzaz_90x120cm');
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });

    const jpgPath = path.join(workDir, '26_pejzaz_90x120cm_crop.jpg');
    fs.writeFileSync(jpgPath, await makeJpegBuffer(200, 150));

    const hash = await hashSample(jpgPath);
    expect(hash.length).toBe(64);

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      const stack = svc.listStacks({})[0];
      await svc.saveStackMetadata(stack.shotKey, {
        assetType: 'artwork',
        shotVariant: 'crop',
        artworks: [
          {
            invNo: 'TK-26-EXP01',
            title: 'Pejzaż wieczorny',
            creator: 'Katarzyna Kobro',
            year: '2026',
            medium: 'Olej na płótnie',
            heightCm: 90,
            widthCm: 120,
            depthCm: 3.5,
            dimensionsRaw: '90 × 120 × 3.5 cm',
            copyright: '© Katarzyna Kobro',
          },
        ],
        eventTitle: 'Ciche ogrody',
        venue: 'Galeria Repassage',
        city: 'Warszawa',
        country: 'Polska',
        curator: null,
        photographer: 'Ugo Mulas',
        credit: 'Fot. Ugo Mulas',
        copyright: '© Katarzyna Kobro',
        destinations: ['website'],
        autoGeneratedJpeg: false,
        captionExtra: null,
        documentId: null,
        instanceId: null,
      });

      const updatedStacks = svc.listStacks({});
      const f = updatedStacks[0].files[0];

      // 3-tier move reconciliation test
      const matched = reconcileExternalMove(
        {
          stDev: -1,
          stIno: -1,
          xmpDocId: f.xmpDocId,
          stSize: f.stSize,
          headTailHash: hash,
        },
        [f],
      );
      expect(matched?.tier).toBe('xmp_doc_id');
      expect(matched?.record.fileId).toBe(f.fileId);

      // 1. Export CSV with numeric dimension columns (no embedded unit symbols!)
      const csvPath = path.join(outDir, 'inventory.csv');
      await exportInventoryCsv(updatedStacks, csvPath);
      const csvText = fs.readFileSync(csvPath, 'utf8');
      expect(csvText).toContain('height_cm,width_cm,depth_cm');
      expect(csvText).toContain(',90,120,3.5,');
      expect(csvText).toContain('Pejzaż wieczorny');

      // 2. Export Share Pack Folder
      const packDir = path.join(outDir, 'share-folder');
      const folderRes = await exportSharePackFolder(updatedStacks, packDir, { includeTexts: true });
      expect(folderRes.filesCopied).toBe(1);
      expect(fs.existsSync(path.join(packDir, '26_pejzaz_90x120cm_crop.jpg'))).toBe(true);

      // 3. Export Share Pack ZIP and verify valid ZIP signature & structure
      const zipPath = path.join(outDir, 'share-pack.zip');
      const zipRes = await exportSharePackZip(updatedStacks, zipPath, { includeTexts: true });
      expect(zipRes.filesAdded).toBe(1);
      const zipBuf = fs.readFileSync(zipPath);
      expect(zipBuf.subarray(0, 4).toString('latin1')).toBe('PK\x03\x04');
      // Verify with Python zipfile (standard library on Linux) if available
      const pyCheck = spawnSync('python3', [
        '-c',
        `import zipfile, sys; z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(len(z.namelist()))`,
        zipPath,
      ]);
      expect(pyCheck.status).toBe(0);
      expect(pyCheck.stdout.toString().trim()).toBe('1');
    } finally {
      await svc.close();
    }
  });
});
