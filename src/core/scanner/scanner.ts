import fs from 'node:fs';
import path from 'node:path';
import type { FileRecord } from '../../shared/types';
import { probeImageDimensions } from '../imaging/dimensions';
import { driveConflictMarker, extractBaseStemNfc } from '../naming/patterns';
import { hasArgfileUnsafeChar } from '../metadata/exiftool-adapter';
import { normalizePathNfc, toNfc } from '../naming/unicode';
import type { FsEntryStat, PlatformAdapter } from '../platform/types';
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

/** What reading a file says about it, as opposed to what follows from its path. */
type FileFacts = Pick<
  FileRecord,
  | 'pixelWidth'
  | 'pixelHeight'
  | 'stDev'
  | 'stIno'
  | 'stSize'
  | 'stMtimeMs'
  | 'isDataless'
  | 'imageDataHash'
  | 'headTailHash'
>;

/** A record from the file's path and the given facts. */
function buildRecord(
  fullRawPath: string,
  archiveRootNfc: string,
  indexedAt: number,
  facts: FileFacts,
): FileRecord {
  const canonicalNfcPath = normalizePathNfc(fullRawPath);
  const relativeNfcPath = toNfc(
    path.relative(archiveRootNfc, canonicalNfcPath).replace(/\\/g, '/'),
  );
  const parentDirNfc = normalizePathNfc(path.dirname(fullRawPath));
  const fileNameNfc = toNfc(path.basename(fullRawPath));

  const { baseStemNfc, extension, isSidecar } = extractBaseStemNfc(fileNameNfc);
  const mediaFamily = classifyMediaFamily(extension, isSidecar);
  const logicalParentDirNfc = resolveLogicalParentDir(parentDirNfc, archiveRootNfc);
  const logicalRelativeDirNfc = toNfc(
    path.relative(archiveRootNfc, logicalParentDirNfc).replace(/\\/g, '/'),
  );

  const assetRole = classifyAssetRole({
    baseStemNfc,
    extension,
    mediaFamily,
    logicalFolderNameNfc: path.basename(logicalParentDirNfc),
    relativeFolderNfc: logicalRelativeDirNfc,
  });

  return {
    ...facts,
    fileId: deriveFileId(
      facts.imageDataHash,
      canonicalNfcPath,
      0,
      driveConflictMarker(fileNameNfc),
    ),
    rawFsPath: fullRawPath,
    canonicalNfcPath,
    relativeNfcPath,
    parentDirNfc,
    logicalParentDirNfc,
    fileNameNfc,
    extension,
    shotKey: buildShotKey(logicalRelativeDirNfc, baseStemNfc, {
      preserveParenConflict: assetRole === 'sync_conflict',
    }),
    assetRole,
    imageRole: classifyImageRole(extension, isSidecar),
    mediaFamily,
    pdq: null,
    xmpDocId: null,
    xmpInstanceId: null,
    metadataJson: null,
    indexedAt,
  };
}

/** Reads one file that is there now. */
async function readFileFacts(
  fullRawPath: string,
  stat: FsEntryStat,
  prev: ExistingScannedFileHint | undefined,
): Promise<FileFacts> {
  const { extension, isSidecar } = extractBaseStemNfc(toNfc(path.basename(fullRawPath)));
  const mediaFamily = classifyMediaFamily(extension, isSidecar);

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
  const headTailHash = stat.isDataless ? null : await hashSample(fullRawPath).catch(() => null);
  const contentUnchanged = Boolean(
    statUnchanged && headTailHash !== null && headTailHash === prev!.headTailHash,
  );
  const dims =
    contentUnchanged && prev!.pixelWidth !== null && prev!.pixelHeight !== null
      ? { width: prev!.pixelWidth, height: prev!.pixelHeight }
      : await probeImageDimensions(fullRawPath, { isDataless: stat.isDataless, mediaFamily });

  // P-2 / A-02 / P-9: the content key — reused when `(size, mtime, dev, ino, headTailHash)` are unchanged.
  const imageDataHash =
    !stat.isDataless && mediaFamily === 'raster'
      ? contentUnchanged && prev!.imageDataHash !== null
        ? prev!.imageDataHash
        : await hashImageData(fullRawPath, mediaFamily).catch(() => null)
      : null;

  return {
    pixelWidth: dims.width,
    pixelHeight: dims.height,
    stDev: stat.stDev,
    stIno: stat.stIno,
    stSize: stat.stSize,
    stMtimeMs: stat.stMtimeMs,
    isDataless: stat.isDataless,
    imageDataHash,
    headTailHash,
  };
}

/** The reads shared by a full scan and a path-scoped one, so that both skip and refuse the same entries. */
function createWalker(
  archiveRootRawPath: string,
  platform: PlatformAdapter,
  onSkippedEntry: (rawPath: string) => void,
  options: ScanArchiveOptions | undefined,
) {
  platform.disableDatalessMaterializationForThread();

  const resolvedRootRaw = path.resolve(archiveRootRawPath);
  const archiveRootNfc = normalizePathNfc(resolvedRootRaw);
  const indexedAt = Date.now();
  const records: FileRecord[] = [];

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
    records.length = recordsBefore;
    options.onUnreadableFolder(folderRaw);
  }

  /** False for names that are never indexed. */
  function isIndexable(dirRaw: string, name: string): boolean {
    if (shouldIgnoreFsEntry(name)) return false;
    if (hasArgfileUnsafeChar(name)) {
      onSkippedEntry(path.join(dirRaw, name));
      return false;
    }
    // Never index the default top-level _exports, _documents, .teka, or import session directories inside a vault
    const lower = name.toLowerCase();
    return !(
      dirRaw === resolvedRootRaw &&
      (lower === '_exports' ||
        lower === '_documents' ||
        name === '.teka' ||
        lower === 'imports' ||
        lower.startsWith('imports-'))
    );
  }

  /** Records one entry of a folder, going into it when it is a folder itself. */
  async function visit(fullRawPath: string, name: string, stat: FsEntryStat): Promise<void> {
    // Never traverse symlinks
    if (stat.isSymlink) return;

    if (stat.isDirectory) {
      if (!isSyncWorkFolder(name)) await walk(fullRawPath);
      return;
    }

    if (!stat.isFile || isTemporaryFile(name)) return;

    const prev = options?.existingFilesByPath?.get(normalizePathNfc(fullRawPath));
    const facts = await readFileFacts(fullRawPath, stat, prev);
    records.push(buildRecord(fullRawPath, archiveRootNfc, indexedAt, facts));
  }

  async function walk(currentDirRaw: string): Promise<void> {
    const recordsBefore = records.length;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(currentDirRaw, { withFileTypes: true });
    } catch (err) {
      if (isNotThere(err) && currentDirRaw !== resolvedRootRaw) return;
      return leaveOut(currentDirRaw, err, recordsBefore);
    }

    for (const entry of entries) {
      if (!isIndexable(currentDirRaw, entry.name)) continue;

      const fullRawPath = path.join(currentDirRaw, entry.name);
      let stat: FsEntryStat;
      try {
        stat = await platform.statEntry(fullRawPath);
      } catch (err) {
        if (isNotThere(err)) continue;
        // A folder that lists its names but does not answer for them is the one that cannot be read.
        if (isNotAllowed(err)) return leaveOut(currentDirRaw, err, recordsBefore);
        throw new ScanRefusedError(fullRawPath, err);
      }

      await visit(fullRawPath, entry.name, stat);
    }
  }

  return { resolvedRootRaw, archiveRootNfc, records, rootIdentity, isIndexable, visit, walk };
}

/**
 * Turns what was read into the records a scan reports: roles by measured size inside each stack, and
 * ordinals for files with the same content. A stack and its duplicates can span folders, so this always
 * takes the records of the whole vault.
 */
export function assembleScanRecords(rawRecords: readonly FileRecord[]): FileRecord[] {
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
  const walker = createWalker(archiveRootRawPath, platform, onSkippedEntry, options);
  const rootBefore = await walker.rootIdentity();
  await walker.walk(walker.resolvedRootRaw);
  // Entries that were "gone" one by one may mean that the whole folder went away or was replaced.
  if ((await walker.rootIdentity()) !== rootBefore) {
    throw new ScanRefusedError(walker.resolvedRootRaw);
  }
  return assembleScanRecords(walker.records);
}

/** True when `canonicalNfcPath` is one of `scopes` or inside one of them. */
export function isInScope(canonicalNfcPath: string, scopes: ReadonlySet<string>): boolean {
  for (let current = canonicalNfcPath; ; current = path.dirname(current)) {
    if (scopes.has(current)) return true;
    if (current === path.dirname(current)) return false;
  }
}

/**
 * Reads only what is at `changedPaths` (NFC) now: files, and everything inside folders. The records still
 * need `assembleScanRecords` together with those of the rest of the vault. Returns null when a path does not
 * name something below the root: only a full scan answers that. A path with nothing there adds no record;
 * the caller decides what that means. Anything that cannot be read throws. However many of the paths lead
 * through a folder, it is listed once.
 */
export async function scanChangedPaths(
  archiveRootRawPath: string,
  platform: PlatformAdapter,
  changedPaths: ReadonlySet<string>,
  options?: Pick<ScanArchiveOptions, 'existingFilesByPath'>,
): Promise<FileRecord[] | null> {
  const walker = createWalker(archiveRootRawPath, platform, warnSkippedEntry, options);
  /** The names in each folder on the way to a path, by their NFC form. */
  const listings = new Map<string, Map<string, string[]>>();
  /** Folders on the way to a path that a scan goes into. */
  const enterable = new Set<string>();

  async function list(dirRaw: string): Promise<Map<string, string[]>> {
    const known = listings.get(dirRaw);
    if (known) return known;
    const listing = new Map<string, string[]>();
    try {
      for (const name of await fs.promises.readdir(dirRaw)) {
        const nameNfc = toNfc(name);
        const sameName = listing.get(nameNfc);
        if (sameName) sameName.push(name);
        else listing.set(nameNfc, [name]);
      }
    } catch (err) {
      if (!isNotThere(err) || dirRaw === walker.resolvedRootRaw) {
        throw new ScanRefusedError(dirRaw, err);
      }
    }
    listings.set(dirRaw, listing);
    return listing;
  }

  /** Follows the names down from a folder, so that a name stored decomposed on disk is still found. */
  async function follow(dirRaw: string, names: readonly string[]): Promise<void> {
    const [wanted, ...rest] = names;
    for (const name of (await list(dirRaw)).get(wanted) ?? []) {
      if (!walker.isIndexable(dirRaw, name)) continue;
      const fullRawPath = path.join(dirRaw, name);
      if (rest.length > 0 && enterable.has(fullRawPath)) {
        await follow(fullRawPath, rest);
        continue;
      }
      let stat: FsEntryStat;
      try {
        stat = await platform.statEntry(fullRawPath);
      } catch (err) {
        if (isNotThere(err)) continue;
        throw new ScanRefusedError(fullRawPath, err);
      }
      if (rest.length === 0) {
        await walker.visit(fullRawPath, name, stat);
      } else if (stat.isDirectory && !stat.isSymlink && !isSyncWorkFolder(name)) {
        enterable.add(fullRawPath);
        await follow(fullRawPath, rest);
      }
    }
  }

  const rootBefore = await walker.rootIdentity();
  for (const changed of changedPaths) {
    const relative = path.relative(walker.archiveRootNfc, changed);
    const names = relative.split(path.sep);
    if (relative === '' || names[0] === '..' || path.isAbsolute(relative)) return null;
    // A folder that is itself reported already covers this path.
    if (isInScope(path.dirname(changed), changedPaths)) continue;
    await follow(walker.resolvedRootRaw, names);
  }
  if ((await walker.rootIdentity()) !== rootBefore) {
    throw new ScanRefusedError(walker.resolvedRootRaw);
  }
  return walker.records;
}

/** The record a scan would report for an indexed file nobody reported as changed, without reading it. */
export function carryIndexedRecord(row: FileRecord, archiveRootNfc: string): FileRecord {
  return buildRecord(row.rawFsPath, archiveRootNfc, Date.now(), {
    pixelWidth: row.pixelWidth ?? null,
    pixelHeight: row.pixelHeight ?? null,
    stDev: row.stDev,
    stIno: row.stIno,
    stSize: row.stSize,
    stMtimeMs: row.stMtimeMs,
    isDataless: row.isDataless,
    imageDataHash: row.imageDataHash,
    headTailHash: row.headTailHash,
  });
}
