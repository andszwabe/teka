import type {
  CopyClashDecisions,
  CopyToVaultPlan,
  CopyToVaultResult,
  CopyToVaultSelection,
  CopyVaultOption,
} from './transfer';
import type {
  ExhibitionAttachment,
  ExhibitionChoices,
  ExhibitionDetails,
  ExhibitionList,
  ExhibitionReply,
} from './exhibitions';
import type {
  PersonDetails,
  PersonRecordList,
  StoredPerson,
  StoredVenue,
  VenueDetails,
  VenueRecordList,
  VenueReply,
} from './entities';
import type { UpdateInstallResult, UpdateState } from './updates';
import type {
  AddVaultInput,
  AppSettings,
  ArchiveFieldSuggestions,
  ArchiveSummary,
  ArtistProfile,
  ArtworkDetail,
  ArtworkFilter,
  ArtworkObjectEntry,
  ArtworkSummary,
  BatchMetadataPatch,
  CitySuggestion,
  ColorInspectionResult,
  CountryDerivationResult,
  DatabaseDiagnostics,
  DisagreementFilter,
  DualLayerMetadata,
  EventDetail,
  EventFilter,
  EventSummary,
  ExportCsvResult,
  ExportPackPreview,
  ExportPackResult,
  ExportShareFolderResult,
  ExportShareZipResult,
  ExternalConflictFileBaseline,
  FieldSuggestion,
  FilterQuery,
  FolderNode,
  GenerateJpegResult,
  IngestCard,
  IngestDefaults,
  IngestExecutionResult,
  IngestPlanHandle,
  IngestRequest,
  IngestSourceSummary,
  PendingTransactionInfo,
  PersonFilter,
  PersonSummary,
  PropagationPreview,
  PropagationResult,
  RecordDisagreement,
  SourceProfileChoice,
  ImageStack,
  SuggestField,
  TextSnippetResult,
  UserProfile,
  UserRole,
  VaultFolderCheck,
  VaultMutationResult,
  VaultRemoveResult,
  VaultState,
  VaultSwitchResult,
  VenueCoverActionResult,
  VenueCoverCandidate,
  VenueCoverCandidatesOptions,
  VenueFilter,
  VenueSummary,
} from './types';
import type { LinkArtistVaultInput } from './linked-archive';
import type { GalleristDocument, GalleristInfo } from './gallerist';
import type {
  RecordImportChoices,
  RecordImportPreview,
  RecordImportResult,
} from './record-share';
import type {
  AddDocumentsResult,
  ArtistDocument,
  PagePictureList,
  SavePicturesInput,
  SavePicturesResult,
} from './documents';
import type {
  PdfPictureRead,
  PdfReview,
  PdfScanProgress,
  PdfScanResult,
  SavePdfReviewInput,
  SavePdfReviewResult,
} from './pdf-review';
import type { CorrectEventReply, EventCorrection, EventFields } from './event-fields';
import type { TaskProgress } from './progress';
import type {
  MetadataHistoryResult,
  MetadataHistoryStatus,
  MetadataRetirementReason,
  MetadataSaveCommandInput,
  NavigationLocation,
  NavigationStatus,
} from './history';
import type {
  ImportCommitResult,
  ImportShotSuggestion,
  ImportCopyProgress,
  ImportCopySummary,
  ImportCreateInput,
  ImportOpenFolderResult,
  ImportPlanHandle,
  ImportProbeSummary,
  ImportReply,
  ImportSessionSnapshot,
  ImportSessionView,
  ImportStageName,
  PastImport,
  RawsDecisionName,
  ResumableStageFilter,
  ResumableSummary,
} from './import-session';
import type {
  CreateVaultRefusalCode,
  FirstRunArchiveDefaults,
  SaveVaultNameRefusalCode,
  VaultFolderOutcome,
  VaultIdentityStatus,
  VaultNameParts,
} from './profile';
import type { VaultLanguages } from './title-languages';
import type { VaultLinkStatus } from './vault-link';
import type { ArtistInfo, ArtistInfoDocument, ArtistPortraitActionResult } from './artist-info';
import type { IntroLink, IntroLinkSelection } from './portfolio-intro';
import type { AddedFont, AddFontsResult } from './portfolio-themes';

/* -------------------------------------------------------------------------- */
/* Portfolio IPC wire types (self-contained so tsconfig.web.json compiles)    */
/* -------------------------------------------------------------------------- */

export type PortfolioPageFormat = '16:9' | 'a4-landscape';
export type PortfolioLayoutRole = 'opener' | 'pair' | 'wide';
export type PortfolioPairPhotosMode = 'auto' | 'never';
export type PortfolioTextSource = 'auto' | 'photo' | 'artwork';
export type PortfolioImageFit = 'contain' | 'cover';
export type PortfolioOrientation = 'vertical' | 'square' | 'horizontal';
export type PortfolioTextTier = 'none' | 'S' | 'M' | 'L' | 'XL';
export type PortfolioSlideKind = 'intro' | 'project-opener' | 'work' | 'work-text' | 'continuation';
export type PortfolioSelectionMode = 'follow' | 'chosen';
export type PortfolioRoleLayouts = Record<PortfolioLayoutRole, string>;

export interface PortfolioShotSettings {
  showTitle: boolean;
  showDescription: boolean;
  showCaption: boolean;
  textSource: PortfolioTextSource;
  imageFit: PortfolioImageFit;
}

export interface PortfolioSlideSettings extends PortfolioShotSettings {
  background: string;
  layout: 'auto' | string;
  variant: 'auto' | string;
}

export interface PortfolioSettings extends PortfolioShotSettings {
  pageFormat: PortfolioPageFormat;
  layouts: PortfolioRoleLayouts;
  pairPhotos: PortfolioPairPhotosMode;
  maxPhotosPerWork: number;
  background: string;
  theme: string;
  /** First slide's title colour: `teka` (follow TEKA), `none` or `#rrggbb`. */
  accent: string;
  titleFont?: string;
  bodyFont?: string;
}

export type PortfolioSettingsOverride = Partial<Omit<PortfolioSettings, 'layouts'>> & {
  layouts?: Partial<PortfolioRoleLayouts>;
};

export interface PortfolioShotIdentityRef {
  documentIds?: string[];
  contentHashes?: string[];
  originalDocumentIds?: string[];
  pdqHashes?: string[];
}

export interface PortfolioIntro {
  heading: string;
  body: string;
  contact: string;
  shotId?: string;
  links?: IntroLinkSelection;
}

export interface PortfolioIntroOverride {
  heading?: string;
  body?: string;
  contact?: string;
  shotId?: string | null;
}

export interface PortfolioMaster {
  schema: number;
  order: string[];
  excludedShots: string[];
  /** Works left out of every version. Absent when the file predates leaving works out. */
  excludedWorks?: string[];
  intro: PortfolioIntro;
  settings: PortfolioSettingsOverride;
  shotRefs?: Record<string, PortfolioShotIdentityRef>;
}

export interface PortfolioVersionSelection {
  mode: PortfolioSelectionMode;
  ids: string[];
}

export interface PortfolioSlideAdjustment {
  shots: string[];
  settings: Partial<PortfolioSlideSettings>;
}

export interface PortfolioVersion {
  schema: number;
  id: string;
  name: string;
  selection: PortfolioVersionSelection;
  order?: string[];
  hiddenShots: string[];
  intro?: PortfolioIntroOverride;
  settings: PortfolioSettingsOverride;
  slides: Record<string, PortfolioSlideAdjustment>;
  shots: Record<string, Partial<PortfolioShotSettings>>;
}

export interface PortfolioSnapshotShot {
  id: string;
  order: number | null;
  isCover: boolean;
  width: number;
  height: number;
  ratio: number;
  orientation: PortfolioOrientation;
  variant: string | null;
  title: string | null;
  description: string | null;
  caption: string | null;
  imageKey: string;
}

export interface PortfolioSnapshotWork {
  id: string;
  projectIds: string[];
  title: string;
  titleSecondary?: string | null;
  creators: string[];
  year: string | null;
  medium: string | null;
  dimensions: string | null;
  caption: string | null;
  description: string | null;
  shots: PortfolioSnapshotShot[];
}

export interface PortfolioSnapshotProject {
  id: string;
  title: string;
  year: string | null;
  openingDate: string | null;
  closingDate: string | null;
  venue: string | null;
  city: string | null;
  country: string | null;
  description: string | null;
  workIds: string[];
}

export interface PortfolioSnapshotArtist {
  name: string;
  bio: string | null;
  contact: string | null;
  links?: IntroLink[];
  profileUnreadable?: boolean;
}

export interface PortfolioSnapshot {
  schema: number;
  artist: PortfolioSnapshotArtist;
  projects: PortfolioSnapshotProject[];
  works: PortfolioSnapshotWork[];
}

export interface PortfolioDeckText {
  title?: string;
  description?: string;
  contact?: string;
}

export interface PortfolioDeckImage {
  shotId: string;
  workId?: string;
  src: string;
  alt: string;
  ratio: number;
  orientation: PortfolioOrientation;
  fit: PortfolioImageFit;
  title?: string;
  description?: string;
  caption?: string;
  showTitle: boolean;
  showDescription: boolean;
  showCaption: boolean;
}

export interface PortfolioDeckTheme {
  background: string;
  foreground: string;
  format: PortfolioPageFormat;
}

export interface PortfolioDeckSlide {
  id: string;
  kind: PortfolioSlideKind;
  sourceId: string;
  role: PortfolioLayoutRole;
  layoutId: string;
  variant: string;
  tier: PortfolioTextTier;
  pinned: boolean;
  pageIndex: number;
  text: PortfolioDeckText;
  images: PortfolioDeckImage[];
  theme: PortfolioDeckTheme;
}

export type PortfolioDeckWarningKind =
  | 'work-without-photos'
  | 'orphaned-pin'
  | 'missing-shot-in-pin'
  | 'layout-fallback'
  | 'theme-fallback'
  | 'text-overflow'
  | 'photos-capped'
  | 'artist-profile-unreadable';

export interface PortfolioDeckWarning {
  kind: PortfolioDeckWarningKind;
  message: string;
  slideId?: string;
  workId?: string;
  shotId?: string;
}

export interface PortfolioDeck {
  schema: number;
  versionId: string;
  versionName: string;
  format: PortfolioPageFormat;
  slides: PortfolioDeckSlide[];
  warnings: PortfolioDeckWarning[];
}

export interface PortfolioFitCheckHint {
  slideId: string;
  fontSizeStep?: number;
  forceSplit?: boolean;
  overflows?: boolean;
}

export interface PortfolioMissingImageWarning {
  shotId: string;
  imageKey: string;
  reason: 'missing' | 'cloud_only' | 'unsupported' | 'invalid_key';
  message: string;
}

export interface PortfolioLoadedRecord<T> {
  data: T;
  readOnly: boolean;
  schema: number;
  filePath: string;
  revision: string;
  created: boolean;
}

export interface PortfolioCorruptFileEntry {
  id: string;
  filePath: string;
  backupPath: string | null;
  message: string;
  issues: Array<{ path: string; message: string }>;
}

export interface PortfolioLayoutValidationIssue {
  area: 'manifest' | 'template' | 'style' | 'render' | 'files';
  message: string;
}

export interface PortfolioLayoutSummary {
  id: string;
  name: string;
  role: PortfolioLayoutRole;
  variants: string[];
  builtIn: boolean;
  valid: boolean;
  summary: string;
  issues?: PortfolioLayoutValidationIssue[];
  images?: { min: number; max: number };
  textTiers?: PortfolioTextTier[];
}

export interface PortfolioCustomizeLayoutInput {
  sourceRole: PortfolioLayoutRole;
  /** Optional valid custom Layout id to copy from instead of the built-in for `sourceRole`. */
  sourceLayoutId?: string;
  newId: string;
  newName?: string;
}

export interface PortfolioCustomizeLayoutResult {
  layout: PortfolioLayoutSummary;
  layouts: PortfolioLayoutSummary[];
}

export type PortfolioErrorCode =
  | 'NO_VAULT'
  | 'VAULT_NOT_AVAILABLE'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'CORRUPT_FILE'
  | 'NEWER_SCHEMA'
  | 'VALIDATION_ERROR'
  | 'INVALID_PATH'
  | 'EXPORT_FAILED'
  | 'IO_ERROR';

export type PortfolioReply<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly code: PortfolioErrorCode;
      readonly message: string;
      readonly filePath?: string;
      readonly backupPath?: string | null;
      readonly foundSchema?: number;
      readonly supportedSchema?: number;
      readonly previousExportPreserved?: boolean;
      readonly detail?: string;
    };

export interface PortfolioLoadResult {
  master: PortfolioLoadedRecord<PortfolioMaster>;
  versions: PortfolioLoadedRecord<PortfolioVersion>[];
  corruptVersions: PortfolioCorruptFileEntry[];
  layouts: PortfolioLayoutSummary[];
  /** Fonts added on this computer, including ones whose file has gone. */
  addedFonts?: AddedFont[];
  snapshot: PortfolioSnapshot;
  /** Every photo in the vault, including cloud-only ones the snapshot cannot show. */
  knownShotIds: string[];
  /** A cloud-only photo cannot be identified for certain, so no saved choice may be cleared. */
  knownShotsIncomplete: boolean;
}

export interface PortfolioSaveOptions {
  expectedRevision?: string;
}

export interface PortfolioCreateVersionInput {
  name: string;
  id?: string;
  selection?: PortfolioVersion['selection'];
  order?: PortfolioVersion['order'];
  hiddenShots?: PortfolioVersion['hiddenShots'];
  intro?: PortfolioVersion['intro'];
  settings?: PortfolioVersion['settings'];
  slides?: PortfolioVersion['slides'];
  shots?: PortfolioVersion['shots'];
}

export interface PortfolioPreviewInput {
  versionId?: string;
  masterOverride?: PortfolioMaster;
  versionOverride?: PortfolioVersion;
  mode?: 'export' | 'sheet';
  fitHints?: PortfolioFitCheckHint[];
  runFitCheck?: boolean;
  useBrowserFitCheck?: boolean;
}

export interface PortfolioPreviewResult {
  html: string;
  deck: PortfolioDeck;
  warnings: PortfolioDeckWarning[];
  missingImages: PortfolioMissingImageWarning[];
  fitHints: PortfolioFitCheckHint[];
  fontSizeSteps: Record<string, number>;
  passes: number;
  format: PortfolioPageFormat;
  slideCount: number;
}

export interface PortfolioExportPdfInput {
  versionId: string;
}

export interface PortfolioExportPdfResult {
  outputPath: string;
  pageCount: number;
  format: PortfolioPageFormat;
  warnings: PortfolioDeckWarning[];
  missingImages: PortfolioMissingImageWarning[];
  fitHints: PortfolioFitCheckHint[];
  passes: number;
  blockedRequests: string[];
}

export type WebsiteErrorCode =
  | 'NO_VAULT'
  | 'EXPORT_FAILED'
  | 'NOT_FOUND'
  | 'INVALID_PATH'
  | 'OPEN_FAILED'
  | 'IO_ERROR';

export type WebsiteReply<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly code: WebsiteErrorCode;
      readonly message: string;
    };

export interface WebsiteExportKitResult {
  workCount: number;
  imageCount: number;
}

export interface WebsiteKitMissingItem {
  name: string;
  /** Plain labels of the blank texts, for example "year". */
  fields: string[];
}

export interface WebsiteKitChanges {
  added: string[];
  removed: string[];
  changed: { name: string; parts: string[] }[];
  events: string[];
  artistName: boolean;
  workOrder: boolean;
}

/** What the next website kit will hold, shown before anything is written. */
export interface WebsiteKitSummary extends WebsiteExportKitResult {
  works: { name: string; imageCount: number }[];
  missing: {
    artistName: boolean;
    works: WebsiteKitMissingItem[];
    events: WebsiteKitMissingItem[];
    photoCaptions: number;
    photoDescriptions: number;
  };
  /** `none`: no kit yet. `unreadable`: there is one, but TEKA cannot compare with it. */
  comparison:
    | { status: 'none' }
    | { status: 'unreadable' }
    | { status: 'compared'; changes: WebsiteKitChanges };
}

export interface CompleteFirstRunIdentityInput extends FirstRunArchiveDefaults {
  displayName?: string;
  role: UserRole;
  /** D-143: chosen at first run; omitted keeps the vault's existing/default language. */
  mainLanguage?: string;
  secondLanguage?: string | null;
  /** The vault's accent colour (`#rrggbb`), or `null` for black and white; omitted leaves it. */
  accent?: string | null;
}

export type CompleteFirstRunIdentityResult =
  | { readonly ok: true; readonly status: VaultIdentityStatus }
  | { readonly ok: false; readonly error: string };

/** Creates `<parentFolder>/<name>_teka` and opens it; TEKA names the folder from the name parts. */
export interface CreateVaultInput extends CompleteFirstRunIdentityInput {
  parentFolder: string;
  /** First name and surname, or a pseudonym on its own. */
  name: Partial<VaultNameParts>;
  /** ISO `YYYY-MM-DD`; saved in the vault profile only. */
  birthDate?: string;
}

export type CreateVaultResult =
  | ({ readonly ok: true } & VaultMutationResult)
  | {
      readonly ok: false;
      readonly code: CreateVaultRefusalCode;
      readonly error: string;
      readonly existingPath?: string;
    };

export interface SaveVaultNameInput {
  name: Partial<VaultNameParts>;
  /** Agrees to the vault folder being renamed; without it a name that moves the folder is refused. */
  renameFolder?: boolean;
  expectedVaultId?: string | null;
}

export type SaveVaultNameResult =
  | ({ readonly ok: true; readonly folder: VaultFolderOutcome } & VaultMutationResult)
  | {
      readonly ok: false;
      readonly code: SaveVaultNameRefusalCode;
      readonly error: string;
      readonly folderName?: string;
    };

export interface NavigationCommitOptions {
  coalesceKey?: string;
}

export interface OpenArchiveIpcOptions {
  historyMode?: 'resume' | 'reset';
}

export interface ProbeImportSourceOptions {
  onProgress?: (progress: TaskProgress) => void;
}

export interface TekaApi {
  pickArchiveFolder(): Promise<string | null>;
  /** The folder a new vault is created in. */
  pickVaultParentFolder(): Promise<string | null>;
  pickIncomingFolder(): Promise<string | null>;
  pickIncomingZip(): Promise<string | null>;
  /** One dialog for the import source: a folder or a `.zip`; the app detects which. */
  pickImportSource(): Promise<string | null>;
  /**
   * Resolves a dropped `File` object to its filesystem path via Electron's `webUtils.getPathForFile`.
   * Synchronous and renderer-local; returns `''` when Electron cannot resolve a path instead of throwing.
   */
  getPathForFile(file: File): string;
  /** Screen 2's first durable act: create `imports/<name>/` with `import.json` + `session.json`. */
  createImportSession(input: ImportCreateInput): Promise<ImportReply<ImportSessionSnapshot>>;
  /** Re-read the record plus its typed context, so a resumed screen renders from disk, not state. */
  getImportSessionView(
    importsRoot: string,
    id: string,
  ): Promise<ImportReply<ImportSessionView>>;
  /**
   * The resume banner: unfinished sessions, newest first. Browse passes `'awaiting-edits'` so only
   * the stop state reaches its top bar; Import omits it and receives every unfinished session.
   */
  listResumableImports(
    importsRoot: string,
    stageFilter?: ResumableStageFilter,
  ): Promise<ImportReply<ResumableSummary[]>>;
  /** Imports that wrote at least one report, latest first. Read-only (Settings → Diagnostics). */
  listPastImports(importsRoot: string): Promise<ImportReply<PastImport[]>>;
  /** The source screen's one read. Nothing is copied. */
  probeImportSource(
    path: string,
    options?: ProbeImportSourceOptions,
  ): Promise<ImportReply<ImportProbeSummary>>;
  setImportSource(
    importsRoot: string,
    id: string,
    sourcePath: string,
    kind: 'folder' | 'zip',
  ): Promise<ImportReply<ImportSessionSnapshot>>;
  setImportStage(
    importsRoot: string,
    id: string,
    to: ImportStageName,
  ): Promise<ImportReply<ImportSessionSnapshot>>;
  /** The raws screen's one decision; the stage machine decides which exits it opens (spec §4). */
  setImportRawsDecision(
    importsRoot: string,
    id: string,
    decision: RawsDecisionName,
  ): Promise<ImportReply<ImportSessionSnapshot>>;
  /** The only writer before the archive. `onProgress` streams copy/verify counts. */
  confirmImportCopy(
    importsRoot: string,
    id: string,
    onProgress?: (p: ImportCopyProgress) => void,
    onTaskProgress?: (p: TaskProgress) => void,
  ): Promise<ImportReply<ImportCopySummary>>;
  /** Opens the session's `raw/` folder in the system file manager (spec §4 branch A). */
  openImportRawFolder(importsRoot: string, id: string): Promise<ImportReply<ImportOpenFolderResult>>;
  /** The session's derived cards, with its recorded overrides already applied (spec §10.1). */
  getImportCards(importsRoot: string, id: string): Promise<ImportReply<IngestCard[]>>;
  /** Suggests Artwork or View for shots nobody has classified yet; reads only, records nothing. */
  suggestImportClassifications(
    importsRoot: string,
    id: string,
    cardIds?: string[],
  ): Promise<ImportReply<ImportShotSuggestion[]>>;
  /** Persist one classify decision against the session record; `null` takes the decision back. */
  decideImportShot(
    importsRoot: string,
    id: string,
    cardId: string,
    classification: 'artwork' | 'view' | 'other' | 'reject' | null,
  ): Promise<ImportReply<ImportSessionSnapshot>>;
  /** Merge one card's describe draft into the session record. */
  describeImportShot(
    importsRoot: string,
    id: string,
    cardId: string,
    patch: Record<string, string | string[]>,
  ): Promise<ImportReply<ImportSessionSnapshot>>;
  /** Swap the archived master of one card, recorded on the session record. */
  pickImportMaster(
    importsRoot: string,
    id: string,
    cardId: string,
    fsPath: string,
  ): Promise<ImportReply<ImportSessionSnapshot>>;
  /** Record one card split against the session record; the new card id is minted by the caller and stays stable across resumes. */
  splitImportShot(
    importsRoot: string,
    id: string,
    baseCardId: string,
    cardId: string,
    fsPaths: string[],
  ): Promise<ImportReply<ImportSessionSnapshot>>;
  /** Build the plan and its review summary; the plan itself stays in main. */
  getImportPlan(
    importsRoot: string,
    id: string,
    onTaskProgress?: (p: TaskProgress) => void,
  ): Promise<ImportReply<ImportPlanHandle>>;
  /** Commit the reviewed plan into the archive. An unknown planId re-plans; committed is a no-op. */
  commitImportSession(
    importsRoot: string,
    id: string,
    planId?: string,
    onTaskProgress?: (p: TaskProgress) => void,
  ): Promise<ImportReply<ImportCommitResult>>;
  /** D-134: delete TEKA's own copies under `edited/`, only after a successful commit. */
  cleanupImportEdited(
    importsRoot: string,
    id: string,
  ): Promise<ImportReply<{ deletedCount: number }>>;
  /** The studio screen's prefill, before a session exists. */
  nextStudioImportName(vault: string): Promise<string>;
  prepareIncomingSource(sourcePath: string, kind?: 'folder' | 'zip'): Promise<IngestSourceSummary>;
  pickExportDestination(
    mode: 'csv' | 'zip' | 'folder',
    defaultFileName?: string,
  ): Promise<string | null>;
  openArchive(folderPath: string, options?: OpenArchiveIpcOptions): Promise<ArchiveSummary>;
  rescanArchive(): Promise<ArchiveSummary | null>;
  /** Whether the open vault's folder is still the one that was opened, as last answered. */
  getVaultLinkStatus(): Promise<VaultLinkStatus>;
  /** Asks the disk again. */
  checkVaultLink(): Promise<VaultLinkStatus>;
  /** Writes the vault's id back after its `.teka` folder was lost. */
  restoreVaultIdentity(): Promise<VaultLinkStatus>;
  /** Of two folders that are this vault, go on with the one at the open path. */
  keepVaultFolder(): Promise<VaultLinkStatus>;
  onVaultLinkStatus(listener: (status: VaultLinkStatus) => void): () => void;
  navigationCommit(
    location: NavigationLocation,
    options?: NavigationCommitOptions,
  ): Promise<NavigationStatus>;
  navigationBack(): Promise<NavigationStatus>;
  navigationForward(): Promise<NavigationStatus>;
  navigationStatus(): Promise<NavigationStatus>;
  navigationFlush(): Promise<NavigationStatus>;
  getSummary(): Promise<ArchiveSummary | null>;
  getFolderTree(): Promise<FolderNode[]>;
  listStacks(filter: FilterQuery): Promise<ImageStack[]>;
  listArtworks(filter?: ArtworkFilter): Promise<ArtworkSummary[]>;
  listEvents(filter?: EventFilter): Promise<EventSummary[]>;
  listVenues(filter?: VenueFilter): Promise<VenueSummary[]>;
  listVenueRecords(): Promise<VenueReply<VenueRecordList>>;
  createVenueRecord(details: VenueDetails): Promise<VenueReply<StoredVenue>>;
  saveVenueRecord(
    id: string,
    details: VenueDetails,
    token: string,
  ): Promise<VenueReply<StoredVenue>>;
  deleteVenueRecord(id: string, token: string): Promise<VenueReply<{ id: string }>>;
  setEventVenue(
    eventId: string,
    venueId: string | null,
  ): Promise<VenueReply<{ eventId: string }>>;
  /** Asks where to save; `saved` is false when the person cancels. */
  exportVenueRecords(venueId: string): Promise<VenueReply<{ saved: boolean }>>;
  /** Asks for a file and previews it; null when the person cancels. Writes nothing. */
  pickRecordsImport(): Promise<VenueReply<RecordImportPreview | null>>;
  applyRecordsImport(
    stamp: string,
    choices: RecordImportChoices,
  ): Promise<VenueReply<RecordImportResult>>;
  listPersonRecords(): Promise<VenueReply<PersonRecordList>>;
  createPersonRecord(details: PersonDetails): Promise<VenueReply<StoredPerson>>;
  savePersonRecord(
    id: string,
    details: PersonDetails,
    token: string,
  ): Promise<VenueReply<StoredPerson>>;
  deletePersonRecord(id: string, token: string): Promise<VenueReply<{ id: string }>>;
  listVenueCoverCandidates(
    venueKey: string,
    options?: VenueCoverCandidatesOptions,
  ): Promise<VenueCoverCandidate[]>;
  refreshVenueCover(
    venueKey: string,
    options?: { force?: boolean },
  ): Promise<VenueCoverActionResult>;
  setVenueCoverFromTeka(venueKey: string, fileId: string): Promise<VenueCoverActionResult>;
  pickVenueCoverFromDisk(venueKey: string): Promise<VenueCoverActionResult>;
  listPeople(filter?: PersonFilter): Promise<PersonSummary[]>;
  listEventDetail(eventId: string): Promise<EventDetail | null>;
  listArtworkDetail(artworkInvNo: string): Promise<ArtworkDetail | null>;
  listDisagreements(filter?: DisagreementFilter): Promise<RecordDisagreement[]>;
  /** What the event's photos say about it, to edit it; null when there is no such event. */
  getEventFields(eventId: string): Promise<EventFields | null>;
  /** Corrects the event on every one of its photos at once, as one undoable step. Moves no file. */
  correctEvent(eventId: string, correction: EventCorrection): Promise<CorrectEventReply>;
  unlinkArtworkFromEvent(artworkInvNo: string, eventId: string): Promise<boolean>;
  readTextSnippet(fileId: string): Promise<TextSnippetResult | null>;
  /** Opens a folder inside the open vault in the OS file manager; refuses paths outside the vault. */
  showFolderInFileManager(folderPath: string): Promise<ShowInFileManagerResult>;
  getDiagnostics(): Promise<DatabaseDiagnostics | null>;
  getPreferencesPath(): Promise<string>;
  getLastArchivePath(): Promise<string | null>;
  saveStackMetadata(shotKey: string, metadata: DualLayerMetadata): Promise<ImageStack | null>;
  batchSaveStackMetadata(
    shotKeys: string[],
    patch: BatchMetadataPatch,
  ): Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number; updatedStacks: number }>>;
  reorderStacks(orderedShotKeys: string[]): Promise<void>;
  /** D-147: which file presents this shot's card; `null` restores the automatic pick. */
  setShotCover(shotKey: string, fileId: string | null): Promise<ImageStack | null>;
  getMetadataHistoryStatus(): Promise<MetadataHistoryStatus>;
  saveMetadataCommand(
    input: MetadataSaveCommandInput,
  ): Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number }>>;
  undoMetadataSave(): Promise<MetadataHistoryResult<{ txId: string; fileOpsReversed: number }>>;
  redoMetadataSave(): Promise<MetadataHistoryResult<{ txId: string; fileOpsReversed: number }>>;
  retireMetadataHistoryCommand(
    targetTxId: string,
    reason: MetadataRetirementReason,
  ): Promise<MetadataHistoryResult<{ retirementId: string; targetTxId: string }>>;
  formatTombstoneCaption(metadata: DualLayerMetadata): Promise<string>;
  getUserProfile(): Promise<UserProfile>;
  saveUserProfile(profile: UserProfile): Promise<UserProfile>;
  getVaultLanguages(): Promise<VaultLanguages>;
  saveVaultLanguages(
    languages: VaultLanguages,
    expectedVaultId?: string | null,
  ): Promise<VaultLanguages>;
  /** The open vault's accent colour; `null` is black and white, also with no vault open. */
  getVaultAccent(): Promise<string | null>;
  saveVaultAccent(accent: string | null, expectedVaultId?: string | null): Promise<string | null>;
  completeFirstRunIdentity(
    input: CompleteFirstRunIdentityInput,
  ): Promise<CompleteFirstRunIdentityResult>;
  getVaultState(): Promise<VaultState>;
  addVault(input: AddVaultInput): Promise<VaultMutationResult>;
  /** Reads only: what this folder is to the list of vaults. */
  checkVaultFolder(folderPath: string): Promise<VaultFolderCheck>;
  /** Reads only: folders at or beside its known places that hold this vault. */
  findVault(vaultId: string): Promise<string[]>;
  createVault(input: CreateVaultInput): Promise<CreateVaultResult>;
  saveVaultName(input: SaveVaultNameInput): Promise<SaveVaultNameResult>;
  switchVault(vaultId: string): Promise<VaultSwitchResult>;
  /** Links an artist's vault to the own vault; nothing is copied. */
  linkArtistVault(input: LinkArtistVaultInput): Promise<VaultState>;
  getGalleristInfo(): Promise<VenueReply<GalleristDocument>>;
  saveGalleristInfo(
    info: GalleristInfo,
    expectedRevision: string,
  ): Promise<VenueReply<GalleristDocument>>;
  /** Shows a linked archive read-only; `switchVault` goes back. */
  openLinkedArchive(archiveId: string): Promise<VaultSwitchResult>;
  unlinkArchive(archiveId: string): Promise<VaultState>;
  /** PDFs of a linked artist, kept in `_documents/` of the own vault. */
  listDocuments(archiveId: string): Promise<ArtistDocument[]>;
  /** Asks for PDFs in the system dialog and copies them in; null when cancelled. */
  addDocuments(archiveId: string): Promise<AddDocumentsResult | null>;
  readDocument(documentId: string): Promise<Uint8Array>;
  /** Opens the PDF in the computer's own PDF app. */
  openDocument(documentId: string): Promise<void>;
  /** Where the pictures sit on one page of an added PDF. */
  listPagePictures(documentId: string, page: number): Promise<PagePictureList>;
  /** Saves picked pictures into the own vault as works by the named artist. */
  savePagePictures(input: SavePicturesInput): Promise<SavePicturesResult>;
  /** What TEKA read in an added PDF, with what was chosen for it before. Writes nothing. */
  getPdfReview(documentId: string): Promise<PdfReview>;
  /** Saves what the person confirmed in the review. */
  savePdfReview(input: SavePdfReviewInput): Promise<SavePdfReviewResult>;
  /** Reads the words and pictures on the PDF's scanned pages. Nothing in the vault changes. */
  readPdfScans(
    documentId: string,
    onProgress?: (progress: PdfScanProgress) => void,
  ): Promise<PdfScanResult>;
  /** Stops that reading; pages already read are kept. */
  /** Reads the words in one chosen picture of a page. `cancelPdfScan` stops it. */
  readPdfPicture(documentId: string, page: number, index: number): Promise<PdfPictureRead>;
  cancelPdfScan(documentId: string): Promise<void>;
  updateVault(
    vaultId: string,
    patch: { label?: string; artistName?: string | null },
  ): Promise<VaultState>;
  removeVault(vaultId: string): Promise<VaultRemoveResult>;
  getArtistProfile(): Promise<ArtistProfile>;
  getArtistInfo(): Promise<ArtistInfoDocument>;
  saveArtistInfo(
    info: ArtistInfo,
    expectedRevision?: string,
    expectedVaultId?: string | null,
  ): Promise<ArtistInfoDocument>;
  pickArtistPortraitFromDisk(
    expectedRevision?: string,
    expectedVaultId?: string | null,
  ): Promise<ArtistPortraitActionResult>;
  removeArtistPortrait(
    expectedRevision?: string,
    expectedVaultId?: string | null,
  ): Promise<ArtistPortraitActionResult>;
  saveArtistProfile(
    profile: ArtistProfile,
    expectedVaultId?: string | null,
  ): Promise<ArtistProfile>;
  getIngestDefaults(): Promise<IngestDefaults>;
  saveIngestDefaults(patch: Partial<IngestDefaults>): Promise<IngestDefaults>;
  searchCities(query: string, limit?: number): Promise<CitySuggestion[]>;
  deriveCountryForCity(cityName: string): Promise<CountryDerivationResult>;
  searchPeople(query: string, limit?: number): Promise<string[]>;
  getArchiveFieldSuggestions(): Promise<ArchiveFieldSuggestions>;
  suggestField(field: SuggestField, query: string, limit?: number): Promise<FieldSuggestion[]>;
  recordSessionSuggestion(field: SuggestField, value: string): Promise<void>;
  getAppSettings(): Promise<AppSettings>;
  saveAppSettings(settings: AppSettings): Promise<AppSettings>;
  /**
   * D-145: apply the Interface scale to the app's own text and controls. Synchronous and
   * renderer-local (the preload owns `webFrame`); it never touches the archive or grid density.
   */
  setInterfaceScale(factor: number): void;
  scanIncomingFolder(inputFolder: string): Promise<IngestCard[]>;
  planIngest(request: IngestRequest): Promise<IngestPlanHandle>;
  executeIngest(planId: string): Promise<IngestExecutionResult>;
  checkStackRenameWarnings(shotKey: string): Promise<string[]>;
  renameShotImages(shotKey: string, newBaseName: string): Promise<void>;
  /**
   * Renames an artwork folder and everything named after it, and rewrites the titles that carry it
   * (D-101, D-102). P-1 / R-01: the subject is typed — an inventory number plus the folder that owns it —
   * so the action can never fire on a folder that is not the artwork's own.
   */
  renameArtwork(
    subject: { artworkInvNo?: string; folderPath: string },
    newTitle: string,
  ): Promise<{ txId: string; metadataTxId: string; folderMoved: boolean }>;
  previewArtworkPropagation(artworkInvNo: string): Promise<PropagationPreview>;
  propagateArtworkEdit(
    artworkInvNo: string,
    updatedArtwork: ArtworkObjectEntry,
  ): Promise<PropagationResult>;
  listPendingRecoveryTransactions(): Promise<PendingTransactionInfo[]>;
  recoverTransaction(txId: string, action: 'resume' | 'rollback'): Promise<void>;
  getExportDestinations(): Promise<Record<string, string>>;
  saveExportDestination(exportType: string, folderPath: string): Promise<Record<string, string>>;
  exportCsv(
    shotKeys: string[] | null,
    outputPath: string,
    rememberDestination?: boolean,
  ): Promise<ExportCsvResult>;
  exportShareFolder(
    shotKeys: string[] | null,
    outputDir: string,
    includeTexts: boolean,
    rememberDestination?: boolean,
  ): Promise<ExportShareFolderResult>;
  exportShareZip(
    shotKeys: string[] | null,
    outputPath: string,
    includeTexts: boolean,
    rememberDestination?: boolean,
  ): Promise<ExportShareZipResult>;
  previewExportPacks(shotKeys: string[] | null): Promise<ExportPackPreview[]>;
  exportPack(
    packSlug: string,
    shotKeys: string[] | null,
    destinationPath: string,
    rememberDestination?: boolean,
  ): Promise<ExportPackResult>;
  inspectStackColorProfile(shotKey: string): Promise<ColorInspectionResult | null>;
  generateMissingJpeg(
    shotKey: string,
    assignSourceProfile?: SourceProfileChoice,
  ): Promise<GenerateJpegResult>;
  checkStackExternalConflict(
    shotKey: string,
    expectedFiles?: readonly ExternalConflictFileBaseline[],
  ): Promise<{ hasConflict: boolean; files: string[] }>;
  onArchiveExternalChange(listener: () => void): () => void;
  getUpdateState(): Promise<UpdateState>;
  /** A check the user asked for: a failure shows in the returned state. */
  checkForUpdates(): Promise<UpdateState>;
  downloadUpdate(): Promise<UpdateState>;
  installUpdate(): Promise<UpdateInstallResult>;
  /** Opens `url` if it is a TEKA release address, the Releases page without one. */
  openReleasesPage(url?: string): Promise<void>;
  onUpdateState(listener: (state: UpdateState) => void): () => void;
  portfolioLoad(): Promise<PortfolioReply<PortfolioLoadResult>>;
  portfolioSaveMaster(
    master: PortfolioMaster,
    options?: PortfolioSaveOptions,
  ): Promise<PortfolioReply<PortfolioLoadedRecord<PortfolioMaster>>>;
  portfolioSaveVersion(
    version: PortfolioVersion,
    options?: PortfolioSaveOptions,
  ): Promise<PortfolioReply<PortfolioLoadedRecord<PortfolioVersion>>>;
  portfolioCreateVersion(
    input: PortfolioCreateVersionInput,
  ): Promise<PortfolioReply<PortfolioLoadedRecord<PortfolioVersion>>>;
  portfolioDuplicateVersion(
    sourceVersionId: string,
    newName: string,
    newId?: string,
  ): Promise<PortfolioReply<PortfolioLoadedRecord<PortfolioVersion>>>;
  portfolioDeleteVersion(versionId: string): Promise<PortfolioReply<{ deleted: boolean }>>;
  portfolioPreview(input?: PortfolioPreviewInput): Promise<PortfolioReply<PortfolioPreviewResult>>;
  portfolioExportPdf(
    input: PortfolioExportPdfInput,
  ): Promise<PortfolioReply<PortfolioExportPdfResult>>;
  portfolioShowExportedPdf(filePath: string): Promise<PortfolioReply<{ shown: boolean }>>;
  portfolioListLayouts(): Promise<PortfolioReply<PortfolioLayoutSummary[]>>;
  portfolioCustomizeLayout(
    input: PortfolioCustomizeLayoutInput,
  ): Promise<PortfolioReply<PortfolioCustomizeLayoutResult>>;
  portfolioShowLayoutFolder(layoutId: string): Promise<PortfolioReply<{ shown: boolean }>>;
  portfolioListComputerFonts(): Promise<PortfolioReply<string[]>>;
  portfolioAddComputerFont(family: string): Promise<PortfolioReply<AddFontsResult>>;
  /** Asks for font files; `data` is null when the person cancels. */
  portfolioAddFontFiles(): Promise<PortfolioReply<AddFontsResult | null>>;
  portfolioRemoveFont(fontId: string): Promise<PortfolioReply<{ removed: boolean }>>;
  websitePreviewKit(): Promise<WebsiteReply<WebsiteKitSummary>>;
  websiteExportKit(): Promise<WebsiteReply<WebsiteExportKitResult>>;
  websiteShowExportedFolder(): Promise<WebsiteReply<{ shown: boolean }>>;
  listCopyTargetVaults(): Promise<CopyVaultOption[]>;
  planCopyToVault(
    selection: CopyToVaultSelection,
    destVaultRoot: string,
    decisions?: CopyClashDecisions,
  ): Promise<CopyToVaultPlan>;
  executeCopyToVault(plan: CopyToVaultPlan): Promise<CopyToVaultResult>;
  listExhibitions(): Promise<ExhibitionReply<ExhibitionList>>;
  listExhibitionChoices(): Promise<ExhibitionReply<ExhibitionChoices>>;
  createExhibition(
    details: ExhibitionDetails,
    fromEventId: string | null,
  ): Promise<ExhibitionReply<{ eventId: string; revision: string }>>;
  saveExhibition(
    eventId: string,
    details: ExhibitionDetails,
    revision: string,
  ): Promise<ExhibitionReply<{ eventId: string; revision: string }>>;
  deleteExhibition(eventId: string, revision: string): Promise<ExhibitionReply<{ eventId: string }>>;
  /** Opens a file picker in the vault; null when the person cancels. */
  pickExhibitionPdfPage(page: number): Promise<ExhibitionReply<ExhibitionAttachment | null>>;
}

export type ShowInFileManagerResult = { ok: true } | { ok: false; message: string };

declare global {
  interface Window {
    teka: TekaApi;
  }
}
