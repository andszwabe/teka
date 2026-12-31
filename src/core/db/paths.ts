import crypto from 'node:crypto';
import path from 'node:path';
import { normalizePathNfc } from '../naming/unicode';

/** The index's file name; a set-aside one keeps it as a prefix. */
export const INDEX_DB_FILE = 'index.sqlite';

export function computeArchiveHash(archiveRootPath: string): string {
  const canonical = normalizePathNfc(path.resolve(archiveRootPath));
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 16);
}

export interface ArchiveCachePaths {
  archiveHash: string;
  archiveCacheDir: string;
  dbPath: string;
  opsDbPath: string;
  imagesDir: string;
  thumbsDir: string;
  stagingRootDir: string;
  backupRootDir: string;
  locksRootDir: string;
}

export function resolvePreferencesPath(configBaseDir: string): string {
  return path.join(configBaseDir, 'preferences.json');
}

/** Legacy app-config journal path (retained only for reference; journals live in local `ops.sqlite`, D-148). */
export function resolveMetadataJournalPath(configBaseDir: string): string {
  return path.join(configBaseDir, 'journal', 'metadata-journal.jsonl');
}

/**
 * Legacy vault journal path (`<vault>/.teka/journal/metadata-journal.jsonl`).
 * D-148 (exception to D-113): undo history moved out of the vault into local `ops.sqlite`.
 * Retained solely for one-time read-only migration on first open; TEKA never creates or writes under
 * `<vault>/.teka/journal/` anymore.
 */
export function resolveVaultJournalPath(vaultRoot: string): string {
  return path.join(
    normalizePathNfc(path.resolve(vaultRoot)),
    '.teka',
    'journal',
    'metadata-journal.jsonl',
  );
}

/**
 * Legacy vault history-session boundary mirror path (`<vault>/.teka/journal/history-state.json`).
 * D-148: retained only as a path reference; TEKA no longer writes or validates this file.
 */
export function resolveVaultHistoryStatePath(vaultRoot: string): string {
  return path.join(
    normalizePathNfc(path.resolve(vaultRoot)),
    '.teka',
    'journal',
    'history-state.json',
  );
}

export function resolveAppLogPath(configBaseDir: string): string {
  return path.join(configBaseDir, 'logs', 'teka.log');
}

export function resolveSessionCachePaths(
  cacheBaseDir: string,
  sessionId: string,
): { sessionCacheDir: string; dbPath: string } {
  const safeId = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const sessionCacheDir = path.join(cacheBaseDir, 'sessions', safeId);
  return {
    sessionCacheDir,
    dbPath: path.join(sessionCacheDir, 'provenance.sqlite'),
  };
}

export function resolveLockDir(cacheBaseDir: string): string {
  return path.join(cacheBaseDir, 'locks');
}

/**
 * Resolves the per-vault cache/data layout per D-113 / RESEARCH-5 §6(1):
 * - the index lives in app data (`<data>/teka/archives/<vaultId>/index.sqlite`), keyed by the vault's own
 *   id from `<vault>/.teka/vault.json` — never by a hash of the vault path, so a moved vault keeps its
 *   index;
 * - the local operations database (`ops.sqlite`) sits beside it as a separate file, holding both
 *   crash-recovery state (`batch_tx`, `tx_ops`) and the metadata journal/undo history (D-148 exception
 *   to D-113), because the index may be thrown away at any time and interrupted writes / undo history
 *   must not be;
 * - thumbnails stay in the cache (genuinely disposable derivations);
 * - when no vaultId is supplied (legacy callers, tests, a vault with no state file yet) the old
 *   path-hash keying is the fallback so nothing breaks before the caller can read the identity.
 */
export function resolveArchiveCachePaths(
  cacheBaseDir: string,
  archiveRootPath: string,
  options: { dataBaseDir?: string; vaultId?: string | null } = {},
): ArchiveCachePaths {
  const vaultId = options.vaultId && /^[0-9a-f-]{36}$/i.test(options.vaultId) ? options.vaultId : null;
  const archiveHash = vaultId ?? computeArchiveHash(archiveRootPath);
  const dataBaseDir = options.dataBaseDir ?? cacheBaseDir;
  const archiveCacheDir = path.join(cacheBaseDir, 'archives', archiveHash);
  const archiveDataDir = path.join(dataBaseDir, 'archives', archiveHash);
  return {
    archiveHash,
    archiveCacheDir,
    dbPath: path.join(archiveDataDir, INDEX_DB_FILE),
    opsDbPath: path.join(archiveDataDir, 'ops.sqlite'),
    imagesDir: path.join(archiveDataDir, 'images'),
    thumbsDir: path.join(archiveCacheDir, 'thumbs'),
    stagingRootDir: path.join(cacheBaseDir, 'staging'),
    backupRootDir: path.join(cacheBaseDir, 'backup'),
    locksRootDir: resolveLockDir(cacheBaseDir),
  };
}
