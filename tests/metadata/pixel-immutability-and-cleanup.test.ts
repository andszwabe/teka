import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { parseDualLayerMetadata, verifyPngXmpBeforeIdat } from '../../src/core/metadata/dual-layer';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { extractRawKeywordSets } from '../../src/core/metadata/reader';
import { extractFilenameSequenceOrder } from '../../src/core/naming/patterns';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  cleanupTempDir,
  createTempDir,
  make16BitTiffBuffer,
  makeJpegBuffer,
} from '../fixtures/helpers';
import {
  ADVERSARIAL_FOREIGN_KEYWORDS,
  LEGACY_TOKENS_SIX,
  LOOKALIKE_FOREIGN_KEYWORDS_FIVE,
  makePngBuffer,
  seedExternalExifTool,
} from '../fixtures/metadata-fixtures';

async function sha256DecodedPixels(filePath: string): Promise<string> {
  const { data } = await sharp(filePath).raw().toBuffer({ resolveWithObject: true });
  return crypto.createHash('sha256').update(data).digest('hex');
}

function asList(val: unknown): string[] {
  if (Array.isArray(val)) return val.map((v) => String(v));
  if (val === undefined || val === null) return [];
  return [String(val)];
}

describe('Test #6 & Proof #2: Pixel immutability, legacy cleanup + verbatim undo, and shot order', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-pixel-cleanup-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('keeps decoded pixel SHA-256 identical across legacy cleanup (6 exact tokens stripped, 5 look-alikes kept) and verbatim undo', async () => {
    const archiveDir = path.join(tmpRoot, 'cleanup-archive');
    const cacheDir = path.join(tmpRoot, 'cleanup-cache');
    const configDir = path.join(tmpRoot, 'cleanup-config');
    const workDir = path.join(archiveDir, '2026', '26_pejzaz_100x120cm');
    fs.mkdirSync(workDir, { recursive: true });

    const jpgPath = path.join(workDir, '26_pejzaz_100x120cm_wall.jpg');
    const tifPath = path.join(workDir, '26_pejzaz_100x120cm_wall.tif');
    const pngPath = path.join(workDir, '26_pejzaz_100x120cm_detail.png');
    fs.writeFileSync(jpgPath, await makeJpegBuffer(120, 90, { r: 70, g: 120, b: 165 }));
    fs.writeFileSync(tifPath, await make16BitTiffBuffer(120, 90, { r: 70, g: 120, b: 165 }));
    fs.writeFileSync(pngPath, await makePngBuffer(120, 90, { r: 70, g: 120, b: 165 }));

    const allSeedTokens = [
      ...LEGACY_TOKENS_SIX,
      ...LOOKALIKE_FOREIGN_KEYWORDS_FIVE,
      ADVERSARIAL_FOREIGN_KEYWORDS.nfdPolish,
    ];
    for (const filePath of [jpgPath, tifPath, pngPath]) {
      const seedArgs: string[] = [
        `-XMP-xmpMM:DocumentID=xmp.did:${crypto.randomUUID()}`,
      ];
      for (const kw of allSeedTokens) {
        seedArgs.push(`-XMP-dc:Subject+=${kw}`, `-IPTC:Keywords+=${kw}`);
      }
      seedArgs.push('-Photoshop:IPTCDigest=new');
      await seedExternalExifTool(filePath, seedArgs);
    }

    const beforePixelHashes = {
      jpg: await sha256DecodedPixels(jpgPath),
      tif: await sha256DecodedPixels(tifPath),
      png: await sha256DecodedPixels(pngPath),
    };

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);

      // 1. Read-only preview counts ONLY the 6 closed-vocabulary tokens (zero look-alikes, zero mutation)
      const preview = await svc.previewLegacyKeywordCleanup();
      expect(preview.totalFiles).toBe(3);
      expect(preview.affectedFiles).toBe(3);
      expect(preview.totalTokensToRemove).toBe(18);
      for (const token of LEGACY_TOKENS_SIX) {
        expect(preview.tokenCounts[token]).toBe(3);
      }
      for (const lookalike of LOOKALIKE_FOREIGN_KEYWORDS_FIVE) {
        expect(preview.tokenCounts[lookalike]).toBeUndefined();
      }

      // 2. Clean legacy tokens: migrates state to XMP-teka:*, strips ONLY exact 6 tokens, keeps look-alikes & NFD
      const cleanRes = await svc.cleanLegacyKeywords();
      expect(cleanRes.cleanedFiles).toBe(3);
      expect(cleanRes.tokensRemoved).toBe(18);
      expect(cleanRes.skippedFiles).toEqual([]);

      for (const filePath of [jpgPath, tifPath, pngPath]) {
        const raw = await engine.readRawTags(filePath);
        const { xmpSubject, iptcKeywords } = extractRawKeywordSets(raw);

        for (const legacyTok of LEGACY_TOKENS_SIX) {
          expect(xmpSubject).not.toContain(legacyTok);
          expect(iptcKeywords).not.toContain(legacyTok);
        }
        for (const lookalike of LOOKALIKE_FOREIGN_KEYWORDS_FIVE) {
          expect(xmpSubject).toContain(lookalike);
          expect(iptcKeywords).toContain(lookalike);
        }
        expect(xmpSubject).toContain(ADVERSARIAL_FOREIGN_KEYWORDS.nfdPolish);

        expect(raw['XMP-teka:AssetType']).toBe('artwork');
        expect(raw['XMP-teka:ShotVariant']).toBe('wall');
        expect(asList(raw['XMP-teka:Destinations'])).toEqual(['website']);
        expect(raw['XMP-teka:EventKind']).toBe('gallery');
        expect(raw['XMP-teka:EventComposition']).toBe('solo');
        expect(asList(raw['XMP-teka:WorkTypes'])).toEqual(['painting']);

        if (raw['File:CurrentIPTCDigest']) {
          expect(raw['Photoshop:IPTCDigest']).toBe(raw['File:CurrentIPTCDigest']);
        }
        expect(fs.existsSync(`${filePath}.xmp`)).toBe(false);
      }

      const pngOrder = await verifyPngXmpBeforeIdat(pngPath);
      expect(pngOrder.hasXmpChunk).toBe(true);
      expect(pngOrder.xmpBeforeIdat).toBe(true);

      expect(await sha256DecodedPixels(jpgPath)).toBe(beforePixelHashes.jpg);
      expect(await sha256DecodedPixels(tifPath)).toBe(beforePixelHashes.tif);
      expect(await sha256DecodedPixels(pngPath)).toBe(beforePixelHashes.png);

      // Move one file before undo to verify DocumentID lookup restores it seamlessly
      const movedPngPath = path.join(workDir, '26_pejzaz_100x120cm_detail_moved.png');
      fs.renameSync(pngPath, movedPngPath);
      await svc.rescanArchive();

      // 3. Undo restores all 6 removed tokens verbatim from the app-data journal
      const undoRes = await svc.undoLegacyKeywordCleanup(cleanRes.txId);
      expect(undoRes.restoredFiles).toBe(3);
      expect(undoRes.skippedFiles).toEqual([]);

      for (const filePath of [jpgPath, tifPath, movedPngPath]) {
        const raw = await engine.readRawTags(filePath);
        const { xmpSubject, iptcKeywords } = extractRawKeywordSets(raw);
        for (const legacyTok of LEGACY_TOKENS_SIX) {
          expect(xmpSubject).toContain(legacyTok);
          expect(iptcKeywords).toContain(legacyTok);
        }
        for (const lookalike of LOOKALIKE_FOREIGN_KEYWORDS_FIVE) {
          expect(xmpSubject).toContain(lookalike);
          expect(iptcKeywords).toContain(lookalike);
        }
        expect(xmpSubject).toContain(ADVERSARIAL_FOREIGN_KEYWORDS.nfdPolish);
        if (raw['File:CurrentIPTCDigest']) {
          expect(raw['Photoshop:IPTCDigest']).toBe(raw['File:CurrentIPTCDigest']);
        }
      }

      expect(await sha256DecodedPixels(jpgPath)).toBe(beforePixelHashes.jpg);
      expect(await sha256DecodedPixels(tifPath)).toBe(beforePixelHashes.tif);
      expect(await sha256DecodedPixels(movedPngPath)).toBe(beforePixelHashes.png);
    } finally {
      await svc.close();
    }
  });

  it('extractFilenameSequenceOrder parses trailing _NN/_NNN and rejects years, dimensions, leading prefixes & _00', () => {
    expect(extractFilenameSequenceOrder('26_ciche-ogrody_install_01')).toBe(1);
    expect(extractFilenameSequenceOrder('26_ciche-ogrody_install_02_web')).toBe(2);
    expect(extractFilenameSequenceOrder('swiatlo_100x120cm_detail_105_master')).toBe(105);
    expect(extractFilenameSequenceOrder('26_title_2026')).toBeNull();
    expect(extractFilenameSequenceOrder('work_100x120cm')).toBeNull();
    expect(extractFilenameSequenceOrder('01_view')).toBeNull();
    expect(extractFilenameSequenceOrder('work_00')).toBeNull();
  });

  it('persists shot order across cache wipes without tagging photos, drives cover & view/shot order, and falls back to _NN when cleared', async () => {
    const archiveDir = path.join(tmpRoot, 'order-archive');
    const cacheDir = path.join(tmpRoot, 'order-cache');
    const configDir = path.join(tmpRoot, 'order-config');

    const workDir = path.join(archiveDir, '2026', '26_winter_80x100cm');
    const eventDir = path.join(archiveDir, '2026', '26_repassage_ciche-ogrody');
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(eventDir, { recursive: true });

    const cropPath = path.join(workDir, '26_winter_80x100cm_crop.jpg');
    const detailPath = path.join(workDir, '26_winter_80x100cm_detail_01.jpg');
    const v1Path = path.join(eventDir, '26_ciche-ogrody_install_01.jpg');
    const v2Path = path.join(eventDir, '26_ciche-ogrody_install_02.jpg');
    const v3Path = path.join(eventDir, '26_ciche-ogrody_install_03.jpg');

    for (const p of [cropPath, detailPath, v1Path, v2Path, v3Path]) {
      fs.writeFileSync(p, await makeJpegBuffer(120, 90));
    }

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);

    try {
      await svc.openArchive(archiveDir);

      // Seed artwork & exhibition view metadata
      const cropStack = svc.listStacks({}).find((s) => s.baseName.endsWith('_crop'))!;
      const detailStack = svc.listStacks({}).find((s) => s.baseName.endsWith('_detail_01'))!;
      const v1 = svc.listStacks({}).find((s) => s.baseName.endsWith('_install_01'))!;
      const v2 = svc.listStacks({}).find((s) => s.baseName.endsWith('_install_02'))!;
      const v3 = svc.listStacks({}).find((s) => s.baseName.endsWith('_install_03'))!;

      const artworkEntry = {
        invNo: 'TK-26-ORD99',
        title: 'Winter',
        creator: 'Katarzyna Kobro',
        year: '2026',
        medium: 'Oil on canvas',
        heightCm: 80,
        widthCm: 100,
        depthCm: null,
        dimensionsRaw: '80 × 100 cm',
        copyright: null,
      };

      await svc.saveStackMetadata(cropStack.shotKey, {
        assetType: 'artwork',
        shotVariant: 'crop',
        artworks: [artworkEntry],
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
      await svc.saveStackMetadata(detailStack.shotKey, {
        assetType: 'artwork',
        shotVariant: 'detail',
        artworks: [artworkEntry],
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

      for (const viewStack of [v1, v2, v3]) {
        await svc.saveStackMetadata(viewStack.shotKey, {
          assetType: 'view',
          shotVariant: 'install',
          artworks: [artworkEntry],
          eventTitle: 'Ciche ogrody',
          eventYear: '2026',
          venue: 'Repassage',
          city: 'Warsaw',
          country: 'Poland',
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
      }

      // Default before explicit StackOrder: crop wins artwork cover (never detail_01), _01.._03 order views
      const artDefault = svc.listArtworks().find((a) => a.artworkInvNo === 'TK-26-ORD99')!;
      expect(artDefault.thumbnailFile?.fileNameNfc).toBe('26_winter_80x100cm_crop.jpg');
      const evDefault = svc.listEvents()[0];
      expect(svc.listEventDetail(evDefault.eventId)!.views.map((v) => v.baseName)).toEqual([
        '26_ciche-ogrody_install_01',
        '26_ciche-ogrody_install_02',
        '26_ciche-ogrody_install_03',
      ]);

      // Explicit reorderStacks on views: 03 -> 1 (cover), 01 -> 2, 02 -> 3 (no file renames!)
      await svc.reorderStacks([v3.shotKey, v1.shotKey, v2.shotKey]);
      expect(fs.existsSync(v1Path)).toBe(true);
      expect(fs.existsSync(v2Path)).toBe(true);
      expect(fs.existsSync(v3Path)).toBe(true);

      const evAfterReorder = svc.listEvents()[0];
      expect(evAfterReorder.previewFile?.fileNameNfc).toBe('26_ciche-ogrody_install_03.jpg');
      expect(svc.listEventDetail(evAfterReorder.eventId)!.views.map((v) => v.baseName)).toEqual([
        '26_ciche-ogrody_install_03',
        '26_ciche-ogrody_install_01',
        '26_ciche-ogrody_install_02',
      ]);

      // Explicit setStackOrder on artwork detail shot (1) vs crop (2) overrides cover
      await svc.setStackOrder(detailStack.shotKey, 1);
      await svc.setStackOrder(cropStack.shotKey, 2);

      const artReordered = svc.listArtworks().find((a) => a.artworkInvNo === 'TK-26-ORD99')!;
      expect(artReordered.thumbnailFile?.fileNameNfc).toBe('26_winter_80x100cm_detail_01.jpg');
      expect(
        svc.listArtworkDetail('TK-26-ORD99')!.artworkShots.map((s) => s.baseName),
      ).toEqual(['26_winter_80x100cm_detail_01', '26_winter_80x100cm_crop']);
    } finally {
      await svc.close();
    }

    expect(parseDualLayerMetadata(await engine.readRawTags(v3Path)).stackOrder).toBeUndefined();

    // Wipe SQLite cache completely & reopen: the order comes back from `.teka/presentation.json`.
    fs.rmSync(cacheDir, { recursive: true, force: true });
    const svc2 = new ArchiveService(
      createDefaultPlatformAdapter({
        cacheBaseDirOverride: cacheDir,
        configBaseDirOverride: configDir,
      }),
      engine,
    );
    try {
      await svc2.openArchive(archiveDir);
      const evRebuilt = svc2.listEvents()[0];
      expect(evRebuilt.previewFile?.fileNameNfc).toBe('26_ciche-ogrody_install_03.jpg');
      expect(svc2.listEventDetail(evRebuilt.eventId)!.views.map((v) => v.baseName)).toEqual([
        '26_ciche-ogrody_install_03',
        '26_ciche-ogrody_install_01',
        '26_ciche-ogrody_install_02',
      ]);
      const artRebuilt = svc2.listArtworks().find((a) => a.artworkInvNo === 'TK-26-ORD99')!;
      expect(artRebuilt.thumbnailFile?.fileNameNfc).toBe('26_winter_80x100cm_detail_01.jpg');

      // Clear explicit StackOrder on views -> falls back cleanly to filename _NN sequence!
      const v1 = svc2.listStacks({}).find((s) => s.baseName.endsWith('_install_01'))!;
      const v2 = svc2.listStacks({}).find((s) => s.baseName.endsWith('_install_02'))!;
      const v3 = svc2.listStacks({}).find((s) => s.baseName.endsWith('_install_03'))!;
      await svc2.setStackOrder(v3.shotKey, null);
      await svc2.setStackOrder(v1.shotKey, null);
      await svc2.setStackOrder(v2.shotKey, null);

      const rawV3 = await engine.readRawTags(v3Path);
      expect(parseDualLayerMetadata(rawV3).stackOrder).toBeUndefined();
      expect(svc2.listEventDetail(evRebuilt.eventId)!.views.map((v) => v.baseName)).toEqual([
        '26_ciche-ogrody_install_01',
        '26_ciche-ogrody_install_02',
        '26_ciche-ogrody_install_03',
      ]);
    } finally {
      await svc2.close();
    }
  });
});
