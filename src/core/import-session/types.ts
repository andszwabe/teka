import type { ImportContext } from '../../shared/import-context';

export type { PlanCardFailure } from '../../shared/types';

/**
 * The import session record: one folder under `<vault>/imports/`, one `session.json`.
 *
 * These types are plain data so every stage transition and decision can be driven headlessly
 * (D-128) — the wizard is one caller among others, never the only place a flow exists.
 */

export type ImportStage =
  | 'type'
  | 'context'
  | 'source'
  | 'raws'
  | 'summary'
  | 'copy'
  | 'classify'
  | 'describe'
  | 'review'
  | 'commit'
  | 'committed'
  | 'awaiting-edits'
  | 'abandoned';

export type ImportBranch = 'event' | 'studio';

export type RawsDecision = 'edit-first' | 'pre-edited';

/** Declared locally, by intent identical to a future card-split override. */
export interface ImportSplitOverride {
  baseCardId: string;
  cardId: string;
  fsPaths: string[];
}

export interface ImportJoinOverride {
  fromCardId: string;
  intoCardId: string;
}

export interface ShotDecision {
  classification: 'artwork' | 'view' | 'other' | 'reject' | null;
  /** The file the artist promoted to the master slot; null = the derived winner. */
  masterPickFsPath: string | null;
  /** Files the artist excluded from the archive. */
  excludedFsPaths: string[];
  /** The per-shot describe draft (title, medium, …). Its inner shape is fixed by a later slice; keep it permissive. */
  describe: Record<string, string | string[]>;
  updatedAt: string;
  /** ISO timestamp stamped once this shot's archive writes succeed; skipped on resumed plans. */
  committedAt?: string;
}

export interface SessionRecord {
  schemaVersion: 2;
  id: string;
  branch: ImportBranch;
  /** Allocated once, frozen. */
  folderName: string;
  stage: ImportStage;
  createdAt: string;
  updatedAt: string;
  rawsDecision: RawsDecision | null;
  /** The chosen delivery, NFC-normalised absolute; null until the source screen commits. */
  sourcePath: string | null;
  sourceKind: 'folder' | 'zip' | null;
  /** Keyed by cardId. */
  shots: Record<string, ShotDecision>;
  splits: ImportSplitOverride[];
  joins: ImportJoinOverride[];
  /**
   * POSIX relative paths (NFC) inside `edited/` that TEKA itself copied or converted from the
   * delivery source, mapped to their SHA-256 hex digest at placement time.
   */
  placedEditedHashes?: Record<string, string>;
  /**
   * POSIX relative paths (NFC) inside `edited/` whose content was confirmed archived during
   * commit, mapped to their SHA-256 hex digest at commit time.
   */
  archivedEditedHashes?: Record<string, string>;
  /**
   * Where the last commit was going to put each shot not yet marked committed: cardId -> file inside
   * `edited/` -> file inside the vault, both POSIX relative (NFC). Written before anything is placed,
   * so a commit that stopped before marking its shots finds them again.
   */
  plannedTargets?: Record<string, Record<string, string>>;
  /**
   * Digest of the delivery listing whose copy ran to the end, every file placed and read back.
   * Absent while a copy is unfinished: only then is the source still needed.
   */
  completedCopy?: string;
}

export type RefusalCode =
  | 'STAGE_ILLEGAL'
  /** `awaiting-edits` is a stop state: the originals are copied and the exports are not there yet. */
  | 'RAWS_AWAITING_EDITS'
  | 'SESSION_NOT_FOUND'
  | 'SESSION_RECORD_CORRUPT'
  | 'SESSION_UNSUPPORTED_SCHEMA'
  | 'PROJECT_NOT_FOUND'
  /** The open vault's folder is gone, replaced, or does not answer; nothing may be written into it. */
  | 'VAULT_NOT_AVAILABLE'
  /** The chosen source is a TEKA vault (or lies inside the open one): importing it would duplicate an archive. */
  | 'source_is_vault'
  | 'SOURCE_EMPTY'
  | 'SOURCE_UNREADABLE'
  /** A file the import has to read, in the delivery or in the vault, has no bytes on this computer. */
  | 'FILE_CLOUD_ONLY'
  | 'COPY_VERIFY_FAILED'
  | 'CARD_UNDECIDED'
  /** A card decided Artwork or View holds images, but none of them is a master or a web file. */
  | 'NO_ARCHIVABLE_FILE'
  /** A view names a visible work that neither this import nor the archive knows. */
  | 'VISIBLE_WORK_UNRESOLVED'
  | 'SLOT_CONFLICT'
  /** The shot is already in the archive, so its files can no longer be regrouped. */
  | 'SHOT_ARCHIVED'
  | 'JOIN_NOT_FOUND'
  | 'UNKNOWN_VERB';

export type ImportResult<T> =
  | { schemaVersion: 2; ok: true; data: T }
  | {
      schemaVersion: 2;
      ok: false;
      code: RefusalCode;
      message: string;
      nextSteps?: string[];
      vaultPath?: string;
    };

export class ImportRefusalError extends Error {
  readonly code: RefusalCode;
  readonly nextSteps?: string[];
  /** For `source_is_vault`: the vault root the UI can open; absent when no folder can be opened. */
  readonly vaultPath?: string;

  constructor(code: RefusalCode, message: string, nextSteps?: string[], vaultPath?: string) {
    super(message);
    this.name = 'ImportRefusalError';
    this.code = code;
    this.nextSteps = nextSteps;
    this.vaultPath = vaultPath;
  }
}

export interface CreateSessionInput {
  vault: string;
  branch: ImportBranch;
  context: ImportContext;
  dateIso?: string;
  /** Studio branch only; the artist's typed Import name becomes the folder base. Ignored for events. */
  studioName?: string;
}

export const IMPORT_SESSIONS_DIR = 'imports';
export const SESSION_RECORD_FILE = 'session.json';
