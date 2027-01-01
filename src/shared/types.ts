import type { DateFormatPreference } from './date-format';

export interface SystemDateInputs {
  /** `app.getSystemLocale()` as returned. */
  systemLocale: string;
  /** macOS custom short date pattern from `AppleICUDateFormatStrings`, when set. */
  customFormat: string | null;
  env: { LC_ALL: string; LC_TIME: string; LANG: string };
}
import type { EventParticipant } from './event-participants';
import type { ImportContextFile } from './import-context';
import type { MediumPart } from './medium-parts';
import type { LinkedArchive } from './linked-archive';
import type { VaultIdentityStatus } from './profile';

export type { MediumPart, MediumPartRole } from './medium-parts';

export type { EventParticipant } from './event-participants';

export type MediaFamily = 'raw' | 'raster' | 'sidecar' | 'text' | 'other';

export type ImageRole = 'raw' | 'master' | 'web' | 'sidecar' | 'other';

/** A content check result, never a role: a verified file can still lose the master slot. */
export type ContentVerdict = 'pending' | 'verified' | 'uncertain' | 'divergent' | 'unverified';

export type OutlierCode = 'OUTLIER_DEVICE' | 'OUTLIER_FORMAT' | 'OUTLIER_SERIES' | 'OUTLIER_SIZE';

export interface OutlierFlag {
  code: OutlierCode;
  reason: string;
}

export type AssetRole =
  | 'work_stack'
  | 'exhibition_view'
  | 'other'
  | 'unclassified_media'
  | 'accompanying_text'
  | 'sync_conflict';

/**
 * What a photo is, as written to `XMP-teka:AssetType`. `other` is neither a photo of a work nor a view of an event:
 * it names no artworks, has no variants and requires nothing; a note and an event link are optional.
 */
export type AssetType = 'artwork' | 'view' | 'other';

export type ViewMode =
  | 'artworks'
  | 'events'
  | 'venues'
  | 'people'
  | 'details_missing'
  | 'other_files';

export type PersonRole = 'artist' | 'curator' | 'text_author';

export type AppStage = 'browse' | 'ingest';

export type ThumbnailVariant = 'grid' | 'loupe';

export type ShotVariant =
  | 'crop'
  | 'wall'
  | 'detail'
  | 'angle'
  | 'verso'
  | 'install'
  | 'view'
  | string;

export type CanonicalShotVariant = 'crop' | 'wall' | 'view' | 'detail' | 'angle' | 'verso';

export type RoutingDestination = 'website' | 'instagram' | 'press' | 'portfolio';

export interface ExportPackDefinition {
  slug: string;
  label: string;
  destinations: RoutingDestination[];
  includeTexts: boolean;
  format: 'folder' | 'zip';
}

export interface ExportPackPreview {
  slug: string;
  matchedStacks: number;
  jpegFiles: number;
  textFiles: number;
}

export interface ExportPackResult {
  packSlug: string;
  format: 'folder' | 'zip';
  outputPath: string;
  matchedStackCount: number;
  filesWritten: number;
  captionsRowCount: number;
}

export type EventKind = 'gallery' | 'museum' | 'fair' | 'biennial' | 'auction' | 'other';

export type EventComposition = 'solo' | 'duo' | 'group';

export type ShowKind = EventComposition;

export interface ArtworkObjectEntry {
  invNo: string;
  title: string;
  /** D-143: display-only title in the vault's second language; never used in a filename. */
  titleSecondary?: string | null;
  /** Canonical BCP-47 tag the secondary title is stored under (`dc:Title-<lang>`). */
  titleSecondaryLang?: string | null;
  /** Authoritative list of the work's creators (D-106 / R-02); `creator` mirrors the first value for readers. */
  creators?: string[];
  creator: string | null;
  year: string | null;
  medium: string | null;
  media?: string[];
  /** Composable medium segments (material | support); `medium`/`media` mirror the rendered string. */
  mediumParts?: MediumPart[];
  artworkType?: string | null;
  artworkTypes?: string[];
  heightCm: number | null;
  widthCm: number | null;
  depthCm: number | null;
  dimensionsRaw: string | null;
  copyright: string | null;
}

export interface DerivedFromRef {
  documentId: string | null;
  instanceId: string | null;
  originalDocumentId: string | null;
  filePath: string | null;
}

export type LinkStatus = 'linked' | 'manual' | 'ambiguous' | 'unresolved';
export type MatchMethod = 'hash' | 'pdq' | 'geometric' | 'capture-tuple' | 'manual';
export type MatchConfidence = 'deterministic' | 'high' | 'low';

export interface ProvenanceMetadataPayload {
  schemaVersion: string;
  linkStatus: LinkStatus;
  matchMethod: MatchMethod;
  matchConfidence: MatchConfidence;
  matchEvidence: Record<string, number | string | boolean>;
  assetPdq: string | null;
  masterImageDataSha256: string | null;
  sourceSha256?: string | null;
  sourceFileName?: string | null;
  metadataSeal?: string | null;
  historyAgent?: string;
  historyWhen?: string;
}

export interface DualLayerMetadata {
  assetType: AssetType;
  shotVariant: ShotVariant | null;
  imageVariant?: string | null;
  shotNote?: string | null;
  /** Public text about this photo (`XMP-teka:ShotDescription`); unlike `shotNote`, it may be published. */
  shotDescription?: string | null;
  artworks: ArtworkObjectEntry[];
  eventTitle: string | null;
  /**
   * Permanent event identity (`XMP-teka:EventID`, `ev_<uuid>`); absent while the event has none.
   * A metadata save decides it from the photo and the index, never from the value a caller sends.
   */
  eventId?: string | null;
  eventYear?: string | null;
  openingDate?: string | null;
  closingDate?: string | null;
  eventKind?: EventKind | null;
  showKind?: EventComposition | null;
  eventParticipants?: EventParticipant[];
  venue: string | null;
  city: string | null;
  country: string | null;
  countryCode?: string | null;
  /** Every curator in order; `null` when none. Never collapse to the first name. */
  curator: string[] | null;
  /** Every exhibition text author in order. */
  exhibitionTextAuthor?: string[] | null;
  pressReleaseAuthor?: string | null;
  photographer: string | null;
  credit: string | null;
  copyright: string | null;
  destinations: RoutingDestination[];
  lockedFields?: string[];
  autoGeneratedJpeg: boolean;
  captionExtra: string | null;
  documentId: string | null;
  instanceId: string | null;
  preservedFileName?: string | null;
  keywords?: string[];
  legacyTokens?: string[];
  stackOrder?: number | null;
  importSession?: string | null;
  sourceRawHash?: string | null;
  sourceRawName?: string | null;
  derivedFrom?: DerivedFromRef | null;
  provenance?: ProvenanceMetadataPayload | null;
}

export interface BatchMetadataPatch {
  eventTitle?: string | null;
  openingDate?: string | null;
  closingDate?: string | null;
  eventKind?: EventKind | null;
  showKind?: ShowKind | null;
  eventParticipants?: EventParticipant[];
  venue?: string | null;
  city?: string | null;
  country?: string | null;
  countryCode?: string | null;
  /** A name replaces the first curator and keeps the others; `null` clears them all. */
  curator?: string | null;
  photographer?: string | null;
  credit?: string | null;
  copyright?: string | null;
  addDestinations?: RoutingDestination[];
  assignArtwork?: ArtworkObjectEntry | null;
}

export interface FileRecord {
  fileId: string;
  rawFsPath: string;
  canonicalNfcPath: string;
  relativeNfcPath: string;
  parentDirNfc: string;
  logicalParentDirNfc: string;
  fileNameNfc: string;
  extension: string;
  shotKey: string;
  assetRole: AssetRole;
  imageRole: ImageRole;
  mediaFamily?: MediaFamily;
  pixelWidth?: number | null;
  pixelHeight?: number | null;
  stDev: number;
  stIno: number;
  stSize: number;
  stMtimeMs: number;
  isDataless: boolean;
  /** Metadata-invariant content key (P-2/A-02) — the file's identity; file_id derives from it. */
  imageDataHash: string | null;
  /** Perceptual hash, filled lazily by the provenance pass. */
  pdq: string | null;
  headTailHash: string | null;
  xmpDocId: string | null;
  xmpInstanceId: string | null;
  stackOrder?: number | null;
  metadataJson: string | null;
  indexedAt: number;
}

export interface ParsedWorkInfo {
  year: string | null;
  title: string | null;
  dimensionsRaw: string | null;
  shotVariant: string | null;
  imageVariant?: string | null;
  venue: string | null;
}

export interface ImageStack {
  shotKey: string;
  baseName: string;
  displayTitle: string;
  logicalParentDirNfc: string;
  relativeFolderNfc: string;
  year: string | null;
  assetRole: AssetRole;
  files: FileRecord[];
  previewFile: FileRecord | null;
  hasJpeg: boolean;
  hasDerivative?: boolean;
  hasMaster: boolean;
  hasRaw: boolean;
  hasCloudOnlyFiles: boolean;
  ambiguous?: boolean;
  ambiguousReason?: string | null;
  totalSizeBytes: number;
  latestMtimeMs: number;
  parsed: ParsedWorkInfo;
  metadata: DualLayerMetadata | null;
  stackOrder?: number | null;
  filenameSequenceOrder?: number | null;
  /** How many event stacks visibly include this artwork (filled in by ArchiveService.listStacks). */
  eventShotCount?: number;
}

export interface FolderNode {
  pathNfc: string;
  relativePathNfc: string;
  name: string;
  isYearFolder: boolean;
  stackCount: number;
  children: FolderNode[];
}

export interface ArtworkStackSummary {
  totalFiles: number;
  totalStacks: number;
  cropCount: number;
  wallCount: number;
  viewCount: number;
  detailCount: number;
  angleCount?: number;
  versoCount?: number;
  otherCount: number;
}

export interface EventBrief {
  eventId: string;
  title: string;
  kind: EventKind | null;
  composition: EventComposition | null;
  participants?: EventParticipant[];
  year: string | null;
  openingDate?: string | null;
  closingDate?: string | null;
  venue: string | null;
  city: string | null;
  country: string | null;
  textAuthors?: string[];
  /** True while the event is only guessed from folder and file names: no photo names it yet. */
  unconfirmed?: boolean;
}

export interface ArtworkSummary {
  artworkInvNo: string;
  title: string;
  /** D-143: the display-only second-language title, when the work carries one. */
  titleSecondary?: string | null;
  titleSecondaryLang?: string | null;
  /** Authoritative creator list (D-106 / R-02); `creator` mirrors the first value for search and CSV. */
  creators?: string[];
  creator: string | null;
  year: string | null;
  dimensionsRaw: string | null;
  heightCm: number | null;
  widthCm: number | null;
  depthCm: number | null;
  medium: string | null;
  media?: string[];
  mediumParts?: MediumPart[];
  artworkType?: string | null;
  artworkTypes?: string[];
  copyright: string | null;
  stackCount: number;
  folderPathNfc: string | null;
  stackSummary?: ArtworkStackSummary;
  thumbnailFile?: FileRecord | null;
  thumbnailVariant?: CanonicalShotVariant | null;
  missingDisplayShot?: boolean;
  events?: EventBrief[];
}

export interface EventSummary extends EventBrief {
  /** Every curator the event's photos name, in order; empty when none. */
  curators: string[];
  defaultFolderPath: string | null;
  artworkCount: number;
  viewCount: number;
  fileCount: number;
  stackCount: number;
  previewFile?: FileRecord | null;
  thumbnailFileId?: string | null;
}

export interface ArtworkFilter {
  search?: string;
  year?: string | null;
  medium?: string | null;
  artworkType?: string | null;
  minHeightCm?: number | null;
  maxHeightCm?: number | null;
  minWidthCm?: number | null;
  maxWidthCm?: number | null;
  eventId?: string | null;
  withoutEventsOnly?: boolean;
  /** Derived (RT-09): only works crediting more than one creator. */
  jointEffortOnly?: boolean;
}

export interface EventFilter {
  search?: string;
  kind?: EventKind | null;
  year?: string | null;
  venue?: string | null;
  city?: string | null;
  country?: string | null;
  composition?: EventComposition | null;
}

export interface PersonSummary {
  personKey: string;
  name: string;
  roles: PersonRole[];
  isSelf: boolean;
  artworkCount: number;
  eventCount: number;
  artworkInvNos: string[];
  eventIds: string[];
}

export interface PersonFilter {
  search?: string;
  role?: PersonRole | null;
}

export type VenueCoverOrigin = 'auto' | 'teka' | 'disk';

export interface VenueCoverInfo {
  origin: VenueCoverOrigin | null;
  fileName: string | null;
  revision: number;
  missing: boolean;
  selectedAt: string | null;
  fallbackFileId?: string | null;
  sourceFileId?: string | null;
}

export interface VenueCoverCandidate {
  fileId: string;
  shotKey: string;
  title: string;
  subtitle: string;
  eventId: string | null;
  eventTitle: string | null;
  artworkCount: number;
  isCloudOnly: boolean;
  fromVenue: boolean;
}

export interface VenueCoverCandidatesOptions {
  scope?: 'venue' | 'all';
  search?: string;
}

export interface VenueCoverActionResult {
  ok: boolean;
  venueKey: string;
  cover?: VenueCoverInfo;
  canceled?: boolean;
  requiresConfirmation?: boolean;
  reason?:
    | 'MANUAL_COVER_EXISTS'
    | 'NO_LOCAL_PHOTOS'
    | 'UNREADABLE_IMAGE'
    | 'CLOUD_ONLY'
    | 'NOT_FOUND'
    | 'VAULT_CLOSED'
    | 'UNREADABLE_INDEX';
  message?: string;
}

export interface VenueSummary {
  venueKey: string;
  name: string;
  city: string | null;
  country: string | null;
  eventCount: number;
  artworkCount: number;
  years: string[];
  events: EventSummary[];
  cover?: VenueCoverInfo;
}

export interface VenueFilter {
  search?: string;
  city?: string | null;
  country?: string | null;
}

export interface ArtworkDetail {
  artwork: ArtworkSummary;
  shotsByVariant: {
    crop: ImageStack[];
    wall: ImageStack[];
    view: ImageStack[];
    detail: ImageStack[];
    angle: ImageStack[];
    verso: ImageStack[];
    other: ImageStack[];
  };
  artworkShots: ImageStack[];
  eventImages: ImageStack[];
  events: EventSummary[];
  hasNoEvents: boolean;
}

export interface EventDetailArtwork {
  artwork: ArtworkSummary;
  shots: ImageStack[];
}

export interface EventDetail {
  event: EventSummary;
  views: ImageStack[];
  artworks: EventDetailArtwork[];
  texts: ImageStack[];
}

export interface ArchiveSummary {
  archiveRootNfc: string;
  archiveHash: string;
  totalFiles: number;
  totalStacks: number;
  unclassifiedCount: number;
  cloudOnlyCount: number;
  missingJpegCount: number;
  /** Vault-wide number of pictures that still lack a required detail. */
  needsDetailsCount?: number;
  /** Vault-wide number of indexed stacks not reachable through any artwork or event. */
  otherFilesCount?: number;
  /**
   * Whether external changes are still being watched. When the OS cannot watch this many paths, changes made outside
   * the app stop appearing and nothing else would say so (A-P2-6).
   */
  watch?: { degraded: boolean; reason: string | null };
  years: string[];
  yearCounts?: Record<string, number>;
  mediums: string[];
  artworkTypes?: string[];
  eventKinds: EventKind[];
  eventCompositions?: EventComposition[];
  venues?: string[];
  cities?: string[];
  countries?: string[];
  artworkCount?: number;
  eventCount?: number;
  indexedAt: number;
}

export interface FilterQuery {
  viewMode?: ViewMode;
  folderPathNfc?: string | null;
  search?: string;
  year?: string | null;
  medium?: string | null;
  eventKind?: EventKind | null;
  assetRole?: AssetRole | 'all';
  missingJpegOnly?: boolean;
  needsDetailsOnly?: boolean;
  cloudOnly?: boolean;
  artworkInvNo?: string | null;
  eventId?: string | null;
}

export type ThumbnailResult =
  | { status: 'ready'; path: string; mimeType: 'image/jpeg' }
  | { status: 'cloud_only' }
  | { status: 'unsupported'; reason: string };

export interface DatabaseDiagnostics {
  dbPath: string;
  cacheDir: string;
  journalMode: string;
  synchronous: number;
  tables: string[];
}

export interface TextSnippetResult {
  fileId: string;
  fileName: string;
  content: string | null;
  truncated: boolean;
  isBinaryDocument: boolean;
}

/** Artist, Curator (keeps an archive) or Gallerist (works in or owns a gallery). */
export type UserRole = 'artist' | 'curator' | 'gallerist';

export interface UserProfile {
  displayName: string;
  role: UserRole;
}

export interface VaultEntry {
  id: string;
  path: string;
  label: string;
  artistName?: string | null;
  /** Computed on read, never stored: the remembered folder does not answer as this vault right now. */
  missing?: true;
}

/**
 * What a folder is to the list of vaults, judged by the id inside it: `listed` at its known place, `moved`
 * away from it, a `copy` of a vault that is still there, `new` to TEKA, or `not-a-vault`.
 */
export interface VaultFolderCheck<Entry extends VaultEntry = VaultEntry> {
  status: 'listed' | 'moved' | 'copy' | 'new' | 'not-a-vault';
  /** The entry the folder belongs to; for a copy, the original. */
  vault?: Entry;
}

export interface VaultState {
  vaults: VaultEntry[];
  /** The own vault, also while a linked archive is shown. */
  activeVaultId: string | null;
  /** Artist archives linked from the own vault; left out when there are none. */
  archives?: LinkedArchive[];
  /** The linked archive now shown read-only; left out in an own vault. */
  viewingArchiveId?: string;
}

export interface AddVaultInput {
  path: string;
  label?: string;
  artistName?: string | null;
  replaceExisting?: boolean;
  /** The user is looking for a vault: a folder without one is refused instead of becoming one. */
  requireVault?: boolean;
  /**
   * The answer for a copy of a listed vault; without it a copy is refused. `use-this` moves the entry to
   * this folder, `separate` gives the copy its own id and history.
   */
  copy?: 'use-this' | 'separate';
}

export interface VaultMutationResult {
  vault: VaultEntry;
  state: VaultState;
  summary: ArchiveSummary;
  /** The vault opened in another folder than before. */
  relocated?: { from: string; historyCleared: boolean };
  identityStatus?: VaultIdentityStatus;
}

export interface VaultSwitchResult {
  state: VaultState;
  summary: ArchiveSummary;
  identityStatus?: VaultIdentityStatus;
}

export interface VaultRemoveResult {
  state: VaultState;
  summary: ArchiveSummary | null;
  identityStatus?: VaultIdentityStatus;
}

export interface ArtistProfile {
  artistName: string;
  defaultMedium: string;
  defaultMedia?: string[];
  defaultMediumParts?: MediumPart[];
  defaultTypes?: string[];
  defaultPhotographer?: string;
  defaultCreditLine?: string;
  /** @deprecated Legacy credit template key migrated once into `defaultCreditLine`. */
  defaultCreditTemplate?: string;
  defaultCopyright: string;
  defaultCity: string;
  defaultCountry: string;
  /**
   * Optional 0..N represented gallery names.
   * Stored strictly in the vault profile (`.teka/profile.json`); never written to image XMP/IPTC.
   */
  representedGalleries?: string[];
}

export interface AppSettings {
  artworkFilenameTemplate: string;
  exhibitionFilenameTemplate: string;
  folderStructurePreset: 'default_yy' | 'exhibition_grouped';
  showStackIndicators: boolean;
  jpegLongEdge: number;
  enableTpdfDither: boolean;
  gridColumns: number;
  exportPacks: ExportPackDefinition[];
  requiredFields?: string[];
  /** How dates are shown and typed. Storage, XMP and filenames stay ISO `YYYY-MM-DD`. */
  dateFormat?: DateFormatPreference;
  /**
   * Runtime-only OS region locale attached by main on `teka:getAppSettings` (e.g. `de-CH`).
   * Never persisted to disk; stripped by main on `teka:saveAppSettings`.
   */
  systemLocale?: string;
  /** Runtime-only raw OS inputs behind the date format, attached and stripped like `systemLocale`. */
  systemDate?: SystemDateInputs;
  /**
   * D-145: size of the app's own text and controls (`0.8 … 1.4`, default `1`). App-level,
   * so it follows the person rather than the archive; grid density is a separate setting.
   */
  interfaceScale?: number;
  /** Light or dark, as last chosen in the top bar (default `light`). */
  theme?: 'light' | 'dark';
  /** Look for a newer TEKA once after launch (packaged builds only; default `true`). */
  checkForUpdatesOnStartup?: boolean;
  /** Download a newer TEKA without asking, where it can update in place (default `false`). */
  installUpdatesAutomatically?: boolean;
}

/**
 * Vault-scoped prefills stored in `<vault>/.teka/vault.json` (`defaults`).
 * All keys optional/additive; empty arrays mean "not configured".
 */
export interface IngestDefaults {
  defaultMedia: string[];
  defaultTypes: string[];
  defaultPhotographer?: string;
  defaultCreditLine?: string;
  creditTemplate: string;
  requiredFields: string[];
  viewKinds: string[];
  /** The word an untitled work is named with (`untitled` until the artist changes it). */
  untitledWord?: string;
}

export type IngestBranch = 'exhibition' | 'studio' | 'mixed';

export type CardCaptureBranch = 'exhibition' | 'studio';

export type IngestClassification = 'artwork' | 'view' | 'other' | 'exclude' | 'unassigned';

export interface IngestSourceSummary {
  sourceKind: 'folder' | 'zip';
  sourcePath: string;
  resolvedRootPath: string;
  stagingDir: string | null;
  detectedRootName: string;
  fileCount: number;
  stackCount: number;
  subfolderCount: number;
  cards: IngestCard[];
  detectedYear?: string | null;
  detectedYearSource?: 'exif' | 'mtime' | null;
  detectedCity?: string | null;
  detectedCountryCode?: string | null;
  detectedCountryName?: string | null;
  detectedCountryAmbiguous?: boolean;
  detectedGps?: { lat: number; lon: number } | null;
  /** Present when the selected folder carries `import.json` (docs/69, D-96): the describe form is filled from it. */
  importContext?: ImportContextFile | null;
  /** True when an import folder was detected but `edited/` is still empty — the editing has not finished yet. */
  importAwaitingEdit?: boolean;
}

export interface BatchIngestDefaults {
  captureType: IngestBranch;
  photographer: string;
  eventName: string;
  credit: string;
  creditTemplate?: string;
  year: string;
  openingDate?: string;
  closingDate?: string;
  venue?: string;
  city?: string;
  country?: string;
  countryCode?: string | null;
  curator?: string[];
  eventKind?: EventKind | null;
  showKind?: ShowKind;
  eventParticipants?: EventParticipant[];
  artistName?: string;
  defaultMedium?: string;
  defaultMedia?: string[];
  defaultMediumParts?: MediumPart[];
  defaultTypes?: string[];
  defaultCopyright?: string;
  /** Word used to name an untitled work; an empty title is what triggers it. */
  untitledWord?: string;
  exhibitionText?: string;
  exhibitionTextAuthor?: string[];
  pressRelease?: string;
  pressReleaseAuthor?: string;
  textFormat?: 'txt' | 'md';
}

/**
 * What a delivered file already carries for the fields of the import form (S6-13). Only values the
 * file really has are present; the form starts with them.
 */
export interface EmbeddedFileFields {
  photographer?: string;
  credit?: string;
  copyright?: string;
  workTitle?: string;
  /** The title in the vault's second language, and that language. Both or neither. */
  titleSecondary?: string;
  titleSecondaryLang?: string;
  year?: string;
  dimensions?: { heightCm: number; widthCm: number; depthCm: number | null };
  mediumParts?: MediumPart[];
  artworkTypes?: string[];
  shotVariant?: string;
  imageVariant?: string;
  viewKind?: string;
  /** Titled works a view names; `invNo` is blank when the file gives no number. */
  visibleWorks?: ArtworkObjectEntry[];
  /** Numbers of works a view names without a title. The form has no title to show for them. */
  untitledVisibleWorks?: string[];
  /**
   * The works list of a file without a view tag, which another program can lose (D-167). Used only
   * when the user classifies the shot as a view; `cardEmbeddedFields` applies it.
   */
  asView?: Pick<EmbeddedFileFields, 'visibleWorks' | 'untitledVisibleWorks'>;
  /**
   * Camera-written EXIF values for fields the file's XMP and IPTC leave blank (D-166). After
   * `cardEmbeddedFields` it holds only the values that are also shown in the field itself.
   */
  exif?: { photographer?: string; copyright?: string };
  shotNote?: string;
  /** The caption note; for a file TEKA did not write, also the description it was delivered with. */
  captionExtra?: string;
  event?: {
    title: string;
    eventYear?: string;
    openingDate?: string;
    closingDate?: string;
    eventKind?: EventKind;
    showKind?: ShowKind;
    eventParticipants?: EventParticipant[];
  };
  place?: {
    venue: string | null;
    city: string | null;
    country: string | null;
    countryCode: string | null;
  };
  curator?: string[];
  exhibitionTextAuthor?: string[];
  pressReleaseAuthor?: string;
}

export interface IngestCardFile {
  rawFsPath: string;
  fileNameNfc: string;
  extension: string;
  imageRole: ImageRole;
  mediaFamily: MediaFamily;
  pixelWidth: number | null;
  pixelHeight: number | null;
  stSize: number;
  stMtimeMs?: number;
  isDataless: boolean;
  verdict: ContentVerdict;
  qualityHint: 'high' | 'low' | 'sized' | null;
  reducedCopy: boolean;
  variantLabel: string | null;
  flags: OutlierFlag[];
  /** `YYYY-MM-DD` from EXIF when the source scan read it; absent when nothing carried a date. */
  capturedAtIso?: string | null;
  /** Absent when the file carries none of the form's fields, or could not be read. */
  embedded?: EmbeddedFileFields;
}

/** A file's flag lifted to its card, carrying the path of the file that earned it. */
export interface IngestCardFlag {
  code: OutlierCode;
  reason: string;
  fsPath: string;
}

export interface IngestCard {
  cardId: string;
  baseName: string;
  seq: number | null;
  seriesTemplate: string;
  files: IngestCardFile[];
  previewFsPath: string | null;
  hasJpeg: boolean;
  hasDerivative: boolean;
  hasMaster: boolean;
  hasRaw: boolean;
  flags: IngestCardFlag[];
  warnings?: string[];
}

export interface ExhibitionIngestContext {
  eventKind?: EventKind | null;
  showKind: ShowKind;
  year: string;
  openingDate?: string;
  closingDate?: string;
  showTitle: string;
  venue: string;
  city: string;
  country: string;
  curator: string[];
  photographer: string;
  credit: string;
  creditTemplate?: string;
  exhibitionText?: string;
  exhibitionTextAuthor?: string[];
  pressRelease?: string;
  pressReleaseAuthor?: string;
  textFormat?: 'txt' | 'md';
}

export interface StudioIngestContext {
  year: string;
  shootDate?: string;
  photographer: string;
  credit: string;
  creditTemplate?: string;
  artistName: string;
  defaultMedium: string;
  defaultCopyright: string;
}

/** Values an import leaves in the file as delivered when nobody decided them (see `IngestOperation`). */
export type KeptEmbeddedField = 'photographer' | 'credit' | 'copyright' | 'destinations';

/**
 * One shot's decisions. For photographer, credit, copyright and the event fields, an absent key means
 * nobody decided it for this shot (the batch value applies), and a blank one removes the value.
 */
export interface IngestItemDecision {
  cardId: string;
  classification: IngestClassification;
  cardBranch?: CardCaptureBranch;
  artwork?: ArtworkObjectEntry;
  shotVariant?: string;
  imageVariant?: string | null;
  shotNote?: string | null;
  viewKind?: string;
  visibleArtworks?: ArtworkObjectEntry[];
  destinations?: RoutingDestination[];
  captionExtra?: string;
  photographer?: string;
  credit?: string;
  /** The photo's copyright notice, written exactly as given. */
  copyright?: string;
  eventName?: string;
  /** Year of `eventName` when it is not the import's own event. */
  eventYear?: string;
  openingDate?: string;
  closingDate?: string;
  venue?: string;
  city?: string;
  country?: string;
  countryCode?: string | null;
  curator?: string[];
  exhibitionTextAuthor?: string[];
  pressReleaseAuthor?: string;
  eventKind?: EventKind | null;
  showKind?: ShowKind;
  eventParticipants?: EventParticipant[];
}

export interface IngestRequest {
  branch: IngestBranch;
  inputFolder: string;
  targetArchiveRoot: string;
  sessionId?: string;
  importSessionLabel?: string;
  batchDefaults?: BatchIngestDefaults;
  exhibition?: ExhibitionIngestContext;
  studio?: StudioIngestContext;
  items: IngestItemDecision[];
  settings?: Partial<AppSettings>;
}

export interface IngestOperation {
  opId: string;
  /** Originating card id for card-scoped operations (omitted on session-level text ops). */
  cardId?: string;
  /** Originating card baseName for clear failure reporting during execution. */
  cardBaseName?: string;
  action: 'embed_and_copy' | 'copy_readonly' | 'write_text' | 'generate_jpeg';
  sourcePath: string | null;
  targetPath: string;
  relativeTargetNfc: string;
  imageRole: ImageRole;
  metadata?: DualLayerMetadata;
  /** Fields that are blank in `metadata` because nobody decided them: the delivered value stays. */
  keepEmbedded?: KeptEmbeddedField[];
  textContent?: string;
}

export interface PlanCardFailure {
  cardId: string;
  baseName: string;
  /** A sentence for the Review screen — never a bare code. */
  reason: string;
  /**
   * S5B-06: the machine-readable failure kind, when the planner has one. `NAME_KEY_COLLISION`
   * means two different works would share one folder; the card is refused, nothing is merged.
   */
  code?: string;
}

export interface IngestPlan {
  branch: IngestBranch;
  inputFolder: string;
  targetArchiveRoot: string;
  sessionId?: string;
  operations: IngestOperation[];
  excludedCount: number;
  skippedIdempotentCount?: number;
  missingJpegTargets: string[];
  warnings?: string[];
  validation: { valid: boolean; errors: string[] };
  jpegLongEdge?: number;
  enableTpdfDither?: boolean;
  plannedCardIds?: string[];
  idempotentCardIds?: string[];
  failedCards?: PlanCardFailure[];
}

/**
 * R-09 / P-4: a built ingest plan is identified, not shipped. The renderer receives a handle — the
 * plan itself stays in the main process (bounded, single-use) — so the payload crossing the IPC
 * boundary cannot be edited, and execute re-checks occupancy against the disk that may have changed
 * since the plan was built.
 */
export interface IngestPlanSummary {
  branch: IngestBranch;
  targetArchiveRoot: string;
  operationCount: number;
  excludedCount: number;
  skippedIdempotentCount?: number;
  missingJpegTargets: string[];
  warnings?: string[];
  validation: { valid: boolean; errors: string[] };
  failedCards?: PlanCardFailure[];
}

export interface IngestPlanHandle {
  planId: string;
  summary: IngestPlanSummary;
}

export interface IngestExecutionResult {
  filesWritten: number;
  textsWritten: number;
  excludedCount: number;
  targetArchiveRoot: string;
  /** Card ids whose operations staged and committed cleanly during execution. */
  committedCardIds?: string[];
  /** Cards whose operations failed during Phase 1 staging and were excluded from commit. */
  failedCards?: PlanCardFailure[];
}

export type TransactionState =
  | 'PLANNED'
  | 'STAGING'
  | 'COMMITTING'
  | 'COMPLETED'
  | 'ABORTED'
  | 'ROLLED_BACK';

export interface PendingTransactionInfo {
  txId: string;
  txType: string;
  state: TransactionState;
  opCount: number;
  doneCount: number;
  createdAt: number;
  updatedAt: number;
  errorMessage: string | null;
}

export interface PropagationPreview {
  artworkInvNo: string;
  referencingFiles: Array<{
    fileId: string;
    fileNameNfc: string;
    relativeNfcPath: string;
    refRole: string;
    isDataless: boolean;
  }>;
  hasDatalessReferences: boolean;
}

export interface PropagationResult {
  txId: string;
  updatedFiles: number;
}

export interface ExportCsvResult {
  outputPath: string;
  rowCount: number;
}

export interface ExportShareFolderResult {
  outputDir: string;
  filesCopied: number;
}

export interface ExportShareZipResult {
  outputPath: string;
  filesAdded: number;
}

export type SourceProfileChoice = 'srgb' | 'adobe-rgb' | 'prophoto';

export interface ColorInspectionResult {
  width: number;
  height: number;
  space: string;
  depth: string;
  hasAlpha: boolean;
  isCmyk: boolean;
  isUntagged: boolean;
  profileDescription: string | null;
  profileColorSpace: string | null;
  warnings: string[];
}

export interface GenerateJpegResult {
  outputPath: string;
  width: number;
  height: number;
  outOfGamutPercent: number;
  warnings: string[];
}

export interface CityMatch {
  city: string;
  countryCode: string;
  countryName: string;
  lat: number;
  lon: number;
  population: number;
}

export interface CitySuggestion extends CityMatch {
  source: 'archive' | 'gazetteer';
}

export interface CountryCandidate {
  countryCode: string;
  countryName: string;
  population: number;
}

export interface CountryDerivationResult {
  countryCode: string | null;
  countryName: string | null;
  ambiguous: boolean;
  candidates: CountryCandidate[];
}

export interface ArchiveFieldSuggestions {
  people: string[];
  venues: string[];
  cities: string[];
  countries: string[];
  curators: string[];
  photographers: string[];
  credits: string[];
  eventNames: string[];
  mediums: string[];
  artworkTypes?: string[];
  viewKinds?: string[];
  /** S5B-08: work titles, including paused-session draft suggestions. */
  workTitles?: string[];
}

export type VocabularyField =
  | 'medium'
  | 'artwork_type'
  | 'view_kind'
  | 'venue'
  | 'curator'
  | 'city'
  | 'country'
  | 'event_kind'
  | 'photographer'
  | 'person';

export type SuggestField = VocabularyField | 'work_title';

export interface FieldSuggestion {
  value: string;
  label?: string;
  source: 'session' | 'vault' | 'archive' | 'seed';
  count?: number;
  lastUsed?: number;
}

export interface ExternalConflictFileBaseline {
  fileId: string;
  fileNameNfc: string;
  stMtimeMs: number;
  stSize: number;
  headTailHash?: string | null;
}

export type DisagreementEntityType = 'artwork' | 'event';

export type ArtworkDisagreementField = 'title' | 'creators' | 'year' | 'medium' | 'dimensions';

export type EventDisagreementField = 'curator' | 'openingDate' | 'closingDate' | 'venue';

export type DisagreementField = ArtworkDisagreementField | EventDisagreementField;

export interface DisagreementValue {
  value: string;
  files: string[];
}

export interface RecordDisagreement {
  entityType: DisagreementEntityType;
  entityId: string;
  field: DisagreementField;
  values: DisagreementValue[];
}

export interface DisagreementFilter {
  entityType?: DisagreementEntityType;
  entityId?: string;
}




