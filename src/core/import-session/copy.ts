import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  copyProgressToTask,
  type TaskProgressSink,
} from '../../shared/progress';
import {
  appendSessionLog,
  convertUnwritableDeliveryToJpeg,
  planDoorDelivery,
  type DoorLogEntry,
} from '../ingest/door-conversion';
import { collectDelivery, type StackFile } from '../ingest/stacking';
import { toNfc } from '../naming/unicode';
import { createDefaultPlatformAdapter } from '../platform';
import { ensureDirInVault, guardVaultFolder, VaultLinkError } from '../vault/root-guard';
import { assertFilesLocal, cloudOnlyRefusal } from './cloud-only';
import { resolveDeliveryRoot } from './probe';
import { buildSessionProvenance, collectSessionFiles } from './provenance';
import {
  getSessionWithContext,
  recordCompletedCopy,
  recordPlacedEditedFiles,
  sessionSubfolder,
} from './service';
import { ImportRefusalError } from './types';

/**
 * The only writer before the archive (spec §5): stream the source, fingerprint it in the same pass,
 * place it under the session, read it back once and compare. The source is never modified, moved or
 * deleted; a refusal never rolls back files that already verified.
 */

export type CopyProgressPhase =
  | 'preparing'
  | 'reading'
  | 'copying'
  | 'verifying'
  | 'matching';

export interface CopyProgress {
  phase: CopyProgressPhase;
  done: number;
  total: number;
  label?: string;
}

export interface PlacedFile {
  /** Absolute path inside the session. */
  fsPath: string;
  /** POSIX path inside `raw/` or `edited/`; a collision gets `_02` on the stem. */
  relativePath: string;
  size: number;
  sha256: string;
}

export interface CopyResult {
  sessionDir: string;
  rawDir: string;
  editedDir: string;
  copiedCount: number;
  skippedCount: number;
  totalBytes: number;
  placed: PlacedFile[];
  convertedCount?: number;
  doorSkippedCount?: number;
  doorLog?: DoorLogEntry[];
  /**
   * `edit-first` and `edited/` still holds no exports: the session stops at `awaiting-edits`
   * (spec §4 branch A) instead of continuing to classify.
   */
  rawsAwaitingEdits: boolean;
  /** The D-98 sentence shown once the originals are placed; null when nothing is awaited. */
  notification: string | null;
}

const DELIVERY_FAMILIES: ReadonlySet<string> = new Set(['raw', 'raster', 'sidecar']);

async function hashFile(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

async function copyWithHash(
  sourcePath: string,
  destinationPath: string,
): Promise<{ sha256: string; size: number }> {
  const hash = crypto.createHash('sha256');
  let size = 0;
  const tap = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      size += chunk.length;
      callback(null, chunk);
    },
  });
  await pipeline(
    fs.createReadStream(sourcePath),
    tap,
    fs.createWriteStream(destinationPath, { flags: 'wx' }),
  );
  return { sha256: hash.digest('hex'), size };
}

async function isFile(filePath: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

function pathOf(relativePath: string, root: string): string {
  return path.join(root, ...relativePath.split('/'));
}

function editedRelativePosix(editedDir: string, fsPath: string): string | null {
  const resolvedRoot = path.resolve(editedDir);
  const resolvedFile = path.resolve(fsPath);
  const rel = path.relative(resolvedRoot, resolvedFile);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return toNfc(rel.split(path.sep).join('/'));
}

/** Does `edited/` hold any regular file, in any subfolder? Exports by the artist count. */
function hasAnyFile(root: string): boolean {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (hasAnyFile(fullPath)) return true;
    } else if (entry.isFile()) {
      return true;
    }
  }
  return false;
}

/**
 * The D-98 wording (spec §4 branch A step 2): the copy is done, here is the folder, and the card
 * keeps the originals until the editing is finished. It never says the card can be wiped.
 */
function awaitingEditsNotification(rawDir: string, editedDir: string): string {
  return (
    `The camera originals are copied to ${rawDir} and are byte-for-byte what the card holds. ` +
    `Open that folder, export from your editor into ${editedDir}, and press Resume when the export is done. ` +
    'Keep the original raw files on the SD card until the editing process is complete.'
  );
}

/** `_02` (then `_03`, …) on the stem, the one place a suffix is invented: placement, never the archive. */
function withSuffix(relativePath: string, ordinal: number): string {
  const slash = relativePath.lastIndexOf('/');
  const directory = slash >= 0 ? relativePath.slice(0, slash + 1) : '';
  const name = relativePath.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  return `${directory}${stem}_${String(ordinal).padStart(2, '0')}${extension}`;
}

/** The session's own media files: a resume compares with them, and matching fingerprints them. */
function sessionMediaPaths(...roots: string[]): string[] {
  return roots.flatMap((root) =>
    collectSessionFiles(root, ['raw', 'raster', 'sidecar']).map((file) => file.fsPath),
  );
}

function verifyFailure(sourcePath: string, placedPath: string): ImportRefusalError {
  return new ImportRefusalError(
    'COPY_VERIFY_FAILED',
    `The copy does not match its source: ${sourcePath} → ${placedPath}.`,
    ['Nothing was rolled back; inspect both files before deleting anything.'],
  );
}

function unreadableSource(filePath: string, error: unknown): ImportRefusalError {
  const detail = error instanceof Error ? error.message : String(error);
  return new ImportRefusalError(
    'SOURCE_UNREADABLE',
    `The source file at ${filePath} cannot be read: ${detail}.`,
    ['Check that the delivery is still connected, then run the copy again to resume.'],
  );
}

function compareByRelativePath(left: StackFile, right: StackFile): number {
  if (left.relativePath !== right.relativePath) {
    return left.relativePath < right.relativePath ? -1 : 1;
  }
  if (left.fsPath === right.fsPath) return 0;
  return left.fsPath < right.fsPath ? -1 : 1;
}

/**
 * The `.xmp` sidecars that belong to one of the camera originals: same folder and same name, written
 * as `foo.xmp` or `foo.CR3.xmp`.
 */
function sidecarsOfRaws(files: readonly StackFile[]): Set<StackFile> {
  const keyOf = (file: StackFile, name: string): string =>
    [...file.directorySegments, name].join('/').toLowerCase();
  const rawKeys = new Set<string>();
  for (const file of files) {
    if (file.family !== 'raw') continue;
    rawKeys.add(keyOf(file, file.stem));
    rawKeys.add(keyOf(file, file.name));
  }
  return new Set(
    files.filter((file) => file.family === 'sidecar' && rawKeys.has(keyOf(file, file.stem))),
  );
}

/** What a copy set out to place: the sorted delivery listing with sizes, as one digest. */
function deliveryFingerprint(files: readonly StackFile[]): string {
  const hash = crypto.createHash('sha256');
  for (const file of files) {
    hash.update(`${file.family}\0${file.relativePath}\0${file.size}\n`);
  }
  return hash.digest('hex');
}

export interface ConfirmImportOptions {
  onProgress?: (progress: CopyProgress) => void;
  /** The same work in the shared TaskProgress contract, ending on a finished 100% update. */
  onTaskProgress?: TaskProgressSink;
}

export async function confirmImport(
  importsRoot: string,
  sessionId: string,
  options: ConfirmImportOptions = {},
): Promise<CopyResult> {
  const { record, sessionDir } = getSessionWithContext(importsRoot, sessionId);
  const platform = createDefaultPlatformAdapter();
  // Its own guard: the copy also runs headlessly, with no vault open.
  const vaultRoot = path.dirname(path.resolve(importsRoot));
  const guard = guardVaultFolder(vaultRoot, { platform });
  const assertStillThere = async (): Promise<void> => {
    try {
      await guard?.assertWritable();
    } catch (error) {
      if (!(error instanceof VaultLinkError)) throw error;
      throw new VaultLinkError(
        error.state,
        'The vault folder went away during the copy. The source was not touched. Find the folder again, then continue this import.',
      );
    }
  };
  await guard?.assertWritable();
  const rawDir = sessionSubfolder(sessionDir, 'raw');
  const editedDir = sessionSubfolder(sessionDir, 'edited');
  const emitCopyProgress = (progress: CopyProgress): void => {
    options.onProgress?.(progress);
    options.onTaskProgress?.(copyProgressToTask(progress));
  };

  // Phase two of an edit-first resume: read exports already placed in `edited/` without touching
  // or re-probing `sourcePath` (the camera card may already be unmounted). Only a delivery that was
  // copied to the end may skip its source: files in `raw/` or `edited/` alone can be a partial copy.
  const copyCompleted = Boolean(record.completedCopy);
  if (record.rawsDecision === 'edit-first' && copyCompleted && hasAnyFile(editedDir)) {
    emitCopyProgress({
      phase: 'preparing',
      done: 0,
      total: 0,
      label: 'Reading edited exports…',
    });
    emitCopyProgress({
      phase: 'reading',
      done: 0,
      total: 0,
      label: 'Reading edited exports…',
    });
    let collectedEdited: StackFile[];
    try {
      collectedEdited = await collectDelivery(editedDir, platform);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new ImportRefusalError(
        'SOURCE_UNREADABLE',
        `The edited folder at ${editedDir} cannot be read: ${detail}.`,
      );
    }
    const editedFiles = collectedEdited
      .filter((file) => DELIVERY_FAMILIES.has(file.family))
      .sort(compareByRelativePath);

    if (editedFiles.length > 0) {
      await assertFilesLocal(platform, sessionMediaPaths(rawDir, editedDir));

      const placed: PlacedFile[] = [];
      let totalBytes = 0;
      for (let index = 0; index < editedFiles.length; index += 1) {
        const file = editedFiles[index];
        const sha256 = await hashFile(file.fsPath);
        placed.push({
          fsPath: file.fsPath,
          relativePath: editedRelativePosix(editedDir, file.fsPath) ?? file.relativePath,
          size: file.size,
          sha256,
        });
        totalBytes += file.size;
        emitCopyProgress({
          phase: 'verifying',
          done: index + 1,
          total: editedFiles.length,
        });
      }

      // Do not call recordPlacedEditedFiles: artist exports in `edited/` are not TEKA copies.
      emitCopyProgress({ phase: 'matching', done: 0, total: 0 });
      try {
        await buildSessionProvenance(platform, record.id, sessionDir, (progress) =>
          emitCopyProgress({ phase: 'matching', done: progress.done, total: progress.total }),
        );
      } catch (error) {
        if (error instanceof ImportRefusalError) throw error;
        // Provenance is an enrichment of the plan; reading the exports itself is complete.
      }

      options.onTaskProgress?.({
        task: 'copy',
        done: placed.length,
        total: placed.length,
        label: 'Copy complete',
        finished: true,
      });

      return {
        sessionDir,
        rawDir,
        editedDir,
        copiedCount: 0,
        skippedCount: placed.length,
        totalBytes,
        placed,
        convertedCount: 0,
        doorSkippedCount: 0,
        doorLog: [],
        rawsAwaitingEdits: false,
        notification: null,
      };
    }

    if (hasAnyFile(rawDir)) {
      return {
        sessionDir,
        rawDir,
        editedDir,
        copiedCount: 0,
        skippedCount: 0,
        totalBytes: 0,
        placed: [],
        convertedCount: 0,
        doorSkippedCount: 0,
        doorLog: [],
        rawsAwaitingEdits: true,
        notification: awaitingEditsNotification(rawDir, editedDir),
      };
    }
  }

  if (!record.sourcePath) {
    throw new ImportRefusalError(
      'SOURCE_UNREADABLE',
      'No source has been chosen for this import session.',
    );
  }

  const sourcePath = record.sourcePath;
  const kind =
    record.sourceKind ?? (sourcePath.toLowerCase().endsWith('.zip') ? 'zip' : 'folder');
  emitCopyProgress({
    phase: 'preparing',
    done: 0,
    total: 0,
    label: 'Preparing delivery…',
  });
  let deliveryRoot: string;
  try {
    deliveryRoot = await resolveDeliveryRoot(sourcePath, kind, platform);
  } catch (error) {
    if (
      error instanceof ImportRefusalError &&
      (error.code === 'SOURCE_UNREADABLE' || error.code === 'FILE_CLOUD_ONLY') &&
      record.rawsDecision === 'edit-first' &&
      copyCompleted &&
      !hasAnyFile(editedDir) &&
      hasAnyFile(rawDir)
    ) {
      return {
        sessionDir,
        rawDir,
        editedDir,
        copiedCount: 0,
        skippedCount: 0,
        totalBytes: 0,
        placed: [],
        convertedCount: 0,
        doorSkippedCount: 0,
        doorLog: [],
        rawsAwaitingEdits: true,
        notification: awaitingEditsNotification(rawDir, editedDir),
      };
    }
    throw error;
  }

  emitCopyProgress({
    phase: 'reading',
    done: 0,
    total: 0,
    label: 'Reading delivery metadata…',
  });
  let collected: StackFile[];
  try {
    collected = await collectDelivery(deliveryRoot, platform);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ImportRefusalError('SOURCE_UNREADABLE', `The source at ${sourcePath} cannot be read: ${detail}.`);
  }

  const files = collected
    .filter((file) => DELIVERY_FAMILIES.has(file.family))
    .sort(compareByRelativePath);

  if (files.length === 0) {
    throw new ImportRefusalError(
      'SOURCE_EMPTY',
      `The source at ${sourcePath} contains no image files.`,
    );
  }

  // Spec §4 branch A: edit-first copies only the camera originals into `raw/`, with the sidecars an
  // external editor reads beside them, and creates an empty `edited/` for the artist's export. A delivery with no originals has nothing to wait for, so it
  // takes the ordinary copy instead of stopping forever at `awaiting-edits`.
  const raws = files.filter((file) => file.family === 'raw');
  const editFirst = record.rawsDecision === 'edit-first' && raws.length > 0;
  const rawSidecars = editFirst ? sidecarsOfRaws(files) : new Set<StackFile>();
  const filesToPlace = editFirst
    ? files.filter((file) => file.family === 'raw' || rawSidecars.has(file))
    : files;
  const doorPlan = planDoorDelivery(filesToPlace);

  // Every file this run may read, asked before anything is written: the delivery, and what the
  // session already holds from an earlier run.
  const cloudOnly = doorPlan.kept.filter((entry) => entry.item.dataless);
  if (cloudOnly.length > 0) throw cloudOnlyRefusal(cloudOnly.map((entry) => entry.item.fsPath));
  await assertFilesLocal(platform, sessionMediaPaths(rawDir, editedDir));

  if (editFirst) {
    // The export folder must exist before the artist is told where to export; nothing is placed in it.
    await assertStillThere();
    ensureDirInVault(vaultRoot, editedDir);
  }

  // A delivery that no longer matches the completed copy (new files, another decision) is
  // incomplete again until this run reaches the end.
  const listingFingerprint = deliveryFingerprint(filesToPlace);
  if (record.completedCopy && record.completedCopy !== listingFingerprint) {
    recordCompletedCopy(importsRoot, sessionId, null);
  }

  let convertedCount = 0;
  const doorLog: DoorLogEntry[] = [];
  const nowIso = (): string => new Date().toISOString();

  for (const skip of doorPlan.skipped) {
    doorLog.push({
      timestamp: nowIso(),
      kind: 'skipped',
      relativePath: skip.item.relativePath,
      keptRelativePath: skip.keptRelativePath,
      reason: skip.reason,
    });
  }

  const total = doorPlan.kept.length;
  let copiedCount = 0;
  let skippedCount = 0;
  let totalBytes = 0;
  const placedByPath = new Map<string, PlacedFile>();
  const placedPathToRelative = new Map<string, string>();
  const placedShaToPath = new Map<string, string>();
  const placedThisRun = new Set<string>();
  const perRelativePathIndex = new Map<string, number>();

  function remember(placed: PlacedFile): void {
    if (placedByPath.has(placed.fsPath)) return;
    placedByPath.set(placed.fsPath, placed);
    placedPathToRelative.set(placed.fsPath, placed.relativePath);
    placedShaToPath.set(placed.sha256, placed.fsPath);
    totalBytes += placed.size;
  }

  try {
    for (let index = 0; index < doorPlan.kept.length; index += 1) {
      const planned = doorPlan.kept[index];
      const file = planned.item;
      const effectiveRelative = planned.targetRelativePath;
      const ordinal = index + 1;
      // A long copy leaves Drive time to offload a file that was local when the run started.
      await assertFilesLocal(platform, [file.fsPath]);
      await assertStillThere();
      emitCopyProgress({ phase: 'copying', done: index, total });

      const isRawSidecar = rawSidecars.has(file);
      const destinationRoot = file.family === 'raw' || isRawSidecar ? rawDir : editedDir;
      const relativeIndexKey = `${destinationRoot}\0${effectiveRelative}`;
      const relativeIndex = perRelativePathIndex.get(relativeIndexKey) ?? 0;
      perRelativePathIndex.set(relativeIndexKey, relativeIndex + 1);

      if (planned.doorConvert) {
        let targetRelative: string;
        let targetPath: string;

        if (relativeIndex === 0) {
          targetRelative = effectiveRelative;
          targetPath = pathOf(targetRelative, destinationRoot);
        } else {
          let candidateOrdinal = 2;
          while (true) {
            const candidateRelative = withSuffix(effectiveRelative, candidateOrdinal);
            const candidatePath = pathOf(candidateRelative, destinationRoot);
            if (!(await isFile(candidatePath))) {
              targetRelative = candidateRelative;
              targetPath = candidatePath;
              break;
            }
            candidateOrdinal += 1;
          }
        }

        await assertFilesLocal(platform, [targetPath]);
        ensureDirInVault(vaultRoot, path.dirname(targetPath));
        const temporaryPath = path.join(
          path.dirname(targetPath),
          `.teka-tmp-convert-${crypto.randomUUID()}.jpg`,
        );

        let converted;
        try {
          converted = await convertUnwritableDeliveryToJpeg({
            sourcePath: file.fsPath,
            outputJpegPath: temporaryPath,
            stagingRootDir: platform.getCacheBaseDir(),
            platform,
          });
        } catch (error) {
          await fs.promises.rm(temporaryPath, { force: true }).catch(() => undefined);
          if (error instanceof ImportRefusalError) throw error;
          throw unreadableSource(file.fsPath, error);
        }

        if (relativeIndex === 0 && (await isFile(targetPath))) {
          const existingHash = await hashFile(targetPath);
          await fs.promises.rm(temporaryPath, { force: true });
          if (existingHash === converted.sha256) {
            skippedCount += 1;
            remember({
              fsPath: targetPath,
              relativePath: targetRelative,
              size: converted.size,
              sha256: converted.sha256,
            });
            emitCopyProgress({ phase: 'verifying', done: ordinal, total });
            continue;
          }
          throw verifyFailure(file.fsPath, targetPath);
        }

        if (placedShaToPath.has(converted.sha256)) {
          await fs.promises.rm(temporaryPath, { force: true });
          const keptRelativePath = placedPathToRelative.get(placedShaToPath.get(converted.sha256)!) ?? '';
          doorLog.push({
            timestamp: nowIso(),
            kind: 'dedup',
            relativePath: file.relativePath,
            keptRelativePath,
            reason: `byte-identical duplicate of ${keptRelativePath || 'existing file'}`,
          });
          copiedCount += 1;
          emitCopyProgress({ phase: 'verifying', done: ordinal, total });
          continue;
        }

        await fs.promises.rename(temporaryPath, targetPath);

        let readBack: string;
        try {
          readBack = await hashFile(targetPath);
        } catch (error) {
          throw unreadableSource(targetPath, error);
        }
        if (readBack !== converted.sha256) {
          throw verifyFailure(file.fsPath, targetPath);
        }

        remember({
          fsPath: targetPath,
          relativePath: targetRelative,
          size: converted.size,
          sha256: converted.sha256,
        });
        placedThisRun.add(targetPath);
        copiedCount += 1;
        convertedCount += 1;
        doorLog.push({
          timestamp: nowIso(),
          kind: 'converted',
          relativePath: file.relativePath,
          targetRelativePath: targetRelative,
          reason: 'normalised unwritable delivery to JPEG (q95, 4:4:4, full resolution, sRGB ICC)',
        });
        emitCopyProgress({ phase: 'verifying', done: ordinal, total });
        continue;
      }

      let sourceSha: string | null = null;
      const shaOfSource = async (): Promise<string> => {
        if (sourceSha === null) {
          try {
            sourceSha = await hashFile(file.fsPath);
          } catch (error) {
            throw unreadableSource(file.fsPath, error);
          }
        }
        return sourceSha;
      };

      let targetRelative = '';
      let targetPath = '';

      if (relativeIndex === 0) {
        targetRelative = effectiveRelative;
        targetPath = pathOf(targetRelative, destinationRoot);

        if (await isFile(targetPath)) {
          await assertFilesLocal(platform, [targetPath]);
          const stat = await fs.promises.stat(targetPath);
          if (isRawSidecar) {
            // The editor may have saved its work here since the first copy, so it is never replaced.
            skippedCount += 1;
            remember({
              fsPath: targetPath,
              relativePath: targetRelative,
              size: stat.size,
              sha256: await hashFile(targetPath),
            });
            emitCopyProgress({ phase: 'verifying', done: ordinal, total });
            continue;
          }
          const sourceHash = await shaOfSource();
          if (stat.size === file.size && (await hashFile(targetPath)) === sourceHash) {
            skippedCount += 1;
            remember({
              fsPath: targetPath,
              relativePath: targetRelative,
              size: stat.size,
              sha256: sourceHash,
            });
            emitCopyProgress({ phase: 'verifying', done: ordinal, total });
            continue;
          }
          throw verifyFailure(file.fsPath, targetPath);
        }
      } else {
        let candidateOrdinal = 2;
        let foundFree = false;
        let handled = false;

        while (!foundFree && !handled) {
          const candidateRelative = withSuffix(effectiveRelative, candidateOrdinal);
          const candidatePath = pathOf(candidateRelative, destinationRoot);

          if (!(await isFile(candidatePath))) {
            targetRelative = candidateRelative;
            targetPath = candidatePath;
            foundFree = true;
            break;
          }

          await assertFilesLocal(platform, [candidatePath]);
          const stat = await fs.promises.stat(candidatePath);
          const sourceHash = await shaOfSource();
          if (stat.size === file.size && (await hashFile(candidatePath)) === sourceHash) {
            if (placedThisRun.has(candidatePath)) {
              copiedCount += 1;
            } else {
              skippedCount += 1;
              remember({
                fsPath: candidatePath,
                relativePath: candidateRelative,
                size: stat.size,
                sha256: sourceHash,
              });
            }
            emitCopyProgress({ phase: 'verifying', done: ordinal, total });
            handled = true;
            break;
          }

          candidateOrdinal += 1;
        }

        if (handled) continue;
        if (!foundFree) continue;
      }

      if (targetPath === '') continue;

      ensureDirInVault(vaultRoot, path.dirname(targetPath));
      const temporaryPath = path.join(
        path.dirname(targetPath),
        `.teka-tmp-copy-${crypto.randomUUID()}`,
      );

      let copied: { sha256: string; size: number };
      try {
        copied = await copyWithHash(file.fsPath, temporaryPath);
      } catch (error) {
        await fs.promises.rm(temporaryPath, { force: true }).catch(() => undefined);
        throw unreadableSource(file.fsPath, error);
      }

      // Identical bytes delivered twice are one asset: one placed file, both source entries counted.
      // Sidecars are the exception: two originals with equal edits each need their own.
      if (!isRawSidecar && placedShaToPath.has(copied.sha256)) {
        await fs.promises.rm(temporaryPath, { force: true });
        const keptRelativePath = placedPathToRelative.get(placedShaToPath.get(copied.sha256)!) ?? '';
        doorLog.push({
          timestamp: nowIso(),
          kind: 'dedup',
          relativePath: file.relativePath,
          keptRelativePath,
          reason: `byte-identical duplicate of ${keptRelativePath || 'existing file'}`,
        });
        copiedCount += 1;
        emitCopyProgress({ phase: 'verifying', done: ordinal, total });
        continue;
      }

      await fs.promises.rename(temporaryPath, targetPath);

      let readBack: string;
      try {
        readBack = await hashFile(targetPath);
      } catch (error) {
        throw unreadableSource(targetPath, error);
      }
      if (readBack !== copied.sha256) {
        throw verifyFailure(file.fsPath, targetPath);
      }

      remember({
        fsPath: targetPath,
        relativePath: targetRelative,
        size: copied.size,
        sha256: copied.sha256,
      });
      placedThisRun.add(targetPath);
      copiedCount += 1;
      if (relativeIndex > 0 && targetRelative !== effectiveRelative) {
        doorLog.push({
          timestamp: nowIso(),
          kind: 'suffixed',
          relativePath: file.relativePath,
          targetRelativePath: targetRelative,
          reason: `same-stem collision with different content; placed as ${targetRelative}`,
        });
      }
      emitCopyProgress({ phase: 'verifying', done: ordinal, total });
    }
  } catch (error) {
    // A copy fails too when the vault went away under it; that is then the reason, not the source file.
    if (!(error instanceof VaultLinkError)) await assertStillThere();
    throw error;
  } finally {
    const placedInEdited: Array<{ relativePath: string; sha256: string }> = [];
    for (const entry of placedByPath.values()) {
      const rel = editedRelativePosix(editedDir, entry.fsPath);
      if (rel) placedInEdited.push({ relativePath: rel, sha256: entry.sha256 });
    }
    // Without the vault there is no record to write to; the next run reads the files that are there again.
    if (placedInEdited.length > 0 && (guard?.link.state ?? 'ok') === 'ok') {
      recordPlacedEditedFiles(importsRoot, sessionId, placedInEdited);
    }
  }

  // Every planned file is placed and read back; from here a resume may do without the source.
  recordCompletedCopy(importsRoot, sessionId, listingFingerprint);

  await appendSessionLog(sessionDir, doorLog);

  // On the resume after `awaiting-edits → source`, the artist's exports are already in `edited/`;
  // nothing is awaited then, and the session continues to classify (spec §4 branch A step 4).
  const rawsAwaitingEdits = editFirst && !hasAnyFile(editedDir);

  // The old pre-process fingerprinted the originals and matched the exports before classify
  // (D-100); the session copy keeps that promise when both sides exist, so the plan can embed
  // the provenance block. A failure here must never fail the copy: the files are already
  // verified, and a missing block degrades to the behaviour without raws.
  if (!rawsAwaitingEdits) {
    emitCopyProgress({ phase: 'matching', done: 0, total: 0 });
    try {
      await buildSessionProvenance(platform, record.id, sessionDir, (progress) =>
        emitCopyProgress({ phase: 'matching', done: progress.done, total: progress.total }),
      );
    } catch (error) {
      if (error instanceof ImportRefusalError) throw error;
      // Provenance is an enrichment of the plan; the copy itself is complete.
    }
  }

  options.onTaskProgress?.({
    task: 'copy',
    done: total,
    total,
    label: 'Copy complete',
    finished: true,
  });

  return {
    sessionDir,
    rawDir,
    editedDir,
    copiedCount,
    skippedCount,
    totalBytes,
    placed: [...placedByPath.values()],
    convertedCount,
    doorSkippedCount: doorPlan.skipped.length,
    doorLog,
    rawsAwaitingEdits,
    notification: rawsAwaitingEdits ? awaitingEditsNotification(rawDir, editedDir) : null,
  };
}
