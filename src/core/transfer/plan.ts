import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { resolveCreators } from '../../shared/creators';
import {
  isTekaGeneratedInvNo,
  type CopyClashChoice,
  type CopyClashDecisions,
  type CopyRenumber,
  type CopyFilePlanItem,
  type CopyPresentationEntry,
  type CopyShotPlanItem,
  type CopyToVaultPlan,
  type CopyToVaultSelection,
} from '../../shared/transfer';
import type {
  ArtistProfile,
  DualLayerMetadata,
  FileRecord,
  ImageStack,
  UserRole,
} from '../../shared/types';
import type { FileArtworkRow } from '../db/database';
import { resolveArchiveCachePaths } from '../db/paths';
import { SCHEMA_VERSION } from '../db/schema';
import { hashFileStream } from '../identity';
import { trustedFiles } from '../identity/conflict-copy';
import type { ExifToolEngine } from '../metadata/exiftool-adapter';
import { parseDualLayerMetadata } from '../metadata/reader';
import { generateArtworkInvNo } from '../metadata/write-plan';
import { MAX_FILENAME_CHARS, validateDestinationPaths } from '../naming/engine';
import { normalizePathNfc, toNfc } from '../naming/unicode';
import type { PlatformAdapter } from '../platform/types';
import { readVaultProfile, readVaultSecondLanguage } from '../profile/vault-profile';
import { isWritableMetadataExtension, RAW_EXTENSIONS } from '../scanner/classify';
import { scanArchiveDirectory, type ExistingScannedFileHint } from '../scanner/scanner';
import { buildImageStacks } from '../scanner/stacker';
import { extractPresentationForFiles } from '../vault/presentation';
import { isSamePath } from '../vault/registry';
import { readVaultId } from '../vault/vault-id';

const CAMERA_ORIGINALS_NOTE =
  'Camera originals in imports/ stay in the source vault and are not copied.';

const BARE_YEAR_RE = /^(19|20)\d{2}$/;

interface VaultSnapshot {
  files: FileRecord[];
  stacks: ImageStack[];
}

interface CachedFileRow {
  canonical_nfc_path: string;
  st_dev: number;
  st_ino: number;
  st_size: number;
  st_mtime_ms: number;
  head_tail_hash: string | null;
  image_data_hash: string | null;
  pixel_width: number | null;
  pixel_height: number | null;
  metadata_json: string | null;
  xmp_doc_id: string | null;
}

interface ReadOnlyCacheHint extends ExistingScannedFileHint {
  metadataJson: string | null;
  xmpDocId: string | null;
}

export interface PlanCopyToVaultParams {
  sourceVaultRoot: string;
  destVaultRoot: string;
  selection: CopyToVaultSelection;
  platform: PlatformAdapter;
  exiftool: ExifToolEngine;
  sourceStacks?: readonly ImageStack[];
  sourceFiles?: readonly FileRecord[];
  sourceFileArtworkLinks?: readonly FileArtworkRow[];
  /** Choices for clashing shots, by shot key. A clash without a choice is skipped. */
  decisions?: CopyClashDecisions;
  /** Reused between previews so that changing a choice does not hash unchanged files again. */
  hashCache?: Map<string, string>;
}

const EMPTY_ARTIST_PROFILE: ArtistProfile = {
  artistName: '',
  defaultMedium: '',
  defaultPhotographer: '',
  defaultCreditTemplate: '',
  defaultCopyright: '',
  defaultCity: '',
  defaultCountry: '',
  representedGalleries: [],
};

function readVaultDisplayInfo(vaultRoot: string): { label: string; role: UserRole | null } {
  const profile = readVaultProfile(vaultRoot, EMPTY_ARTIST_PROFILE);
  const label = profile?.displayName?.trim() || path.basename(path.resolve(vaultRoot));
  return { label, role: profile?.role ?? null };
}

function isSameFolderOnDisk(a: string, b: string): boolean {
  if (isSamePath(a, b)) return true;
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
}

/**
 * Opens an existing `index.sqlite` strictly read-only to reuse `(dev, ino, size, mtime, headTailHash)`
 * hints and cached metadata. Never creates, migrates, or writes to the index.
 */
function readExistingCacheHints(
  dbPath: string,
): Map<string, ReadOnlyCacheHint> {
  const hints = new Map<string, ReadOnlyCacheHint>();
  if (!fs.existsSync(dbPath)) return hints;
  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
    const verRow = db
      .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
      .get() as { value: string } | undefined;
    if (verRow?.value !== String(SCHEMA_VERSION)) return hints;
    const rows = db
      .prepare(
        `SELECT canonical_nfc_path, st_dev, st_ino, st_size, st_mtime_ms,
                head_tail_hash, image_data_hash, pixel_width, pixel_height,
                metadata_json, xmp_doc_id
         FROM files`,
      )
      .all() as CachedFileRow[];
    for (const row of rows) {
      hints.set(row.canonical_nfc_path, {
        stDev: row.st_dev,
        stIno: row.st_ino,
        stSize: row.st_size,
        stMtimeMs: row.st_mtime_ms,
        headTailHash: row.head_tail_hash,
        imageDataHash: row.image_data_hash,
        pixelWidth: row.pixel_width,
        pixelHeight: row.pixel_height,
        metadataJson: row.metadata_json,
        xmpDocId: row.xmp_doc_id,
      });
    }
  } catch {
    // Missing, locked, or mismatched index — fall back to a fresh read-only scan.
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors on read-only handle.
    }
  }
  return hints;
}

function parseMetaJson(raw: string | null | undefined): DualLayerMetadata | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as DualLayerMetadata;
  } catch {
    return null;
  }
}

/**
 * Reads a vault's current files, metadata, and shot grouping without modifying the vault or its index.
 */
async function inspectVaultSnapshot(
  vaultRoot: string,
  vaultId: string,
  platform: PlatformAdapter,
  exiftool: ExifToolEngine,
): Promise<VaultSnapshot> {
  const paths = resolveArchiveCachePaths(platform.getCacheBaseDir(), vaultRoot, {
    dataBaseDir: platform.getDataBaseDir(),
    vaultId,
  });
  const hints = readExistingCacheHints(paths.dbPath);
  const scanned = await scanArchiveDirectory(vaultRoot, platform, undefined, {
    existingFilesByPath: hints,
  });

  const toRead: FileRecord[] = [];
  for (const file of scanned) {
    if (file.isDataless || !isWritableMetadataExtension(file.extension)) continue;
    const prev = hints.get(file.canonicalNfcPath);
    const cacheValid =
      prev &&
      prev.metadataJson !== null &&
      prev.stSize === file.stSize &&
      prev.stMtimeMs === file.stMtimeMs &&
      (file.headTailHash === null || prev.headTailHash === file.headTailHash);
    if (cacheValid) {
      file.metadataJson = prev.metadataJson;
      file.xmpDocId = prev.xmpDocId;
    } else {
      toRead.push(file);
    }
  }

  if (toRead.length > 0) {
    const secondLanguage = readVaultSecondLanguage(vaultRoot);
    const tagMap = await exiftool.readRawTagsBatch(toRead.map((f) => f.rawFsPath));
    for (const file of toRead) {
      const rawTags = tagMap.get(path.resolve(file.rawFsPath));
      if (!rawTags) continue;
      const meta = parseDualLayerMetadata(rawTags, { secondLanguage });
      file.metadataJson = JSON.stringify(meta);
      file.xmpDocId = meta.documentId ?? null;
      file.xmpInstanceId = meta.instanceId ?? null;
    }
  }

  const rootNfc = normalizePathNfc(path.resolve(vaultRoot));
  const stacks = buildImageStacks(scanned, rootNfc);
  return { files: scanned, stacks };
}

/**
 * Counts camera originals in `<vault>/imports/<session>/raw/*` without reading file contents
 * (safe for cloud-only placeholders).
 */
async function countCameraOriginalsInImports(
  vaultRoot: string,
  platform: PlatformAdapter,
): Promise<number> {
  const importsDir = path.join(path.resolve(vaultRoot), 'imports');
  let sessionNames: string[];
  try {
    sessionNames = await fs.promises.readdir(importsDir);
  } catch {
    return 0;
  }
  let count = 0;
  for (const sessionName of sessionNames) {
    const rawDir = path.join(importsDir, sessionName, 'raw');
    let entries: string[];
    try {
      entries = await fs.promises.readdir(rawDir);
    } catch {
      continue;
    }
    for (const entryName of entries) {
      const full = path.join(rawDir, entryName);
      try {
        const st = await platform.statEntry(full);
        if (!st.isFile) continue;
        const ext = path.extname(entryName).toLowerCase();
        if (RAW_EXTENSIONS.has(ext)) count += 1;
      } catch {
        // Ignore unreadable entry.
      }
    }
  }
  return count;
}

function normalizeRelativeDir(vaultRoot: string, absDir: string): string {
  const rootNfc = normalizePathNfc(path.resolve(vaultRoot));
  const dirNfc = normalizePathNfc(path.resolve(absDir));
  const rel = toNfc(path.relative(rootNfc, dirNfc)).replace(/\\/g, '/');
  return rel === '.' ? '' : rel;
}

function registerAncestorDirs(dirRel: string, set: Set<string>): void {
  if (!dirRel) return;
  let current = dirRel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  while (current && current !== '.') {
    set.add(toNfc(current).toLowerCase());
    const parent = path.posix.dirname(current);
    if (parent === current || parent === '.') break;
    current = parent;
  }
}

function extractExplicitInvNosFromMeta(meta: DualLayerMetadata | null): string[] {
  if (!meta) return [];
  const out: string[] = [];
  for (const art of meta.artworks ?? []) {
    const inv = art.invNo?.trim();
    if (inv && !inv.startsWith('DERIVED:')) {
      out.push(inv);
    }
  }
  return [...new Set(out)];
}

function extractCreatorsFromMeta(meta: DualLayerMetadata | null): string[] {
  if (!meta) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const art of meta.artworks ?? []) {
    for (const name of resolveCreators(art)) {
      const key = name.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(name);
      }
    }
  }
  return out;
}

function extractFileMeta(file: FileRecord, stack: ImageStack): DualLayerMetadata | null {
  return parseMetaJson(file.metadataJson) ?? stack.metadata ?? null;
}

function joinRelative(dirRel: string, childRel: string): string {
  const cleanChild = toNfc(childRel).replace(/\\/g, '/').replace(/^\/+/, '');
  if (!dirRel) return cleanChild;
  return `${dirRel}/${cleanChild}`;
}

function appendFolderSuffix(baseName: string, suffixNum: number): string {
  const suffix = `-${suffixNum}`;
  const maxBase = Math.max(1, MAX_FILENAME_CHARS - suffix.length);
  const trimmed = baseName.slice(0, maxBase).replace(/[-.\s]+$/, '') || 'copied';
  return `${trimmed}${suffix}`;
}

/**
 * Allocates a unique destination folder by appending `-2`, `-3`, ... to the folder name itself.
 * Filenames inside the folder are never changed.
 */
function allocateSuffixedFolder(
  baseRelDir: string,
  occupiedDirsLower: ReadonlySet<string>,
  reservedDirsLower: ReadonlySet<string>,
  canFit: (candidateDir: string) => boolean,
): string {
  const parent = path.posix.dirname(baseRelDir);
  const baseName = path.posix.basename(baseRelDir);
  for (let n = 2; n < 10_000; n++) {
    const suffixedName = appendFolderSuffix(baseName, n);
    const candidate = parent === '.' ? suffixedName : `${parent}/${suffixedName}`;
    const candidateLower = toNfc(candidate).toLowerCase();
    if (occupiedDirsLower.has(candidateLower) || reservedDirsLower.has(candidateLower)) continue;
    if (!canFit(candidate)) continue;
    return candidate;
  }
  throw new Error(`Could not find an unused folder name near "${baseRelDir}".`);
}

function resolveSelectedStacks(
  selection: CopyToVaultSelection,
  stacks: readonly ImageStack[],
  files: readonly FileRecord[],
  fileArtworkLinks?: readonly FileArtworkRow[],
): ImageStack[] {
  const stackByKey = new Map(stacks.map((s) => [s.shotKey, s]));
  const fileById = new Map(files.map((f) => [f.fileId, f]));
  if (selection.all) return [...stacks];
  const chosenKeys: string[] = [];
  const seen = new Set<string>();
  const addKey = (key: string) => {
    if (!seen.has(key) && stackByKey.has(key)) {
      seen.add(key);
      chosenKeys.push(key);
    }
  };

  for (const shotKey of selection.shotKeys ?? []) {
    addKey(shotKey);
  }
  for (const fileId of selection.fileIds ?? []) {
    const file = fileById.get(fileId);
    if (file) addKey(file.shotKey);
  }

  const wantedInvNos = new Set(
    (selection.artworkInvNos ?? []).map((inv) => inv.trim()).filter(Boolean),
  );
  if (wantedInvNos.size > 0) {
    for (const invNo of wantedInvNos) {
      const primaryKeys: string[] = [];
      const anyKeys: string[] = [];
      if (fileArtworkLinks && fileArtworkLinks.length > 0) {
        for (const link of fileArtworkLinks) {
          if (link.artwork_inv_no !== invNo) continue;
          const file = fileById.get(link.file_id);
          if (!file) continue;
          const stack = stackByKey.get(file.shotKey);
          if (!stack) continue;
          anyKeys.push(stack.shotKey);
          if (stack.assetRole !== 'exhibition_view' && link.is_primary === 1) {
            primaryKeys.push(stack.shotKey);
          }
        }
      } else {
        for (const stack of stacks) {
          const matchesMeta = stack.metadata?.artworks?.some((a) => a.invNo?.trim() === invNo);
          const matchesFile = stack.files.some((f) =>
            parseMetaJson(f.metadataJson)?.artworks?.some((a) => a.invNo?.trim() === invNo),
          );
          if (!matchesMeta && !matchesFile) continue;
          anyKeys.push(stack.shotKey);
          if (stack.assetRole !== 'exhibition_view') primaryKeys.push(stack.shotKey);
        }
      }
      const chosen = primaryKeys.length > 0 ? primaryKeys : anyKeys;
      for (const k of chosen) addKey(k);
    }
  }

  return chosenKeys.map((k) => stackByKey.get(k)!);
}

interface DestFileEntry {
  file: FileRecord;
  logicalRelDir: string;
}

/**
 * Builds a complete, side-effect-free copy plan from one TEKA vault to another.
 * Never mutates either vault or either vault's index.
 */
export async function planCopyToVault(params: PlanCopyToVaultParams): Promise<CopyToVaultPlan> {
  const { platform, exiftool } = params;
  const sourceRoot = path.resolve(params.sourceVaultRoot);
  const destRoot = path.resolve(params.destVaultRoot);

  if (!fs.existsSync(sourceRoot) || !fs.statSync(sourceRoot).isDirectory()) {
    throw new Error('The source vault folder is not available.');
  }
  if (!fs.existsSync(destRoot) || !fs.statSync(destRoot).isDirectory()) {
    throw new Error('The destination vault folder is not available.');
  }

  const sourceVaultId = readVaultId(sourceRoot);
  if (!sourceVaultId) {
    throw new Error('The source folder is not a TEKA vault.');
  }
  const destVaultId = readVaultId(destRoot);
  if (!destVaultId) {
    throw new Error('The chosen folder is not a TEKA vault. Choose an existing TEKA vault folder.');
  }
  if (sourceVaultId === destVaultId || isSameFolderOnDisk(sourceRoot, destRoot)) {
    throw new Error('Choose a different vault. You cannot copy photos into the same vault.');
  }

  const sourceInfo = readVaultDisplayInfo(sourceRoot);
  const destInfo = readVaultDisplayInfo(destRoot);

  const sourceSnapshot: VaultSnapshot =
    params.sourceStacks && params.sourceFiles
      ? { stacks: [...params.sourceStacks], files: [...params.sourceFiles] }
      : await inspectVaultSnapshot(sourceRoot, sourceVaultId, platform, exiftool);

  const selectedStacks = resolveSelectedStacks(
    params.selection,
    sourceSnapshot.stacks,
    sourceSnapshot.files,
    params.sourceFileArtworkLinks,
  );

  const cameraOriginalsCount = await countCameraOriginalsInImports(sourceRoot, platform);
  const hasCameraOriginalsInSource = cameraOriginalsCount > 0;

  if (selectedStacks.length === 0) {
    return {
      planId: `plan-${crypto.randomUUID()}`,
      createdAt: new Date().toISOString(),
      sourceVault: { id: sourceVaultId, root: sourceRoot, label: sourceInfo.label, role: sourceInfo.role },
      destVault: { id: destVaultId, root: destRoot, label: destInfo.label, role: destInfo.role },
      shots: [],
      counts: {
        totalShots: 0,
        newShots: 0,
        alreadyThereShots: 0,
        needsDecisionShots: 0,
        filesToCopy: 0,
        bytesToCopy: 0,
      },
      hasCameraOriginalsInSource,
      cameraOriginalsCount,
      cameraOriginalsNote: CAMERA_ORIGINALS_NOTE,
      presentationEntries: [],
    };
  }

  const destSnapshot = await inspectVaultSnapshot(destRoot, destVaultId, platform, exiftool);

  // Build destination lookup tables
  const destBySize = new Map<number, DestFileEntry[]>();
  const destByImageDataHash = new Map<string, DestFileEntry[]>();
  const destByDocId = new Map<string, DestFileEntry[]>();
  const destByInvNo = new Map<string, { invNo: string; folders: Set<string>; files: DestFileEntry[] }>();
  const occupiedDirsLower = new Set<string>();
  const occupiedFilesLower = new Set<string>();
  const hashCache = params.hashCache ?? new Map<string, string>();
  const hashCached = async (filePath: string): Promise<string> => {
    const st = await fs.promises.stat(filePath);
    const key = `${filePath}|${st.size}|${st.mtimeMs}|${st.ctimeMs}`;
    let sha = hashCache.get(key);
    if (!sha) {
      sha = await hashFileStream(filePath);
      hashCache.set(key, sha);
    }
    return sha;
  };

  const pushMap = <K, V>(map: Map<K, V[]>, key: K, val: V) => {
    const arr = map.get(key);
    if (arr) arr.push(val);
    else map.set(key, [val]);
  };

  for (const file of destSnapshot.files) {
    const rel = toNfc(file.relativeNfcPath).replace(/\\/g, '/');
    occupiedFilesLower.add(rel.toLowerCase());
    registerAncestorDirs(path.posix.dirname(rel), occupiedDirsLower);
    const logicalRelDir = normalizeRelativeDir(destRoot, file.logicalParentDirNfc);
    registerAncestorDirs(logicalRelDir, occupiedDirsLower);

    const entry: DestFileEntry = { file, logicalRelDir };
    pushMap(destBySize, file.stSize, entry);
    if (file.imageDataHash) pushMap(destByImageDataHash, file.imageDataHash, entry);
    const meta = parseMetaJson(file.metadataJson);
    const docId = file.xmpDocId ?? meta?.documentId ?? null;
    if (docId) pushMap(destByDocId, docId, entry);

    for (const invNo of extractExplicitInvNosFromMeta(meta)) {
      let bucket = destByInvNo.get(invNo);
      if (!bucket) {
        bucket = { invNo, folders: new Set<string>(), files: [] };
        destByInvNo.set(invNo, bucket);
      }
      if (file.assetRole !== 'exhibition_view' && logicalRelDir) {
        bucket.folders.add(logicalRelDir);
      }
      bucket.files.push(entry);
    }
  }

  const getDestSha256 = async (entry: DestFileEntry): Promise<string | null> => {
    if (entry.file.isDataless || !fs.existsSync(entry.file.rawFsPath)) return null;
    return hashCached(entry.file.rawFsPath);
  };

  const allSelectedFiles = selectedStacks.flatMap((s) => trustedFiles(s.files));
  const sourcePresentation = extractPresentationForFiles(sourceRoot, allSelectedFiles);

  const reservedDirsLower = new Set<string>();
  const reservedFilesLower = new Set<string>();
  const allocatedBySourceFolder = new Map<string, string>();
  const plannedDestAbsPaths: string[] = [];
  const presentationEntries: CopyPresentationEntry[] = [];
  const shotItems: CopyShotPlanItem[] = [];
  // One new number per old one, so shots of the same work stay together when kept separate.
  const separateNumbers = new Map<string, string>();

  const fileFitsInFolder = (
    destLogicalDir: string,
    copyFiles: ReadonlyArray<{ relFromLogical: string }>,
  ): boolean => {
    for (const item of copyFiles) {
      const candidateRel = joinRelative(destLogicalDir, item.relFromLogical);
      const lower = toNfc(candidateRel).toLowerCase();
      if (occupiedFilesLower.has(lower) || reservedFilesLower.has(lower)) return false;
    }
    return true;
  };

  for (const stack of selectedStacks) {
    const shotFiles = trustedFiles(stack.files);
    const srcLogicalRel = normalizeRelativeDir(sourceRoot, stack.logicalParentDirNfc);
    const shotInvNos = new Set<string>();
    const shotCreators = new Set<string>();
    for (const file of shotFiles) {
      const meta = extractFileMeta(file, stack);
      for (const inv of extractExplicitInvNosFromMeta(meta)) shotInvNos.add(inv);
      for (const name of extractCreatorsFromMeta(meta)) shotCreators.add(name);
    }
    const invNoList = [...shotInvNos];
    const creatorList = [...shotCreators];

    // Check cloud-only / missing source files first.
    const cloudOnlyFile = shotFiles.find((f) => f.isDataless);
    if (cloudOnlyFile) {
      shotItems.push({
        shotKey: stack.shotKey,
        displayTitle: stack.displayTitle,
        assetRole: stack.assetRole,
        creators: creatorList,
        artworkInvNos: invNoList,
        status: 'needs_decision',
        decisionReason: 'cloud_only',
        message: `“${cloudOnlyFile.fileNameNfc}” is stored in the cloud and not downloaded yet.`,
        folderSuffixed: false,
        destFolderRelative: null,
        files: shotFiles.map((f) => {
          const meta = extractFileMeta(f, stack);
          return {
            fileId: f.fileId,
            sourceAbsPath: f.rawFsPath,
            sourceRelativePath: f.relativeNfcPath,
            destAbsPath: null,
            destRelativePath: null,
            fileNameNfc: f.fileNameNfc,
            imageRole: f.imageRole,
            stSize: f.stSize,
            sourceSha256: null,
            imageDataHash: f.imageDataHash,
            documentId: f.xmpDocId ?? meta?.documentId ?? null,
            originalDocumentId: meta?.derivedFrom?.originalDocumentId ?? null,
            status: f.isDataless ? 'cloud_only' : 'copy',
            matchedDestPaths: [],
            artworkInvNos: extractExplicitInvNosFromMeta(meta),
            creators: extractCreatorsFromMeta(meta),
          };
        }),
      });
      continue;
    }

    const missingFile = shotFiles.find((f) => !fs.existsSync(f.rawFsPath));
    if (missingFile) {
      shotItems.push({
        shotKey: stack.shotKey,
        displayTitle: stack.displayTitle,
        assetRole: stack.assetRole,
        creators: creatorList,
        artworkInvNos: invNoList,
        status: 'needs_decision',
        decisionReason: 'source_missing',
        message: `“${missingFile.fileNameNfc}” could not be found in the source vault.`,
        folderSuffixed: false,
        destFolderRelative: null,
        files: shotFiles.map((f) => {
          const meta = extractFileMeta(f, stack);
          const exists = fs.existsSync(f.rawFsPath);
          return {
            fileId: f.fileId,
            sourceAbsPath: f.rawFsPath,
            sourceRelativePath: f.relativeNfcPath,
            destAbsPath: null,
            destRelativePath: null,
            fileNameNfc: f.fileNameNfc,
            imageRole: f.imageRole,
            stSize: f.stSize,
            sourceSha256: null,
            imageDataHash: f.imageDataHash,
            documentId: f.xmpDocId ?? meta?.documentId ?? null,
            originalDocumentId: meta?.derivedFrom?.originalDocumentId ?? null,
            status: exists ? 'copy' : 'source_missing',
            matchedDestPaths: [],
            artworkInvNos: extractExplicitInvNosFromMeta(meta),
            creators: extractCreatorsFromMeta(meta),
          };
        }),
      });
      continue;
    }

    // Compare each file against destination by exact SHA-256 first, then imageDataHash / DocumentID.
    const filePlans: Array<{
      item: CopyFilePlanItem;
      file: FileRecord;
      relFromLogical: string;
      matchedLogicalDirs: string[];
      matchedEntries: DestFileEntry[];
    }> = [];
    for (const file of shotFiles) {
      const meta = extractFileMeta(file, stack);
      const docId = file.xmpDocId ?? meta?.documentId ?? null;
      const origDocId = meta?.derivedFrom?.originalDocumentId ?? null;
      const sourceSha256 = await hashFileStream(file.rawFsPath);
      const relFromLogical = toNfc(
        path.relative(stack.logicalParentDirNfc, file.canonicalNfcPath).replace(/\\/g, '/'),
      );

      const exactMatches: DestFileEntry[] = [];
      for (const candidate of destBySize.get(file.stSize) ?? []) {
        const destSha = await getDestSha256(candidate);
        if (destSha === sourceSha256) exactMatches.push(candidate);
      }

      let status: CopyFilePlanItem['status'] = 'copy';
      let matchedEntries: DestFileEntry[] = [];
      if (exactMatches.length > 0) {
        status = 'identical';
        matchedEntries = exactMatches;
      } else {
        const byIdentity = new Map<string, DestFileEntry>();
        if (file.imageDataHash) {
          for (const entry of destByImageDataHash.get(file.imageDataHash) ?? []) {
            byIdentity.set(entry.file.canonicalNfcPath, entry);
          }
        }
        if (docId) {
          for (const entry of destByDocId.get(docId) ?? []) {
            byIdentity.set(entry.file.canonicalNfcPath, entry);
          }
        }
        if (byIdentity.size > 0) {
          status = 'same_photo_different_details';
          matchedEntries = [...byIdentity.values()];
        }
      }

      filePlans.push({
        file,
        relFromLogical,
        matchedLogicalDirs: matchedEntries.map((e) => e.logicalRelDir),
        matchedEntries,
        item: {
          fileId: file.fileId,
          sourceAbsPath: file.rawFsPath,
          sourceRelativePath: file.relativeNfcPath,
          destAbsPath: null,
          destRelativePath: null,
          fileNameNfc: file.fileNameNfc,
          imageRole: file.imageRole,
          stSize: file.stSize,
          sourceSha256,
          imageDataHash: file.imageDataHash,
          documentId: docId,
          originalDocumentId: origDocId,
          status,
          matchedDestPaths: matchedEntries.map((e) => e.file.relativeNfcPath),
          artworkInvNos: extractExplicitInvNosFromMeta(meta),
          creators: extractCreatorsFromMeta(meta),
        },
      });
    }

    const samePhoto = filePlans.some((fp) => fp.item.status === 'same_photo_different_details');
    const allIdentical = filePlans.every((fp) => fp.item.status === 'identical');
    // Work-number clash: matching hand-typed numbers NEVER merge on their own.
    const conflictingManualInv = invNoList.find(
      (inv) => destByInvNo.has(inv) && !isTekaGeneratedInvNo(inv),
    );
    const clash: CopyShotPlanItem['clash'] = samePhoto
      ? 'same_photo_different_details'
      : !allIdentical && conflictingManualInv
        ? 'ambiguous_work_number'
        : undefined;

    if (allIdentical) {
      shotItems.push({
        shotKey: stack.shotKey,
        displayTitle: stack.displayTitle,
        assetRole: stack.assetRole,
        creators: creatorList,
        artworkInvNos: invNoList,
        status: 'already_there',
        message: 'Already in the destination vault with identical files.',
        folderSuffixed: false,
        destFolderRelative: null,
        files: filePlans.map((fp) => fp.item),
      });
      continue;
    }

    // Work out which choices are safe for this clash, then apply the user's one.
    let choice: CopyClashChoice | undefined;
    let allowedChoices: CopyClashChoice[] = [];
    let keptDestination = false;
    let joinDirs: string[] = [];
    const renumber: CopyRenumber[] = [];
    if (clash) {
      const matched = filePlans.flatMap((fp) => fp.matchedEntries);
      const destNumbers = [
        ...new Set(
          matched.flatMap((e) => extractExplicitInvNosFromMeta(parseMetaJson(e.file.metadataJson))),
        ),
      ];
      const clashingNumbers = invNoList.filter((inv) => destByInvNo.has(inv));
      // Same picture: joinable only when it is clear which destination number is meant.
      const oneToOne = samePhoto && invNoList.length === 1 && destNumbers.length === 1;
      const canJoin =
        !samePhoto ||
        oneToOne ||
        invNoList.every(
          (inv) => destNumbers.includes(inv) || (destNumbers.length === 0 && !destByInvNo.has(inv)),
        );
      // A file that cannot take new metadata would keep the old number.
      const canSeparate = !filePlans.some(
        (fp) =>
          !isWritableMetadataExtension(fp.file.extension) &&
          extractExplicitInvNosFromMeta(parseMetaJson(fp.file.metadataJson)).some((inv) =>
            clashingNumbers.includes(inv),
          ),
      );
      allowedChoices = [
        ...(canJoin ? (['same_work'] as const) : []),
        ...(canSeparate ? (['keep_separate'] as const) : []),
        'skip',
      ];
      const asked = params.decisions?.[stack.shotKey];
      choice = asked && allowedChoices.includes(asked) ? asked : undefined;

      if (choice === 'keep_separate') {
        for (const from of clashingNumbers) {
          let to = separateNumbers.get(from);
          if (!to) {
            to = generateArtworkInvNo(stack.year);
            separateNumbers.set(from, to);
          }
          renumber.push({ from, to });
        }
        for (const fp of filePlans) fp.item.status = 'copy';
      } else if (choice === 'same_work' && samePhoto) {
        if (oneToOne && invNoList[0] !== destNumbers[0]) {
          renumber.push({ from: invNoList[0], to: destNumbers[0] });
        }
        for (const fp of filePlans) {
          if (fp.item.status === 'same_photo_different_details') {
            fp.item.status = 'kept_destination';
            keptDestination = true;
          }
        }
        joinDirs = matched.map((e) => e.logicalRelDir);
      }

      if (choice === undefined || choice === 'skip') {
        shotItems.push({
          shotKey: stack.shotKey,
          displayTitle: stack.displayTitle,
          assetRole: stack.assetRole,
          creators: creatorList,
          artworkInvNos: invNoList,
          status: 'needs_decision',
          decisionReason: clash,
          clash,
          ...(choice ? { choice } : {}),
          allowedChoices,
          ...(clash === 'ambiguous_work_number'
            ? { conflictingWorkNumber: conflictingManualInv }
            : {}),
          message:
            clash === 'same_photo_different_details'
              ? 'Same photo is already in the destination vault with different details. It was not replaced.'
              : `Destination already has a work numbered “${conflictingManualInv}”. Skipped so two works are not merged by mistake.`,
          folderSuffixed: false,
          destFolderRelative: null,
          files: filePlans.map((fp) => fp.item),
        });
        continue;
      }
    }

    // Allocate destination logical folder.
    const copyFilePlans = filePlans.filter((fp) => fp.item.status === 'copy');
    const separate = choice === 'keep_separate';
    const renumbered = (inv: string): string => renumber.find((r) => r.from === inv)?.to ?? inv;
    // The number of the existing work this shot joins: TEKA's own, or one the user confirmed.
    const joinInv =
      separate || stack.assetRole === 'exhibition_view'
        ? undefined
        : choice === 'same_work'
          ? invNoList.map(renumbered).find((inv) => destByInvNo.has(inv))
          : invNoList.find((inv) => isTekaGeneratedInvNo(inv) && destByInvNo.has(inv));

    if (choice && copyFilePlans.length === 0) {
      shotItems.push({
        shotKey: stack.shotKey,
        displayTitle: stack.displayTitle,
        assetRole: stack.assetRole,
        creators: creatorList,
        artworkInvNos: invNoList,
        status: 'already_there',
        clash,
        choice,
        allowedChoices,
        message:
          'Same work. The photo already in the destination vault is kept, and nothing is copied.',
        folderSuffixed: false,
        destFolderRelative: null,
        files: filePlans.map((fp) => fp.item),
      });
      continue;
    }

    let destLogicalDir: string;
    let folderSuffixed = false;
    let joinedWorkInvNo: string | undefined;

    // 1. Partial-shot join: some files already exist identically in a destination folder.
    const partialDestDir = separate
      ? undefined
      : [
          ...filePlans
            .filter((fp) => fp.item.status === 'identical')
            .flatMap((fp) => fp.matchedLogicalDirs),
          ...joinDirs,
        ].find((dir) => fileFitsInFolder(dir, copyFilePlans));

    if (partialDestDir !== undefined) {
      destLogicalDir = partialDestDir;
      if (joinInv) joinedWorkInvNo = joinInv;
    } else if (joinInv) {
      // 2. Join an existing work by TEKA-generated or user-confirmed inventory number.
      joinedWorkInvNo = joinInv;
      const existingFolders = [...(destByInvNo.get(joinInv)?.folders ?? [])].sort();
      const targetWorkDir = existingFolders[0] ?? srcLogicalRel;
      if (targetWorkDir && fileFitsInFolder(targetWorkDir, copyFilePlans)) {
        destLogicalDir = targetWorkDir;
      } else if (!targetWorkDir && fileFitsInFolder('', copyFilePlans)) {
        destLogicalDir = '';
      } else {
        const base = targetWorkDir || 'copied';
        destLogicalDir = allocateSuffixedFolder(base, occupiedDirsLower, reservedDirsLower, (d) =>
          fileFitsInFolder(d, copyFilePlans),
        );
        folderSuffixed = true;
      }
    } else {
      // 3. New work / exhibition view / other: names and titles NEVER join existing folders.
      // Shots kept separate never share a folder with ones that were not.
      const folderKey = `${separate ? 'separate' : 'plain'}:${srcLogicalRel}`;
      const prevAllocated = srcLogicalRel ? allocatedBySourceFolder.get(folderKey) : undefined;
      if (prevAllocated && fileFitsInFolder(prevAllocated, copyFilePlans)) {
        destLogicalDir = prevAllocated;
        folderSuffixed = prevAllocated !== srcLogicalRel;
      } else if (!srcLogicalRel || BARE_YEAR_RE.test(srcLogicalRel)) {
        if (fileFitsInFolder(srcLogicalRel, copyFilePlans)) {
          destLogicalDir = srcLogicalRel;
        } else {
          const fallbackBase = srcLogicalRel ? `${srcLogicalRel}/copied` : 'copied';
          destLogicalDir = allocateSuffixedFolder(
            fallbackBase,
            occupiedDirsLower,
            reservedDirsLower,
            (d) => fileFitsInFolder(d, copyFilePlans),
          );
          folderSuffixed = true;
        }
      } else {
        const lowerSrcDir = toNfc(srcLogicalRel).toLowerCase();
        if (
          !occupiedDirsLower.has(lowerSrcDir) &&
          !reservedDirsLower.has(lowerSrcDir) &&
          fileFitsInFolder(srcLogicalRel, copyFilePlans)
        ) {
          destLogicalDir = srcLogicalRel;
        } else {
          destLogicalDir = allocateSuffixedFolder(
            srcLogicalRel,
            occupiedDirsLower,
            reservedDirsLower,
            (d) => fileFitsInFolder(d, copyFilePlans),
          );
          folderSuffixed = true;
        }
        allocatedBySourceFolder.set(folderKey, destLogicalDir);
      }
    }

    registerAncestorDirs(destLogicalDir, reservedDirsLower);
    for (const fp of copyFilePlans) {
      const destRelativePath = joinRelative(destLogicalDir, fp.relFromLogical);
      const destAbsPath = path.join(destRoot, ...destRelativePath.split('/'));
      fp.item.destRelativePath = destRelativePath;
      fp.item.destAbsPath = destAbsPath;
      reservedFilesLower.add(toNfc(destRelativePath).toLowerCase());
      registerAncestorDirs(path.posix.dirname(destRelativePath), reservedDirsLower);
      plannedDestAbsPaths.push(destAbsPath);

      const changes = renumber.filter((r) => fp.item.artworkInvNos.includes(r.from));
      if (changes.length > 0) {
        fp.item.renumber = changes;
        fp.item.artworkInvNos = fp.item.artworkInvNos.map(renumbered);
      }
      if (fp.matchedEntries.length > 0) fp.item.sharesIdentity = true;

      // The destination's own cover and order for the same picture are left as they are.
      const pres = fp.item.sharesIdentity ? undefined : sourcePresentation.get(fp.file.fileId);
      if (pres) {
        presentationEntries.push({
          documentId: fp.item.documentId ?? pres.documentId,
          contentHash: fp.file.imageDataHash ?? pres.contentHash,
          file: destRelativePath,
          ...(pres.order !== undefined ? { order: pres.order } : {}),
          ...(pres.coverChosenAt !== undefined ? { coverChosenAt: pres.coverChosenAt } : {}),
        });
      }
    }

    let message: string;
    if (separate) {
      message =
        renumber.length > 0
          ? `Kept separate. The copy’s work number changes: ${renumber.map((r) => `“${r.from}” becomes ${r.to}`).join(', ')}.`
          : 'Kept separate, as its own files in the destination vault.';
    } else if (keptDestination) {
      message = `Same work. The photo already there is kept. ${copyFilePlans.length} other ${copyFilePlans.length === 1 ? 'file is' : 'files are'} copied.`;
    } else if (joinedWorkInvNo) {
      message = folderSuffixed
        ? `Joins work ${joinedWorkInvNo} in a new folder name to avoid overwriting a file.`
        : `Joins existing work ${joinedWorkInvNo}.`;
    } else if (folderSuffixed) {
      message = `Copied into a new folder (“${destLogicalDir}”) to avoid a name clash.`;
    } else {
      message = `Ready to copy (${copyFilePlans.length} ${copyFilePlans.length === 1 ? 'file' : 'files'}).`;
    }

    shotItems.push({
      shotKey: stack.shotKey,
      displayTitle: stack.displayTitle,
      assetRole: stack.assetRole,
      creators: creatorList,
      artworkInvNos: invNoList,
      status: 'new',
      message,
      ...(joinedWorkInvNo ? { joinedWorkInvNo } : {}),
      ...(clash ? { clash, choice, allowedChoices } : {}),
      folderSuffixed,
      destFolderRelative: destLogicalDir || '.',
      files: filePlans.map((fp) => fp.item),
    });
  }

  if (plannedDestAbsPaths.length > 0) {
    const validation = validateDestinationPaths(plannedDestAbsPaths, { rootDir: destRoot });
    if (!validation.valid) {
      throw new Error(
        `Some destination file names are not valid for this vault: ${validation.errors.join('; ')}`,
      );
    }
  }

  const newShots = shotItems.filter((s) => s.status === 'new');
  const alreadyThereShots = shotItems.filter((s) => s.status === 'already_there');
  const needsDecisionShots = shotItems.filter((s) => s.status === 'needs_decision');
  const allCopyFiles = newShots.flatMap((s) => s.files.filter((f) => f.status === 'copy'));
  const bytesToCopy = allCopyFiles.reduce((sum, f) => sum + f.stSize, 0);

  return {
    planId: `plan-${crypto.randomUUID()}`,
    createdAt: new Date().toISOString(),
    sourceVault: {
      id: sourceVaultId,
      root: sourceRoot,
      label: sourceInfo.label,
      role: sourceInfo.role,
    },
    destVault: {
      id: destVaultId,
      root: destRoot,
      label: destInfo.label,
      role: destInfo.role,
    },
    shots: shotItems,
    counts: {
      totalShots: shotItems.length,
      newShots: newShots.length,
      alreadyThereShots: alreadyThereShots.length,
      needsDecisionShots: needsDecisionShots.length,
      filesToCopy: allCopyFiles.length,
      bytesToCopy,
    },
    hasCameraOriginalsInSource,
    cameraOriginalsCount,
    cameraOriginalsNote: CAMERA_ORIGINALS_NOTE,
    presentationEntries,
  };
}
