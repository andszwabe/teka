import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createTaskProgressEmitter, type TaskProgress } from '../../shared/progress';
import type {
  CopyChoiceSummary,
  CopyRenumber,
  CopyToVaultPlan,
  CopyToVaultResult,
  OriginCopiedFileRecord,
} from '../../shared/transfer';
import type { DualLayerMetadata } from '../../shared/types';
import { CacheDb } from '../db/database';
import { openVaultOps } from '../db/ops-db';
import { resolveArchiveCachePaths } from '../db/paths';
import { hashFileStream, hashImageData } from '../identity';
import type { ExifToolEngine } from '../metadata/exiftool-adapter';
import { parseDualLayerMetadata } from '../metadata/reader';
import { verifyStagedMetadataFile } from '../metadata/write-verify';
import type { PlatformAdapter } from '../platform/types';
import { readVaultSecondLanguage } from '../profile/vault-profile';
import { classifyMediaFamily, isWritableMetadataExtension } from '../scanner/classify';
import { scanArchiveDirectory } from '../scanner/scanner';
import { DiskSpaceNeeds, METADATA_GROWTH_BYTES } from '../transactions/disk-space';
import { WalTransactionEngine, type TxOpInput } from '../transactions/tx-engine';
import { loadShotPresentation, mergeTransferredPresentation } from '../vault/presentation';
import { readVaultId } from '../vault/vault-id';
import {
  formatTransferTxType,
  updateOriginTransferState,
  upsertOriginTransfer,
} from './origins';

export type TransferCrashPoint =
  | 'mid_staging'
  | 'mid_committing'
  | 'after_commit_before_presentation'
  | 'after_presentation_before_origin_complete';

export interface ExecuteCopyToVaultOptions {
  platform: PlatformAdapter;
  exiftool: ExifToolEngine;
  onProgress?: (progress: TaskProgress) => void;
  /** Refresh the destination vault's disposable index after copying. Defaults to true. */
  rescanDestination?: boolean;
  /** Test-only hook simulating abrupt termination at each phase boundary. */
  simulateCrashAt?: TransferCrashPoint;
  /** Test-only hook passed through to `WalTransactionEngine.execute`. */
  simulateCrashAfterOpIndex?: number;
}

async function fsyncFile(filePath: string): Promise<void> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

const ARTWORK_TAG = 'XMP-iptcExt:ArtworkOrObject';

/**
 * Changes work numbers inside a staged copy, keeping every other detail of each work, and checks
 * that the pixels did not change. Returns the file to commit.
 */
async function renumberStagedCopy(
  stagedPath: string,
  renumber: readonly CopyRenumber[],
  exiftool: ExifToolEngine,
): Promise<string> {
  const raw = (await exiftool.readRawTags(stagedPath))[ARTWORK_TAG];
  const entries = (Array.isArray(raw) ? raw : raw ? [raw] : []) as Array<Record<string, unknown>>;
  let changed = false;
  const next = entries.map((entry) => {
    const hit = renumber.find((r) => r.from === String(entry.AOSourceInvNo ?? '').trim());
    if (!hit) return entry;
    changed = true;
    return { ...entry, AOSourceInvNo: hit.to };
  });
  if (!changed) return stagedPath;

  const ext = path.extname(stagedPath);
  const outPath = `${stagedPath.slice(0, -ext.length)}.renumbered${ext}`;
  await exiftool.writeMetadataToStaging(
    stagedPath,
    outPath,
    [],
    { [ARTWORK_TAG]: next },
    { stampIptcDigest: true },
  );
  await verifyStagedMetadataFile({
    stagedPath: outPath,
    originalPath: stagedPath,
    exiftool,
    stampIptcDigest: true,
    expectedRawTags: { [ARTWORK_TAG]: next },
  });
  const family = classifyMediaFamily(ext.toLowerCase(), false);
  if ((await hashImageData(outPath, family)) !== (await hashImageData(stagedPath, family))) {
    throw new Error(
      `“${path.basename(stagedPath)}” could not be given a new work number safely. Nothing was copied.`,
    );
  }
  await fsyncFile(outPath);
  return outPath;
}

function summarizeChoices(plan: CopyToVaultPlan): CopyChoiceSummary {
  const renumbered = new Map<string, CopyRenumber>();
  for (const file of plan.shots.flatMap((shot) => shot.files)) {
    for (const r of file.renumber ?? []) renumbered.set(`${r.from}\n${r.to}`, r);
  }
  return {
    sameWork: plan.shots.filter((s) => s.choice === 'same_work').length,
    keptSeparate: plan.shots.filter((s) => s.choice === 'keep_separate').length,
    skipped: plan.shots.filter((s) => s.clash && (!s.choice || s.choice === 'skip')).length,
    renumbered: [...renumbered.values()],
  };
}

/**
 * Refreshes a destination vault's disposable `index.sqlite` without modifying `preferences.json`
 * or switching the currently open vault.
 */
export async function refreshDestinationVaultIndex(
  destVaultRoot: string,
  platform: PlatformAdapter,
  exiftool: ExifToolEngine,
): Promise<void> {
  const vaultRoot = path.resolve(destVaultRoot);
  const vaultId = readVaultId(vaultRoot);
  if (!vaultId) return;
  const paths = resolveArchiveCachePaths(platform.getCacheBaseDir(), vaultRoot, {
    dataBaseDir: platform.getDataBaseDir(),
    vaultId,
  });
  const db = new CacheDb(paths.dbPath, paths.archiveCacheDir);
  try {
    const before = db.getAllFiles();
    const prevByPath = new Map(
      before.map((f) => [
        f.canonicalNfcPath,
        {
          stDev: f.stDev,
          stIno: f.stIno,
          stSize: f.stSize,
          stMtimeMs: f.stMtimeMs,
          headTailHash: f.headTailHash,
          imageDataHash: f.imageDataHash,
          pixelWidth: f.pixelWidth ?? null,
          pixelHeight: f.pixelHeight ?? null,
          metadataJson: f.metadataJson,
        },
      ]),
    );
    const scanned = await scanArchiveDirectory(vaultRoot, platform, undefined, {
      existingFilesByPath: prevByPath,
    });
    const toRead = scanned.filter((f) => {
      if (f.isDataless || !isWritableMetadataExtension(f.extension)) return false;
      const prev = prevByPath.get(f.canonicalNfcPath);
      if (!prev || prev.metadataJson === null) return true;
      return (
        prev.stSize !== f.stSize ||
        prev.stMtimeMs !== f.stMtimeMs ||
        (f.headTailHash !== null && prev.headTailHash !== f.headTailHash)
      );
    });
    const parsedMetadataByPath = new Map<string, DualLayerMetadata>();
    if (toRead.length > 0) {
      const secondLanguage = readVaultSecondLanguage(vaultRoot);
      const tagMap = await exiftool.readRawTagsBatch(toRead.map((f) => f.rawFsPath));
      for (const file of toRead) {
        const rawTags = tagMap.get(path.resolve(file.rawFsPath));
        if (!rawTags) continue;
        parsedMetadataByPath.set(
          file.canonicalNfcPath,
          parseDualLayerMetadata(rawTags, { secondLanguage }),
        );
      }
    }
    db.syncScannedFiles(scanned, parsedMetadataByPath);
    const after = db.getAllFiles();
    const { orderByFileId } = loadShotPresentation(vaultRoot, before, after);
    db.setStackOrders(orderByFileId);
    db.setMeta('last_scan_at', String(Date.now()));
  } finally {
    db.close();
  }
}

/**
 * Copies the planned shots byte-for-byte into the destination vault using the destination's own
 * WAL transaction log, atomic origin record, and idempotent `presentation.json` merge.
 * The source vault is never modified.
 */
export async function executeCopyToVault(
  plan: CopyToVaultPlan,
  options: ExecuteCopyToVaultOptions,
): Promise<CopyToVaultResult> {
  const { platform, exiftool } = options;
  const newShots = plan.shots.filter((shot) => shot.status === 'new');
  const filesToCopy = newShots.flatMap((shot) =>
    shot.files.filter((file) => file.status === 'copy' && file.destAbsPath && file.destRelativePath),
  );
  const transferId = `tr-${crypto.randomUUID()}`;

  if (filesToCopy.length === 0) {
    return {
      transferId,
      txId: null,
      copiedShots: 0,
      copiedFiles: 0,
      skippedAlreadyThereShots: plan.counts.alreadyThereShots,
      skippedNeedsDecisionShots: plan.counts.needsDecisionShots,
      originFilePath: null,
      destVaultId: plan.destVault.id,
      destVaultLabel: plan.destVault.label,
      choices: summarizeChoices(plan),
    };
  }

  // Confirm source vault identity (read-only check).
  const liveSourceId = readVaultId(plan.sourceVault.root);
  if (liveSourceId !== plan.sourceVault.id) {
    throw new Error('The source vault folder changed before copying started. Nothing was copied.');
  }

  const { ops, paths, guard } = openVaultOps(platform, plan.destVault.root);
  const transferStagingDir = path.join(paths.stagingRootDir, `transfer-${transferId}`);
  const txEngine = new WalTransactionEngine({
    ops,
    platform,
    exiftool,
    stagingRootDir: paths.stagingRootDir,
    backupRootDir: paths.backupRootDir,
    vaultRoot: plan.destVault.root,
    guard,
  });

  let originFilePath: string | null = null;
  let txId: string;
  let committed = false;

  try {
    if (guard.vaultId !== plan.destVault.id) {
      throw new Error(
        'The destination vault folder changed before copying started. Nothing was copied.',
      );
    }
    ops.assertNoUnresolvedRecord();
    await guard.assertWritable();
    if (txEngine.listPendingRecoveryTransactions().length > 0) {
      throw new Error(
        `“${plan.destVault.label}” has an unfinished save. Open that vault and finish or undo it before copying files into it.`,
      );
    }

    // Disk-space pre-flight for staging copies and cross-volume commits.
    await fs.promises.mkdir(paths.stagingRootDir, { recursive: true });
    const space = new DiskSpaceNeeds();
    space.addWrite(paths.stagingRootDir, 0, 'cache');
    for (const file of filesToCopy) {
      // Changing a work number briefly needs a second staged copy.
      const size = file.renumber ? file.stSize + METADATA_GROWTH_BYTES : file.stSize;
      space.addWrite(paths.stagingRootDir, file.renumber ? file.stSize + size : size, 'cache');
      space.addMove(paths.stagingRootDir, path.dirname(file.destAbsPath!), size);
    }
    await space.assertAvailable('Copy to vault aborted');

    const progress = createTaskProgressEmitter('copy', filesToCopy.length, options.onProgress);

    // Phase 1: Copy bytes to local cache staging and verify SHA-256 before touching destination.
    await fs.promises.mkdir(transferStagingDir, { recursive: true });
    const commitOps: TxOpInput[] = [];
    const originFiles: OriginCopiedFileRecord[] = [];
    let stagedCount = 0;

    for (let idx = 0; idx < filesToCopy.length; idx++) {
      if (
        options.simulateCrashAt === 'mid_staging' &&
        idx === Math.floor(filesToCopy.length / 2)
      ) {
        throw new Error('SIMULATED_CRASH_MID_STAGING');
      }
      const file = filesToCopy[idx];
      const srcStat = await platform.statEntry(file.sourceAbsPath);
      if (srcStat.isDataless) {
        throw new Error(
          `“${file.fileNameNfc}” is stored in the cloud and not downloaded yet. Nothing was copied.`,
        );
      }
      if (fs.existsSync(file.destAbsPath!)) {
        throw new Error(
          `A file already exists at “${file.destRelativePath}” in “${plan.destVault.label}”. Refresh the preview and try again.`,
        );
      }
      const stagedPath = path.join(transferStagingDir, `${idx}-${file.fileNameNfc}`);
      await fs.promises.copyFile(file.sourceAbsPath, stagedPath);
      await fsyncFile(stagedPath);

      const stagedSha = await hashFileStream(stagedPath);
      if (file.sourceSha256 && stagedSha !== file.sourceSha256) {
        throw new Error(
          `“${file.fileNameNfc}” changed while copying. Nothing was written to the destination vault.`,
        );
      }

      const commitPath = file.renumber
        ? await renumberStagedCopy(stagedPath, file.renumber, exiftool)
        : stagedPath;

      commitOps.push({
        opType: 'commit_staged',
        sourcePath: file.sourceAbsPath,
        targetPath: file.destAbsPath!,
        stagingPath: commitPath,
      });
      originFiles.push({
        sourceRelativePath: file.sourceRelativePath,
        destRelativePath: file.destRelativePath!,
        documentId: file.documentId,
        originalDocumentId: file.originalDocumentId,
        imageDataHash: file.imageDataHash,
        fileSha256: commitPath === stagedPath ? stagedSha : await hashFileStream(commitPath),
        artworkInvNos: file.artworkInvNos,
        creators: file.creators,
        ...(file.renumber ? { renumbered: file.renumber } : {}),
        ...(file.sharesIdentity ? { sharesIdentity: true } : {}),
      });
      stagedCount += 1;
      progress.tick(stagedCount, 'Preparing files to copy');
    }

    // Record durable in-progress origin entry before committing files to the destination vault.
    originFilePath = upsertOriginTransfer(plan.destVault.root, {
      transferId,
      txId: null,
      state: 'in_progress',
      startedAt: new Date().toISOString(),
      sourceVaultId: plan.sourceVault.id,
      sourceVaultLabel: plan.sourceVault.label,
      sourceVaultRole: plan.sourceVault.role,
      files: originFiles,
      choices: summarizeChoices(plan),
      ...(plan.presentationEntries.length > 0
        ? { pendingPresentation: plan.presentationEntries }
        : {}),
    });

    // Phase 2: Commit staged files atomically via the destination vault's WAL engine.
    const txType = formatTransferTxType(plan.sourceVault.id, transferId);
    const txRes = await txEngine.execute(txType, commitOps, {
      simulateCrashAt:
        options.simulateCrashAt === 'mid_committing' ? 'mid_committing' : undefined,
      simulateCrashAfterOpIndex: options.simulateCrashAfterOpIndex,
    });
    txId = txRes.txId;
    committed = true;

    if (options.simulateCrashAt === 'after_commit_before_presentation') {
      throw new Error('SIMULATED_CRASH_AFTER_COMMIT_BEFORE_PRESENTATION');
    }

    if (plan.presentationEntries.length > 0) {
      mergeTransferredPresentation(plan.destVault.root, plan.presentationEntries);
    }

    if (options.simulateCrashAt === 'after_presentation_before_origin_complete') {
      throw new Error('SIMULATED_CRASH_AFTER_PRESENTATION_BEFORE_ORIGIN_COMPLETE');
    }

    updateOriginTransferState(plan.destVault.root, plan.sourceVault.id, transferId, {
      state: 'completed',
      txId,
      completedAt: new Date().toISOString(),
    });
    progress.finish(filesToCopy.length, 'Copied to destination vault');
  } catch (err) {
    // If staging failed before WAL commit started, mark the origin record failed if it was written.
    if (!committed && originFilePath && txEngine.listPendingRecoveryTransactions().length === 0) {
      try {
        updateOriginTransferState(plan.destVault.root, plan.sourceVault.id, transferId, {
          state: 'failed',
          completedAt: new Date().toISOString(),
        });
      } catch {
        // Keep the original error as primary.
      }
    }
    throw err;
  } finally {
    // Keep staged bytes if an interrupted COMMITTING transaction still needs them for Resume.
    if (!txEngine.isStagingInUse(transferStagingDir)) {
      await fs.promises.rm(transferStagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
    ops.close();
  }

  if (options.rescanDestination !== false) {
    await refreshDestinationVaultIndex(plan.destVault.root, platform, exiftool);
  }

  return {
    transferId,
    txId,
    copiedShots: newShots.length,
    copiedFiles: filesToCopy.length,
    skippedAlreadyThereShots: plan.counts.alreadyThereShots,
    skippedNeedsDecisionShots: plan.counts.needsDecisionShots,
    originFilePath,
    destVaultId: plan.destVault.id,
    destVaultLabel: plan.destVault.label,
    choices: summarizeChoices(plan),
  };
}
