import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { resolveArchiveCachePaths } from '../../src/core/db/paths';
import { hashFileStream } from '../../src/core/identity';
import { buildDualLayerWritePlan } from '../../src/core/metadata/dual-layer';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import type { LockKey } from '../../src/core/metadata/field-locks';
import { generateArtworkInvNo } from '../../src/core/metadata/write-plan';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { buildPortfolioSnapshot } from '../../src/core/portfolio/snapshot';
import {
  executeCopyToVault,
  originFilePath,
  planCopyToVault,
  readVaultOriginFile,
} from '../../src/core/transfer';
import { readPresentation, saveShotCover, saveShotOrders } from '../../src/core/vault/presentation';
import { readVaultId } from '../../src/core/vault/vault-id';
import { planWebsiteKit } from '../../src/core/website/kit';
import { collectCatalogueInput } from '../../src/electron/portfolio/catalogue-input';
import { isTekaGeneratedInvNo } from '../../src/shared/transfer';
import type { DualLayerMetadata } from '../../src/shared/types';
import { generatedPixels } from '../fixtures/generated-images';

/**
 * F-016 — Copy whole shots between TEKA vaults.
 *
 * All images are synthetic pixel buffers generated at test runtime (zero committed media).
 * Fictional / historical names only: Alex Novak, Soren Lind, Example Gallery.
 */

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeSandbox() {
  const root = makeTempDir('teka-transfer-');
  const cacheDir = path.join(root, 'cache');
  const dataDir = path.join(root, 'data');
  const configDir = path.join(root, 'config');
  const vaultsRoot = path.join(root, 'vaults');
  fs.mkdirSync(vaultsRoot, { recursive: true });
  const platform = createDefaultPlatformAdapter({
    cacheBaseDirOverride: cacheDir,
    configBaseDirOverride: configDir,
  });
  const makeService = (exiftool: PersistentExifToolEngine) =>
    new ArchiveService(platform, exiftool);
  return { root, cacheDir, dataDir, configDir, vaultsRoot, platform, makeService };
}

async function createSyntheticImage(
  targetPath: string,
  width: number,
  height: number,
  seed: number,
  format: 'jpeg' | 'tiff' = 'jpeg',
): Promise<void> {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const pixels = generatedPixels(seed, width, height);
  const pipeline = sharp(pixels.data, { raw: { width: pixels.width, height: pixels.height, channels: 3 } });
  if (format === 'tiff') {
    await pipeline.tiff({ compression: 'none' }).toFile(targetPath);
  } else {
    await pipeline.jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toFile(targetPath);
  }
}

async function writeEmbeddedMetadata(
  exiftool: PersistentExifToolEngine,
  filePath: string,
  meta: DualLayerMetadata,
): Promise<void> {
  const tmpOut = `${filePath}.tmp-meta${path.extname(filePath)}`;
  const locks = (meta.lockedFields ?? []) as LockKey[];
  const plan = buildDualLayerWritePlan(meta, { lockPatch: locks.length ? { lock: locks } : undefined });
  const derivedFromPath = meta.derivedFrom?.filePath?.trim();
  const args = derivedFromPath
    ? [...plan.args, `-XMP-xmpMM:DerivedFromFilePath=${derivedFromPath}`]
    : plan.args;
  const res = await exiftool.writeMetadataToStaging(filePath, tmpOut, args, plan.jsonPayload, {
    stampIptcDigest: true,
  });
  if (res.errors.length > 0) {
    throw new Error(`ExifTool write failed for ${filePath}: ${res.errors.join('; ')}`);
  }
  fs.renameSync(tmpOut, filePath);
}

function makeArtworkMeta(params: {
  invNo: string;
  title: string;
  creator: string;
  year?: string;
  shotVariant?: string;
  docId?: string;
  destinations?: Array<'portfolio' | 'website' | 'instagram' | 'press'>;
  lockedFields?: string[];
  credit?: string;
  copyright?: string;
}): DualLayerMetadata {
  const docId = params.docId ?? `xmp.did:${crypto.randomUUID()}`;
  return {
    assetType: 'artwork',
    shotVariant: params.shotVariant ?? 'crop',
    artworks: [
      {
        invNo: params.invNo,
        title: params.title,
        creator: params.creator,
        creators: [params.creator],
        year: params.year ?? '2025',
        medium: 'Oil on canvas',
        heightCm: 40,
        widthCm: 30,
        depthCm: null,
        dimensionsRaw: '40 × 30 cm',
        copyright: params.copyright ?? `© ${params.creator}, ${params.year ?? '2025'}`,
      },
    ],
    eventTitle: null,
    eventKind: null,
    showKind: null,
    venue: null,
    city: null,
    country: null,
    curator: null,
    photographer: 'Example Studio',
    credit: params.credit ?? `© ${params.creator}`,
    copyright: params.copyright ?? `© ${params.creator}, ${params.year ?? '2025'}`,
    destinations: params.destinations ?? ['portfolio', 'website'],
    autoGeneratedJpeg: false,
    captionExtra: null,
    documentId: docId,
    instanceId: `xmp.iid:${crypto.randomUUID()}`,
    ...(params.lockedFields ? { lockedFields: params.lockedFields } : {}),
  };
}

async function snapshotDirHashes(rootDir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (dir: string) => {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(rootDir, full).replace(/\\/g, '/');
        out[rel] = await hashFileStream(full);
      }
    }
  };
  await walk(rootDir);
  return out;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('isTekaGeneratedInvNo', () => {
  it('accepts high-entropy TEKA-generated IDs and rejects manual or derived numbers', () => {
    expect(isTekaGeneratedInvNo(generateArtworkInvNo('2025'))).toBe(true);
    expect(isTekaGeneratedInvNo('TK-26-A1B2C3D4E5')).toBe(true);
    expect(isTekaGeneratedInvNo('TK-26-01ARZ3NDEKTSV4RRFFQ69G5FAV')).toBe(true);
    expect(isTekaGeneratedInvNo('TK-26-M12345678-1')).toBe(true);

    expect(isTekaGeneratedInvNo('001')).toBe(false);
    expect(isTekaGeneratedInvNo('2025-01')).toBe(false);
    expect(isTekaGeneratedInvNo('TK-26-0001')).toBe(false);
    expect(isTekaGeneratedInvNo('DERIVED:study:2025:abc123')).toBe(false);
    expect(isTekaGeneratedInvNo('')).toBe(false);
  });
});

describe('F-016: Copy shots to another vault', () => {
  it('copies whole shot byte-for-byte from a single selected file, preserves grouping/locks/source, merges presentation, and rebuilds cleanly', async () => {
    const sb = makeSandbox();
    const exiftool = new PersistentExifToolEngine();
    const sourceSvc = sb.makeService(exiftool);
    const destSvc = sb.makeService(exiftool);

    try {
      const srcCreated = await sourceSvc.createVault({
        parentFolder: sb.vaultsRoot,
        name: { firstName: 'Alex', secondName: '', surname: 'Novak', pseudonym: '' },
        role: 'artist',
      });
      const srcRoot = srcCreated.vault.path;
      const srcVaultId = readVaultId(srcRoot)!;

      const invNo = generateArtworkInvNo('2025');
      const webPath = path.join(srcRoot, '2025', 'blue-horizon_40x30cm', 'blue-horizon_40x30cm_web_crop.jpg');
      const masterPath = path.join(
        srcRoot,
        '2025',
        'blue-horizon_40x30cm',
        'blue-horizon_40x30cm_master',
        'blue-horizon_40x30cm_master_crop.tif',
      );
      await createSyntheticImage(webPath, 240, 180, 11, 'jpeg');
      await createSyntheticImage(masterPath, 480, 360, 11, 'tiff');
      await writeEmbeddedMetadata(
        exiftool,
        webPath,
        makeArtworkMeta({
          invNo,
          title: 'Blue Horizon',
          creator: 'Alex Novak',
          lockedFields: ['artwork.title', 'artwork.year'],
        }),
      );
      await writeEmbeddedMetadata(
        exiftool,
        masterPath,
        makeArtworkMeta({
          invNo,
          title: 'Blue Horizon',
          creator: 'Alex Novak',
          lockedFields: ['artwork.title', 'artwork.year'],
        }),
      );

      // Synthetic camera original inside imports/ (must stay behind and be mentioned in review).
      const rawImportPath = path.join(srcRoot, 'imports', '2025-shoot', 'raw', 'IMG_0001.CR3');
      fs.mkdirSync(path.dirname(rawImportPath), { recursive: true });
      fs.writeFileSync(rawImportPath, Buffer.from('SYNTHETIC-RAW-BYTES'));

      await sourceSvc.rescanArchive();
      const srcStacks = sourceSvc.listStacks({});
      expect(srcStacks).toHaveLength(1);
      const webFile = srcStacks[0].files.find((f) => f.imageRole === 'web')!;
      const allSrcFiles = srcStacks.flatMap((s) => s.files);
      saveShotCover(srcRoot, allSrcFiles, srcStacks[0].files, webFile);
      saveShotOrders(srcRoot, allSrcFiles, [{ files: srcStacks[0].files, order: 2 }]);

      const destCreated = await destSvc.createVault({
        parentFolder: sb.vaultsRoot,
        name: { firstName: 'Mira', secondName: '', surname: 'Valen', pseudonym: '' },
        role: 'artist',
      });
      const destRoot = destCreated.vault.path;
      const destVaultId = readVaultId(destRoot)!;
      await destSvc.closeArchive();

      const sourceHashesBefore = await snapshotDirHashes(srcRoot);

      // Select ONLY the web fileId — planner must take the whole shot (both master TIFF + web JPEG).
      await sourceSvc.rescanArchive();
      const plan = await sourceSvc.planCopyToVault({ fileIds: [webFile.fileId] }, destRoot);
      expect(plan.hasCameraOriginalsInSource).toBe(true);
      expect(plan.cameraOriginalsCount).toBe(1);
      expect(plan.cameraOriginalsNote).toContain('imports/');
      expect(plan.counts.totalShots).toBe(1);
      expect(plan.counts.newShots).toBe(1);
      expect(plan.counts.filesToCopy).toBe(2);

      const result = await sourceSvc.executeCopyToVault(plan);
      expect(result.copiedShots).toBe(1);
      expect(result.copiedFiles).toBe(2);

      // Source vault must be completely untouched.
      const sourceHashesAfter = await snapshotDirHashes(srcRoot);
      expect(sourceHashesAfter).toEqual(sourceHashesBefore);
      expect(readVaultId(srcRoot)).toBe(srcVaultId);

      // Destination files match byte-for-byte and keep master subfolder.
      const destWeb = path.join(destRoot, '2025', 'blue-horizon_40x30cm', 'blue-horizon_40x30cm_web_crop.jpg');
      const destMaster = path.join(
        destRoot,
        '2025',
        'blue-horizon_40x30cm',
        'blue-horizon_40x30cm_master',
        'blue-horizon_40x30cm_master_crop.tif',
      );
      expect(await hashFileStream(destWeb)).toBe(await hashFileStream(webPath));
      expect(await hashFileStream(destMaster)).toBe(await hashFileStream(masterPath));
      expect(fs.existsSync(path.join(destRoot, 'imports', '2025-shoot', 'raw', 'IMG_0001.CR3'))).toBe(false);

      // Origin file exists and records transfer ID, state, paths, hashes, document IDs, and work numbers.
      expect(fs.existsSync(originFilePath(destRoot, srcVaultId))).toBe(true);
      const origin = readVaultOriginFile(destRoot, srcVaultId)!;
      expect(origin.transfers).toHaveLength(1);
      expect(origin.transfers[0].state).toBe('completed');
      expect(origin.transfers[0].files).toHaveLength(2);
      expect(origin.transfers[0].files.every((f) => f.artworkInvNos.includes(invNo))).toBe(true);

      // Presentation cover + order merged into destination.
      const destPres = readPresentation(destRoot);
      expect(destPres.some((p) => p.order === 2)).toBe(true);
      expect(destPres.some((p) => Boolean(p.coverChosenAt))).toBe(true);

      // Delete destination index.sqlite and reopen — must rebuild identically.
      const destPaths = resolveArchiveCachePaths(sb.cacheDir, destRoot, {
        dataBaseDir: sb.platform.getDataBaseDir(),
        vaultId: destVaultId,
      });
      fs.rmSync(destPaths.dbPath, { force: true });
      await destSvc.openArchive(destRoot);
      const destStacks = destSvc.listStacks({});
      expect(destStacks).toHaveLength(1);
      expect(destStacks[0].files).toHaveLength(2);
      for (const file of destStacks[0].files) {
        const parsedMeta = JSON.parse(file.metadataJson ?? '{}') as DualLayerMetadata;
        expect(parsedMeta.lockedFields).toEqual(expect.arrayContaining(['artwork.title', 'artwork.year']));
      }
      expect(destSvc.listArtworks().map((a) => a.artworkInvNo)).toContain(invNo);

      // Repeat copy copies nothing.
      const repeatPlan = await sourceSvc.planCopyToVault({ fileIds: [webFile.fileId] }, destRoot);
      expect(repeatPlan.counts.newShots).toBe(0);
      expect(repeatPlan.counts.alreadyThereShots).toBe(1);
      const repeatResult = await sourceSvc.executeCopyToVault(repeatPlan);
      expect(repeatResult.copiedFiles).toBe(0);
      expect(repeatResult.txId).toBeNull();
    } finally {
      await sourceSvc.closeArchive();
      await destSvc.closeArchive();
      await exiftool.close();
    }
  });

  it('handles same-photo-different-details, folder-name clash (suffixing folder only), TEKA invNo join, and manual "001" refusal', async () => {
    const sb = makeSandbox();
    const exiftool = new PersistentExifToolEngine();
    const sourceSvc = sb.makeService(exiftool);
    const destSvc = sb.makeService(exiftool);

    try {
      const srcRoot = (
        await sourceSvc.createVault({
          parentFolder: sb.vaultsRoot,
          name: { firstName: 'Alex', secondName: '', surname: 'Novak', pseudonym: '' },
          role: 'artist',
        })
      ).vault.path;

      const destRoot = (
        await destSvc.createVault({
          parentFolder: sb.vaultsRoot,
          name: { firstName: 'Mira', secondName: '', surname: 'Valen', pseudonym: '' },
          role: 'artist',
        })
      ).vault.path;
      await destSvc.closeArchive();

      // 1. Same photo with different details (same DocumentID, different caption/bytes).
      const sharedDocId = `xmp.did:${crypto.randomUUID()}`;
      const srcSamePhoto = path.join(srcRoot, '2025', 'drift_40x30cm', 'drift_40x30cm_web_crop.jpg');
      const dstSamePhoto = path.join(destRoot, '2025', 'drift_40x30cm', 'drift_40x30cm_web_crop.jpg');
      await createSyntheticImage(srcSamePhoto, 200, 150, 21, 'jpeg');
      await createSyntheticImage(dstSamePhoto, 200, 150, 21, 'jpeg');
      await writeEmbeddedMetadata(
        exiftool,
        srcSamePhoto,
        makeArtworkMeta({ invNo: generateArtworkInvNo('2025'), title: 'Drift', creator: 'Alex Novak', docId: sharedDocId, credit: 'Credit A' }),
      );
      await writeEmbeddedMetadata(
        exiftool,
        dstSamePhoto,
        makeArtworkMeta({ invNo: generateArtworkInvNo('2025'), title: 'Drift', creator: 'Mira Valen', docId: sharedDocId, credit: 'Credit B' }),
      );
      const dstSamePhotoShaBefore = await hashFileStream(dstSamePhoto);

      // 2. Folder name clash (same title/folder name, different TEKA invNo — names NEVER join!).
      // Include a read-only `.heic` master linked by `DerivedFromFilePath` filename so we prove
      // the folder gets suffixed while filenames (and filename-based master linking) stay intact.
      const srcClash = path.join(srcRoot, '2025', 'study_40x30cm', 'study_40x30cm_web_crop.jpg');
      const srcClashMaster = path.join(
        srcRoot,
        '2025',
        'study_40x30cm',
        'study_40x30cm_master',
        'study_40x30cm_master_crop.heic',
      );
      const dstClash = path.join(destRoot, '2025', 'study_40x30cm', 'study_40x30cm_web_crop.jpg');
      await createSyntheticImage(srcClash, 200, 150, 31, 'jpeg');
      fs.mkdirSync(path.dirname(srcClashMaster), { recursive: true });
      fs.writeFileSync(srcClashMaster, Buffer.from('SYNTHETIC-READONLY-HEIC-MASTER'));
      await createSyntheticImage(dstClash, 200, 150, 32, 'jpeg');
      await writeEmbeddedMetadata(exiftool, srcClash, {
        ...makeArtworkMeta({ invNo: generateArtworkInvNo('2025'), title: 'Study', creator: 'Alex Novak' }),
        derivedFrom: {
          documentId: null,
          instanceId: null,
          originalDocumentId: null,
          filePath: 'study_40x30cm_master_crop.heic',
        },
      });
      await writeEmbeddedMetadata(
        exiftool,
        dstClash,
        makeArtworkMeta({ invNo: generateArtworkInvNo('2025'), title: 'Study', creator: 'Mira Valen' }),
      );

      // 3. Matching TEKA-generated invNo joins the existing destination work folder.
      const sharedTekaInv = generateArtworkInvNo('2025');
      const srcJoin = path.join(srcRoot, '2025', 'harbour_40x30cm', 'harbour_40x30cm_web_detail_01.jpg');
      const dstJoin = path.join(destRoot, '2025', 'harbour_40x30cm', 'harbour_40x30cm_web_crop.jpg');
      await createSyntheticImage(srcJoin, 200, 150, 41, 'jpeg');
      await createSyntheticImage(dstJoin, 200, 150, 42, 'jpeg');
      await writeEmbeddedMetadata(
        exiftool,
        srcJoin,
        makeArtworkMeta({ invNo: sharedTekaInv, title: 'Harbour', creator: 'Alex Novak', shotVariant: 'detail' }),
      );
      await writeEmbeddedMetadata(
        exiftool,
        dstJoin,
        makeArtworkMeta({ invNo: sharedTekaInv, title: 'Harbour', creator: 'Alex Novak', shotVariant: 'crop' }),
      );

      // 4. Matching hand-typed work number "001" NEVER merges — skipped & listed in needs_decision.
      const srcManual = path.join(srcRoot, '2025', 'vessel_40x30cm', 'vessel_40x30cm_web_crop.jpg');
      const dstManual = path.join(destRoot, '2025', 'other-vessel_40x30cm', 'other-vessel_40x30cm_web_crop.jpg');
      await createSyntheticImage(srcManual, 200, 150, 51, 'jpeg');
      await createSyntheticImage(dstManual, 200, 150, 52, 'jpeg');
      await writeEmbeddedMetadata(
        exiftool,
        srcManual,
        makeArtworkMeta({ invNo: '001', title: 'Vessel', creator: 'Alex Novak' }),
      );
      await writeEmbeddedMetadata(
        exiftool,
        dstManual,
        makeArtworkMeta({ invNo: '001', title: 'Other Vessel', creator: 'Mira Valen' }),
      );

      await sourceSvc.rescanArchive();
      const allKeys = sourceSvc.listStacks({}).map((s) => s.shotKey);
      const plan = await sourceSvc.planCopyToVault({ shotKeys: allKeys }, destRoot);

      const samePhotoShot = plan.shots.find((s) => s.displayTitle === 'Drift')!;
      expect(samePhotoShot.status).toBe('needs_decision');
      expect(samePhotoShot.decisionReason).toBe('same_photo_different_details');

      const manualShot = plan.shots.find((s) => s.displayTitle === 'Vessel')!;
      expect(manualShot.status).toBe('needs_decision');
      expect(manualShot.decisionReason).toBe('ambiguous_work_number');
      expect(manualShot.conflictingWorkNumber).toBe('001');

      const clashShot = plan.shots.find((s) => s.displayTitle === 'Study')!;
      expect(clashShot.status).toBe('new');
      expect(clashShot.folderSuffixed).toBe(true);
      expect(clashShot.destFolderRelative).toBe('2025/study_40x30cm-2');
      // Filenames themselves are NEVER suffixed.
      expect(clashShot.files.map((f) => f.destRelativePath).sort()).toEqual([
        '2025/study_40x30cm-2/study_40x30cm_master/study_40x30cm_master_crop.heic',
        '2025/study_40x30cm-2/study_40x30cm_web_crop.jpg',
      ]);

      const joinShot = plan.shots.find((s) => s.displayTitle === 'Harbour')!;
      expect(joinShot.status).toBe('new');
      expect(joinShot.joinedWorkInvNo).toBe(sharedTekaInv);
      expect(joinShot.destFolderRelative).toBe('2025/harbour_40x30cm');

      const result = await sourceSvc.executeCopyToVault(plan);
      expect(result.copiedShots).toBe(2);
      expect(result.skippedNeedsDecisionShots).toBe(2);

      // Same-photo destination file was NOT replaced.
      expect(await hashFileStream(dstSamePhoto)).toBe(dstSamePhotoShaBefore);
      // Suffixed clash files exist under suffixed folder with original filenames and stay grouped via DerivedFromFilePath.
      expect(fs.existsSync(path.join(destRoot, '2025', 'study_40x30cm-2', 'study_40x30cm_web_crop.jpg'))).toBe(true);
      expect(
        fs.existsSync(
          path.join(destRoot, '2025', 'study_40x30cm-2', 'study_40x30cm_master', 'study_40x30cm_master_crop.heic'),
        ),
      ).toBe(true);
      await destSvc.openArchive(destRoot);
      const suffixedStudy = destSvc
        .listStacks({})
        .find((s) => s.relativeFolderNfc === '2025/study_40x30cm-2')!;
      expect(suffixedStudy).toBeDefined();
      expect(suffixedStudy.files.map((f) => f.fileNameNfc).sort()).toEqual([
        'study_40x30cm_master_crop.heic',
        'study_40x30cm_web_crop.jpg',
      ]);
      // Joined file landed inside existing TEKA work folder.
      expect(fs.existsSync(path.join(destRoot, '2025', 'harbour_40x30cm', 'harbour_40x30cm_web_detail_01.jpg'))).toBe(true);
      // Hand-typed "001" work was NOT copied.
      expect(fs.existsSync(path.join(destRoot, '2025', 'vessel_40x30cm'))).toBe(false);
    } finally {
      await sourceSvc.closeArchive();
      await destSvc.closeArchive();
      await exiftool.close();
    }
  });

  it('recovers cleanly from simulated crashes at mid_staging, mid_committing (resume & rollback), after_commit_before_presentation, and after_presentation_before_origin_complete', async () => {
    const sb = makeSandbox();
    const exiftool = new PersistentExifToolEngine();
    const srcSvc = sb.makeService(exiftool);
    const dstSvc = sb.makeService(exiftool);

    try {
      const srcRoot = (
        await srcSvc.createVault({
          parentFolder: sb.vaultsRoot,
          name: { firstName: 'Alex', secondName: '', surname: 'Novak', pseudonym: '' },
          role: 'artist',
        })
      ).vault.path;
      const srcVaultId = readVaultId(srcRoot)!;

      const invNo = generateArtworkInvNo('2025');
      const webPath = path.join(srcRoot, '2025', 'meadow_40x30cm', 'meadow_40x30cm_web_crop.jpg');
      const masterPath = path.join(
        srcRoot,
        '2025',
        'meadow_40x30cm',
        'meadow_40x30cm_master',
        'meadow_40x30cm_master_crop.tif',
      );
      await createSyntheticImage(webPath, 200, 150, 61, 'jpeg');
      await createSyntheticImage(masterPath, 400, 300, 61, 'tiff');
      await writeEmbeddedMetadata(exiftool, webPath, makeArtworkMeta({ invNo, title: 'Meadow', creator: 'Alex Novak' }));
      await writeEmbeddedMetadata(exiftool, masterPath, makeArtworkMeta({ invNo, title: 'Meadow', creator: 'Alex Novak' }));

      await srcSvc.rescanArchive();
      const srcStacks = srcSvc.listStacks({});
      const allSrcFiles = srcStacks.flatMap((s) => s.files);
      const webFile = allSrcFiles.find((f) => f.imageRole === 'web')!;
      saveShotCover(srcRoot, allSrcFiles, srcStacks[0].files, webFile);
      saveShotOrders(srcRoot, allSrcFiles, [{ files: srcStacks[0].files, order: 1 }]);

      // 1. mid_staging
      const dstStagingRoot = (
        await dstSvc.createVault({
          parentFolder: sb.vaultsRoot,
          name: { firstName: 'Vault', secondName: '', surname: 'One', pseudonym: '' },
          role: 'artist',
        })
      ).vault.path;
      await dstSvc.closeArchive();
      const plan1 = await srcSvc.planCopyToVault({ shotKeys: [srcStacks[0].shotKey] }, dstStagingRoot);
      await expect(
        executeCopyToVault(plan1, { platform: sb.platform, exiftool, simulateCrashAt: 'mid_staging' }),
      ).rejects.toThrow('SIMULATED_CRASH_MID_STAGING');
      expect(fs.existsSync(path.join(dstStagingRoot, '2025', 'meadow_40x30cm'))).toBe(false);
      expect(fs.existsSync(webPath)).toBe(true);

      // 2. mid_committing -> RESUME
      const dstResumeRoot = (
        await dstSvc.createVault({
          parentFolder: sb.vaultsRoot,
          name: { firstName: 'Vault', secondName: '', surname: 'Two', pseudonym: '' },
          role: 'artist',
        })
      ).vault.path;
      await dstSvc.closeArchive();
      const plan2 = await srcSvc.planCopyToVault({ shotKeys: [srcStacks[0].shotKey] }, dstResumeRoot);
      await expect(
        executeCopyToVault(plan2, { platform: sb.platform, exiftool, simulateCrashAt: 'mid_committing' }),
      ).rejects.toThrow('SIMULATED_CRASH_MID_COMMITTING');
      await dstSvc.openArchive(dstResumeRoot);
      const pendingResume = dstSvc.listPendingRecoveryTransactions();
      expect(pendingResume).toHaveLength(1);
      await dstSvc.recoverTransaction(pendingResume[0].txId, 'resume');
      expect(dstSvc.listStacks({})).toHaveLength(1);
      expect(dstSvc.listStacks({})[0].files).toHaveLength(2);
      expect(readVaultOriginFile(dstResumeRoot, srcVaultId)?.transfers[0].state).toBe('completed');
      expect(readPresentation(dstResumeRoot).some((p) => p.order === 1)).toBe(true);
      await dstSvc.closeArchive();

      // 3. mid_committing -> ROLLBACK
      const dstRollbackRoot = (
        await dstSvc.createVault({
          parentFolder: sb.vaultsRoot,
          name: { firstName: 'Vault', secondName: '', surname: 'Three', pseudonym: '' },
          role: 'artist',
        })
      ).vault.path;
      await dstSvc.closeArchive();
      const plan3 = await srcSvc.planCopyToVault({ shotKeys: [srcStacks[0].shotKey] }, dstRollbackRoot);
      await expect(
        executeCopyToVault(plan3, { platform: sb.platform, exiftool, simulateCrashAt: 'mid_committing' }),
      ).rejects.toThrow('SIMULATED_CRASH_MID_COMMITTING');
      await dstSvc.openArchive(dstRollbackRoot);
      const pendingRollback = dstSvc.listPendingRecoveryTransactions();
      expect(pendingRollback).toHaveLength(1);
      await dstSvc.recoverTransaction(pendingRollback[0].txId, 'rollback');
      expect(dstSvc.listStacks({})).toHaveLength(0);
      expect(readVaultOriginFile(dstRollbackRoot, srcVaultId)?.transfers[0].state).toBe('rolled_back');
      expect(fs.existsSync(webPath) && fs.existsSync(masterPath)).toBe(true);
      await dstSvc.closeArchive();

      // 4. after_commit_before_presentation -> reopen heals presentation + origin
      const dstAfterCommitRoot = (
        await dstSvc.createVault({
          parentFolder: sb.vaultsRoot,
          name: { firstName: 'Vault', secondName: '', surname: 'Four', pseudonym: '' },
          role: 'artist',
        })
      ).vault.path;
      await dstSvc.closeArchive();
      const plan4 = await srcSvc.planCopyToVault({ shotKeys: [srcStacks[0].shotKey] }, dstAfterCommitRoot);
      await expect(
        executeCopyToVault(plan4, {
          platform: sb.platform,
          exiftool,
          simulateCrashAt: 'after_commit_before_presentation',
        }),
      ).rejects.toThrow('SIMULATED_CRASH_AFTER_COMMIT_BEFORE_PRESENTATION');
      await dstSvc.openArchive(dstAfterCommitRoot);
      expect(readVaultOriginFile(dstAfterCommitRoot, srcVaultId)?.transfers[0].state).toBe('completed');
      expect(readPresentation(dstAfterCommitRoot).some((p) => p.order === 1)).toBe(true);
      await dstSvc.closeArchive();

      // 5. after_presentation_before_origin_complete -> reopen heals origin idempotently
      const dstAfterPresRoot = (
        await dstSvc.createVault({
          parentFolder: sb.vaultsRoot,
          name: { firstName: 'Vault', secondName: '', surname: 'Five', pseudonym: '' },
          role: 'artist',
        })
      ).vault.path;
      await dstSvc.closeArchive();
      const plan5 = await srcSvc.planCopyToVault({ shotKeys: [srcStacks[0].shotKey] }, dstAfterPresRoot);
      await expect(
        executeCopyToVault(plan5, {
          platform: sb.platform,
          exiftool,
          simulateCrashAt: 'after_presentation_before_origin_complete',
        }),
      ).rejects.toThrow('SIMULATED_CRASH_AFTER_PRESENTATION_BEFORE_ORIGIN_COMPLETE');
      await dstSvc.openArchive(dstAfterPresRoot);
      expect(readVaultOriginFile(dstAfterPresRoot, srcVaultId)?.transfers[0].state).toBe('completed');
      const healedPres = readPresentation(dstAfterPresRoot);
      expect(healedPres.filter((p) => p.order === 1)).toHaveLength(2);
      expect(new Set(healedPres.map((p) => p.file)).size).toBe(healedPres.length);
    } finally {
      await srcSvc.closeArchive();
      await dstSvc.closeArchive();
      await exiftool.close();
    }
  });

  it('keeps copied works out of Me, Portfolio, and Website Kit in a curator destination vault while preserving artist credits', async () => {
    const sb = makeSandbox();
    const exiftool = new PersistentExifToolEngine();
    const artistSvc = sb.makeService(exiftool);
    const curatorSvc = sb.makeService(exiftool);

    try {
      const artistRoot = (
        await artistSvc.createVault({
          parentFolder: sb.vaultsRoot,
          name: { firstName: 'Alex', secondName: '', surname: 'Novak', pseudonym: '' },
          role: 'artist',
        })
      ).vault.path;

      const invNo = generateArtworkInvNo('2025');
      const imgPath = path.join(artistRoot, '2025', 'field-note_40x30cm', 'field-note_40x30cm_web_crop.jpg');
      await createSyntheticImage(imgPath, 240, 180, 71, 'jpeg');
      await writeEmbeddedMetadata(
        exiftool,
        imgPath,
        makeArtworkMeta({
          invNo,
          title: 'Field Note',
          creator: 'Alex Novak',
          destinations: ['portfolio', 'website'],
        }),
      );

      // Exhibition view where source artist vault marked Alex Novak as isSelf: true.
      const viewPath = path.join(artistRoot, '2025', '25_example-gallery_field', '25_field_install_01_web.jpg');
      await createSyntheticImage(viewPath, 240, 180, 72, 'jpeg');
      await writeEmbeddedMetadata(exiftool, viewPath, {
        assetType: 'view',
        shotVariant: 'install',
        artworks: [
          {
            invNo,
            title: 'Field Note',
            creator: 'Alex Novak',
            creators: ['Alex Novak'],
            year: '2025',
            medium: 'Oil on canvas',
            heightCm: 40,
            widthCm: 30,
            depthCm: null,
            dimensionsRaw: '40 × 30 cm',
            copyright: '© Alex Novak, 2025',
          },
        ],
        eventTitle: 'Field',
        eventYear: '2025',
        eventKind: 'gallery',
        eventParticipants: [{ name: 'Alex Novak', isSelf: true }],
        showKind: 'solo',
        venue: 'Example Gallery',
        city: 'Warsaw',
        country: 'Poland',
        curator: ['Soren Lind'],
        photographer: 'Example Studio',
        credit: '© Alex Novak',
        copyright: '© Alex Novak, 2025',
        destinations: ['portfolio', 'website'],
        autoGeneratedJpeg: false,
        captionExtra: null,
        documentId: `xmp.did:${crypto.randomUUID()}`,
        instanceId: `xmp.iid:${crypto.randomUUID()}`,
      });

      await artistSvc.rescanArchive();

      const curatorRoot = (
        await curatorSvc.createVault({
          parentFolder: sb.vaultsRoot,
          name: { firstName: 'Soren', secondName: '', surname: 'Lind', pseudonym: '' },
          displayName: 'Soren Lind',
          role: 'curator',
        })
      ).vault.path;
      await curatorSvc.closeArchive();

      const plan = await planCopyToVault({
        sourceVaultRoot: artistRoot,
        destVaultRoot: curatorRoot,
        selection: { shotKeys: artistSvc.listStacks({}).map((s) => s.shotKey) },
        platform: sb.platform,
        exiftool,
        sourceStacks: artistSvc.listStacks({}),
      });
      expect(plan.destVault.role).toBe('curator');
      expect(plan.counts.newShots).toBe(2);

      await executeCopyToVault(plan, { platform: sb.platform, exiftool });
      await curatorSvc.openArchive(curatorRoot);

      // Works stay visible in the archive credited to Alex Novak.
      const curatorArtworks = curatorSvc.listArtworks();
      expect(curatorArtworks).toHaveLength(1);
      expect(curatorArtworks[0].creator).toBe('Alex Novak');

      // Alex Novak is NOT marked "Me" (isSelf: false), and curator has 0 own works.
      const people = curatorSvc.listPeople();
      const alex = people.find((p) => p.name === 'Alex Novak')!;
      const soren = people.find((p) => p.name === 'Soren Lind')!;
      expect(alex.isSelf).toBe(false);
      expect(alex.artworkCount).toBe(1);
      expect(soren.isSelf).toBe(true);
      expect(soren.artworkCount).toBe(0);

      // Absent from curator Portfolio and Website Kit even though files carry dest:portfolio & dest:website.
      const catalogueInput = await collectCatalogueInput(curatorSvc, curatorRoot);
      expect(catalogueInput.artworks).toHaveLength(0);
      expect(catalogueInput.stacks).toHaveLength(0);

      const portfolioSnap = buildPortfolioSnapshot({
        ...catalogueInput,
        destination: 'portfolio',
      });
      expect(portfolioSnap.works).toHaveLength(0);

      const websiteSnap = buildPortfolioSnapshot({
        ...catalogueInput,
        destination: 'website',
      });
      expect(websiteSnap.works).toHaveLength(0);
      expect(planWebsiteKit(websiteSnap).images).toHaveLength(0);
    } finally {
      await artistSvc.closeArchive();
      await curatorSvc.closeArchive();
      await exiftool.close();
    }
  });
});
