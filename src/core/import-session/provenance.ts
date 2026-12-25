import fs from 'node:fs';
import path from 'node:path';
import type { MediaFamily } from '../../shared/types';
import { resolveSessionCachePaths } from '../db/paths';
import {
  getFingerprint,
  getLink,
  type ProvenanceFingerprintRow,
  type ProvenanceLinkRow,
} from '../db/queries';
import { normalizePathNfc, toNfc } from '../naming/unicode';
import type { PlatformAdapter } from '../platform';
import { ProvenanceService } from '../provenance/provenance-service';
import { classifyMediaFamily, shouldIgnoreFsEntry } from '../scanner/classify';
import {
  clearSessionLinkSource,
  getSessionAssetById,
  listSessionAssets,
  openSessionProvenanceDb,
  upsertSessionAsset,
  type SessionAssetRow,
} from '../sessions/session-db';
import { assertFilesLocal } from './cloud-only';

/**
 * The session copy replaces the old pre-process: after the files are placed, the originals in
 * `raw/` and the artist's exports in `edited/` are fingerprinted and matched so the archive plan
 * can embed the D-100 provenance block. The index is cache, never a second source of truth.
 */

export interface SessionProvenanceMatchEntry {
  asset: SessionAssetRow;
  fingerprint: ProvenanceFingerprintRow | null;
  link: ProvenanceLinkRow | null;
  sourceAsset: SessionAssetRow | null;
  sourceFingerprint: ProvenanceFingerprintRow | null;
}

export interface SessionProvenanceLookup {
  sessionId: string;
  sessionLabel: string;
  byFsPath: Map<string, SessionProvenanceMatchEntry>;
}

export interface SessionProvenanceProgress {
  done: number;
  total: number;
}

interface SessionFile {
  /** POSIX path relative to the walked root, NFC. */
  relPath: string;
  fsPath: string;
}

/** The media files of the given families below `root`, in a stable order; nothing is opened. */
export function collectSessionFiles(
  root: string,
  families: readonly MediaFamily[],
): SessionFile[] {
  const found: SessionFile[] = [];

  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || shouldIgnoreFsEntry(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!families.includes(classifyMediaFamily(path.extname(entry.name), false))) continue;
      found.push({
        relPath: toNfc(path.relative(root, fullPath).split(path.sep).join('/')),
        fsPath: fullPath,
      });
    }
  };

  walk(root);
  return found.sort((left, right) =>
    left.relPath < right.relPath ? -1 : left.relPath > right.relPath ? 1 : 0,
  );
}

function sessionAsset(
  sessionId: string,
  role: 'raw' | 'export',
  file: SessionFile,
  createdAt: string,
): SessionAssetRow {
  return {
    assetId: `${role}-${file.relPath}`,
    sessionId,
    role,
    relPath: file.relPath,
    fsPath: file.fsPath,
    originalName: toNfc(path.basename(file.fsPath)),
    maker: '',
    createdAt,
  };
}

/**
 * Builds the session's provenance index from what the copy placed: `raw/` originals and `edited/`
 * exports. Returns without touching the DB when either side is empty — a delivery with no
 * originals has nothing to match, and the plan embeds no block (the behaviour before D-100).
 */
export async function buildSessionProvenance(
  platform: PlatformAdapter,
  sessionId: string,
  sessionDir: string,
  onProgress?: (progress: SessionProvenanceProgress) => void,
): Promise<void> {
  const rawFiles = collectSessionFiles(path.join(sessionDir, 'raw'), ['raw']);
  const exportFiles = collectSessionFiles(path.join(sessionDir, 'edited'), ['raster']);
  if (rawFiles.length === 0 || exportFiles.length === 0) return;
  await assertFilesLocal(platform, [...rawFiles, ...exportFiles].map((file) => file.fsPath));

  const total = rawFiles.length + exportFiles.length * 2;
  let done = 0;
  const report = (): void => onProgress?.({ done, total });
  report();

  const sdb = openSessionProvenanceDb(platform.getCacheBaseDir(), sessionId);
  try {
    const createdAt = new Date().toISOString();
    const rawRows = rawFiles.map((file) => sessionAsset(sessionId, 'raw', file, createdAt));
    const exportRows = exportFiles.map((file) =>
      sessionAsset(sessionId, 'export', file, createdAt),
    );
    for (const row of [...rawRows, ...exportRows]) {
      upsertSessionAsset(sdb.db, row);
    }

    const provenance = new ProvenanceService({ db: sdb.db });

    for (const row of [...rawRows, ...exportRows]) {
      await provenance.fingerprintAsset(row.assetId, row.fsPath);
      done += 1;
      report();
    }

    // Only the originals present now are sources: never a sibling export, never a stale RAW row.
    const rawIds = new Set(rawRows.map((row) => row.assetId));
    for (const row of exportRows) {
      const match = await provenance.findSource(row.assetId, rawIds);
      if (match.status !== 'linked') {
        clearSessionLinkSource(sdb.db, row.assetId);
      }
      done += 1;
      report();
    }
  } finally {
    sdb.close();
  }
}

/**
 * Loads the index written by `buildSessionProvenance` so `planIngest` can embed the block without
 * recomputing matches. `null` when the session never built one (a delivery without originals).
 */
export function loadImportSessionProvenance(
  platform: PlatformAdapter,
  sessionId: string,
  sessionLabel: string,
): SessionProvenanceLookup | null {
  const { dbPath } = resolveSessionCachePaths(platform.getCacheBaseDir(), sessionId);
  if (!fs.existsSync(dbPath)) return null;

  const byFsPath = new Map<string, SessionProvenanceMatchEntry>();
  const sdb = openSessionProvenanceDb(platform.getCacheBaseDir(), sessionId);
  try {
    for (const asset of listSessionAssets(sdb.db, sessionId)) {
      const fingerprint = getFingerprint(sdb.db, asset.assetId);
      const link = getLink(sdb.db, asset.assetId);
      const sourceAsset = link?.sourceAssetId
        ? getSessionAssetById(sdb.db, link.sourceAssetId)
        : null;
      const sourceFingerprint = link?.sourceAssetId
        ? getFingerprint(sdb.db, link.sourceAssetId)
        : null;

      byFsPath.set(normalizePathNfc(path.resolve(asset.fsPath)), {
        asset,
        fingerprint,
        link,
        sourceAsset,
        sourceFingerprint,
      });
    }
  } finally {
    sdb.close();
  }

  return { sessionId, sessionLabel, byFsPath };
}
