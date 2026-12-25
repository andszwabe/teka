import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { executeIngestPlan, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { parseWorkInfoFromPath } from '../../src/core/naming/patterns';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  cleanupTempDir,
  createTempDir,
  make16BitTiffBuffer,
  makeJpegBuffer,
} from '../fixtures/helpers';

describe('Metadata: Title fidelity, xmpMM:PreservedFileName on ingest, and metadata precedence over unparseable filenames', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    // Short prefix: `_master/` and `_master` are 4 chars longer than the old `_UExp/` + `_UExp`, and the 244-char
    // path ceiling is real. The fixture must not spend its headroom on a temp-directory name.
    tmpRoot = createTempDir('teka-tf-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('preserves exact mixed-case & diacritic title verbatim in UI/XMP while sanitizing only filenames, writes PreservedFileName, and recovers after external rename', async () => {
    const archiveDir = path.join(tmpRoot, 'archive');
    const cacheDir = path.join(tmpRoot, 'cache');
    const stagingDir = path.join(tmpRoot, 'staging');
    const dropDir = path.join(tmpRoot, 'drop');
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.mkdirSync(dropDir, { recursive: true });

    fs.writeFileSync(path.join(dropDir, 'raw_input.jpg'), await makeJpegBuffer(260, 180));

    const exactTypedTitle = 'Bez Tytułu (Żółć / 2026 — "Alpha & Omega" #1)!';
    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);

    let originalBaseName: string;

    try {
      await svc.openArchive(archiveDir);
      const cards = await scanIncomingFolder(dropDir, platform);

      const planHandle = await svc.planIngest({
        branch: 'studio',
        inputFolder: dropDir,
        targetArchiveRoot: archiveDir,
        items: [
          {
            cardId: cards[0].cardId,
            classification: 'artwork',
            shotVariant: 'crop',
            artwork: {
              invNo: 'TK-26-TF01',
              title: exactTypedTitle,
              creator: 'Katarzyna Kobro',
              year: '2026',
              medium: 'Oil on canvas',
              artworkType: 'painting',
              heightCm: 100,
              widthCm: 80,
              depthCm: null,
              dimensionsRaw: '100 × 80 cm',
              copyright: '© Katarzyna Kobro',
            },
          },
        ],
      });
      const plan = svc.getPendingIngestPlan(planHandle.planId);
      if (!plan) throw new Error('pending ingest plan evicted');

      expect(plan.validation.valid).toBe(true);
      await executeIngestPlan(plan, { platform, exiftool: engine, stagingRootDir: stagingDir });
      await svc.rescanArchive();

      const op = plan.operations.find((o) => o.action === 'embed_and_copy');
      expect(op).toBeDefined();
      const ingestedFilePath = op!.targetPath;
      originalBaseName = path.basename(ingestedFilePath);

      // Filename was safely sanitized (ASCII lowercase slug), while UI title & embedded XMP stay exact
      expect(originalBaseName).not.toContain('Żółć');
      expect(originalBaseName).toContain('bez-tytulu');

      const rawTags = await engine.readRawTags(ingestedFilePath);
      expect(rawTags['XMP-dc:Title']).toBe(exactTypedTitle);
      expect(rawTags['XMP-photoshop:Headline']).toBe(exactTypedTitle);
      expect(rawTags['XMP-xmpMM:PreservedFileName']).toBe('raw_input.jpg');

      const artworksBefore = svc.listArtworks();
      expect(artworksBefore).toHaveLength(1);
      expect(artworksBefore[0].title).toBe(exactTypedTitle);

      const stacksBefore = svc.listStacks();
      expect(stacksBefore).toHaveLength(1);
      expect(stacksBefore[0].displayTitle).toBe(exactTypedTitle);
      expect(stacksBefore[0].metadata?.preservedFileName).toBe('raw_input.jpg');

      // Simulate external rename in Finder / Google Drive to an unparseable filename
      const renamedPath = path.join(path.dirname(ingestedFilePath), 'IMG_9999.jpg');
      fs.renameSync(ingestedFilePath, renamedPath);

      await svc.rescanArchive();
      const artworksAfterRename = svc.listArtworks();
      expect(artworksAfterRename).toHaveLength(1);
      expect(artworksAfterRename[0].title).toBe(exactTypedTitle);

      const stacksAfterRename = svc.listStacks();
      expect(stacksAfterRename).toHaveLength(1);
      expect(stacksAfterRename[0].assetRole).toBe('work_stack');
      expect(stacksAfterRename[0].displayTitle).toBe(exactTypedTitle);
      expect(stacksAfterRename[0].metadata?.preservedFileName).toBe('raw_input.jpg');
    } finally {
      svc.close();
    }

    // Wipe cache completely and rebuild from disk: metadata still beats the unparseable filename
    fs.rmSync(cacheDir, { recursive: true, force: true });
    const platform2 = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc2 = new ArchiveService(platform2, engine);
    try {
      await svc2.openArchive(archiveDir);
      const rebuiltArtworks = svc2.listArtworks();
      expect(rebuiltArtworks).toHaveLength(1);
      expect(rebuiltArtworks[0].title).toBe(exactTypedTitle);

      const rebuiltStacks = svc2.listStacks();
      expect(rebuiltStacks).toHaveLength(1);
      expect(rebuiltStacks[0].assetRole).toBe('work_stack');
      expect(rebuiltStacks[0].displayTitle).toBe(exactTypedTitle);
      expect(rebuiltStacks[0].metadata?.preservedFileName).toBe('raw_input.jpg');
    } finally {
      svc2.close();
    }
  });

  it('writes deduplicated imageVariant filenames, non-renaming shotNote XMP, and incoming PreservedFileName across ingest and cache rebuild', async () => {
    const archiveDir = path.join(tmpRoot, 'archive-iv');
    const cacheDir = path.join(tmpRoot, 'cache-iv');
    const stagingDir = path.join(tmpRoot, 'staging-iv');
    const dropDir = path.join(tmpRoot, 'drop-iv');
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.mkdirSync(dropDir, { recursive: true });

    fs.writeFileSync(path.join(dropDir, 'SHOT_ALPHA_cutout.tif'), await make16BitTiffBuffer(260, 180));
    fs.writeFileSync(path.join(dropDir, 'SHOT_BETA_clean.tif'), await make16BitTiffBuffer(260, 180));
    fs.writeFileSync(path.join(dropDir, 'SHOT_GAMMA_dup.jpg'), await makeJpegBuffer(260, 180));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);

    const artwork = {
      invNo: 'TK-26-IV01',
      title: 'Zimowy Obraz',
      creator: 'Katarzyna Kobro',
      year: '2026',
      medium: 'Oil on canvas',
      artworkType: 'painting' as const,
      heightCm: 100,
      widthCm: 80,
      depthCm: null,
      dimensionsRaw: '100 × 80 cm',
      copyright: '© Katarzyna Kobro',
    };

    try {
      await svc.openArchive(archiveDir);
      const cards = await scanIncomingFolder(dropDir, platform);
      const alpha = cards.find((c) => c.baseName === 'SHOT_ALPHA_cutout')!;
      const beta = cards.find((c) => c.baseName === 'SHOT_BETA_clean')!;
      const gamma = cards.find((c) => c.baseName === 'SHOT_GAMMA_dup')!;

      const planHandle = await svc.planIngest({
        branch: 'studio',
        inputFolder: dropDir,
        targetArchiveRoot: archiveDir,
        items: [
          {
            cardId: alpha.cardId,
            classification: 'artwork',
            shotVariant: 'wall',
            imageVariant: 'No Background',
            shotNote: 'SHOT_ALPHA_cutout.tif — wall removed',
            artwork,
          },
          {
            cardId: beta.cardId,
            classification: 'artwork',
            shotVariant: 'wall',
            imageVariant: 'no_background',
            shotNote: 'SHOT_BETA_clean.tif — bright room',
            artwork,
          },
          {
            cardId: gamma.cardId,
            classification: 'artwork',
            shotVariant: 'crop',
            imageVariant: 'Crop',
            shotNote: 'SHOT_GAMMA_dup.jpg — tight framing',
            artwork,
          },
        ],
      });
      const plan = svc.getPendingIngestPlan(planHandle.planId);
      if (!plan) throw new Error('pending ingest plan evicted');
      expect(plan.validation.valid).toBe(true);

      const alphaMasterOp = plan.operations.find(
        (o) => o.cardId === alpha.cardId && o.action === 'embed_and_copy',
      )!;
      const alphaWebOp = plan.operations.find(
        (o) => o.cardId === alpha.cardId && o.action === 'generate_jpeg',
      )!;
      const betaMasterOp = plan.operations.find(
        (o) => o.cardId === beta.cardId && o.action === 'embed_and_copy',
      )!;
      const betaWebOp = plan.operations.find(
        (o) => o.cardId === beta.cardId && o.action === 'generate_jpeg',
      )!;
      const gammaOp = plan.operations.find(
        (o) => o.cardId === gamma.cardId && o.action === 'embed_and_copy',
      )!;

      expect(path.basename(alphaMasterOp.targetPath)).toBe(
        'zimowy-obraz_100x80cm_master_wall_no-background.tif',
      );
      expect(path.basename(alphaWebOp.targetPath)).toBe(
        'zimowy-obraz_100x80cm_web_wall_no-background.jpg',
      );
      expect(path.basename(betaMasterOp.targetPath)).toBe(
        'zimowy-obraz_100x80cm_master_wall_no-background_01.tif',
      );
      expect(path.basename(betaWebOp.targetPath)).toBe(
        'zimowy-obraz_100x80cm_web_wall_no-background_01.jpg',
      );
      expect(path.basename(gammaOp.targetPath)).toBe('zimowy-obraz_100x80cm_master_crop.jpg');
      expect(path.basename(gammaOp.targetPath)).not.toContain('_crop_crop');

      for (const op of [alphaMasterOp, alphaWebOp, betaMasterOp, betaWebOp, gammaOp]) {
        expect(op.targetPath).not.toContain('bright');
        expect(op.targetPath).not.toContain('removed');
        expect(op.targetPath).not.toContain('framing');
      }

      await executeIngestPlan(plan, { platform, exiftool: engine, stagingRootDir: stagingDir });
      await svc.rescanArchive();

      const alphaMasterTags = await engine.readRawTags(alphaMasterOp.targetPath);
      expect(alphaMasterTags['XMP-teka:ImageVariant']).toBe('No Background');
      expect(alphaMasterTags['XMP-teka:ShotNote']).toBe('SHOT_ALPHA_cutout.tif — wall removed');
      expect(alphaMasterTags['XMP-xmpMM:PreservedFileName']).toBe('SHOT_ALPHA_cutout.tif');

      const alphaWebTags = await engine.readRawTags(alphaWebOp.targetPath);
      expect(alphaWebTags['XMP-teka:ImageVariant']).toBe('No Background');
      expect(alphaWebTags['XMP-teka:ShotNote']).toBe('SHOT_ALPHA_cutout.tif — wall removed');
      expect(alphaWebTags['XMP-xmpMM:PreservedFileName']).toBe('SHOT_ALPHA_cutout.tif');

      const betaMasterTags = await engine.readRawTags(betaMasterOp.targetPath);
      expect(betaMasterTags['XMP-teka:ImageVariant']).toBe('no_background');
      expect(betaMasterTags['XMP-teka:ShotNote']).toBe('SHOT_BETA_clean.tif — bright room');
      expect(betaMasterTags['XMP-xmpMM:PreservedFileName']).toBe('SHOT_BETA_clean.tif');

      const betaWebTags = await engine.readRawTags(betaWebOp.targetPath);
      expect(betaWebTags['XMP-teka:ImageVariant']).toBe('no_background');
      expect(betaWebTags['XMP-teka:ShotNote']).toBe('SHOT_BETA_clean.tif — bright room');
      expect(betaWebTags['XMP-xmpMM:PreservedFileName']).toBe('SHOT_BETA_clean.tif');

      const gammaTags = await engine.readRawTags(gammaOp.targetPath);
      expect(gammaTags['XMP-teka:ImageVariant']).toBe('Crop');
      expect(gammaTags['XMP-teka:ShotNote']).toBe('SHOT_GAMMA_dup.jpg — tight framing');
      expect(gammaTags['XMP-xmpMM:PreservedFileName']).toBe('SHOT_GAMMA_dup.jpg');

      const stacks = svc.listStacks();
      expect(stacks).toHaveLength(3);
      const alphaStack = stacks.find((s) =>
        s.files.some((f) => f.rawFsPath === alphaMasterOp.targetPath),
      )!;
      expect(alphaStack.metadata?.imageVariant).toBe('No Background');
      expect(alphaStack.metadata?.shotNote).toBe('SHOT_ALPHA_cutout.tif — wall removed');
      expect(alphaStack.metadata?.preservedFileName).toBe('SHOT_ALPHA_cutout.tif');
      expect(alphaStack.parsed.shotVariant).toBe('wall');
      expect(parseWorkInfoFromPath(alphaStack.baseName, '').imageVariant).toBe('no-background');
    } finally {
      svc.close();
    }

    fs.rmSync(cacheDir, { recursive: true, force: true });
    const platform2 = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc2 = new ArchiveService(platform2, engine);
    try {
      await svc2.openArchive(archiveDir);
      const rebuiltStacks = svc2.listStacks();
      expect(rebuiltStacks).toHaveLength(3);
      const rebuiltBeta = rebuiltStacks.find((s) =>
        s.files.some((f) => f.fileNameNfc === 'zimowy-obraz_100x80cm_web_wall_no-background_01.jpg'),
      )!;
      expect(rebuiltBeta.metadata?.imageVariant).toBe('no_background');
      expect(rebuiltBeta.metadata?.shotNote).toBe('SHOT_BETA_clean.tif — bright room');
      expect(rebuiltBeta.metadata?.preservedFileName).toBe('SHOT_BETA_clean.tif');
      expect(rebuiltBeta.parsed.shotVariant).toBe('wall');
      expect(parseWorkInfoFromPath(rebuiltBeta.baseName, '').imageVariant).toBe('no-background');
    } finally {
      svc2.close();
    }
  });
});
