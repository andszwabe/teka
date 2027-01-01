import type { AssetRole, ImageRole, UserRole } from './types';

/**
 * Shared types and helpers for copying whole shots between TEKA vaults (F-016).
 *
 * Pure and Electron-agnostic: imported by both `src/core/` and `src/renderer/`.
 */

export const ORIGIN_SCHEMA_VERSION = 1;

/**
 * True only for high-entropy TEKA-generated artwork inventory numbers:
 * - `generateArtworkInvNo`: `TK-26-A1B2C3D4E5` (10 uppercase hex chars)
 * - ULID-style: `TK-26-<26 Crockford base32 chars>`
 * - Draft session generator: `TK-26-<8+ base36 chars>-<seq>`
 *
 * Returns `false` for hand-typed numbers such as `"001"`, `"2025-01"`, `"TK-26-0001"`,
 * or derived fallback IDs (`"DERIVED:..."`).
 */
const TEKA_GENERATED_INV_NO_RE =
  /^TK-\d{2}-(?:[0-9A-F]{10}|[0-9A-HJKMNP-TV-Z]{26}|[0-9A-Z]{8,}-\d+)$/;

export function isTekaGeneratedInvNo(invNo: string | null | undefined): boolean {
  if (typeof invNo !== 'string') return false;
  const trimmed = invNo.trim();
  if (!trimmed || trimmed.startsWith('DERIVED:')) return false;
  return TEKA_GENERATED_INV_NO_RE.test(trimmed);
}

export interface CopyToVaultSelection {
  shotKeys?: string[];
  artworkInvNos?: string[];
  fileIds?: string[];
  /** Every shot in the source vault. */
  all?: boolean;
}

/** What the user chose for a shot that clashes with something in the destination vault. */
export type CopyClashChoice = 'same_work' | 'keep_separate' | 'skip';

export type CopyClashDecisions = Record<string, CopyClashChoice>;

export interface CopyRenumber {
  from: string;
  to: string;
}

export interface CopyChoiceSummary {
  sameWork: number;
  keptSeparate: number;
  skipped: number;
  renumbered: CopyRenumber[];
}

export interface CopyVaultOption {
  id: string;
  path: string;
  label: string;
  artistName: string | null;
  role: UserRole | null;
}

export type CopyDecisionReason =
  | 'same_photo_different_details'
  | 'ambiguous_work_number'
  | 'cloud_only'
  | 'source_missing';

export type CopyFilePlanStatus =
  | 'copy'
  | 'identical'
  | 'same_photo_different_details'
  | 'kept_destination'
  | 'cloud_only'
  | 'source_missing';

export interface CopyFilePlanItem {
  fileId: string;
  sourceAbsPath: string;
  sourceRelativePath: string;
  destAbsPath: string | null;
  destRelativePath: string | null;
  fileNameNfc: string;
  imageRole: ImageRole;
  stSize: number;
  sourceSha256: string | null;
  imageDataHash: string | null;
  documentId: string | null;
  originalDocumentId: string | null;
  status: CopyFilePlanStatus;
  matchedDestPaths: string[];
  artworkInvNos: string[];
  creators: string[];
  /** Work numbers to change on the copy only; the source file keeps its own. */
  renumber?: CopyRenumber[];
  /** The destination already holds this same picture, so the copy is tracked by its path only. */
  sharesIdentity?: boolean;
}

export interface CopyShotPlanItem {
  shotKey: string;
  displayTitle: string;
  assetRole: AssetRole;
  creators: string[];
  artworkInvNos: string[];
  status: 'new' | 'already_there' | 'needs_decision';
  decisionReason?: CopyDecisionReason;
  /** Set for clashes the user can decide, whether or not a choice was made. */
  clash?: 'same_photo_different_details' | 'ambiguous_work_number';
  choice?: CopyClashChoice;
  allowedChoices?: CopyClashChoice[];
  conflictingWorkNumber?: string;
  message: string;
  joinedWorkInvNo?: string;
  folderSuffixed: boolean;
  destFolderRelative: string | null;
  files: CopyFilePlanItem[];
}

export interface CopyPresentationEntry {
  documentId: string | null;
  contentHash: string | null;
  file: string;
  order?: number | null;
  coverChosenAt?: string;
}

export interface CopyToVaultPlan {
  planId: string;
  createdAt: string;
  sourceVault: {
    id: string;
    root: string;
    label: string;
    role: UserRole | null;
  };
  destVault: {
    id: string;
    root: string;
    label: string;
    role: UserRole | null;
  };
  shots: CopyShotPlanItem[];
  counts: {
    totalShots: number;
    newShots: number;
    alreadyThereShots: number;
    needsDecisionShots: number;
    filesToCopy: number;
    bytesToCopy: number;
  };
  hasCameraOriginalsInSource: boolean;
  cameraOriginalsCount: number;
  cameraOriginalsNote: string;
  presentationEntries: CopyPresentationEntry[];
}

export interface CopyToVaultResult {
  transferId: string;
  txId: string | null;
  copiedShots: number;
  copiedFiles: number;
  skippedAlreadyThereShots: number;
  skippedNeedsDecisionShots: number;
  originFilePath: string | null;
  destVaultId: string;
  destVaultLabel: string;
  choices: CopyChoiceSummary;
}

export type OriginTransferState = 'in_progress' | 'completed' | 'rolled_back' | 'failed';

export interface OriginCopiedFileRecord {
  sourceRelativePath: string;
  destRelativePath: string;
  documentId: string | null;
  originalDocumentId: string | null;
  imageDataHash: string | null;
  fileSha256: string | null;
  artworkInvNos: string[];
  creators: string[];
  /** Work numbers this copy had in the source vault before they were changed. */
  renumbered?: CopyRenumber[];
  sharesIdentity?: boolean;
}

export interface OriginTransferRecord {
  transferId: string;
  txId: string | null;
  state: OriginTransferState;
  startedAt: string;
  completedAt?: string;
  sourceVaultId: string;
  sourceVaultLabel: string;
  sourceVaultRole: UserRole | null;
  files: OriginCopiedFileRecord[];
  choices?: CopyChoiceSummary;
  /** Transient recovery data cleared once `state` leaves `'in_progress'`. */
  pendingPresentation?: CopyPresentationEntry[];
}

export interface VaultOriginFile {
  schemaVersion: number;
  sourceVaultId: string;
  sourceVaultLabel: string;
  transfers: OriginTransferRecord[];
}
