import type { ImportContext, ImportContextFile } from './import-context';
import type { PlanCardFailure } from './types';

export type { PlanCardFailure } from './types';

/**
 * The renderer-facing shapes of the import-session IPC surface. They mirror the core records in
 * `src/core/import-session/` field for field; the main process passes the core objects through
 * unchanged, so the renderer never derives a stage from its own state.
 */

export type ImportStageName =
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

export type ImportBranchName = 'event' | 'studio';

export type RawsDecisionName = 'edit-first' | 'pre-edited';

export interface ImportSessionSnapshot {
  schemaVersion: 2;
  id: string;
  branch: ImportBranchName;
  folderName: string;
  stage: ImportStageName;
  createdAt: string;
  updatedAt: string;
  rawsDecision: RawsDecisionName | null;
  sourcePath: string | null;
  sourceKind: 'folder' | 'zip' | null;
}

/** The per-shot part of the record a resumed classify/describe screen hydrates from. */
export interface ImportShotView {
  classification: 'artwork' | 'view' | 'other' | 'reject' | null;
  masterPickFsPath: string | null;
  excludedFsPaths: string[];
  describe: Record<string, string | string[]>;
  updatedAt: string;
  committedAt?: string;
}

/** What a photo seems to show. There is no "reject": TEKA never suggests leaving a photo out. */
export type ShotSuggestionLabel = 'artwork' | 'view' | 'unclassified';

/** A suggestion for one shot nobody has classified yet; `decideShot` records what is accepted. */
export interface ImportShotSuggestion {
  cardId: string;
  classification: ShotSuggestionLabel;
  /** Plain words, written to follow "Automatically judged from the picture: ". */
  reason: string;
}

export interface ImportSessionRecordView extends ImportSessionSnapshot {
  shots: Record<string, ImportShotView>;
  splits: Array<{ baseCardId: string; cardId: string; fsPaths: string[] }>;
  joins: Array<{ fromCardId: string; intoCardId: string }>;
}

export interface ImportSessionView {
  record: ImportSessionRecordView;
  context: ImportContext | ImportContextFile | null;
  sessionDir: string;
}

export interface ImportProbeNotice {
  fsPath: string;
  code: string;
  reason: string;
}

export interface ImportProbeSummary {
  kind: 'folder' | 'zip';
  imageCount: number;
  totalBytes: number;
  shotCount: number;
  subfolderCount: number;
  rawsFound: boolean;
  rawsByExtension: Record<string, number>;
  outlierNotices: ImportProbeNotice[];
  importContext: ImportContextFile | null;
}

export interface ImportCopySummary {
  sessionDir: string;
  rawDir: string;
  editedDir: string;
  copiedCount: number;
  skippedCount: number;
  totalBytes: number;
  /** `edit-first` with no exports in `edited/` yet: the session stops at `awaiting-edits`. */
  rawsAwaitingEdits: boolean;
  /** The D-98 sentence for the raws stop state; null when nothing is awaited. */
  notification: string | null;
}

export type ImportCopyPhase =
  | 'preparing'
  | 'reading'
  | 'copying'
  | 'verifying'
  | 'matching';

export interface ImportCopyProgress {
  phase: ImportCopyPhase;
  done: number;
  total: number;
  label?: string;
}

/** The open-folder verb's success data; refusals use the standard envelope with `FOLDER_ABSENT`. */
export interface ImportOpenFolderResult {
  opened: true;
  rawDir: string;
}

/** One image the plan will not archive, with the reason in words (spec §6.8, §9). */
export interface KeptLine {
  /** `shot 009`, or the shot's base name when the card carries no sequence. */
  shot: string;
  file: string;
  reason: string;
}

/** One I4 outlier flag lifted to its card, so the review screen and the report can name it. */
export interface OutlierLine {
  shot: string;
  file: string;
  reason: string;
}

/** One value a delivered file carries that the import replaces, or removes when `after` is blank. */
export interface FileChangeLine {
  shot: string;
  /** The form's own label: `Photographer`, `Copyright`, `Title`, … */
  field: string;
  before: string;
  after: string;
}

/** What the review screen states, honestly, before the one commit. */
export interface PlanSummary {
  artworks: number;
  views: number;
  others: number;
  rejected: number;
  willWrite: number;
  kept: KeptLine[];
  outlierLines: OutlierLine[];
  missingMetadata: string[];
  /** Per field, what changes in data the files already carried; absent when nothing does. */
  fileChanges?: FileChangeLine[];
  validationValid: boolean;
  validationErrors: string[];
  /** Cards that could not be planned and will be left behind for a later pass. */
  failedCards?: PlanCardFailure[];
  /** Count of shots already committed in an earlier partial pass. */
  alreadyCommitted?: number;
}

export interface ImportPlanHandle {
  planId: string;
  summary: PlanSummary;
}

export interface ImportCommitResult {
  filesWritten: number;
  reportPath: string;
  summary: PlanSummary;
  /** Cards that failed planning or staging and were left behind for a later pass. */
  failedCards?: PlanCardFailure[];
  /** Shots this pass placed, plus those it found already placed by a pass that was interrupted. */
  committedShots?: number;
  /** Number of archivable shots still uncommitted after this pass (0 when committed). */
  remainingShots?: number;
  /** True when some shots were left behind and the session remains resumable at `describe`. */
  partial?: boolean;
  /** Why the commit stopped before its last group; the groups before it stay in the archive. */
  stoppedReason?: string;
}

/** One commit pass of a past import, as its report file states it. */
export interface PastImportReport {
  fileName: string;
  generatedAt: string;
  filesWritten: number;
  committedShots: number;
  remainingShots: number;
  partial: boolean;
  /** Why the pass stopped before its last group. */
  stoppedReason?: string;
  failedCards: PlanCardFailure[];
  warnings: string[];
}

/** One import session that reached the archive at least once, for the read-only list in Settings. */
export interface PastImport {
  id: string;
  folderName: string;
  branch: ImportBranchName;
  stage: ImportStageName;
  createdAt: string;
  /** Shots in the archive after every pass so far. */
  archivedShots: number;
  /** Newest first; a resumed import has one per pass. */
  reports: PastImportReport[];
  /** Report files that are damaged or cloud-only, by name. */
  unreadableReports: string[];
}

export interface ImportOkReply<T> {
  schemaVersion: 2;
  ok: true;
  data: T;
}

export interface ImportRefusalReply {
  schemaVersion: 2;
  ok: false;
  code: string;
  message: string;
  nextSteps?: string[];
  /** Set for `source_is_vault` when the refused source is a folder that can be opened as a vault. */
  vaultPath?: string;
}

export type ImportReply<T> = ImportOkReply<T> | ImportRefusalReply;

export interface ImportCreateInput {
  vault: string;
  branch: ImportBranchName;
  context: ImportContext;
  dateIso?: string;
  /** Studio branch only; the artist's typed Import name becomes the folder base. */
  studioName?: string;
}

/** What the resume banner renders, one row per unfinished session, newest first. */
export interface ResumableSummary {
  id: string;
  /** The frozen folder name; the label the artist recognises. */
  name: string;
  stage: ImportStageName;
  /** A sentence the banner can print after the em dash. */
  progress: string;
  createdAt: string;
  updatedAt: string;
  sourcePath: string | null;
  /** Shots already archived in an earlier partial commit pass. */
  committedShots?: number;
  /** Total archivable (non-rejected) shots tracked on the session record. */
  totalShots?: number;
}

/**
 * The one narrowing the hosts ask for. Browse requests only the stop state (D-133 Q-5); Import omits
 * the parameter and receives every unfinished session. Core `listResumable` itself stays unchanged.
 */
export type ResumableStageFilter = 'awaiting-edits';

/** Narrowing helper so a renderer never reads `.data` off a refusal. */
export function isImportRefusal<T>(
  reply: ImportReply<T>,
): reply is ImportRefusalReply {
  return reply.ok === false;
}
