import fs from 'node:fs';
import path from 'node:path';
import {
  ORIGIN_SCHEMA_VERSION,
  type OriginCopiedFileRecord,
  type OriginTransferRecord,
  type OriginTransferState,
  type VaultOriginFile,
} from '../../shared/transfer';
import { isKeeperRole } from '../../shared/profile';
import type {
  ArtworkSummary,
  EventSummary,
  FileRecord,
  ImageStack,
  UserRole,
} from '../../shared/types';
import type { OpsDb } from '../db/ops-db';
import { trustedFiles } from '../identity/conflict-copy';
import { readJson, writeJsonAtomic } from '../import-session/atomic-json';
import { toNfc } from '../naming/unicode';
import { mergeTransferredPresentation } from '../vault/presentation';
import { ensureDirInVault } from '../vault/root-guard';
import { isVaultId, readJsonObjectForUpdate } from '../vault/vault-id';

const ORIGINS_SUBDIR = 'origins';
const TRANSFER_TX_PREFIX = 'vault_copy:';

export function originsDirPath(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), '.teka', ORIGINS_SUBDIR);
}

/**
 * Path to `<vault>/.teka/origins/<sourceVaultId>.json`.
 * Rejects anything that is not a valid UUID vault ID so paths cannot escape `.teka/origins/`.
 */
export function originFilePath(vaultRoot: string, sourceVaultId: string): string {
  if (!isVaultId(sourceVaultId)) {
    throw new Error(`Invalid source vault ID: ${sourceVaultId}`);
  }
  return path.join(originsDirPath(vaultRoot), `${sourceVaultId.toLowerCase()}.json`);
}

export function formatTransferTxType(sourceVaultId: string, transferId: string): string {
  return `${TRANSFER_TX_PREFIX}${sourceVaultId.toLowerCase()}:${transferId}`;
}

export function parseTransferTxType(
  txType: string,
): { sourceVaultId: string; transferId: string } | null {
  if (!txType.startsWith(TRANSFER_TX_PREFIX)) return null;
  const rest = txType.slice(TRANSFER_TX_PREFIX.length);
  const sep = rest.indexOf(':');
  if (sep <= 0) return null;
  const sourceVaultId = rest.slice(0, sep);
  const transferId = rest.slice(sep + 1);
  if (!isVaultId(sourceVaultId) || !transferId) return null;
  return { sourceVaultId, transferId };
}

function parseTransfers(raw: unknown): OriginTransferRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: OriginTransferRecord[] = [];
  for (const item of raw as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<OriginTransferRecord>;
    if (typeof rec.transferId !== 'string' || !rec.transferId) continue;
    if (typeof rec.sourceVaultId !== 'string' || !isVaultId(rec.sourceVaultId)) continue;
    if (
      rec.state !== 'in_progress' &&
      rec.state !== 'completed' &&
      rec.state !== 'rolled_back' &&
      rec.state !== 'failed'
    ) {
      continue;
    }
    const files: OriginCopiedFileRecord[] = Array.isArray(rec.files)
      ? rec.files
          .filter((f): f is OriginCopiedFileRecord => Boolean(f && typeof f === 'object'))
          .map((f) => ({
            sourceRelativePath: typeof f.sourceRelativePath === 'string' ? f.sourceRelativePath : '',
            destRelativePath: typeof f.destRelativePath === 'string' ? f.destRelativePath : '',
            documentId: typeof f.documentId === 'string' && f.documentId ? f.documentId : null,
            originalDocumentId:
              typeof f.originalDocumentId === 'string' && f.originalDocumentId
                ? f.originalDocumentId
                : null,
            imageDataHash:
              typeof f.imageDataHash === 'string' && f.imageDataHash ? f.imageDataHash : null,
            fileSha256: typeof f.fileSha256 === 'string' && f.fileSha256 ? f.fileSha256 : null,
            artworkInvNos: Array.isArray(f.artworkInvNos)
              ? f.artworkInvNos.filter((v): v is string => typeof v === 'string' && v.length > 0)
              : [],
            creators: Array.isArray(f.creators)
              ? f.creators.filter((v): v is string => typeof v === 'string' && v.length > 0)
              : [],
            ...(Array.isArray(f.renumbered) ? { renumbered: f.renumbered } : {}),
            ...(f.sharesIdentity === true ? { sharesIdentity: true } : {}),
          }))
      : [];
    out.push({
      ...rec,
      transferId: rec.transferId,
      txId: typeof rec.txId === 'string' && rec.txId ? rec.txId : null,
      state: rec.state,
      startedAt: typeof rec.startedAt === 'string' ? rec.startedAt : '',
      ...(typeof rec.completedAt === 'string' ? { completedAt: rec.completedAt } : {}),
      sourceVaultId: rec.sourceVaultId.toLowerCase(),
      sourceVaultLabel: typeof rec.sourceVaultLabel === 'string' ? rec.sourceVaultLabel : '',
      sourceVaultRole:
        rec.sourceVaultRole === 'artist' ||
        rec.sourceVaultRole === 'curator' ||
        rec.sourceVaultRole === 'gallerist'
          ? rec.sourceVaultRole
          : null,
      files,
      ...(Array.isArray(rec.pendingPresentation)
        ? { pendingPresentation: rec.pendingPresentation }
        : {}),
    });
  }
  return out;
}

export function readVaultOriginFile(
  vaultRoot: string,
  sourceVaultId: string,
): VaultOriginFile | null {
  try {
    const filePath = originFilePath(vaultRoot, sourceVaultId);
    const parsed = readJson<Record<string, unknown>>(filePath);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      schemaVersion:
        typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : ORIGIN_SCHEMA_VERSION,
      sourceVaultId: sourceVaultId.toLowerCase(),
      sourceVaultLabel:
        typeof parsed.sourceVaultLabel === 'string' ? parsed.sourceVaultLabel : '',
      transfers: parseTransfers(parsed.transfers),
    };
  } catch (err) {
    console.warn('[TEKA] Could not read vault origin record:', err);
    return null;
  }
}

export function readAllVaultOriginFiles(vaultRoot: string): VaultOriginFile[] {
  const dir = originsDirPath(vaultRoot);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const files: VaultOriginFile[] = [];
  for (const name of names.sort()) {
    if (!name.endsWith('.json') || name.includes('.tmp-') || name.includes('.corrupt-')) continue;
    const base = name.slice(0, -'.json'.length);
    if (!isVaultId(base)) continue;
    const parsed = readVaultOriginFile(vaultRoot, base);
    if (parsed) files.push(parsed);
  }
  return files;
}

/**
 * Atomically inserts or replaces a transfer record inside `<destVault>/.teka/origins/<sourceVaultId>.json`.
 * Preserves unknown top-level keys and refuses to overwrite a newer schema version.
 */
export function upsertOriginTransfer(
  vaultRoot: string,
  record: OriginTransferRecord,
): string {
  const filePath = originFilePath(vaultRoot, record.sourceVaultId);
  const current = readJsonObjectForUpdate(filePath);
  const version = current.schemaVersion;
  if (typeof version === 'number' && version > ORIGIN_SCHEMA_VERSION) {
    throw new Error(`${filePath} was written by a newer version of TEKA and was not changed.`);
  }
  const transfers = parseTransfers(current.transfers);
  const normalizedRecord: OriginTransferRecord = {
    ...record,
    sourceVaultId: record.sourceVaultId.toLowerCase(),
  };
  const existingIdx = transfers.findIndex((t) => t.transferId === normalizedRecord.transferId);
  if (existingIdx >= 0) {
    transfers[existingIdx] = normalizedRecord;
  } else {
    transfers.push(normalizedRecord);
  }
  ensureDirInVault(vaultRoot, path.dirname(filePath));
  writeJsonAtomic(
    filePath,
    {
      ...current,
      schemaVersion: ORIGIN_SCHEMA_VERSION,
      sourceVaultId: normalizedRecord.sourceVaultId,
      sourceVaultLabel:
        normalizedRecord.sourceVaultLabel ||
        (typeof current.sourceVaultLabel === 'string' ? current.sourceVaultLabel : ''),
      transfers,
    },
    { createDir: false },
  );
  return filePath;
}

export function updateOriginTransferState(
  vaultRoot: string,
  sourceVaultId: string,
  transferId: string,
  patch: {
    state: OriginTransferState;
    txId?: string | null;
    completedAt?: string;
  },
): boolean {
  const filePath = originFilePath(vaultRoot, sourceVaultId);
  const current = readJsonObjectForUpdate(filePath);
  const version = current.schemaVersion;
  if (typeof version === 'number' && version > ORIGIN_SCHEMA_VERSION) {
    throw new Error(`${filePath} was written by a newer version of TEKA and was not changed.`);
  }
  const transfers = parseTransfers(current.transfers);
  const idx = transfers.findIndex((t) => t.transferId === transferId);
  if (idx < 0) return false;
  const next: OriginTransferRecord = {
    ...transfers[idx],
    state: patch.state,
    ...(patch.txId !== undefined ? { txId: patch.txId } : {}),
    ...(patch.completedAt !== undefined ? { completedAt: patch.completedAt } : {}),
  };
  if (patch.state !== 'in_progress') {
    delete next.pendingPresentation;
  }
  transfers[idx] = next;
  ensureDirInVault(vaultRoot, path.dirname(filePath));
  writeJsonAtomic(
    filePath,
    {
      ...current,
      schemaVersion: ORIGIN_SCHEMA_VERSION,
      sourceVaultId: sourceVaultId.toLowerCase(),
      transfers,
    },
    { createDir: false },
  );
  return true;
}

function removeStagingDirSafe(stagingRootDir: string | undefined, transferId: string): void {
  if (!stagingRootDir) return;
  const dir = path.join(stagingRootDir, `transfer-${transferId}`);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup of local cache staging.
  }
}

/**
 * Reconciles any `in_progress` transfers in `.teka/origins/*.json` against the vault's own
 * `ops.sqlite` transaction log. Safe and idempotent to call on vault open and after recovery.
 */
export function reconcileVaultTransfers(
  vaultRoot: string,
  ops: OpsDb,
  stagingRootDir?: string,
): { completed: number; rolledBack: number; failed: number } {
  const result = { completed: 0, rolledBack: 0, failed: 0 };
  const originFiles = readAllVaultOriginFiles(vaultRoot);
  if (originFiles.length === 0) return result;

  for (const file of originFiles) {
    for (const transfer of file.transfers) {
      if (transfer.state !== 'in_progress') continue;
      const txType = formatTransferTxType(file.sourceVaultId, transfer.transferId);
      const row = (
        transfer.txId
          ? ops.db
              .prepare('SELECT tx_id, state FROM batch_tx WHERE tx_id = ?')
              .get(transfer.txId)
          : ops.db
              .prepare(
                'SELECT tx_id, state FROM batch_tx WHERE tx_type = ? ORDER BY created_at DESC LIMIT 1',
              )
              .get(txType)
      ) as { tx_id: string; state: string } | undefined;

      if (row?.state === 'COMMITTING') {
        // Still waiting for user Resume / Rollback decision.
        continue;
      }

      const now = new Date().toISOString();
      if (row?.state === 'COMPLETED') {
        if (transfer.pendingPresentation && transfer.pendingPresentation.length > 0) {
          try {
            mergeTransferredPresentation(vaultRoot, transfer.pendingPresentation);
          } catch (err) {
            console.warn(
              '[TEKA] Could not finish merging saved covers and order for a copied batch:',
              err,
            );
          }
        }
        updateOriginTransferState(vaultRoot, file.sourceVaultId, transfer.transferId, {
          state: 'completed',
          txId: row.tx_id,
          completedAt: now,
        });
        removeStagingDirSafe(stagingRootDir, transfer.transferId);
        result.completed += 1;
      } else if (row?.state === 'ROLLED_BACK') {
        updateOriginTransferState(vaultRoot, file.sourceVaultId, transfer.transferId, {
          state: 'rolled_back',
          txId: row.tx_id,
          completedAt: now,
        });
        removeStagingDirSafe(stagingRootDir, transfer.transferId);
        result.rolledBack += 1;
      } else {
        updateOriginTransferState(vaultRoot, file.sourceVaultId, transfer.transferId, {
          state: 'failed',
          ...(row ? { txId: row.tx_id } : {}),
          completedAt: now,
        });
        removeStagingDirSafe(stagingRootDir, transfer.transferId);
        result.failed += 1;
      }
    }
  }
  return result;
}

export interface TransferredOriginIndex {
  documentIds: Set<string>;
  imageDataHashes: Set<string>;
  destRelativePaths: Set<string>;
  artworkInvNos: Set<string>;
  /**
   * Files of interrupted or failed copies, by destination path. They may or may not be in the
   * vault, so a file counts only when its path and its document ID or image hash both match.
   */
  unfinished: Map<string, OriginCopiedFileRecord[]>;
}

/**
 * Collects identifiers of files copied from other vaults: completed transfers, and separately
 * the planned files of `in_progress` and `failed` ones.
 */
export function readTransferredOriginIndex(vaultRoot: string): TransferredOriginIndex {
  const index: TransferredOriginIndex = {
    documentIds: new Set<string>(),
    imageDataHashes: new Set<string>(),
    destRelativePaths: new Set<string>(),
    artworkInvNos: new Set<string>(),
    unfinished: new Map<string, OriginCopiedFileRecord[]>(),
  };
  for (const originFile of readAllVaultOriginFiles(vaultRoot)) {
    for (const transfer of originFile.transfers) {
      if (transfer.state === 'in_progress' || transfer.state === 'failed') {
        for (const file of transfer.files) {
          if (!file.destRelativePath) continue;
          const rel = toNfc(file.destRelativePath).replace(/\\/g, '/');
          index.unfinished.set(rel, [...(index.unfinished.get(rel) ?? []), file]);
        }
      }
      if (transfer.state !== 'completed') continue;
      for (const file of transfer.files) {
        // A picture the vault already had counts as copied in only at its new path.
        if (file.documentId && !file.sharesIdentity) index.documentIds.add(file.documentId);
        if (file.imageDataHash && !file.sharesIdentity) {
          index.imageDataHashes.add(file.imageDataHash);
        }
        if (file.destRelativePath) {
          index.destRelativePaths.add(toNfc(file.destRelativePath).replace(/\\/g, '/'));
        }
        for (const invNo of file.artworkInvNos) {
          if (invNo) index.artworkInvNos.add(invNo);
        }
      }
    }
  }
  return index;
}

type OriginMatchFile = Pick<FileRecord, 'xmpDocId' | 'imageDataHash' | 'relativeNfcPath'>;

/** Records of unfinished copies whose file is really there: same path and same picture. */
function unfinishedMatches(
  file: OriginMatchFile,
  index: TransferredOriginIndex,
): OriginCopiedFileRecord[] {
  if (!file.relativeNfcPath) return [];
  const rel = toNfc(file.relativeNfcPath).replace(/\\/g, '/');
  return (index.unfinished.get(rel) ?? []).filter(
    (record) =>
      Boolean(file.xmpDocId && file.xmpDocId === record.documentId) ||
      Boolean(file.imageDataHash && file.imageDataHash === record.imageDataHash),
  );
}

export function isTransferredOriginFile(
  file: OriginMatchFile,
  index: TransferredOriginIndex,
): boolean {
  if (file.xmpDocId && index.documentIds.has(file.xmpDocId)) return true;
  if (file.imageDataHash && index.imageDataHashes.has(file.imageDataHash)) return true;
  if (file.relativeNfcPath) {
    const rel = toNfc(file.relativeNfcPath).replace(/\\/g, '/');
    if (index.destRelativePaths.has(rel)) return true;
  }
  return unfinishedMatches(file, index).length > 0;
}

function isOriginIndexEmpty(index: TransferredOriginIndex): boolean {
  return (
    index.documentIds.size === 0 &&
    index.imageDataHashes.size === 0 &&
    index.destRelativePaths.size === 0 &&
    index.artworkInvNos.size === 0 &&
    index.unfinished.size === 0
  );
}

/**
 * In a curator vault, shots copied from other vaults stay out of the curator's Portfolio and
 * Website Kit while remaining visible in the archive with their artist credits intact.
 */
export function filterCuratorCatalogueForOrigins<T extends {
  artworks: ArtworkSummary[];
  stacks: ImageStack[];
  events: EventSummary[];
}>(vaultRoot: string, vaultRole: UserRole | null | undefined, input: T): T {
  if (!isKeeperRole(vaultRole)) return input;
  const originIndex = readTransferredOriginIndex(vaultRoot);
  if (isOriginIndexEmpty(originIndex)) return input;

  // An unfinished copy brings in a work number only through a file that is really there.
  for (const file of input.stacks.flatMap((stack) => trustedFiles(stack.files))) {
    for (const record of unfinishedMatches(file, originIndex)) {
      for (const invNo of record.artworkInvNos) originIndex.artworkInvNos.add(invNo);
    }
  }

  const keptStacks = input.stacks.filter((stack) => {
    const trusted = trustedFiles(stack.files);
    return !trusted.some((file) => isTransferredOriginFile(file, originIndex));
  });

  const survivingArtworkInvNos = new Set<string>();
  const survivingFolders = new Set<string>();
  for (const stack of keptStacks) {
    if (stack.logicalParentDirNfc) survivingFolders.add(stack.logicalParentDirNfc);
    for (const art of stack.metadata?.artworks ?? []) {
      const invNo = art.invNo?.trim();
      if (invNo) survivingArtworkInvNos.add(invNo);
    }
    for (const file of stack.files) {
      if (!file.metadataJson) continue;
      try {
        const parsed = JSON.parse(file.metadataJson) as { artworks?: Array<{ invNo?: string }> };
        for (const art of parsed.artworks ?? []) {
          const invNo = art.invNo?.trim();
          if (invNo) survivingArtworkInvNos.add(invNo);
        }
      } catch {
        // Ignore unparseable metadata JSON.
      }
    }
  }

  const keptArtworks = input.artworks.filter((art) => {
    if (art.thumbnailFile && isTransferredOriginFile(art.thumbnailFile, originIndex)) {
      return survivingArtworkInvNos.has(art.artworkInvNo);
    }
    if (art.artworkInvNo.startsWith('DERIVED:')) {
      if (survivingArtworkInvNos.has(art.artworkInvNo)) return true;
      return Boolean(art.folderPathNfc && survivingFolders.has(art.folderPathNfc));
    }
    if (survivingArtworkInvNos.has(art.artworkInvNo)) return true;
    return !originIndex.artworkInvNos.has(art.artworkInvNo);
  });

  return {
    ...input,
    artworks: keptArtworks,
    stacks: keptStacks,
    events: input.events,
  };
}
