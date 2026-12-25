import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { resolveArchiveCachePaths } from '../../src/core/db/paths';
import { planIngest, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import {
  buildDualLayerWritePlan,
  generateArtworkInvNo,
  parseDualLayerMetadata,
} from '../../src/core/metadata/dual-layer';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { assertWritableMetadataPath } from '../../src/core/metadata/namespace';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { readVaultId } from '../../src/core/vault/vault-id';
import type { ArtworkObjectEntry, DualLayerMetadata, ImageStack } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeArtworkEntry(overrides: Partial<ArtworkObjectEntry> = {}): ArtworkObjectEntry {
  const year = overrides.year ?? '2026';
  return {
    invNo: overrides.invNo ?? generateArtworkInvNo(year),
    title: 'HEIC Master Work',
    creators: ['Katarzyna Kobro'],
    creator: 'Katarzyna Kobro',
    year,
    medium: 'Oil on canvas',
    heightCm: 50,
    widthCm: 40,
    depthCm: null,
    dimensionsRaw: '50 × 40 cm',
    copyright: '© Katarzyna Kobro',
    ...overrides,
  };
}

function findMasterAndWeb(stack: ImageStack) {
  const master = stack.files.find((f) => f.imageRole === 'master');
  const web = stack.files.find((f) => f.imageRole === 'web');
  if (!master || !web) {
    throw new Error(
      `Expected stack ${stack.shotKey} to contain both master and web files, got: ${stack.files.map((f) => `${f.fileNameNfc}:${f.imageRole}`).join(', ')}`,
    );
  }
  return { master, web };
}

describe('SL-2: HEIC/HEIF read-only master lifecycle, derivative metadata, and DerivedFromFilePath pairing', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-sl2-heic-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('ingests .heic and .heif masters untouched, generates tagged _web.jpg with DerivedFromFilePath, and refuses direct writes to .heic/.heif', async () => {
    const incomingDir = path.join(tmpRoot, 's1-incoming');
    const archiveDir = path.join(tmpRoot, 's1-archive');
    const cacheDir = path.join(tmpRoot, 's1-cache');
    fs.mkdirSync(incomingDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    const heicBytes = await makeJpegBuffer(320, 240, { r: 70, g: 120, b: 180 });
    const heifBytes = await makeJpegBuffer(300, 220, { r: 190, g: 80, b: 60 });
    const srcHeicPath = path.join(incomingDir, 'IMG_0101.heic');
    const srcHeifPath = path.join(incomingDir, 'IMG_0102.heif');
    fs.writeFileSync(srcHeicPath, heicBytes);
    fs.writeFileSync(srcHeifPath, heifBytes);

    // Direct metadata writes to .heic and .heif must be refused everywhere.
    for (const roPath of [srcHeicPath, srcHeifPath]) {
      expect(() => assertWritableMetadataPath(roPath)).toThrow();
      await expect(
        engine.writeMetadataToStaging(
          roPath,
          path.join(cacheDir, 'refused-stage', path.basename(roPath)),
          ['-XMP-dc:Title=Refused'],
        ),
      ).rejects.toThrow();
    }

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const scannedCards = await scanIncomingFolder(incomingDir, platform);
    expect(scannedCards).toHaveLength(2);

    const heicCard = scannedCards.find((c) => c.files[0]?.fileNameNfc === 'IMG_0101.heic');
    const heifCard = scannedCards.find((c) => c.files[0]?.fileNameNfc === 'IMG_0102.heif');
    if (!heicCard || !heifCard) throw new Error('Expected both .heic and .heif cards');

    const request = {
      branch: 'studio' as const,
      inputFolder: incomingDir,
      targetArchiveRoot: archiveDir,
      studio: {
        year: '2026',
        photographer: 'Katarzyna Kobro',
        credit: 'Fot. Katarzyna Kobro',
        artistName: 'Katarzyna Kobro',
        defaultMedium: 'Oil on canvas',
        defaultCopyright: '© Katarzyna Kobro',
      },
      items: [
        {
          cardId: heicCard.cardId,
          classification: 'artwork' as const,
          artwork: {
            invNo: '',
            title: 'Blue Field HEIC',
            creator: 'Katarzyna Kobro',
            year: '2026',
            medium: 'Oil on canvas',
            heightCm: 50,
            widthCm: 40,
            depthCm: null,
            dimensionsRaw: '50 × 40 cm',
            copyright: null,
          },
          shotVariant: 'wall',
        },
        {
          cardId: heifCard.cardId,
          classification: 'artwork' as const,
          artwork: {
            invNo: '',
            title: 'Red Field HEIF',
            creator: 'Katarzyna Kobro',
            year: '2026',
            medium: 'Oil on canvas',
            heightCm: 60,
            widthCm: 45,
            depthCm: null,
            dimensionsRaw: '60 × 45 cm',
            copyright: null,
          },
          shotVariant: 'wall',
        },
      ],
    };

    // Standalone planIngest sanity check
    const standalonePlan = await planIngest(request, scannedCards);
    expect(standalonePlan.validation.valid).toBe(true);

    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      await svc.scanIncomingFolder(incomingDir);
      const handle = await svc.planIngest(request);
      const execRes = await svc.executeIngest(handle.planId);
      expect(execRes.filesWritten).toBeGreaterThanOrEqual(4);

      const stacks = svc.listStacks({});
      expect(stacks).toHaveLength(2);

      const cases = [
        { ext: '.heic', title: 'Blue Field HEIC', srcBytes: heicBytes, origName: 'IMG_0101.heic' },
        { ext: '.heif', title: 'Red Field HEIF', srcBytes: heifBytes, origName: 'IMG_0102.heif' },
      ];

      for (const c of cases) {
        const stack = stacks.find((s) => s.files.some((f) => f.extension === c.ext));
        expect(stack).toBeDefined();
        const { master, web } = findMasterAndWeb(stack!);

        expect(master.extension).toBe(c.ext);
        expect(master.metadataJson).toBeNull();
        expect(web.extension).toBe('.jpg');
        expect(web.fileNameNfc).toMatch(/_web_wall\.jpg$/);

        const masterDiskBytes = fs.readFileSync(master.rawFsPath);
        expect(Buffer.compare(masterDiskBytes, c.srcBytes)).toBe(0);
        expect(sha256(masterDiskBytes)).toBe(sha256(c.srcBytes));

        const rawWebTags = await engine.readRawTags(web.rawFsPath);
        const parsedWebMeta = parseDualLayerMetadata(rawWebTags);
        expect(parsedWebMeta.artworks[0]?.title).toBe(c.title);
        expect(parsedWebMeta.credit).toBe('Fot. Katarzyna Kobro');
        expect(parsedWebMeta.preservedFileName).toBe(c.origName);

        const derivedFromPath =
          rawWebTags['XMP-xmpMM:DerivedFromFilePath'] ?? parsedWebMeta.derivedFrom?.filePath;
        expect(derivedFromPath).toBe(path.basename(master.rawFsPath));
        expect(String(derivedFromPath)).not.toMatch(/^[0-9a-f-]{36}/i);
      }
    } finally {
      await svc.close();
    }
  }, 60_000);

  it('routes Day-2 edits, variant renames, undo/redo, title propagation, and renameShotImages to the derivative while keeping .heic master untouched', async () => {
    const incomingDir = path.join(tmpRoot, 's2-incoming');
    const archiveDir = path.join(tmpRoot, 's2-archive');
    const cacheDir = path.join(tmpRoot, 's2-cache');
    fs.mkdirSync(incomingDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    const heicBytes = await makeJpegBuffer(340, 260, { r: 45, g: 95, b: 145 });
    const srcHeicPath = path.join(incomingDir, 'STUDIO_MASTER_01.heic');
    fs.writeFileSync(srcHeicPath, heicBytes);

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const cards = await scanIncomingFolder(incomingDir, platform);
    expect(cards).toHaveLength(1);

    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      await svc.scanIncomingFolder(incomingDir);
      const handle = await svc.planIngest({
        branch: 'studio',
        inputFolder: incomingDir,
        targetArchiveRoot: archiveDir,
        studio: {
          year: '2026',
          photographer: 'Katarzyna Kobro',
          credit: 'Fot. Initial Credit',
          artistName: 'Katarzyna Kobro',
          defaultMedium: 'Oil on canvas',
          defaultCopyright: '© Katarzyna Kobro',
        },
        items: [
          {
            cardId: cards[0].cardId,
            classification: 'artwork',
            artwork: {
              invNo: '',
              title: 'Day Two HEIC',
              creator: 'Katarzyna Kobro',
              year: '2026',
              medium: 'Oil on canvas',
              heightCm: 50,
              widthCm: 40,
              depthCm: null,
              dimensionsRaw: '50 × 40 cm',
              copyright: null,
            },
            shotVariant: 'wall',
            shotNote: 'Initial shot note',
          },
        ],
      });
      await svc.executeIngest(handle.planId);

      const initialStacks = svc.listStacks({});
      expect(initialStacks).toHaveLength(1);
      const initialStack = initialStacks[0];
      const { master: initialMaster, web: initialWeb } = findMasterAndWeb(initialStack);
      const masterPath = initialMaster.rawFsPath;
      const masterBasename = path.basename(masterPath);
      const oldWebWallPath = initialWeb.rawFsPath;
      expect(oldWebWallPath).toMatch(/_web_wall\.jpg$/);
      expect(initialStack.metadata).not.toBeNull();
      const baseMeta = initialStack.metadata!;

      const assertMasterUntouched = (currentMasterPath: string) => {
        expect(path.basename(currentMasterPath)).toBe(masterBasename);
        const currentBytes = fs.readFileSync(currentMasterPath);
        expect(Buffer.compare(currentBytes, heicBytes)).toBe(0);
        expect(sha256(currentBytes)).toBe(sha256(heicBytes));
      };

      // 1) Edit credit & shotNote via saveMetadataCommand
      const editedMeta1: DualLayerMetadata = {
        ...baseMeta,
        credit: 'Fot. Updated Credit',
        shotNote: 'Updated shot note',
      };
      const save1 = await svc.saveMetadataCommand({
        items: [{ shotKey: initialStack.shotKey, metadata: editedMeta1 }],
      });
      expect(save1.ok).toBe(true);

      const tagsAfterSave1 = await engine.readRawTags(oldWebWallPath);
      const metaAfterSave1 = parseDualLayerMetadata(tagsAfterSave1);
      expect(metaAfterSave1.credit).toBe('Fot. Updated Credit');
      expect(metaAfterSave1.shotNote).toBe('Updated shot note');
      expect(metaAfterSave1.derivedFrom?.filePath).toBe(masterBasename);
      assertMasterUntouched(masterPath);

      // 2) Edit shotVariant ('wall' -> 'detail') via saveMetadataCommand
      const editedMeta2: DualLayerMetadata = {
        ...editedMeta1,
        shotVariant: 'detail',
      };
      const save2 = await svc.saveMetadataCommand({
        items: [{ shotKey: initialStack.shotKey, metadata: editedMeta2 }],
        renames: 'apply',
      });
      expect(save2.ok).toBe(true);

      const expectedDetailPath = oldWebWallPath.replace(/_web_wall\.jpg$/, '_web_detail.jpg');
      expect(fs.existsSync(oldWebWallPath)).toBe(false);
      expect(fs.existsSync(expectedDetailPath)).toBe(true);
      assertMasterUntouched(masterPath);

      const tagsAfterSave2 = await engine.readRawTags(expectedDetailPath);
      expect(parseDualLayerMetadata(tagsAfterSave2).derivedFrom?.filePath).toBe(masterBasename);

      const stacksAfterVariant = svc.listStacks({});
      expect(stacksAfterVariant).toHaveLength(1);
      expect(stacksAfterVariant[0].files).toHaveLength(2);
      const pairedAfterVariant = findMasterAndWeb(stacksAfterVariant[0]);
      expect(pairedAfterVariant.master.rawFsPath).toBe(masterPath);
      expect(pairedAfterVariant.web.rawFsPath).toBe(expectedDetailPath);

      // 3) Undo & Redo: undo save2 (detail -> wall), then undo save1 (updated credit/note -> initial)
      const undoVariant = await svc.undoMetadataSave();
      expect(undoVariant.ok).toBe(true);
      expect(fs.existsSync(oldWebWallPath)).toBe(true);
      expect(fs.existsSync(expectedDetailPath)).toBe(false);
      assertMasterUntouched(masterPath);

      const undoCreditNote = await svc.undoMetadataSave();
      expect(undoCreditNote.ok).toBe(true);
      expect(fs.existsSync(oldWebWallPath)).toBe(true);
      const restoredMeta = parseDualLayerMetadata(await engine.readRawTags(oldWebWallPath));
      expect(restoredMeta.credit).toBe('Fot. Initial Credit');
      expect(restoredMeta.shotNote).toBe('Initial shot note');
      expect(restoredMeta.derivedFrom?.filePath).toBe(masterBasename);
      assertMasterUntouched(masterPath);

      // Redo both saves
      const redoCreditNote = await svc.redoMetadataSave();
      expect(redoCreditNote.ok).toBe(true);
      const redoVariant = await svc.redoMetadataSave();
      expect(redoVariant.ok).toBe(true);

      expect(fs.existsSync(expectedDetailPath)).toBe(true);
      expect(fs.existsSync(oldWebWallPath)).toBe(false);
      const reappliedMeta = parseDualLayerMetadata(await engine.readRawTags(expectedDetailPath));
      expect(reappliedMeta.credit).toBe('Fot. Updated Credit');
      expect(reappliedMeta.shotNote).toBe('Updated shot note');
      expect(reappliedMeta.shotVariant).toBe('detail');
      expect(reappliedMeta.derivedFrom?.filePath).toBe(masterBasename);
      assertMasterUntouched(masterPath);

      // 4) Edit title via saveMetadataCommand with propagate
      const currentStack = svc.listStacks({})[0];
      const origArtwork = currentStack.metadata!.artworks[0];
      const renamedArtwork: ArtworkObjectEntry = {
        ...origArtwork,
        title: 'Renamed HEIC Title',
      };
      const saveTitle = await svc.saveMetadataCommand({
        items: [
          {
            shotKey: currentStack.shotKey,
            metadata: {
              ...currentStack.metadata!,
              artworks: [renamedArtwork],
            },
          },
        ],
        propagate: {
          artworkInvNo: origArtwork.invNo,
          updatedArtwork: renamedArtwork,
        },
        renames: 'apply',
      });
      expect(saveTitle.ok).toBe(true);

      const stacksAfterTitle = svc.listStacks({});
      expect(stacksAfterTitle).toHaveLength(1);
      const pairedAfterTitle = findMasterAndWeb(stacksAfterTitle[0]);
      expect(pairedAfterTitle.master.rawFsPath).not.toBe(masterPath); // folder renamed
      expect(pairedAfterTitle.master.rawFsPath).toContain('renamed-heic-title');
      expect(pairedAfterTitle.web.rawFsPath).toContain('renamed-heic-title');
      expect(pairedAfterTitle.web.rawFsPath).toMatch(/_web_detail\.jpg$/);
      assertMasterUntouched(pairedAfterTitle.master.rawFsPath);

      const titleWebMeta = parseDualLayerMetadata(
        await engine.readRawTags(pairedAfterTitle.web.rawFsPath),
      );
      expect(titleWebMeta.artworks[0]?.title).toBe('Renamed HEIC Title');
      expect(titleWebMeta.derivedFrom?.filePath).toBe(masterBasename);

      // 5) renameShotImages leaves .heic untouched and renames only _web.jpg
      const renameRes = await svc.renameShotImages(
        stacksAfterTitle[0].shotKey,
        '2026_manual-shot-base_50x40cm',
      );
      expect(renameRes.leftUntouched).toEqual([pairedAfterTitle.master.rawFsPath]);

      const stacksAfterShotRename = svc.listStacks({});
      expect(stacksAfterShotRename).toHaveLength(1);
      const pairedAfterShotRename = findMasterAndWeb(stacksAfterShotRename[0]);
      expect(pairedAfterShotRename.master.rawFsPath).toBe(pairedAfterTitle.master.rawFsPath);
      expect(path.basename(pairedAfterShotRename.web.rawFsPath)).toBe(
        '2026_manual-shot-base_50x40cm_web.jpg',
      );
      assertMasterUntouched(pairedAfterShotRename.master.rawFsPath);

      const shotRenameWebMeta = parseDualLayerMetadata(
        await engine.readRawTags(pairedAfterShotRename.web.rawFsPath),
      );
      expect(shotRenameWebMeta.derivedFrom?.filePath).toBe(masterBasename);
    } finally {
      await svc.close();
    }
  }, 90_000);

  it('reconstructs paired stack and full edited metadata after deleting SQLite index and rescanning', async () => {
    const incomingDir = path.join(tmpRoot, 's3-incoming');
    const archiveDir = path.join(tmpRoot, 's3-archive');
    const cacheDir = path.join(tmpRoot, 's3-cache');
    fs.mkdirSync(incomingDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    const heicBytes = await makeJpegBuffer(280, 210, { r: 30, g: 140, b: 100 });
    fs.writeFileSync(path.join(incomingDir, 'DISPOSABLE_01.heic'), heicBytes);

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const cards = await scanIncomingFolder(incomingDir, platform);

    const svc1 = new ArchiveService(platform, engine);
    let masterBasename: string;
    try {
      await svc1.openArchive(archiveDir);
      await svc1.scanIncomingFolder(incomingDir);
      const handle = await svc1.planIngest({
        branch: 'studio',
        inputFolder: incomingDir,
        targetArchiveRoot: archiveDir,
        studio: {
          year: '2026',
          photographer: 'Katarzyna Kobro',
          credit: 'Fot. Initial',
          artistName: 'Katarzyna Kobro',
          defaultMedium: 'Oil on canvas',
          defaultCopyright: '© Katarzyna Kobro',
        },
        items: [
          {
            cardId: cards[0].cardId,
            classification: 'artwork',
            artwork: {
              invNo: '',
              title: 'Original Disposable Title',
              creator: 'Katarzyna Kobro',
              year: '2026',
              medium: 'Oil on canvas',
              heightCm: 40,
              widthCm: 30,
              depthCm: null,
              dimensionsRaw: '40 × 30 cm',
              copyright: null,
            },
            shotVariant: 'wall',
            shotNote: 'Original note',
          },
        ],
      });
      await svc1.executeIngest(handle.planId);

      const initialStack = svc1.listStacks({})[0];
      const { master } = findMasterAndWeb(initialStack);
      masterBasename = path.basename(master.rawFsPath);

      const origArtwork = initialStack.metadata!.artworks[0];
      const updatedArtwork: ArtworkObjectEntry = {
        ...origArtwork,
        title: 'Rescanned HEIC Title',
      };
      const saveRes = await svc1.saveMetadataCommand({
        items: [
          {
            shotKey: initialStack.shotKey,
            metadata: {
              ...initialStack.metadata!,
              credit: 'Fot. Rescan Credit',
              shotVariant: 'detail',
              shotNote: 'Rescan note intact',
              artworks: [updatedArtwork],
            },
          },
        ],
        propagate: {
          artworkInvNo: origArtwork.invNo,
          updatedArtwork,
        },
        renames: 'apply',
      });
      expect(saveRes.ok).toBe(true);
    } finally {
      await svc1.close();
    }

    const vaultId = readVaultId(archiveDir);
    const cachePaths = resolveArchiveCachePaths(platform.getCacheBaseDir(), archiveDir, {
      dataBaseDir: platform.getDataBaseDir(),
      vaultId,
    });
    expect(fs.existsSync(cachePaths.dbPath)).toBe(true);

    for (const dbFile of [cachePaths.dbPath, `${cachePaths.dbPath}-wal`, `${cachePaths.dbPath}-shm`]) {
      fs.rmSync(dbFile, { force: true });
    }
    expect(fs.existsSync(cachePaths.dbPath)).toBe(false);

    const svc2 = new ArchiveService(platform, engine);
    try {
      await svc2.openArchive(archiveDir);

      const stacks = svc2.listStacks({});
      expect(stacks).toHaveLength(1);
      const stack = stacks[0];
      expect(stack.files).toHaveLength(2);
      const { master, web } = findMasterAndWeb(stack);
      expect(master.extension).toBe('.heic');
      expect(master.metadataJson).toBeNull();
      expect(web.extension).toBe('.jpg');
      expect(web.fileNameNfc).toMatch(/_web_detail\.jpg$/);

      const diskMasterBytes = fs.readFileSync(master.rawFsPath);
      expect(Buffer.compare(diskMasterBytes, heicBytes)).toBe(0);
      expect(sha256(diskMasterBytes)).toBe(sha256(heicBytes));

      expect(stack.metadata).not.toBeNull();
      expect(stack.metadata!.artworks[0]?.title).toBe('Rescanned HEIC Title');
      expect(stack.metadata!.credit).toBe('Fot. Rescan Credit');
      expect(stack.metadata!.shotVariant).toBe('detail');
      expect(stack.metadata!.shotNote).toBe('Rescan note intact');
      expect(stack.metadata!.preservedFileName).toBe('DISPOSABLE_01.heic');
      expect(stack.metadata!.derivedFrom?.filePath).toBe(masterBasename);

      const artworks = svc2.listArtworks();
      expect(artworks).toHaveLength(1);
      expect(artworks[0].title).toBe('Rescanned HEIC Title');
      expect(artworks.some((a) => a.artworkInvNo.startsWith('DERIVED:'))).toBe(false);
    } finally {
      await svc2.close();
    }
  }, 60_000);

  it('never pairs by matching filename stems and pairs strictly via XMP-xmpMM:DerivedFromFilePath across rescans', async () => {
    const archiveDir = path.join(tmpRoot, 's4-archive');
    const cacheDir = path.join(tmpRoot, 's4-cache');
    const stageDir = path.join(tmpRoot, 's4-stage');
    const sameStemDir = path.join(archiveDir, '2026', '2026_same-stem_40x30cm');
    const otherWorkDir = path.join(archiveDir, '2026', '2026_other-work_40x30cm');
    fs.mkdirSync(sameStemDir, { recursive: true });
    fs.mkdirSync(otherWorkDir, { recursive: true });
    fs.mkdirSync(stageDir, { recursive: true });

    // Case A: matching stems, NO DerivedFromFilePath on the .jpg -> must stay 2 separate stacks
    const sameStemHeic = await makeJpegBuffer(300, 225, { r: 100, g: 100, b: 100 });
    const sameStemJpg = await makeJpegBuffer(200, 150, { r: 120, g: 120, b: 120 });
    fs.writeFileSync(path.join(sameStemDir, 'same-stem_40x30cm_master.heic'), sameStemHeic);
    fs.writeFileSync(path.join(sameStemDir, 'same-stem_40x30cm_web.jpg'), sameStemJpg);

    // Case B: unrelated filenames, .jpg has Dual-Layer XMP + DerivedFromFilePath=IMG_9999.heic -> must pair into 1 stack
    const otherHeic = await makeJpegBuffer(320, 240, { r: 80, g: 40, b: 160 });
    const otherRawJpg = await makeJpegBuffer(240, 180, { r: 80, g: 40, b: 160 });
    fs.writeFileSync(path.join(otherWorkDir, 'IMG_9999.heic'), otherHeic);
    const untaggedOtherJpg = path.join(stageDir, 'untagged-other.jpg');
    fs.writeFileSync(untaggedOtherJpg, otherRawJpg);

    const derivedWorkMeta: DualLayerMetadata = {
      assetType: 'artwork',
      shotVariant: 'verso',
      artworks: [makeArtworkEntry({ title: 'Derived Pointer Work', heightCm: 40, widthCm: 30, dimensionsRaw: '40 × 30 cm' })],
      eventTitle: null,
      venue: null,
      city: null,
      country: null,
      curator: null,
      photographer: 'Katarzyna Kobro',
      credit: 'Fot. Katarzyna Kobro',
      copyright: '© Katarzyna Kobro',
      destinations: [],
      autoGeneratedJpeg: false,
      captionExtra: null,
      documentId: crypto.randomUUID(),
      instanceId: crypto.randomUUID(),
      preservedFileName: 'IMG_9999.heic',
    };
    const writePlan = buildDualLayerWritePlan(derivedWorkMeta);
    await engine.writeMetadataToStaging(
      untaggedOtherJpg,
      path.join(otherWorkDir, 'unrelated-name_40x30cm_web_verso.jpg'),
      [...writePlan.args, '-XMP-xmpMM:DerivedFromFilePath=IMG_9999.heic'],
      writePlan.jsonPayload,
    );

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });

    const assertPairing = (svc: ArchiveService) => {
      const stacks = svc.listStacks({});
      const sameStemStacks = stacks.filter((s) =>
        s.relativeFolderNfc.endsWith('2026_same-stem_40x30cm'),
      );
      expect(sameStemStacks).toHaveLength(2);
      expect(sameStemStacks.every((s) => s.files.length === 1)).toBe(true);

      const otherWorkStacks = stacks.filter((s) =>
        s.relativeFolderNfc.endsWith('2026_other-work_40x30cm'),
      );
      expect(otherWorkStacks).toHaveLength(1);
      expect(otherWorkStacks[0].files).toHaveLength(2);
      const { master, web } = findMasterAndWeb(otherWorkStacks[0]);
      expect(master.fileNameNfc).toBe('IMG_9999.heic');
      expect(master.metadataJson).toBeNull();
      expect(web.fileNameNfc).toBe('unrelated-name_40x30cm_web_verso.jpg');
      expect(otherWorkStacks[0].metadata?.artworks[0]?.title).toBe('Derived Pointer Work');
      expect(otherWorkStacks[0].metadata?.derivedFrom?.filePath).toBe('IMG_9999.heic');
    };

    const svc1 = new ArchiveService(platform, engine);
    try {
      await svc1.openArchive(archiveDir);
      assertPairing(svc1);
    } finally {
      await svc1.close();
    }

    const vaultId = readVaultId(archiveDir);
    const cachePaths = resolveArchiveCachePaths(platform.getCacheBaseDir(), archiveDir, {
      dataBaseDir: platform.getDataBaseDir(),
      vaultId,
    });
    for (const dbFile of [cachePaths.dbPath, `${cachePaths.dbPath}-wal`, `${cachePaths.dbPath}-shm`]) {
      fs.rmSync(dbFile, { force: true });
    }
    expect(fs.existsSync(cachePaths.dbPath)).toBe(false);

    const svc2 = new ArchiveService(platform, engine);
    try {
      await svc2.openArchive(archiveDir);
      assertPairing(svc2);
    } finally {
      await svc2.close();
    }
  }, 60_000);
});
