import fs from 'node:fs';
import path from 'node:path';
import {
  IMPORT_CONTEXT_FILE,
  normalizeImportContext,
  type ImportContextFile,
} from '../../shared/import-context';
import type { TaskProgressSink } from '../../shared/progress';
import { extractZipSource, isZipFileByMagic, listZipEntries, type ZipExtractProgress } from '../ingest/zip';
import {
  collectDelivery,
  computeDeliveryStats,
  deriveCardGroups,
  flagOutliers,
  type OutlierCode,
  type StackFile,
} from '../ingest/stacking';
import { createDefaultPlatformAdapter, type PlatformAdapter } from '../platform';
import { normalizePathNfc } from '../naming/unicode';
import { shouldIgnoreFsEntry } from '../scanner/classify';
import { readJson } from './atomic-json';
import { assertFilesLocal, cloudOnlyRefusal } from './cloud-only';
import { ImportRefusalError } from './types';

/**
 * The source screen's one read (spec §3.4): what is in the chosen delivery and what looks unrelated
 * to the rest. Nothing here writes, copies or renames; a `.zip` is extracted into the cache dir only.
 */

export interface SourceProbeNotice {
  fsPath: string;
  code: OutlierCode;
  reason: string;
}

export interface SourceProbe {
  kind: 'folder' | 'zip';
  /** Media files seen (camera originals + rasters + sidecars): the number the source screen prints. */
  imageCount: number;
  /** Their combined size, so the summary can state what the copy will cost. */
  totalBytes: number;
  /** Derived shot cards. */
  shotCount: number;
  /** All directories below the delivery root. */
  subfolderCount: number;
  rawsFound: boolean;
  rawsByExtension: Record<string, number>;
  /**
   * One notice per flagged file, so the line reads "N files look unrelated to the rest".
   * `reason` joins every flag sentence the file earned; `code` is its first flag.
   */
  outlierNotices: SourceProbeNotice[];
  /** Hydrated when the delivery folder carries `import.json` (D-96). */
  importContext: ImportContextFile | null;
}

const DELIVERY_FAMILIES: ReadonlySet<string> = new Set(['raw', 'raster', 'sidecar']);

function nodePlatform(platform: PlatformAdapter): NodeJS.Platform {
  return platform.platformName === 'other' ? 'linux' : platform.platformName;
}

export function detectSourceKind(resolvedPath: string): 'folder' | 'zip' {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolvedPath);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw unreadable(resolvedPath, 'the path does not exist');
    }
    throw unreadable(
      resolvedPath,
      err instanceof Error ? err.message : 'the path cannot be accessed',
    );
  }

  if (stat.isDirectory()) {
    return 'folder';
  }

  if (stat.isFile()) {
    let isZip: boolean;
    try {
      isZip = isZipFileByMagic(resolvedPath);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw unreadable(resolvedPath, detail);
    }
    if (isZip) {
      return 'zip';
    }
  }

  throw new ImportRefusalError(
    'SOURCE_UNREADABLE',
    `"${path.basename(resolvedPath)}" is not a folder or a .zip file. Drop a delivery folder or a .zip file instead.`,
    ['Choose a folder containing the photographs, or a .zip file of that folder.'],
  );
}

function unreadable(sourcePath: string, detail: string): ImportRefusalError {
  return new ImportRefusalError(
    'SOURCE_UNREADABLE',
    `The source at ${sourcePath} cannot be read: ${detail}.`,
    ['Check that the folder or .zip file still exists and that you can open it.'],
  );
}

export interface ProbeSourceOptions {
  onProgress?: TaskProgressSink;
  platform?: PlatformAdapter;
  /** The vault currently open in this process, so choosing it (or a folder inside it) is refused. */
  currentVaultPath?: string | null;
}

export async function resolveDeliveryRoot(
  sourcePath: string,
  kind: 'folder' | 'zip',
  platform: PlatformAdapter,
  onExtractProgress?: (progress: ZipExtractProgress) => void,
): Promise<string> {
  const resolved = path.resolve(sourcePath);

  if (kind === 'zip') {
    await assertFilesLocal(platform, [resolved]);
    try {
      const extraction = await extractZipSource(resolved, platform.getCacheBaseDir(), {
        platform: nodePlatform(platform),
        onProgress: onExtractProgress,
      });
      return extraction.deliveryRoot;
    } catch (error) {
      // Already a whole sentence that says what to do next.
      throw new ImportRefusalError(
        'SOURCE_UNREADABLE',
        error instanceof Error ? error.message : 'The zip file could not be opened.',
      );
    }
  }

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(resolved);
  } catch {
    throw unreadable(resolved, 'the path does not exist');
  }
  if (!stat.isDirectory()) {
    throw unreadable(resolved, 'the path is not a folder');
  }
  return resolved;
}

/** Every directory below the root, not just the immediate children. */
async function countSubfolders(root: string): Promise<number> {
  let count = 0;
  const pending: string[] = [root];

  while (pending.length > 0) {
    const directory = pending.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (shouldIgnoreFsEntry(entry.name) || entry.isSymbolicLink()) continue;
      if (!entry.isDirectory()) continue;
      count += 1;
      pending.push(path.join(directory, entry.name));
    }
  }

  return count;
}

function rawsByExtensionOf(files: ReadonlyArray<StackFile>): Record<string, number> {
  const histogram = new Map<string, number>();
  for (const file of files) {
    if (file.family !== 'raw') continue;
    histogram.set(file.extension, (histogram.get(file.extension) ?? 0) + 1);
  }

  const result: Record<string, number> = {};
  for (const extension of [...histogram.keys()].sort()) {
    result[extension] = histogram.get(extension) as number;
  }
  return result;
}

function noticesOf(files: ReadonlyArray<StackFile>): SourceProbeNotice[] {
  const notices: SourceProbeNotice[] = [];
  for (const file of files) {
    if (file.flags.length === 0) continue;
    notices.push({
      fsPath: file.fsPath,
      code: file.flags[0].code,
      reason: file.flags.map((flag) => flag.reason).join(' '),
    });
  }
  return notices;
}

function importContextOf(deliveryRoot: string): ImportContextFile | null {
  try {
    return normalizeImportContext(
      readJson<ImportContextFile>(path.join(deliveryRoot, IMPORT_CONTEXT_FILE)),
    );
  } catch {
    // An optional context never turns a readable delivery into a refusal.
    return null;
  }
}

function isPlatformAdapter(
  value: PlatformAdapter | ProbeSourceOptions | undefined,
): value is PlatformAdapter {
  return typeof value === 'object' && value !== null && 'getCacheBaseDir' in value;
}

const VAULT_STATE_DIR = '.teka';
const VAULT_STATE_FILE = 'vault.json';

/**
 * O(1) vault evidence: one stat of `<root>/.teka/vault.json` and one small JSON read. The vault id
 * is written as `vaultId` by `vault-id.ts`; `id` is accepted too so the marker remains recognisable
 * if that property is ever renamed. An empty `.teka/` folder is not evidence.
 */
function readVaultMarkerId(root: string): string | null {
  const markerPath = path.join(root, VAULT_STATE_DIR, VAULT_STATE_FILE);
  try {
    if (!fs.statSync(markerPath).isFile()) return null;
    const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const id =
      typeof record.id === 'string' && record.id.trim() ? record.id : record.vaultId;
    return typeof id === 'string' && id.trim().length > 0 ? id.trim() : null;
  } catch {
    // No marker, unreadable marker or malformed JSON: not a vault source. Extraction reports
    // genuine readability problems with its own, clearer refusal.
    return null;
  }
}

/** The same path, or any path below it. Comparison is NFC and boundary-safe (`vault-2` is not inside `vault`). */
export function isSameOrInside(candidate: string, root: string): boolean {
  const child = normalizePathNfc(path.resolve(candidate));
  const parent = normalizePathNfc(path.resolve(root));
  const comparand = process.platform === 'win32' ? child.toLowerCase() : child;
  const base = process.platform === 'win32' ? parent.toLowerCase() : parent;
  if (comparand === base) return true;
  return comparand.startsWith(base.endsWith(path.sep) ? base : `${base}${path.sep}`);
}

function vaultSourceRefusal(vaultPath?: string): ImportRefusalError {
  return new ImportRefusalError(
    'source_is_vault',
    'This folder is already a TEKA vault.',
    ['Open this vault instead of importing it into another vault.'],
    vaultPath,
  );
}

/**
 * Reads only the archive's entry list: a marker at the archive root (`.teka/vault.json`) or inside
 * its single top-level folder (`<vault>/.teka/vault.json`) means the zip is a vault, not a delivery.
 */
async function zipHasVaultRootMarker(zipPath: string): Promise<boolean> {
  let entries: string[];
  try {
    entries = await listZipEntries(zipPath);
  } catch {
    // A missing `unzip` or a corrupt archive is reported by extraction, not by this cheap check.
    return false;
  }
  return entries.some((entry) => {
    const segments = entry.replace(/\\/g, '/').split('/').filter((segment) => segment.length > 0);
    return (
      (segments.length === 2 && segments[0] === VAULT_STATE_DIR && segments[1] === VAULT_STATE_FILE) ||
      (segments.length === 3 &&
        segments[1] === VAULT_STATE_DIR &&
        segments[2] === VAULT_STATE_FILE)
    );
  });
}

/** A TEKA vault is never a delivery; refuse before the walk, the copy or any session folder exists. */
async function refuseVaultSource(
  resolved: string,
  kind: 'folder' | 'zip',
  currentVaultPath: string | null,
): Promise<void> {
  if (kind === 'folder') {
    if (currentVaultPath && isSameOrInside(resolved, currentVaultPath)) {
      throw vaultSourceRefusal(path.resolve(currentVaultPath));
    }
    const markerId = readVaultMarkerId(resolved);
    if (markerId) throw vaultSourceRefusal(resolved);
    return;
  }

  if (await zipHasVaultRootMarker(resolved)) {
    // The vault is inside the archive; there is no folder to open until the artist extracts it.
    throw vaultSourceRefusal();
  }
}

export async function probeSource(
  pathOrZip: string,
  platformOrOptions?: PlatformAdapter | ProbeSourceOptions,
  maybeOptions?: ProbeSourceOptions,
): Promise<SourceProbe> {
  const options = isPlatformAdapter(platformOrOptions) ? maybeOptions : platformOrOptions;
  const platform = isPlatformAdapter(platformOrOptions)
    ? platformOrOptions
    : (options?.platform ?? createDefaultPlatformAdapter());
  const onProgress = options?.onProgress;

  const resolved = path.resolve(pathOrZip);
  // The archive itself, the vault marker and the import context are read before the photographs are.
  await assertFilesLocal(platform, [
    resolved,
    path.join(resolved, VAULT_STATE_DIR, VAULT_STATE_FILE),
    path.join(resolved, IMPORT_CONTEXT_FILE),
  ]);
  const kind = detectSourceKind(resolved);
  await refuseVaultSource(resolved, kind, options?.currentVaultPath?.trim() || null);
  const deliveryRoot = await resolveDeliveryRoot(
    resolved,
    kind,
    platform,
    onProgress
      ? (extract) => {
          if (extract.total > 0) {
            onProgress({
              task: 'probe',
              stage: 'extracting',
              done: extract.done,
              total: extract.total,
              label: 'Unpacking the .zip file',
            });
          }
        }
      : undefined,
  );

  let collected: StackFile[];
  try {
    collected = await collectDelivery(deliveryRoot, platform, { onProgress });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw unreadable(resolved, detail);
  }

  const files = collected.filter((file) => DELIVERY_FAMILIES.has(file.family));
  if (files.length === 0) {
    throw new ImportRefusalError(
      'SOURCE_EMPTY',
      `The source at ${resolved} contains no image files.`,
      ['Choose the folder that holds the photographs, or a .zip of it.'],
    );
  }
  const cloudOnly = files.filter((file) => file.dataless);
  if (cloudOnly.length > 0) throw cloudOnlyRefusal(cloudOnly.map((file) => file.fsPath));

  onProgress?.({
    task: 'probe',
    stage: 'grouping',
    done: 0,
    total: 0,
    label: 'Grouping shots',
  });

  const groups = deriveCardGroups(files, {});
  const stats = computeDeliveryStats(files, groups);
  flagOutliers(groups, files, stats);

  const result: SourceProbe = {
    kind,
    imageCount: files.length,
    totalBytes: files.reduce((sum, file) => sum + file.size, 0),
    shotCount: groups.length,
    subfolderCount: await countSubfolders(deliveryRoot),
    rawsFound: files.some((file) => file.family === 'raw'),
    rawsByExtension: rawsByExtensionOf(files),
    outlierNotices: noticesOf(files),
    importContext: importContextOf(deliveryRoot),
  };

  onProgress?.({
    task: 'probe',
    stage: 'grouping',
    done: 0,
    total: 0,
    label: 'Grouping shots',
    finished: true,
  });

  return result;
}
