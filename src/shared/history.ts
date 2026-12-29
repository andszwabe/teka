import type {
  ArtworkFilter,
  ArtworkObjectEntry,
  AssetRole,
  DualLayerMetadata,
  EventFilter,
  FileRecord,
  PersonFilter,
  VenueFilter,
} from './types';
import type { LockPatch } from '../core/metadata/field-locks';

/**
 * P4 history — public serializable contracts.
 *
 * Navigation is a core-owned stack of view locations; it is inert data. Nothing in this file
 * touches the filesystem, a service or the renderer. The stage/viewMode vocabularies are declared
 * here (not imported from the renderer) so headless callers can construct and compare locations
 * without the desktop shell.
 */

export type NavigationStage = 'browse' | 'describe' | 'ingest';

export type NavigationViewMode = 'folders' | 'artworks' | 'events' | 'venues' | 'people';

export interface NavigationSelection {
  folderPathNfc: string | null;
  artworkInvNo: string | null;
  eventId: string | null;
  venueKey: string | null;
  personKey: string | null;
  shotKeys: string[];
  loupeShotKey: string | null;
}

export interface NavigationFilters {
  search: string;
  year: string | null;
  assetRole: AssetRole | 'all';
  missingJpegOnly: boolean;
  cloudOnly: boolean;
  artwork: ArtworkFilter;
  event: EventFilter;
  venue: VenueFilter;
  person: PersonFilter;
}

export interface NavigationLocation {
  stage: NavigationStage;
  viewMode: NavigationViewMode;
  selection: NavigationSelection;
  filters: NavigationFilters;
}

/** A plain serializable snapshot of the navigation stack. */
export interface NavigationStatus {
  /** Null only before the first commit or reset. */
  present: NavigationLocation | null;
  canBack: boolean;
  canForward: boolean;
  /** True while a coalesced (debounced) entry has not been applied yet. */
  pendingCoalesced: boolean;
}

/**
 * Legacy Drive-conflict matcher for old vault history basenames. Since D-148 moved the journal
 * out of `<vault>/.teka/journal/` into local `ops.sqlite`, legacy vault conflict copies no longer
 * block any operation. Retained for helper/test compatibility.
 */
export const HISTORY_COLLISION_PATTERN =
  /^(metadata-journal|journal|history-state)(?: \(\d+\)| \d+)\.(jsonl|json)$/;

export function isHistoryCollisionName(name: string): boolean {
  const match = HISTORY_COLLISION_PATTERN.exec(name);
  if (match === null) return false;
  const stem = match[1];
  const extension = match[2];
  return stem === 'history-state' ? extension === 'json' : extension === 'jsonl';
}

/**
 * §2.5 owner-fixed refusal text. H4's save/undo/redo gate and H2c's health getter report exactly
 * this line while the metadata journal is unreadable. Browse and recovery stay available.
 */
export const HISTORY_CORRUPT_SAVE_MESSAGE =
  'TEKA cannot read its record of earlier changes, so saving and undo are paused. Your files have not been changed.';

/** The point where an undo stops being instant and asks before moving files back (D-139(c)). */
export const LARGE_UNDO_FILE_OPS = 20;

/**
 * §2.1 minimal history health surface. It is a diagnostic result, never a repair: corruption blocks
 * history-eligible writes only and never closes the vault.
 */
export interface HistoryHealth {
  historySessionId: string | null;
  corrupt: boolean;
  /** Exactly {@link HISTORY_CORRUPT_SAVE_MESSAGE} when corrupt; null otherwise. */
  message: string | null;
}

/** The active session plus the sequence H4's command path writes next. */
export interface HistorySessionState {
  historySessionId: string | null;
  nextSequence: number;
}

export type HistoryStoreErrorKind = 'HISTORY_CORRUPT';

/**
 * The typed error contract for durable history state. H1 produces only `HISTORY_CORRUPT`; later
 * slices extend the union with their own refusal kinds.
 */
export interface HistoryStoreError {
  readonly kind: HistoryStoreErrorKind;
  readonly message: string;
  readonly filePath: string | null;
}

/**
 * Thrown when the metadata journal in `ops.sqlite` (or, historically, a vault journal file)
 * cannot be trusted. Offending records are never rewritten or repaired.
 */
export class HistoryCorruptError extends Error implements HistoryStoreError {
  readonly kind = 'HISTORY_CORRUPT' as const;
  readonly filePath: string | null;

  constructor(filePath: string | null, message: string) {
    super(message);
    this.name = 'HistoryCorruptError';
    this.filePath = filePath;
  }
}

export class HistoryConflictError extends Error {
  readonly kind = 'HISTORY_CONFLICT' as const;
  readonly filePath: string | null;

  constructor(filePath: string | null, message: string) {
    super(message);
    this.name = 'HistoryConflictError';
    this.filePath = filePath;
  }
}

export class HistoryUnsupportedError extends Error {
  readonly kind = 'HISTORY_UNSUPPORTED' as const;
  readonly filePath: string | null;

  constructor(filePath: string | null, message: string) {
    super(message);
    this.name = 'HistoryUnsupportedError';
    this.filePath = filePath;
  }
}

export type MetadataHistoryRefusalCode =
  | 'HISTORY_EMPTY'
  | 'VAULT_NOT_AVAILABLE'
  | 'HISTORY_RECOVERY_REQUIRED'
  | 'HISTORY_CORRUPT'
  | 'HISTORY_CONFLICT'
  | 'HISTORY_FILE_MISSING'
  | 'HISTORY_AMBIGUOUS_ID'
  | 'HISTORY_UNSUPPORTED'
  | 'RENAME_CONFIRMATION_REQUIRED'
  | 'UNDO_CONFIRMATION_REQUIRED'
  | 'RENAME_CONFLICT';

export type MetadataHistoryCode = MetadataHistoryRefusalCode | 'HISTORY_RESTORE_VERIFIED';

export type MetadataRetirementReason =
  | 'HISTORY_CONFLICT'
  | 'HISTORY_FILE_MISSING'
  | 'HISTORY_AMBIGUOUS_ID';

export interface MetadataHistoryRefusal {
  readonly ok: false;
  readonly code: MetadataHistoryRefusalCode;
  readonly message: string;
  readonly nextSteps: string;
  /** The technical reason, shown only behind "Details"; `message` must be enough without it (D-169). */
  readonly details?: string;
  readonly commandTxId?: string;
  readonly affectedPaths?: string[];
  /**
   * Filled for `RENAME_CONFIRMATION_REQUIRED`: the folder and counts a save would rename. Filled for
   * `UNDO_CONFIRMATION_REQUIRED`: `folderCount`/`folderName`/`currentFolder` are empty and `fileCount`
   * is the number of moves the undo would reverse.
   */
  readonly renamePreview?: {
    folderName: string;
    currentFolder: string;
    folderCount: number;
    fileCount: number;
  };
}

export interface MetadataHistorySuccess<T> {
  readonly ok: true;
  readonly code?: 'HISTORY_RESTORE_VERIFIED';
  readonly data: T;
}

export type MetadataHistoryResult<T> = MetadataHistorySuccess<T> | MetadataHistoryRefusal;

export interface MetadataHistoryCommandSummary {
  readonly txId: string;
  readonly sequence: number;
  readonly label: string;
  readonly timestamp: string;
  readonly fileCount: number;
}

export interface MetadataHistoryStatus {
  readonly historySessionId: string | null;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  readonly undoCommand: MetadataHistoryCommandSummary | null;
  readonly redoCommand: MetadataHistoryCommandSummary | null;
  readonly undoDepth: number;
  readonly redoDepth: number;
  /** How many file moves the next undo would reverse; 0 when the top entry is metadata-only. */
  readonly undoFileOps: number;
  readonly blockedReason: 'HISTORY_RECOVERY_REQUIRED' | 'HISTORY_CORRUPT' | null;
  readonly blockedMessage: string | null;
  readonly nextSteps: string | null;
}

export interface MetadataSaveCommandInput {
  items: Array<{ shotKey: string; metadata: DualLayerMetadata }>;
  propagate?: { artworkInvNo: string; updatedArtwork: ArtworkObjectEntry };
  /**
   * S5B-08 / S4: writes one corrected metadata payload to every linked file of an event in ONE
   * transaction. Carries the already-planned targets; it never attaches a `lockPatch`.
   */
  propagateEvent?: {
    oldEventId: string;
    newEventId: string;
    targets: Array<{ fileId: string; file: FileRecord; metadata: DualLayerMetadata; newEventId: string }>;
  };
  /** Applies to every item in `items`; ignored on the `propagate`/`propagateEvent` branches. */
  lockPatch?: LockPatch;
  label?: string;
  /**
   * `'apply'` (default) performs an artwork rename the save implies; `'preview'` only reports
   * what would move and writes nothing at all.
   */
  renames?: 'apply' | 'preview';
}
