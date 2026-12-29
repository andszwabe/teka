import fs from 'node:fs';
import path from 'node:path';
import type { FileRecord } from '../../shared/types';
import { probeImageDimensions } from '../imaging/dimensions';
import { driveConflictMarker, extractBaseStemNfc } from '../naming/patterns';
import { hasArgfileUnsafeChar } from '../metadata/exiftool-adapter';
import { normalizePathNfc, toNfc } from '../naming/unicode';
import type { PlatformAdapter } from '../platform/types';
import { deriveFileId, hashImageData, hashSample } from '../identity';
import {
  classifyAssetRole,
  classifyMediaFamily,
  classifyImageRole,
  isSyncWorkFolder,
  isTemporaryFile,
  shouldIgnoreFsEntry,
} from './classify';
import {
  assignMeasuredStackRoles,
  buildShotKey,
  resolveLogicalParentDir,
} from './stacker';

/** Default report for a refused entry. The path is quoted so its line breaks stay visible. */
function warnSkippedEntry(rawPath: string): void {
  console.warn(`[TEKA][scan] Skipped, name contains a line break: ${JSON.stringify(rawPath)}`);
}

export interface ExistingScannedFileHint {
  stDev: number;
  stIno: number;
  stSize: number;
  stMtimeMs: number;
  headTailHash: string | null;
  imageDataHash: string | null;
  pixelWidth: number | null;
  pixelHeight: number | null;
}

export interface ScanArchiveOptions {
  /** Indexed file stats and hashes keyed by `canonicalNfcPath` for skipping redundant reads/decodes. */
  existingFilesByPath?: ReadonlyMap<string, ExistingScannedFileHint>;
  /**
   * Called for a folder below the root that TEKA is not allowed to read; the scan goes on without it and
   * returns nothing from inside it. The caller must keep what it knows of that folder, and must not take any
   * other missing file for deleted: it may be in there now. Without this the scan is refused.
   */
  onUnreadableFolder?: (rawPath: string) => void;
}

/**
 * A folder of the vault could not be read. It is not an empty folder: the scan has no result, because the
 * index would drop every row the result does not list.
 */
export class ScanRefusedError extends Error {
  constructor(
    readonly folder: string,
    cause?: unknown,
  ) {
    super(
      `The folder ${folder} could not be read, so the list was not updated. It shows what TEKA last read. Nothing was changed.`,
      { cause },
    );
    this.name = 'ScanRefusedError';
  }
}

const isNotThere = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT';

/** The disk answered, and said no. Any other error may be a drive or sync client that is going away. */
const isNotAllowed = (err: unknown): boolean =>
  ['EACCES', 'EPERM'].includes((err as NodeJS.ErrnoException).code ?? '');

/**
 * Recursively scans an archive root using non-materializing lstat() via PlatformAdapter.
 * - Throws `ScanRefusedError` when the root or anything below it cannot be read; an entry that was removed
 *   while the scan ran is simply gone. See `onUnreadableFolder` for the one exception.
 * - Never follows symlinks.
 * - Skips files and folders whose name contains a line break and reports each to `onSkippedEntry`:
 *   such a path cannot be passed to ExifTool as one argument.
 * - Never opens or reads SF_DATALESS cloud-only files (marks isDataless = true).
 * - Preserves rawFsPath for OS calls while storing NFC canonicalNfcPath for indexing & stacking.
 * - Groups same-canonical-stem files inside the same folder (never across folders), then assigns
 *   Master / Derivative roles strictly by measured pixel area (byte-size tie-break).
 * - Reuses stored hashes and dimensions when `(stSize, stMtimeMs, stDev, stIno)` are unchanged.
 */
export async function scanArchiveDirectory(
  archiveRootRawPath: string,
  platform: PlatformAdapter,
  onSkippedEntry: (rawPath: string) => void = warnSkippedEntry,
  options?: ScanArchiveOptions,
): Promise<FileRecord[]> {
  platform.disableDatalessMaterializationForThread();

  const resolvedRootRaw = path.resolve(archiveRootRawPath);
  const archiveRootNfc = normalizePathNfc(resolvedRootRaw);
  const indexedAt = Date.now();
  const rawRecords: FileRecord[] = [];

  async function rootIdentity(): Promise<string> {
    try {
      const { dev, ino } = await fs.promises.stat(resolvedRootRaw);
      return `${dev}:${ino}`;
    } catch (err) {
      throw new ScanRefusedError(resolvedRootRaw, err);
    }
  }

  /** Goes on without a folder when the caller can handle that; refuses the scan otherwise. */
  function leaveOut(folderRaw: string, err: unknown, recordsBefore: number): void {
    if (!options?.onUnreadableFolder || folderRaw === resolvedRootRaw || !isNotAllowed(err)) {
      throw new ScanRefusedError(folderRaw, err);
    }
    rawRecords.length = recordsBefore;
    options.onUnreadableFolder(folderRaw);
  }

  async function walk(currentDirRaw: string): Promise<void> {
    const recordsBefore = rawRecords.length;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(currentDirRaw, { withFileTypes: true });
    } catch (err) {
      if (isNotThere(err) && currentDirRaw !== resolvedRootRaw) return;
      return leaveOut(currentDirRaw, err, recordsBefore);
    }

    for (const entry of entries) {
      if (shouldIgnoreFsEntry(entry.name)) continue;
      if (hasArgfileUnsafeChar(entry.name)) {
        onSkippedEntry(path.join(currentDirRaw, entry.name));
        continue;
      }
      // Never index the default top-level _exports, .teka, or import session directories inside a vault
      if (
        currentDirRaw === resolvedRootRaw &&
        (entry.name.toLowerCase() === '_exports' ||
          entry.name === '.teka' ||
          entry.name.toLowerCase() === 'imports' ||
          entry.name.toLowerCase() === 'imports' ||
          entry.name.toLowerCase().startsWith('imports-'))
      ) {
        continue;
      }

      const fullRawPath = path.join(currentDirRaw, entry.name);
      let stat;
      try {
        stat = await platform.statEntry(fullRawPath);
      } catch (err) {
        if (isNotThere(err)) continue;
        // A folder that lists its names but does not answer for them is the one that cannot be read.
        if (isNotAllowed(err)) return leaveOut(currentDirRaw, err, recordsBefore);
        throw new ScanRefusedError(fullRawPath, err);
      }

      // Never traverse symlinks
      if (stat.isSymlink) continue;

      if (stat.isDirectory) {
        if (isSyncWorkFolder(entry.name)) continue;
        await walk(fullRawPath);
        continue;
      }

      if (!stat.isFile || isTemporaryFile(entry.name)) continue;

      const canonicalNfcPath = normalizePathNfc(fullRawPath);
      const relativeNfcPath = toNfc(
        path.relative(archiveRootNfc, canonicalNfcPath).replace(/\\/g, '/'),
      );
      const parentDirNfc = normalizePathNfc(path.dirname(fullRawPath));
      const fileNameNfc = toNfc(entry.name);

      const { baseStemNfc, extension, isSidecar } = extractBaseStemNfc(fileNameNfc);
      const mediaFamily = classifyMediaFamily(extension, isSidecar);
      const initialTier = classifyImageRole(extension, isSidecar);
      const logicalParentDirNfc = resolveLogicalParentDir(parentDirNfc, archiveRootNfc);
      const logicalRelativeDirNfc = toNfc(
        path.relative(archiveRootNfc, logicalParentDirNfc).replace(/\\/g, '/'),
      );
      const logicalFolderNameNfc = path.basename(logicalParentDirNfc);

      const assetRole = classifyAssetRole({
        baseStemNfc,
        extension,
        mediaFamily,
        logicalFolderNameNfc,
        relativeFolderNfc: logicalRelativeDirNfc,
      });

      const shotKey = buildShotKey(logicalRelativeDirNfc, baseStemNfc, {
        preserveParenConflict: assetRole === 'sync_conflict',
      });

      const prev = options?.existingFilesByPath?.get(canonicalNfcPath);
      const statUnchanged = Boolean(
        !stat.isDataless &&
          prev &&
          prev.stSize === stat.stSize &&
          prev.stMtimeMs === stat.stMtimeMs &&
          prev.stDev === stat.stDev &&
          prev.stIno === stat.stIno,
      );

      // The 64 KB head/tail fingerprint is cheap and is the change detector: it is always recomputed for a
      // materialized local file because a tool can rewrite headers while preserving size and mtime (AUD-RESCAN-METADATA).
      // Only the expensive decode-driven values (dimensions, imageDataHash) ride the `(size, mtime, dev, ino, headTailHash)`
      // fast path so a rescan after unrelated changes does not decode every raster in the archive (P-9).
      const headTailHash = stat.isDataless
        ? null
        : await hashSample(fullRawPath).catch(() => null);
      const contentUnchanged = Boolean(
        statUnchanged && headTailHash !== null && headTailHash === prev!.headTailHash,
      );
      const dims =
        contentUnchanged && prev!.pixelWidth !== null && prev!.pixelHeight !== null
          ? { width: prev!.pixelWidth, height: prev!.pixelHeight }
          : await probeImageDimensions(fullRawPath, {
              isDataless: stat.isDataless,
              mediaFamily,
            });

      // P-2 / A-02 / P-9: the content key — reused when `(size, mtime, dev, ino, headTailHash)` are unchanged.
      const imageDataHash =
        !stat.isDataless && mediaFamily === 'raster'
          ? contentUnchanged && prev!.imageDataHash !== null
            ? prev!.imageDataHash
            : await hashImageData(fullRawPath, mediaFamily).catch(() => null)
          : null;

      rawRecords.push({
        fileId: deriveFileId(imageDataHash, canonicalNfcPath, 0, driveConflictMarker(fileNameNfc)),
        rawFsPath: fullRawPath,
        canonicalNfcPath,
        relativeNfcPath,
        parentDirNfc,
        logicalParentDirNfc,
        fileNameNfc,
        extension,
        shotKey,
        assetRole,
        imageRole: initialTier,
        mediaFamily,
        pixelWidth: dims.width,
        pixelHeight: dims.height,
        stDev: stat.stDev,
        stIno: stat.stIno,
        stSize: stat.stSize,
        stMtimeMs: stat.stMtimeMs,
        isDataless: stat.isDataless,
        imageDataHash,
        pdq: null,
        headTailHash,
        xmpDocId: null,
        xmpInstanceId: null,
        metadataJson: null,
        indexedAt,
      });
    }
  }

  const rootBefore = await rootIdentity();
  await walk(resolvedRootRaw);
  // Entries that were "gone" one by one may mean that the whole folder went away or was replaced.
  if ((await rootIdentity()) !== rootBefore) throw new ScanRefusedError(resolvedRootRaw);

  // Assign format-agnostic Master / Derivative roles per folder-scoped stack by measured pixel area
  const byStack = new Map<string, FileRecord[]>();
  for (const rec of rawRecords) {
    const bucket = byStack.get(rec.shotKey);
    if (bucket) bucket.push(rec);
    else byStack.set(rec.shotKey, [rec]);
  }

  const assignedRecords: FileRecord[] = [];
  for (const bucket of byStack.values()) {
    const { files } = assignMeasuredStackRoles(bucket);
    assignedRecords.push(...files);
  }

  // P-2: assign duplicate ordinals for shared content keys, deterministically by canonical path. The
  // file_id is content-derived, so identical bytes at two paths need the ordinal to stay distinct rows.
  // Sync-conflict copies carry their own key, so they never use up an ordinal of the original's sequence.
  const ordinalByBaseId = new Map<string, number>();
  const keyed = assignedRecords
    .filter((r) => r.imageDataHash)
    .sort((a, b) => (a.canonicalNfcPath < b.canonicalNfcPath ? -1 : 1));
  for (const rec of keyed) {
    const hash = rec.imageDataHash as string;
    const baseId = rec.fileId;
    const ordinal = ordinalByBaseId.get(baseId) ?? 0;
    ordinalByBaseId.set(baseId, ordinal + 1);
    if (ordinal > 0) {
      rec.fileId = deriveFileId(
        hash,
        rec.canonicalNfcPath,
        ordinal,
        driveConflictMarker(rec.fileNameNfc),
      );
    }
  }

  return assignedRecords;
}
