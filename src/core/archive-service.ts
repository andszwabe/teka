import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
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
  EventComposition,
  EventDetail,
  EventFilter,
  EventKind,
  EventSummary,
  ExportCsvResult,
  ExportPackDefinition,
  ExportPackPreview,
  ExportPackResult,
  ExportShareFolderResult,
  ExportShareZipResult,
  ExternalConflictFileBaseline,
  FileRecord,
  FieldSuggestion,
  FilterQuery,
  FolderNode,
  GenerateJpegResult,
  IngestCard,
  IngestDefaults,
  IngestSourceSummary,
  IngestExecutionResult,
  IngestPlan,
  IngestPlanHandle,
  IngestRequest,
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
  ThumbnailResult,
  ThumbnailVariant,
  UserProfile,
  VaultEntry,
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
} from '../shared/types';
import {
  HISTORY_CORRUPT_SAVE_MESSAGE,
  HistoryConflictError,
  HistoryCorruptError,
  HistoryUnsupportedError,
  type HistoryHealth,
  type HistorySessionState,
  type HistoryStoreError,
  type MetadataHistoryRefusal,
  type MetadataHistoryResult,
  type MetadataHistoryStatus,
  type MetadataRetirementReason,
  type MetadataSaveCommandInput,
  type NavigationLocation,
  type NavigationStatus,
} from '../shared/history';
import {
  HISTORY_UNREADABLE_NEXT_STEP,
  ONLY_IN_DRIVE_NEXT_STEP,
  SKIP_CHANGE_LABEL,
  SKIP_CHANGE_NEXT_STEP,
  UNFINISHED_SAVE_MESSAGE,
  UNFINISHED_SAVE_NEXT_STEP,
  onlyInDriveMessage,
} from '../shared/plain-words';
import { DEFAULT_CREDIT_TEMPLATE, migrateProfileCreditFields } from '../shared/credit';
import {
  DEFAULT_USER_DISPLAY_NAME,
  ROLE_REQUIRED_MESSAGE,
  VAULT_PROFILE_SCHEMA_VERSION,
  isDefaultUserDisplayName,
  isValidProfileRole,
  normalizeBirthDate,
  normalizeRepresentedGalleries,
  isKeeperRole,
  normalizeUserProfile,
  normalizeVaultNameParts,
  resolveCreditArtistName,
  validateFirstRunIdentity,
  vaultNameDisplay,
  type VaultFolderOutcome,
  type VaultIdentityStatus,
  type VaultNameParts,
  type VaultProfile,
} from '../shared/profile';
import { isVaultFolderNamedAfter, vaultNameProblem } from '../shared/vault-folder-name';
import { LINKED_VAULT_STATUS, type VaultLinkStatus } from '../shared/vault-link';
import type { CompleteFirstRunIdentityInput, CreateVaultInput, SaveVaultNameInput } from '../shared/ipc';
import { DEFAULT_MAIN_LANGUAGE, requireLanguageTag, type VaultLanguages } from '../shared/title-languages';
import { CreateVaultError, SaveVaultNameError, computeVaultIdentityStatus, isVaultDirectoryEmpty, migrateLegacyProfileToVaultOnce, readVaultProfile, vaultProfilePath, writeVaultProfile } from './profile/vault-profile';
import {
  artistInfoFromProfile,
  galleriesFromNames,
  readArtistInfo,
  writeArtistInfo,
} from './profile/artist-info';
import {
  ArtistPortraitError,
  artistPortraitMimeType,
  commitArtistPortraitFile,
  processArtistPortraitToTemp,
  removeStoredArtistPortraitFile,
  resolveArtistPortraitPath,
  restoreOrRemoveArtistPortraitFile,
} from './profile/artist-portrait';
import {
  ARTIST_PORTRAIT_RELATIVE_PATH,
  orderedGalleries,
  type ArtistInfo,
  type ArtistInfoDocument,
  type ArtistPortraitActionResult,
} from '../shared/artist-info';
import { deriveEventComposition, matchPeopleSuggestions } from '../shared/event-participants';
import { clampGridColumns, GRID_COLUMNS_DEFAULT } from '../shared/grid-density';
import { INTERFACE_SCALE_DEFAULT, normalizeInterfaceScale } from '../shared/interface-scale';
import { normalizeTheme } from '../shared/theme';
import { exportTypeKeyForPack } from '../shared/export-destination';
import { extractLegacyTekaTokens } from '../shared/keywords';
import type { EventFields } from '../shared/event-fields';
import { replaceFirstPerson } from '../shared/person-names';
import { canServeAsShotCover } from '../shared/shot-cover';
import {
  DEFAULT_REQUIRED_FIELDS,
  getMissingRequiredFieldsForStack,
  normalizeRequiredFields,
} from '../shared/required-fields';
import {
  VIEW_KIND_SEEDS,
  deduplicateMultiValues,
  normalizeArtworkTypeValue,
  parseMultiValueString,
  resolveEntryMedia,
  resolveEntryTypes,
} from '../shared/vocabularies';
import { runWithRasterFallback } from './imaging/decode';
import { CacheDb } from './db/database';
import { detectRecordDisagreements } from './db/disagreements';
import { OpsDb, openVaultOps } from './db/ops-db';
import { deriveEventId, isPermanentEventId } from './db/entity-identity';
import { type ArchiveCachePaths, resolveArchiveCachePaths, resolvePreferencesPath } from './db/paths';
import {
  buildArtworkDetail,
  buildArtworkSummaries,
  buildEventDetail,
  buildEventSummaries,
  buildPeopleSummaries,
  buildVenueSummaries,
  filterArtworks,
  filterEvents,
  filterPeople,
  filterVenues,
  partitionIndexedFilesByReachability,
} from './db/queries';
import {
  exportDestinationPack,
  exportInventoryCsv,
  exportSharePackFolder,
  exportSharePackZip,
  formatPackOutputBaseName,
  previewExportPack,
} from './export/exporter';
import {
  computeGamutWarningOverlay,
  convertMasterToJpeg,
  type GamutOverlayResult,
  inspectImageColorProfile,
} from './imaging/color-pipeline';
import { extractRawEmbeddedPreview } from './imaging/raw-preview';
import { detectImportContext } from './ingest/import-context-file';
import { planArtworkRename, type FileRename } from './artworks/artwork-rename';
import { resolveArtworkSubject } from './artworks/artwork-subject';
import { planShotVariantAdd, planShotVariantRename } from './artworks/shot-filename-sync';
import { IMPORT_EDITED_DIR, type ImportContextFile } from '../shared/import-context';
import { ThumbnailService } from './imaging/thumbnails';
import {
  countryForCity,
  normalizeGeoText,
  searchCities as searchGazetteerCities,
} from './geo/gazetteer';
import {
  executeIngestPlan,
  planIngest as buildIngestPlan,
  scanIncomingFolder as scanIncomingDir,
} from './ingest/ingest-engine';
import {
  detectSourceCityFromGps,
  detectSourceYear,
  extractCaptureDateIso,
  pickLargestRasterFile,
} from './ingest/source-hints';
import { extractZipSource } from './ingest/zip';
import {
  buildCleanLegacyTokensArgs,
  buildUndoLegacyCleanupArgs,
  extractRawKeywordSets,
  formatTombstoneCaption,
  generateArtworkInvNo,
  parseDualLayerMetadata,
} from './metadata/dual-layer';
import {
  type ExifToolEngine,
  PersistentExifToolEngine,
  type RawTagRecord,
} from './metadata/exiftool-adapter';
import { hashFileStream } from './identity';
import { findConflictOriginal, isConflictCopy } from './identity/conflict-copy';
import { assignEventIds, type SavedShot } from './events/event-assignment';
import { summarizeEventFields } from './events/event-fields';
import {
  EventCorrectionBlockedError,
  EventCorrectionCollisionError,
  planEventCorrection,
  type EventCorrection,
  type EventCorrectionPlan,
  type EventCorrectionPreview,
  type EventCorrectionResult,
} from './events/event-correction';
import {
  buildEventFolderName,
  EventFolderRenameError,
  type EventFolderRenamePreview,
  type EventFolderRenameRefusalCode,
  type EventFolderRenameResult,
} from './events/event-folder';

export {
  EventCorrectionBlockedError,
  EventCorrectionCollisionError,
  EventCorrectionTitleError,
  type EventCorrection,
  type EventCorrectionBlocker,
  type EventCorrectionPlan,
  type EventCorrectionPreview,
  type EventCorrectionResult,
} from './events/event-correction';
export {
  buildEventFolderName,
  EventFolderRenameError,
  type EventFolderRenamePreview,
  type EventFolderRenameRefusalCode,
  type EventFolderRenameResult,
} from './events/event-folder';
import {
  applyFieldLocks,
  parseLockedFields,
  type LockPatch,
} from './metadata/field-locks';
import {
  MetadataJournal,
  migrateLegacyVaultJournalOnce,
  type JournalReadResult,
  type JournalRecordV2,
} from './metadata/journal';
import {
  extractRestorableSnapshot,
  parseJournalRecords,
  type FileFingerprint,
  type HistoryFileOp,
} from './history/journal-records';
import {
  MetadataHistoryStack,
  fingerprintsEqual,
  foldSessionHistory,
  formatSaveCommandLabel,
  mintDistinctInstanceId,
} from './history/metadata-history';
import { buildRestorePlan, isRestoreRefusal } from './history/restore-plan';
import { NavigationStore } from './history/navigation-store';
import type { NavigationCommitOptions } from './history/navigation';
import { CheckPass, type DirtyMark } from './checkpass';
import { isReallyInside, resolveVaultPath, toVaultRelativePath } from './vault/paths';
import {
  carryRetiredShotCovers,
  loadShotPresentation,
  saveShotCover,
  saveShotOrders,
} from './vault/presentation';
import { readVaultAccent, writeVaultAccent } from './vault/appearance';
import { normalizeAccent } from '../shared/accent';
import {
  executeCopyToVault as runExecuteCopyToVault,
  planCopyToVault as runPlanCopyToVault,
  reconcileVaultTransfers,
} from './transfer';
import type {
  CopyClashDecisions,
  CopyToVaultPlan,
  CopyToVaultResult,
  CopyToVaultSelection,
  CopyVaultOption,
} from '../shared/transfer';
import {
  checkVaultFolder,
  findVaultFolders,
  isSamePath,
  isVaultMissing,
  previousPathsAfterMove,
  VaultFolderError,
  type StoredVault,
} from './vault/registry';
import {
  readRecordedVaultRoot,
  relocateVaultRecords,
  storeHistoryPathsRelative,
} from './vault/relocate-records';
import { ensureDirInVault, ReadOnlyVaultError, VaultLinkError, VaultRootGuard, type VaultLink } from './vault/root-guard';
import { addLinkedArchive, readLinkedArchives, removeLinkedArchive } from './vault/linked-archives';
import type { LinkArtistVaultInput, LinkedArchive } from '../shared/linked-archive';
import type { ArtistVaultChoice, GalleristDocument, GalleristInfo } from '../shared/gallerist';
import { readGalleristInfo, writeGalleristInfo } from './profile/gallerist';
import { importDocument, locateDocument, readDocumentRecords } from './documents/store';
import type {
  AddDocumentsResult,
  ArtistDocument,
  PagePictureList,
  SavePicturesInput,
  SavePicturesResult,
} from '../shared/documents';
import {
  MAX_PICKING_PDF_BYTES,
  runPdfPictureJob,
  type DecodedPicture,
  type PdfPictureRunner,
} from './documents/pictures';
import {
  pixelHashesOf,
  readPickedPictures,
  writePickedPicture,
  type PickedPictureRecord,
} from './documents/pictures-store';
import { analyzePdf } from './documents/pdf-layout/analyze';
import {
  buildReview,
  dimensionValues,
  provenanceOf,
  readStoredReview,
  writeStoredReview,
  type StoredReview,
} from './documents/pdf-review';
import { readJson, writeJsonAtomic } from './import-session/atomic-json';
import {
  ocrLanguages,
  OCR_TIMED_OUT,
  OCR_TIME_LIMIT_MS,
  OCR_UNAVAILABLE,
} from './documents/ocr/ocr';
import { readPictureLines, readScannedPages } from './documents/scan/read-scans';
import type { PdfLayoutReport, PictureReading, ScannedPageReading } from '../shared/pdf-layout';
import type {
  PdfPictureRead,
  PdfReview,
  PdfReviewDecision,
  PdfReviewValues,
  PdfScanProgress,
  PdfScanResult,
  SavePdfReviewInput,
  SavePdfReviewResult,
} from '../shared/pdf-review';

const MAX_VIEWED_PDF_BYTES = 500 * 1024 * 1024;
import {
  emptyExhibitionDetails,
  type ExhibitionAttachment,
  type ExhibitionChoices,
  type ExhibitionDetails,
  type ExhibitionList,
} from '../shared/exhibitions';
import * as exhibitionStore from './exhibitions/store';
import * as venueStore from './entities/venue-store';
import * as personStore from './entities/person-store';
import * as recordShare from './entities/record-share';
import type {
  RecordImportChoices,
  RecordImportPreview,
  RecordImportResult,
} from '../shared/record-share';
import type {
  PersonDetails,
  PersonRecordList,
  StoredPerson,
  StoredVenue,
  VenueDetails,
  VenueRecordList,
} from '../shared/entities';
import { attachmentState, pdfPageAttachment, photoRefOf } from './exhibitions/resolve';
import {
  isVaultId,
  readJsonObjectForUpdate,
  readOrCreateVaultId,
  readVaultId,
  replaceVaultId,
  restoreVaultId,
  vaultStatePath,
} from './vault/vault-id';
import {
  ConcurrentFileModificationError,
  MetadataValidationError,
  extractExpectedTekaFromWritePlan,
  type LegacyCleanupPreview,
  type LegacyCleanupResult,
  type LegacyUndoResult,
} from './metadata/write-verify';
import {
  buildRenamedFileName,
  buildVaultFolderName,
  formatDimensionsDisplay,
  normalizeImageVariantForFilename,
  sanitizeSlugAscii,
  validateDestinationPaths,
} from './naming/engine';
import {
  extractBaseStemNfc,
  extractFileExtensionSuffix,
  parseWorkInfoFromPath,
  YEAR_FOLDER_RE,
} from './naming/patterns';
import { isMasterTierFolder, TIER_TOKEN_IN_STEM_RE, TIER_TOKENS } from './naming/tiers';
import { normalizePathNfc, toNfc } from './naming/unicode';
import { createDefaultPlatformAdapter, type PlatformAdapter } from './platform';
import {
  classifyMediaFamily,
  isReadOnlyMasterExtension,
  isWritableMetadataExtension,
  RAW_EXTENSIONS,
} from './scanner/classify';
import { hashImageData } from './identity';
import {
  allocateFunctionalImageFileName,
  FunctionalImageError,
  FunctionalImageStore,
} from './images/functional-image-store';
import {
  buildPhotoSource,
  buildVenueCoverInfo,
  enqueueVenueCoverAuto,
  listVenueCoverCandidatesForVenue,
  reconcileVenueCoversImmediate,
  runVenueCoverManual,
  selectBestVenueCoverCandidate,
  VENUE_COVER_CATEGORY,
  VENUE_COVER_SLOT,
  type RenamedVenueHint,
  type VenueCoverContext,
} from './images/venue-cover-resolver';
import {
  assembleScanRecords,
  carryIndexedRecord,
  isInScope,
  scanArchiveDirectory,
  scanChangedPaths,
  ScanRefusedError,
} from './scanner/scanner';
import { buildImageStacks, shotNeedsWebImage } from './scanner/stacker';
import { buildStackIndex } from './stack-index';
import {
  detectCaptureOneWarnings,
  planSafeRenameOrder,
  RollbackConflictError,
  type TxExecuteOptions,
  type TxOpInput,
  WalTransactionEngine,
} from './transactions/tx-engine';
import {
  ArchiveWatcher,
  checkExternalEditConflict,
  hashSample,
} from './watcher/archive-watcher';
import { mergeMediumParts, parseMediumParts, renderMediumParts } from '../shared/medium-parts';
import { normalizeTitleQuery } from '../shared/title-matcher';
import {
  VaultVocabularyService,
  type VaultDefaults,
} from './vocab/vault-vocabulary';
import { readAppVersionFromPackageJson } from './app-version';
import { writePreferencesPatch } from './db/preferences';
import { assertFilesLocal } from './import-session/cloud-only';
import { listSessions } from './import-session/service';
import { loadImportSessionProvenance } from './import-session/provenance';
import { syncDraftSuggestions as syncDraftSuggestionsForImports } from './import-session/drafts';

interface StoredPreferences {
  lastArchivePath?: string;
  userProfile?: UserProfile;
  vaults?: StoredVault[];
  activeVaultId?: string | null;
  exportDestinations?: Record<string, string>;
  artistProfile?: ArtistProfile;
  appSettings?: AppSettings;
}

const EVENT_CORRECTION_METADATA_FIELDS = [
  'eventId',
  'eventTitle',
  'eventYear',
  'venue',
  'city',
  'country',
  'curator',
  'exhibitionTextAuthor',
  'eventKind',
  'openingDate',
  'closingDate',
] as const;

function normalizeEventFieldValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.length > 0 ? JSON.stringify(value) : null;
  const text = String(value);
  return text.trim() === '' ? null : text;
}

function eventCorrectionMetadataEqual(
  next: DualLayerMetadata,
  onDisk: DualLayerMetadata,
): boolean {
  for (const field of EVENT_CORRECTION_METADATA_FIELDS) {
    if (normalizeEventFieldValue(next[field]) !== normalizeEventFieldValue(onDisk[field])) {
      return false;
    }
  }
  return true;
}

/** S8: the stored event-folder style is NFC with POSIX separators and no trailing slash. */
function normalizeEventFolderPath(value: string): string {
  const slash = toNfc(value).replace(/\\/g, '/');
  return slash.length > 1 ? slash.replace(/\/+$/, '') : slash;
}

/** An entry without what only the stored list needs. */
function toVaultEntry(vault: StoredVault): VaultEntry {
  return {
    id: vault.id,
    path: vault.path,
    label: vault.label,
    artistName: vault.artistName ?? null,
  };
}

/** The id of an entry that was saved without one; opening the vault replaces it with the vault's own. */
function makeVaultId(folderPath: string): string {
  const norm = normalizePathNfc(path.resolve(folderPath));
  return `v_${crypto.createHash('sha256').update(norm, 'utf8').digest('hex').slice(0, 12)}`;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** What a scan compares with, to skip reading what has not changed. */
function asScanHint(file: FileRecord) {
  return {
    stDev: file.stDev,
    stIno: file.stIno,
    stSize: file.stSize,
    stMtimeMs: file.stMtimeMs,
    headTailHash: file.headTailHash,
    imageDataHash: file.imageDataHash,
    pixelWidth: file.pixelWidth ?? null,
    pixelHeight: file.pixelHeight ?? null,
    metadataJson: file.metadataJson,
  };
}

/** True when the window shows the same photos in the same shots, with the same covers and order. */
function showsTheSame(before: readonly ImageStack[], after: readonly ImageStack[]): boolean {
  const sameFile = (a: FileRecord, b: FileRecord): boolean =>
    (Object.keys(a) as Array<keyof FileRecord>).every((k) => k === 'indexedAt' || a[k] === b[k]);
  return (
    before.length === after.length &&
    before.every((a, i) => {
      const b = after[i];
      return (
        a.shotKey === b.shotKey &&
        a.previewFile?.fileId === b.previewFile?.fileId &&
        a.files.length === b.files.length &&
        a.files.every((file, n) => sameFile(file, b.files[n]))
      );
    })
  );
}

function vaultFolderExists(existingPath: string): CreateVaultError {
  return new CreateVaultError(
    'VAULT_FOLDER_EXISTS',
    `A folder with this name already exists: ${existingPath}`,
    { existingPath },
  );
}

function vaultCreateFailed(cause: unknown): CreateVaultError {
  return new CreateVaultError(
    'CREATE_FAILED',
    `The vault could not be created: ${errorText(cause)}`,
    { cause },
  );
}

function defaultVaultLabel(folderPath: string): string {
  const base = path.basename(path.resolve(folderPath));
  return base || folderPath;
}

/**
 * `edited/` counts as filled when any file sits below it, not only at its top level. The import copy
 * preserves the delivery's subfolders (`JPEG FULL sRGB/`, …), so a top-level-only check would report
 * a finished copy as "still awaiting edits".
 */
function directoryHasFileRecursive(dir: string): boolean {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (entry.isFile()) return true;
    if (entry.isDirectory() && directoryHasFileRecursive(path.join(dir, entry.name))) return true;
  }
  return false;
}

const pictureHash = (picture: DecodedPicture): string =>
  crypto
    .createHash('sha256')
    .update(`${picture.width}x${picture.height}x${picture.channels}:`)
    .update(picture.data)
    .digest('hex');

/** A picture read from a PDF with the work it is to become. */
interface PickedPictureImport {
  hash: string;
  picture: DecodedPicture;
  artwork: ArtworkObjectEntry;
}

/** A work as the import takes it. Without a title the import names it as any untitled work. */
function pictureArtwork(
  values: Partial<PdfReviewValues> & { artists: string[]; invNo?: string },
): ArtworkObjectEntry {
  return {
    invNo: values.invNo ?? '',
    title: values.title?.trim() ?? '',
    creator: values.artists[0],
    creators: values.artists,
    year: values.year?.trim() || null,
    medium: values.medium?.trim() || null,
    ...dimensionValues(values.dimensions ?? ''),
    copyright: null,
  };
}

/** Refuses a review before anything is written, with the reason in plain words. */
function checkDecisions(input: SavePdfReviewInput): PdfReviewDecision[] {
  const refuse = (why: string): never => {
    throw new Error(`${why} Nothing was saved.`);
  };
  const decisions = input.decisions.map((d) => ({
    ...d,
    values: {
      artists: [...new Set(d.values.artists.map((a) => a.trim()).filter(Boolean))],
      title: d.values.title.trim(),
      year: d.values.year.trim(),
      medium: d.values.medium.trim(),
      dimensions: d.values.dimensions.trim(),
    },
  }));
  if (decisions.length === 0 && !input.exhibition) refuse('Choose what to save first.');
  if (new Set(decisions.map((d) => d.id)).size !== decisions.length) {
    refuse('TEKA could not read your choices.');
  }
  const chosen = new Set<string>();
  for (const { action, pictures, values } of decisions) {
    if (action !== 'save') continue;
    if (pictures.length === 0) refuse('Choose a picture for every work you accept.');
    if (values.artists.length === 0) refuse('Name the artist of every work you accept.');
    if (values.year && !/^\d{4}$/.test(values.year)) {
      refuse('Write each year as four digits, for example 1968, or leave it out.');
    }
    if (values.dimensions && !dimensionValues(values.dimensions).dimensionsRaw) {
      refuse('Write measurements with their unit, for example 40 × 50 cm, or leave them out.');
    }
    for (const { page, index } of pictures) {
      if (chosen.has(`${page}:${index}`)) refuse('One picture is chosen for two works.');
      chosen.add(`${page}:${index}`);
    }
  }
  if (chosen.size > 100) refuse('Accept at most 100 pictures at a time.');
  const show = input.exhibition;
  if (show) {
    if (!show.title.trim()) refuse('Give the exhibition a title, or do not record it.');
    for (const date of [show.startDate, show.endDate]) {
      const time = Date.parse(`${date}T00:00:00Z`);
      if (date && (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== date)) {
        refuse('Write the exhibition dates as year, month and day, for example 2019-05-03.');
      }
    }
    if (show.startDate && show.endDate && show.endDate < show.startDate) {
      refuse('The closing date is before the opening date.');
    }
  }
  return decisions;
}

const DEFAULT_ARTIST_PROFILE: ArtistProfile = {
  artistName: '',
  defaultMedium: 'Oil on canvas',
  defaultMedia: ['Oil on canvas'],
  defaultMediumParts: [
    { role: 'material', text: 'oil' },
    { role: 'support', text: 'canvas' },
  ],
  defaultTypes: [],
  defaultPhotographer: '',
  defaultCreditLine: DEFAULT_CREDIT_TEMPLATE,
  defaultCreditTemplate: DEFAULT_CREDIT_TEMPLATE,
  defaultCopyright: '',
  defaultCity: '',
  defaultCountry: '',
  representedGalleries: [],
};

export const DEFAULT_EXPORT_PACKS: ExportPackDefinition[] = [
  {
    slug: 'website',
    label: 'Website',
    destinations: ['website'],
    includeTexts: true,
    format: 'folder',
  },
  {
    slug: 'portfolio',
    label: 'Portfolio',
    destinations: ['portfolio'],
    includeTexts: true,
    format: 'folder',
  },
];

const DEFAULT_APP_SETTINGS: AppSettings = {
  artworkFilenameTemplate: '',
  exhibitionFilenameTemplate: '',
  folderStructurePreset: 'default_yy',
  showStackIndicators: false,
  jpegLongEdge: 2400,
  enableTpdfDither: false,
  gridColumns: GRID_COLUMNS_DEFAULT,
  interfaceScale: INTERFACE_SCALE_DEFAULT,
  exportPacks: DEFAULT_EXPORT_PACKS,
  requiredFields: [...DEFAULT_REQUIRED_FIELDS],
  checkForUpdatesOnStartup: true,
  installUpdatesAutomatically: false,
};

/**
 * Pure, Electron-agnostic facade coordinating archive scanning, SQLite WAL caching,
 * Dual-Layer ExifTool metadata read/write, stack/view queries, and thumbnail generation.
 */
async function countSubfolders(root: string): Promise<number> {
  let total = 0;
  const walk = async (dir: string): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      total += 1;
      await walk(path.join(dir, entry.name));
    }
  };
  await walk(root);
  return total;
}

export interface OpenArchiveOptions {
  /**
   * P4 §2.1: `resume` (default) adopts the journal's last valid session id so a restart keeps the
   * undo/redo cursor; `reset` is the explicit vault-switch/session boundary and activates a new id.
   */
  historyMode?: 'resume' | 'reset';
  /** Show a linked vault: nothing is written into it, and its index is kept apart. */
  readOnly?: boolean;
}

export interface MetadataHistoryExecuteOptions {
  txOptions?: TxExecuteOptions;
  /** Test-only hook invoked after service preconditions pass and before `txEngine.execute`. */
  beforeEngineExecute?: () => Promise<void>;
}

/**
 * A4: the live journal is only compacted on resume once it exceeds this idle byte ceiling. An
 * explicit reset compacts superseded sessions unconditionally. The active session is never folded.
 */
const HISTORY_IDLE_COMPACTION_BYTES = 64 * 1024 * 1024;

/**
 * The one message for "this service has no open archive". It doubles as the sentinel that lets
 * fire-and-forget callers (the check-pass drain) tell a *closed* service apart from a real failure:
 * a close observed mid-await ends the work quietly instead of becoming an unhandled rejection.
 */
const CLOSED_MESSAGE = 'No vault is open. Open a vault, then try again.';

/** The last valid session record in NDJSON file order — timestamp is diagnostic, never ordering. */
function lastSessionHistoryId(records: readonly JournalRecordV2[]): string | null {
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index];
    if (record.recordType === 'session') return record.historySessionId;
  }
  return null;
}

/**
 * §2.1 tier 2: the `historySessionId` of the last v2 file/command/retirement record in file order.
 * When no session record exists but such commands do, adopting their id keeps them active instead
 * of orphaning them; their sequence cursor follows from {@link nextHistorySequence}.
 */
function lastCommandHistoryId(records: readonly JournalRecordV2[]): string | null {
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index];
    if (record.recordType === 'session') continue;
    return record.historySessionId;
  }
  return null;
}

/** §2.1 resume order: last session record in file order, then the last v2 command, then mint. */
function resumedHistoryId(records: readonly JournalRecordV2[]): string | null {
  return lastSessionHistoryId(records) ?? lastCommandHistoryId(records);
}

/** §2.1: the next monotonic sequence inside one session is max journalled sequence + 1. */
function nextHistorySequence(records: readonly JournalRecordV2[], sessionId: string): number {
  let max = 0;
  for (const record of records) {
    if (record.recordType === 'session') continue;
    if (record.historySessionId !== sessionId) continue;
    if (!Number.isFinite(record.sequence)) continue;
    if (record.sequence > max) max = record.sequence;
  }
  return max + 1;
}

/**
 * Undo reverses a command's moves in the opposite order (the folder first, then its child, then the
 * files inside it) — each op's source only exists once the later ops have been reversed.
 */
function invertHistoryFileOps(ops: readonly HistoryFileOp[]): HistoryFileOp[] {
  return [...ops].reverse().map((op) => ({ from: op.to, to: op.from, kind: op.kind }));
}

/** The moves as the journal stores them: relative to the vault. Throws before anything is written if one leaves it. */
function toStoredFileOps(vaultRoot: string, ops: readonly HistoryFileOp[]): HistoryFileOp[] {
  return ops.map((op) => ({
    from: toVaultRelativePath(vaultRoot, op.from),
    to: toVaultRelativePath(vaultRoot, op.to),
    kind: op.kind,
  }));
}

/**
 * The transaction ops for one move. A case-only rename goes through a temporary name: on a case-insensitive volume
 * its source and destination are the same entry. Each move is planned on its own because later moves of a batch name
 * paths that only exist after the earlier ones.
 */
function safeMoveOps(
  move: { from: string; to: string },
  opType: 'rename' | 'rename_dir',
): TxOpInput[] {
  return planSafeRenameOrder([{ sourcePath: move.from, targetPath: move.to }]).map((step) => ({
    opType,
    ...step,
  }));
}

/**
 * Maps a path from the state at step k back to the state on disk now: each op already applied is
 * undone in reverse. A later op's source names a path that only exists AFTER the earlier moves, so
 * existence has to be checked on its current-time equivalent.
 */
function inverseProjectHistoryPath(target: string, applied: readonly HistoryFileOp[]): string {
  let current = target;
  for (let index = applied.length - 1; index >= 0; index -= 1) {
    const op = applied[index];
    if (current === op.to) {
      current = op.from;
    } else if (current.startsWith(`${op.to}${path.sep}`)) {
      current = `${op.from}${current.slice(op.to.length)}`;
    }
  }
  return current;
}

/**
 * Proves the whole reversing set can run before anything is written: every source must still exist
 * in the state the earlier reversals leave behind, no destination may already be occupied, and neither
 * may sit behind a link that leads out of the vault.
 * Returns the first conflict, with the path as it exists on disk now, or null when the set is safe.
 */
function findHistoryFileOpConflict(
  vaultRoot: string,
  ops: readonly HistoryFileOp[],
): { kind: 'missing' | 'occupied' | 'outside'; path: string } | null {
  const applied: HistoryFileOp[] = [];
  for (const op of ops) {
    const sourceNow = inverseProjectHistoryPath(op.from, applied);
    const targetNow = inverseProjectHistoryPath(op.to, applied);
    const escaping = [sourceNow, targetNow].find((entry) => !isReallyInside(vaultRoot, entry));
    if (escaping !== undefined) return { kind: 'outside', path: escaping };
    if (!fs.existsSync(sourceNow)) return { kind: 'missing', path: sourceNow };
    const samePath = toNfc(sourceNow).toLowerCase() === toNfc(targetNow).toLowerCase();
    if (!samePath && fs.existsSync(targetNow)) return { kind: 'occupied', path: targetNow };
    applied.push({ from: op.from, to: op.to, kind: op.kind });
  }
  return null;
}

/**
 * The variant a shot's files carry on disk right now. The file name is the current truth — the DB's
 * `shotVariant` is only whatever the last save wrote — so it is parsed with the scanner's own rules. A shot's
 * files agree; the first non-empty value in path order wins if a stale duplicate disagrees.
 */
const CANONICAL_SHOT_VARIANT_SLUGS = new Set([
  'crop',
  'wall',
  'view',
  'detail',
  'angle',
  'verso',
]);

function shotVariantsFromFiles(files: readonly FileRecord[]): {
  shotVariant: string;
  imageVariant: string;
} {
  const nonReadOnly = files.filter((file) => !isReadOnlyMasterExtension(file.extension));
  const ordered = [...(nonReadOnly.length > 0 ? nonReadOnly : files)].sort((a, b) =>
    a.rawFsPath.localeCompare(b.rawFsPath),
  );
  for (const file of ordered) {
    const extSuffix = extractFileExtensionSuffix(file.fileNameNfc);
    const stem = file.fileNameNfc.slice(0, file.fileNameNfc.length - extSuffix.length);
    const tierMatch = TIER_TOKEN_IN_STEM_RE.exec(stem);
    if (tierMatch && tierMatch.index !== undefined) {
      const tier = tierMatch[1].toLowerCase();
      if (tier === 'master' || tier === 'web') {
        const tail = stem.slice(tierMatch.index + tierMatch[0].length).replace(/^_/, '');
        const segments = tail ? tail.split('_').filter(Boolean) : [];
        const last = segments[segments.length - 1];
        if (last !== undefined && /^\d{2,}$/.test(last)) {
          segments.pop();
        }
        if (segments.length > 0) {
          const first = segments[0].toLowerCase();
          if (CANONICAL_SHOT_VARIANT_SLUGS.has(first)) {
            return {
              shotVariant: first,
              imageVariant: segments.slice(1).join('_').toLowerCase(),
            };
          }
          return {
            shotVariant: '',
            imageVariant: segments.join('_').toLowerCase(),
          };
        }
        continue;
      }
    }
    const { baseStemNfc } = extractBaseStemNfc(file.fileNameNfc);
    const parsed = parseWorkInfoFromPath(baseStemNfc, '');
    if (parsed.shotVariant || parsed.imageVariant) {
      return {
        shotVariant: parsed.shotVariant ?? '',
        imageVariant: parsed.imageVariant ?? '',
      };
    }
  }
  return { shotVariant: '', imageVariant: '' };
}

export const INCOMING_PREVIEW_CACHE_MAX_ENTRIES = 24;

/** The vault folder, or a folder in it, could not be read: the view stays as it was. */
function isVaultUnavailable(err: unknown): boolean {
  return err instanceof VaultLinkError || err instanceof ScanRefusedError;
}

function partialScanMessage(folders: readonly string[]): string {
  const others = folders.length - 1;
  const more = others === 0 ? '' : others === 1 ? ' and 1 more folder' : ` and ${others} more folders`;
  return (
    `TEKA is not allowed to open the folder ${folders[0]}${more}. The rest of the vault is updated, ` +
    'but photos that are gone stay in the list until TEKA can read every folder. ' +
    'Allow TEKA to open the folder, then come back to this window.'
  );
}

/** The answer to a cover change when the record of covers cannot be read; nothing is written. */
function unreadableCoverIndex(venueKey: string, err: unknown): VenueCoverActionResult {
  if (!(err instanceof FunctionalImageError)) throw err;
  console.warn('[TEKA] Could not change the venue cover picture:', err);
  return { ok: false, venueKey, reason: 'UNREADABLE_INDEX', message: err.message };
}

export class ArchiveService {
  protected readonly platform: PlatformAdapter;
  protected readonly exiftool: ExifToolEngine;
  // Rebound per vault on open (D-148 exception to D-113): backed by local `ops.sqlite`.
  protected journal: MetadataJournal | null = null;
  private readonly ownsExiftool: boolean;

  protected db: CacheDb | null = null;
  private ops: OpsDb | null = null;
  protected cachePaths: ArchiveCachePaths | null = null;
  protected thumbnails: ThumbnailService | null = null;
  private venueCoverStore: FunctionalImageStore | null = null;
  protected txEngine: WalTransactionEngine | null = null;
  protected archiveRootRaw: string | null = null;
  protected archiveRootNfc: string | null = null;
  /** The open vault's id, from its own `vault.json`. */
  private openVaultUuid: string | null = null;
  /** Set when this open found the vault in another folder than the last one. */
  private openedElsewhere: { from: string; historyCleared: boolean } | null = null;
  /** True while a linked vault is shown: every write into it is refused. */
  private readOnly = false;
  /** The own vault a linked archive was opened from, and which record that was. */
  private linkedFrom: { root: string; archiveId: string | null } | null = null;
  protected cachedStacks: ImageStack[] = [];
  /** `shotKey -> stack`, rebuilt with the array: three call sites used to scan for a key inside loops. */
  protected stackIndex: Map<string, ImageStack> = new Map();
  protected lastIndexedAt = 0;
  /** Lazily built artwork→event-image counts; dropped whenever the stack cache is rebuilt. */
  private eventShotCounts: { byInv: Map<string, number>; byTitle: Map<string, number> } | null = null;
  private readonly allowedIncomingRoots = new Set<string>();
  private readonly incomingPreviewCache = new Map<string, Buffer>();
  private readonly watcher = new ArchiveWatcher(750);
  private readonly vocabulary = new VaultVocabularyService();
  private externalChangeListener: (() => void) | null = null;
  /** Answers whether the folder at `archiveRootRaw` is still the vault that was opened. */
  private guard: VaultRootGuard | null = null;
  private vaultLinkListener: ((status: VaultLinkStatus) => void) | null = null;
  /** Runs only while the vault folder does not answer as this vault. */
  private linkRetryTimer: ReturnType<typeof setInterval> | null = null;
  private static readonly LINK_RETRY_MS = 5000;
  /** Why the last scan was refused or left a folder out; null after a complete one. */
  private scanProblem: string | null = null;
  /** The open vault's profile as last read, shown and restored while its folder is not there. */
  private lastVaultProfile: VaultProfile | null = null;
  private lastIdentityStatus: VaultIdentityStatus | null = null;
  private internalMutationDepth = 0;
  private readonly recentSelfWrites = new Map<
    string,
    { stSize: number; stMtimeMs: number; stDev: number; stIno: number; expiresAt: number }
  >();
  private static readonly SELF_WRITE_SUPPRESS_TTL_MS = 10_000;
  /**
   * Bumped by every mutation we make ourselves. A scan that started before a mutation is a
   * photograph of an older archive — committing it afterwards would put the old paths back
   * into the index, so `rescanArchive` drops it instead of overwriting newer truth.
   */
  private indexGeneration = 0;
  private scanSequence = 0;
  private lastCommittedScanSequence = 0;
  /**
   * The paths the watcher reported, each with the number of its last report. An entry stays until a scan that
   * started after that report commits, so a drain that was dropped loses nothing.
   */
  private readonly changedSinceScan = new Map<string, number>();
  /** Numbers the reports, and the reasons for a full scan. */
  private changeNumber = 0;
  /** The number of the latest reason why reading the reported paths is not enough; 0 when there is none. */
  private fullScanDue = 0;
  private fullScansInFlight = 0;
  /** Above this many reported paths, events may well have been lost too. */
  private static readonly MAX_SCOPED_PATHS = 200;
  /** Above this many paths, those of incomplete files included, a full scan is the simpler work. */
  private static readonly MAX_EXPANDED_SCOPES = 2000;
  /**
   * Set while the index was last updated from reported paths alone. The watcher may have dropped an event
   * among them, so one full scan follows once it is quiet, or at the latest after the maximum.
   */
  private completenessTimer: ReturnType<typeof setTimeout> | null = null;
  /** What the maximum counts from. */
  private incompleteSince: number | null = null;
  private static readonly COMPLETENESS_QUIET_MS = 30_000;
  private static readonly COMPLETENESS_MAX_MS = 5 * 60_000;
  /** The drain that is running, whoever started it. */
  private activeDrain: Promise<void> | null = null;
  /**
   * P4 §2.1: the active metadata-history session and its in-memory sequence cursor. Both are
   * derived from `ops.sqlite`'s `journal_entries` on activation.
   * H4's command path writes records with {@link historyNextSequence}.
   */
  protected historySessionId: string | null = null;
  protected historyNextSequence = 1;
  protected navigationStore: NavigationStore | null = null;
  private metadataCommandQueue: Promise<void> = Promise.resolve();
  private pendingMetadataCommands = 0;
  /**
   * P-5 / R-17: dirty marks drained at defined points instead of eager refresh-everything calls.
   * The drain handler below decides the work per mark kind; the mutation epoch makes self-writes
   * invisible: an archive change observed while one of OUR mutations is running carries the
   * pre-bump epoch and is dropped at drain time — never at event time.
   */
  private readonly checkPass = new CheckPass((marks) => {
    const drain = this.drainMarks(marks).finally(() => {
      this.activeDrain = null;
    });
    this.activeDrain = drain;
    return drain;
  });
  private prefsMigrationChecked = false;

  private async drainMarks(marks: readonly DirtyMark[]): Promise<void> {
    // A drain queued just before closeArchive() must not refresh a closed service: `this.db` is
    // nulled at close, and `rescanArchive` can be awaited across that boundary, so the check has to
    // exist on both sides of it. The drain is fire-and-forget (`void this.checkPass.drain()`), so a
    // close observed mid-flight ends it quietly — throwing here would surface as an unhandled
    // rejection after the owning vault session (or test) has finished.
    if (!this.db) return;
    try {
      if (marks.some((m) => m.kind === 'archive')) {
        await this.rescanArchive({ changedPathsOnly: true });
        return;
      }
      this.refreshInMemoryStacks();
    } catch (err) {
      if (err instanceof Error && err.message === CLOSED_MESSAGE) return;
      if (isVaultUnavailable(err)) return; // The link status tells the user; the return rescans.
      throw err;
    }
  }

  constructor(platform?: PlatformAdapter, exiftool?: ExifToolEngine) {
    this.platform = platform ?? createDefaultPlatformAdapter();
    if (exiftool) {
      this.exiftool = exiftool;
      this.ownsExiftool = false;
    } else {
      this.exiftool = new PersistentExifToolEngine();
      this.ownsExiftool = true;
    }
  }

  getMetadataJournal(): MetadataJournal {
    if (!this.journal) {
      throw new Error(CLOSED_MESSAGE);
    }
    return this.journal;
  }

  getPlatform(): PlatformAdapter {
    return this.platform;
  }

  getExifTool(): ExifToolEngine {
    return this.exiftool;
  }

  getPreferencesPath(): string {
    return resolvePreferencesPath(this.platform.getConfigBaseDir());
  }

  private atomicWriteFileSync(targetPath: string, content: string): void {
    const dir = path.dirname(targetPath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = path.join(dir, `.preferences.tmp-${process.pid}-${crypto.randomUUID()}`);
    const fd = fs.openSync(tmpPath, 'w');
    try {
      fs.writeFileSync(fd, content, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.renameSync(tmpPath, targetPath);
    } catch (err) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // best-effort cleanup
      }
      throw err;
    }
  }

  private ensurePreferencesMigrated(): void {
    if (this.prefsMigrationChecked) return;
    this.prefsMigrationChecked = true;

    const configPath = this.getPreferencesPath();
    const legacyPath = path.join(this.platform.getCacheBaseDir(), 'preferences.json');
    if (path.resolve(configPath) === path.resolve(legacyPath)) return;

    const configExists = fs.existsSync(configPath);
    const legacyExists = fs.existsSync(legacyPath);
    if (!legacyExists) return;

    // Both exist: config wins and legacy cache file is left completely untouched.
    if (configExists) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(legacyPath, 'utf8'));
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return;
    }

    this.atomicWriteFileSync(configPath, JSON.stringify(parsed, null, 2));
    if (fs.existsSync(configPath)) {
      fs.unlinkSync(legacyPath);
      console.info(`[TEKA] Migrated preferences from ${legacyPath} to ${configPath}`);
    }
  }

  private readPreferences(): StoredPreferences {
    this.ensurePreferencesMigrated();
    const prefsPath = this.getPreferencesPath();
    if (!fs.existsSync(prefsPath)) return {};
    try {
      return JSON.parse(fs.readFileSync(prefsPath, 'utf8')) as StoredPreferences;
    } catch {
      return {};
    }
  }

  private writePreferences(patch: Partial<StoredPreferences>): void {
    this.ensurePreferencesMigrated();
    writePreferencesPatch(this.getPreferencesPath(), patch);
  }

  /** The vault open in this process right now; null before the first open. */
  getOpenVaultRoot(): string | null {
    return this.archiveRootNfc;
  }

  getLastArchivePath(): string | null {
    const { vaults, activeVaultId } = this.readVaultRegistry();
    const active = vaults.find((v) => v.id === activeVaultId);
    // A missing vault is asked about, never replaced by whatever else was open once (D-164).
    if (active) return isVaultMissing(active) ? null : active.path;
    const parsed = this.readPreferences();
    if (parsed.lastArchivePath && fs.existsSync(parsed.lastArchivePath)) {
      return parsed.lastArchivePath;
    }
    return null;
  }

  private saveLastArchivePath(archivePath: string): void {
    this.writePreferences({ lastArchivePath: archivePath });
  }

  /** True while the open vault is a linked artist archive. */
  isReadOnly(): boolean {
    return this.readOnly;
  }

  private assertNotReadOnly(): void {
    if (this.readOnly) throw new ReadOnlyVaultError();
  }

  /** The vault whose linked archives are listed: the own one, also while one of them is shown. */
  private archivesHome(): string | null {
    return this.readOnly ? (this.linkedFrom?.root ?? null) : this.archiveRootRaw;
  }

  listLinkedArchives(): LinkedArchive[] {
    const home = this.archivesHome();
    return home ? readLinkedArchives(home) : [];
  }

  /** Records a link to an artist's vault in the own vault. Nothing is copied or written over there. */
  async linkArtistVault(input: LinkArtistVaultInput): Promise<VaultState> {
    this.assertNotReadOnly();
    const home = this.archiveRootRaw;
    if (!home) throw new Error(CLOSED_MESSAGE);
    const folder = path.resolve(input.path);
    const vaultId = readVaultId(folder);
    if (!vaultId) {
      throw new Error(
        'That folder is not a TEKA vault yet, so it was not linked. Choose the folder of the artist’s vault.',
      );
    }
    const isOwn =
      vaultId === this.openVaultUuid ||
      this.readVaultRegistry().vaults.some((v) => v.id === vaultId || isSamePath(v.path, folder));
    if (isOwn && this.getUserProfile().role === 'gallerist') {
      throw new Error(
        'That is one of your own vaults, so you can already open and change it, and no archive link was added. To say which artist it belongs to, open Gallery and choose it next to their name.',
      );
    }
    if (isOwn) {
      throw new Error(
        'That is one of your own vaults, so it was not linked. If it belongs to an artist, remove it from your list of vaults first.',
      );
    }
    if (readLinkedArchives(home).some((a) => a.vaultId === vaultId)) {
      throw new Error('That artist archive is already linked. Nothing was changed.');
    }
    await this.assertVaultWritable();
    const name =
      input.name?.trim() ||
      readVaultProfile(folder, DEFAULT_ARTIST_PROFILE)?.displayName?.trim() ||
      defaultVaultLabel(folder);
    addLinkedArchive(home, { name, vaultId, path: folder });
    return this.getVaultState();
  }

  /** Forgets the link. The artist's vault stays as it is. */
  async unlinkArchive(archiveId: string): Promise<VaultState> {
    this.assertNotReadOnly();
    const home = this.archiveRootRaw;
    if (!home) throw new Error(CLOSED_MESSAGE);
    await this.assertVaultWritable();
    removeLinkedArchive(home, archiveId);
    return this.getVaultState();
  }

  /** The gallerist's workplace gallery and which vaults belong to which represented artist. */
  getGalleristInfo(): GalleristDocument {
    const root = this.exhibitionsRoot();
    return { ...readGalleristInfo(root), vaultChoices: this.listArtistVaultChoices() };
  }

  /** Own vaults other than this one, and linked archives. */
  private listArtistVaultChoices(): ArtistVaultChoice[] {
    const own = this.readVaultRegistry().vaults.flatMap((vault): ArtistVaultChoice[] => {
      const vaultId = readVaultId(vault.path) ?? (isVaultId(vault.id) ? vault.id : null);
      return vaultId && vaultId !== this.openVaultUuid
        ? [{ vaultId, name: vault.label, kind: 'own' }]
        : [];
    });
    const linked = this.listLinkedArchives()
      .filter((a) => !own.some((v) => v.vaultId === a.vaultId))
      .map((a): ArtistVaultChoice => ({ vaultId: a.vaultId, name: a.name, kind: 'linked' }));
    return [...own, ...linked];
  }

  /** Writes only this vault's `.teka/gallerist.json`; no artist vault is touched. */
  async saveGalleristInfo(info: GalleristInfo, expectedRevision: string): Promise<GalleristDocument> {
    const root = this.exhibitionsRoot();
    if (this.getUserProfile().role !== 'gallerist') {
      throw new Error('Gallery details belong to a gallerist’s vault, so nothing was changed.');
    }
    await this.assertVaultWritable();
    const before = readGalleristInfo(root).info;
    if (
      info.galleryId !== null &&
      info.galleryId !== before.galleryId &&
      !venueStore
        .readVenues(root)
        .venues.some((v) => v.record.id === info.galleryId && v.record.public.type === 'gallery')
    ) {
      throw new Error('That gallery could not be found, so nothing was changed.');
    }
    const choices = this.listArtistVaultChoices();
    const added = info.artistVaults.filter(
      (link) =>
        !before.artistVaults.some(
          (b) => b.personId === link.personId && b.vaultId === link.vaultId,
        ),
    );
    if (added.some((link) => !choices.some((c) => c.vaultId === link.vaultId))) {
      throw new Error(
        'That vault is not in your list or linked as an artist archive, so nothing was changed.',
      );
    }
    writeGalleristInfo(root, info, expectedRevision);
    return this.getGalleristInfo();
  }

  /** PDFs added for a linked artist. They live in the own vault, also while the artist's is shown. */
  async listDocuments(archiveId: string): Promise<ArtistDocument[]> {
    const home = this.archivesHome();
    const entry = this.listLinkedArchives().find((a) => a.archiveId === archiveId);
    if (!home || !entry) return [];
    const records = readDocumentRecords(home).filter((r) => r.artistVaultId === entry.vaultId);
    return Promise.all(
      records.map(async ({ artistVaultId: _artist, ...record }) => ({
        ...record,
        available: (await locateDocument(home, record, this.platform)) !== null,
      })),
    );
  }

  /** Imports run one after another, so two can never settle on the same name or record. */
  private documentImports: Promise<unknown> = Promise.resolve();

  /** Copies PDFs unchanged into `_documents/` of the own vault. The sources are only read. */
  async addDocuments(archiveId: string, sourcePaths: string[]): Promise<AddDocumentsResult> {
    this.assertNotReadOnly();
    const run = this.documentImports.then(async () => {
      const home = this.archiveRootRaw;
      const entry = this.listLinkedArchives().find((a) => a.archiveId === archiveId);
      if (!home) throw new Error(CLOSED_MESSAGE);
      if (!entry) throw new Error('That artist archive is not linked any more. Nothing was changed.');
      const result: AddDocumentsResult = { added: 0, duplicates: 0, failed: [] };
      const deps = {
        platform: this.platform,
        readTags: (filePath: string) =>
          this.exiftool.readRawTags(filePath).catch((err: unknown) => {
            console.warn('[TEKA] A PDF could not be read:', err);
            throw new Error('TEKA could not read this PDF, so it was not added. Try adding it again.');
          }),
      };
      for (const source of sourcePaths) {
        try {
          await this.assertVaultWritable();
          // The check above is for the open vault, so it must still be the one being written to.
          if (this.archiveRootRaw !== home || this.readOnly) {
            throw new Error('The open vault changed, so this file was not added.');
          }
          const outcome = await importDocument(deps, home, entry.vaultId, source);
          result[outcome === 'added' ? 'added' : 'duplicates'] += 1;
        } catch (err) {
          console.warn('[TEKA] A PDF could not be added:', err);
          const message =
            err instanceof Error && !('code' in err)
              ? err.message
              : 'TEKA could not copy this file. Check that it is still there and that there is room on the disk.';
          result.failed.push({ name: path.basename(source), message });
        }
      }
      return result;
    });
    this.documentImports = run.catch(() => undefined);
    return run;
  }

  /** The only way from a document to a file: an id, never a path from the caller. */
  async documentPath(documentId: string): Promise<string> {
    const home = this.archivesHome();
    const record = home ? readDocumentRecords(home).find((r) => r.documentId === documentId) : null;
    const filePath = home && record ? await locateDocument(home, record, this.platform) : null;
    if (!filePath) {
      throw new Error(
        'TEKA cannot find this PDF in the _documents folder of your vault. Nothing was changed. Put the file back, or add it again.',
      );
    }
    return filePath;
  }

  async readDocument(documentId: string): Promise<Uint8Array> {
    const filePath = await this.documentPath(documentId);
    if ((await fs.promises.stat(filePath)).size > MAX_VIEWED_PDF_BYTES) {
      throw new Error('This PDF is too large to show inside TEKA. Use “Open in default app” instead.');
    }
    return new Uint8Array(await fs.promises.readFile(filePath));
  }

  /** How PDFs are read for picking. The app replaces it with one that runs in a worker thread. */
  pdfPictureRunner: PdfPictureRunner = runPdfPictureJob;

  private async readPdfForPicking(documentId: string): Promise<Uint8Array> {
    const filePath = await this.documentPath(documentId);
    if ((await fs.promises.stat(filePath)).size > MAX_PICKING_PDF_BYTES) {
      throw new Error('This PDF is too large to pick pictures from. Nothing was changed.');
    }
    return new Uint8Array(await fs.promises.readFile(filePath));
  }

  /** Where the pictures sit on one page of an added PDF. Reads only. */
  async listPagePictures(documentId: string, page: number): Promise<PagePictureList> {
    const data = await this.readPdfForPicking(documentId);
    const result = await this.pdfPictureRunner({ kind: 'list', data, page });
    if (result.kind !== 'list') throw new Error('TEKA could not read this page.');
    return { pictures: result.pictures, unsupported: result.unsupported };
  }

  /**
   * Saves pictures picked from an added PDF as untitled works by the named artist in the own vault,
   * with no photographer, credit or copyright. The PDF is only read.
   */
  async savePagePictures(input: SavePicturesInput): Promise<SavePicturesResult> {
    this.assertNotReadOnly();
    const run = this.documentImports.then(() => this.savePickedNow(input));
    this.documentImports = run.catch(() => undefined);
    return run;
  }

  private async savePickedNow(input: SavePicturesInput): Promise<SavePicturesResult> {
    const home = this.archiveRootRaw;
    if (!home) throw new Error(CLOSED_MESSAGE);
    const artist = input.artistName.trim();
    if (!artist) throw new Error('Name the artist these pictures are by. Nothing was saved.');
    if (input.picks.length === 0 || input.picks.length > 100) {
      throw new Error('Choose between 1 and 100 pictures at a time. Nothing was saved.');
    }
    await this.assertVaultWritable();
    const data = await this.readPdfForPicking(input.documentId);
    const documentSha256 = crypto.createHash('sha256').update(data).digest('hex');
    const read = await this.pdfPictureRunner({ kind: 'decode', data, picks: input.picks });
    if (read.kind !== 'decode') throw new Error('TEKA could not read these pictures.');

    const result: SavePicturesResult = { saved: 0, alreadySaved: 0, unsupported: read.unsupported };
    const known = this.presentPickedPictures(home);
    const fresh = new Map<string, DecodedPicture>();
    for (const picture of read.pictures) {
      const hash = pictureHash(picture);
      if (
        fresh.has(hash) ||
        known.some(
          (r) => r.artistName.split('; ').includes(artist) && pixelHashesOf(r).includes(hash),
        )
      ) {
        result.alreadySaved += 1;
      } else fresh.set(hash, picture);
    }
    if (fresh.size === 0) return result;

    await this.importPickedPictures(
      home,
      input.documentId,
      documentSha256,
      [...fresh].map(([hash, picture]) => ({
        hash,
        picture,
        artwork: pictureArtwork({ artists: [artist] }),
      })),
    );
    result.saved = fresh.size;
    return result;
  }

  /** Records of picked pictures whose work the index still holds a file of. */
  private presentPickedPictures(home: string): PickedPictureRecord[] {
    const present = new Set(this.listArtworks().map((a) => a.artworkInvNo));
    return readPickedPictures(home).filter((r) => present.has(r.artworkInvNo));
  }

  /**
   * The ordinary studio import of pictures read from a PDF, each recorded as not the owner's own work.
   * Gives back the work number of each picture, in order.
   */
  private async importPickedPictures(
    home: string,
    documentId: string,
    documentSha256: string,
    pictures: PickedPictureImport[],
  ): Promise<string[]> {
    const staging = path.join(this.platform.getCacheBaseDir(), `pdf-pick-${crypto.randomUUID()}`);
    await fs.promises.mkdir(staging, { recursive: true });
    try {
      const byName = new Map<string, number>();
      for (const [i, { picture }] of pictures.entries()) {
        const name = `picture-${String(i + 1).padStart(3, '0')}`;
        byName.set(name, i);
        const { width, height, channels } = picture;
        const image = sharp(picture.data, {
          raw: { width, height, channels },
          limitInputPixels: false,
        });
        await (channels === 1 ? image.toColourspace('b-w') : image)
          .png()
          .toFile(path.join(staging, `${name}.png`));
      }
      const cards = await scanIncomingDir(staging, this.platform);
      const handle = await this.planIngest({
        branch: 'studio',
        inputFolder: staging,
        targetArchiveRoot: home,
        items: cards.map((card) => ({
          cardId: card.cardId,
          classification: 'artwork',
          artwork: pictures[byName.get(card.baseName)!].artwork,
          photographer: '',
          credit: '',
          copyright: '',
        })),
      });
      const plan = this.getPendingIngestPlan(handle.planId)!;
      if (handle.summary.failedCards?.length || !handle.summary.validation.valid) {
        const taken = handle.summary.failedCards?.find((f) => f.code === 'NAME_KEY_COLLISION');
        const title = taken && pictures[byName.get(taken.baseName) ?? -1]?.artwork.title;
        throw new Error(
          title
            ? `TEKA could not save “${title}”: another work with this title and year is already in your vault or in this list. Change the title or leave this one out. Nothing was saved.`
            : 'TEKA could not prepare these pictures for your vault. Nothing was saved.',
        );
      }
      // Recorded before the files are written, so they are never taken for the owner's own work.
      const records: Array<[cardId: string, record: PickedPictureRecord]> = [];
      const invNos: string[] = pictures.map(() => '');
      for (const card of cards) {
        const op = plan.operations.find((o) => o.cardId === card.cardId && o.metadata);
        const invNo = op?.metadata?.artworks[0]?.invNo;
        const at = byName.get(card.baseName);
        if (!invNo || at === undefined) continue;
        const { hash, picture, artwork } = pictures[at];
        invNos[at] = invNo;
        const record: PickedPictureRecord = {
          schemaVersion: 1,
          artistName: (artwork.creators ?? []).join('; '),
          documentId,
          documentSha256,
          page: picture.page,
          pixelSha256: hash,
          artworkInvNo: invNo,
          width: picture.width,
          height: picture.height,
          addedAt: new Date().toISOString(),
          // Embedding details leaves this unchanged, so it still names the saved master.
          imageDataHashes: [
            await hashImageData(path.join(staging, `${card.baseName}.png`), 'raster'),
          ],
        };
        writePickedPicture(home, record);
        records.push([card.cardId, record]);
      }
      const done = await this.executeIngest(handle.planId);
      // The web copies only exist now; they must stay recognised if they part from their master.
      for (const [cardId, record] of records) {
        for (const op of plan.operations) {
          if (op.cardId !== cardId || op.imageRole !== 'web') continue;
          const hash = await hashImageData(op.targetPath, 'raster').catch(() => null);
          if (hash) writePickedPicture(home, { ...record, imageDataHashes: [hash] });
        }
      }
      if (done.failedCards?.length) {
        console.warn('[TEKA] Saving picked pictures failed:', done);
        throw new Error(
          'TEKA could not save all the pictures. Look in your vault, then try the missing ones again.',
        );
      }
      return invNos;
    } finally {
      await fs.promises.rm(staging, { recursive: true, force: true });
    }
  }

  /** How a PDF's layout is read. The app replaces it with one that runs in a worker thread. */
  pdfLayoutRunner: (
    data: Uint8Array,
    scans?: ScannedPageReading[],
    pictureReadings?: PictureReading[],
  ) => Promise<PdfLayoutReport> = (data, scans, pictureReadings) =>
    analyzePdf(data, undefined, scans, pictureReadings);

  /** The last reading, so saving does not read the same file again. */
  private pdfLayoutRead: { key: string; report: PdfLayoutReport } | null = null;

  private async readPdfLayout(data: Uint8Array, sha256: string): Promise<PdfLayoutReport> {
    const { pages, pictures } = this.readPdfScanCache(sha256);
    const key = [
      sha256,
      pages.map((s) => s.page).join(','),
      pictures.map((p) => `${p.page}.${p.index}`).join(','),
    ].join(':');
    if (this.pdfLayoutRead?.key !== key) {
      this.pdfLayoutRead = { key, report: await this.pdfLayoutRunner(data, pages, pictures) };
    }
    return this.pdfLayoutRead.report;
  }

  /** Where TEKA's own OCR sits. The app sets it; null means scanned pages cannot be read. */
  ocrBundleDir: string | null = null;

  /** How long reading the words in one chosen picture may take. */
  ocrTimeLimitMs = OCR_TIME_LIMIT_MS;

  /** What is being read now, scanned pages or one picture: one thing at a time. */
  private pdfScan: { documentId: string; stop: AbortController } | null = null;

  private startPdfReading(documentId: string): AbortController {
    if (this.pdfScan) {
      throw new Error(
        'TEKA is already reading a PDF. Stop that first, or wait for it to finish. Nothing was changed.',
      );
    }
    this.pdfScan = { documentId, stop: new AbortController() };
    return this.pdfScan.stop;
  }

  private async canReadScans(): Promise<boolean> {
    return this.ocrBundleDir !== null && (await ocrLanguages(this.ocrBundleDir)).length > 0;
  }

  /** A cache on this computer, never in the vault: what is lost or unreadable is simply read again. */
  private pdfScanCachePath(sha256: string): string {
    return path.join(this.platform.getCacheBaseDir(), 'pdf-scan', `${sha256}.json`);
  }

  private readPdfScanCache(sha256: string): {
    pages: ScannedPageReading[];
    pictures: PictureReading[];
  } {
    try {
      const found = readJson<{
        schemaVersion: number;
        pages: ScannedPageReading[];
        pictures?: PictureReading[];
      }>(this.pdfScanCachePath(sha256));
      if (found?.schemaVersion === 1 && Array.isArray(found.pages)) {
        return {
          pages: found.pages,
          pictures: Array.isArray(found.pictures) ? found.pictures : [],
        };
      }
    } catch {
      // Unreadable: read again.
    }
    return { pages: [], pictures: [] };
  }

  private writePdfScanCache(
    sha256: string,
    cache: { pages: ScannedPageReading[]; pictures: PictureReading[] },
  ): void {
    writeJsonAtomic(this.pdfScanCachePath(sha256), { schemaVersion: 1, ...cache });
  }

  /**
   * Reads the words and pictures on the scanned pages of an added PDF, for the review. The PDF is
   * only read and nothing in the vault changes. Pages already read are not read again.
   */
  async readPdfScans(
    documentId: string,
    onProgress?: (progress: PdfScanProgress) => void,
  ): Promise<PdfScanResult> {
    this.assertNotReadOnly();
    const stop = this.startPdfReading(documentId);
    try {
      const bundleDir = this.ocrBundleDir;
      if (!bundleDir || !(await this.canReadScans())) throw new Error(OCR_UNAVAILABLE);
      const data = await this.readPdfForPicking(documentId);
      const sha256 = crypto.createHash('sha256').update(data).digest('hex');
      const report = await this.readPdfLayout(data, sha256);
      const known = this.readPdfScanCache(sha256);
      return await readScannedPages({
        pages: (report.scanPages ?? []).filter((page) => !known.pages.some((k) => k.page === page)),
        bundleDir,
        signal: stop.signal,
        render: async (page, signal) => {
          const drawn = await this.pdfPictureRunner({ kind: 'scan', data, page }, signal);
          if (drawn.kind !== 'scan') throw new Error('TEKA could not read this page.');
          return drawn;
        },
        onPage: (reading) => {
          known.pages.push(reading);
          this.writePdfScanCache(sha256, known);
        },
        onProgress: (done, total) => onProgress?.({ documentId, done, total }),
      });
    } finally {
      this.pdfScan = null;
    }
  }

  /**
   * Reads the words in one picture of a page, only when asked. The words the page already holds stay
   * as they are, the PDF is only read and nothing in the vault changes: captions found are offered in
   * the review to be confirmed.
   */
  async readPdfPicture(documentId: string, page: number, index: number): Promise<PdfPictureRead> {
    this.assertNotReadOnly();
    const stop = this.startPdfReading(documentId);
    try {
      const bundleDir = this.ocrBundleDir;
      if (!bundleDir || !(await this.canReadScans())) throw new Error(OCR_UNAVAILABLE);
      const data = await this.readPdfForPicking(documentId);
      const sha256 = crypto.createHash('sha256').update(data).digest('hex');
      const report = await this.readPdfLayout(data, sha256);
      const picture = report.pages
        .find((p) => p.page === page)
        ?.pictures.find((p) => p.index === index);
      if (!picture) {
        throw new Error('That picture is not on this page of the PDF. Nothing was changed.');
      }
      const known = this.readPdfScanCache(sha256);
      if (!known.pictures.some((p) => p.page === page && p.index === index)) {
        const lines = await readPictureLines({
          bundleDir,
          signal: stop.signal,
          timeLimitMs: this.ocrTimeLimitMs,
          render: async (signal) => {
            const drawn = await this.pdfPictureRunner(
              { kind: 'region', data, page, box: picture.box },
              signal,
            );
            if (drawn.kind !== 'region') throw new Error('TEKA could not read this picture.');
            return drawn;
          },
        });
        known.pictures.push({ page, index, lines });
        this.writePdfScanCache(sha256, known);
      }
      const after = await this.readPdfLayout(data, sha256);
      return {
        words: after.pictureWords?.find((w) => w.page === page && w.index === index)?.text ?? '',
        works: after.works.filter((w) => w.captionId.startsWith(`p${page}r${index}b`)).length,
        cancelled: false,
      };
    } catch (err) {
      if (stop.signal.aborted) return { words: '', works: 0, cancelled: true };
      const { message } = err as Error;
      if (message !== OCR_UNAVAILABLE && message !== OCR_TIMED_OUT) throw err;
      const what =
        message === OCR_TIMED_OUT
          ? 'Reading this picture took too long, so TEKA stopped.'
          : 'TEKA cannot read the words in pictures here, so it did not read this one.';
      throw new Error(
        `${what} Nothing was changed. You can still pick pictures and type the details yourself.`,
        { cause: err },
      );
    } finally {
      this.pdfScan = null;
    }
  }

  /** Stops the reading of this PDF's pages or picture. Pages already read are kept. */
  cancelPdfScan(documentId: string): void {
    if (this.pdfScan?.documentId === documentId) this.pdfScan.stop.abort();
  }

  /** What TEKA read in an added PDF, with what was chosen for it before. Writes nothing. */
  async getPdfReview(documentId: string): Promise<PdfReview> {
    this.assertNotReadOnly();
    const home = this.archiveRootRaw;
    if (!home) throw new Error(CLOSED_MESSAGE);
    const data = await this.readPdfForPicking(documentId);
    const sha256 = crypto.createHash('sha256').update(data).digest('hex');
    const report = await this.readPdfLayout(data, sha256);
    const archives = this.listLinkedArchives();
    const addedFor = readDocumentRecords(home).find((r) => r.documentId === documentId);
    const artworks = this.listArtworks();
    const stored = readStoredReview(home, sha256);
    const scan = {
      available: await this.canReadScans(),
      read: this.readPdfScanCache(sha256).pages.map((p) => p.page),
    };
    const names = [
      ...archives.map((a) => a.name),
      ...artworks.flatMap((a) => a.creators ?? []),
      this.getArtistProfile().artistName,
    ];
    return buildReview(documentId, sha256, report, {
      role: this.getUserProfile().role,
      documentArtist: archives.find((a) => a.vaultId === addedFor?.artistVaultId)?.name ?? '',
      knownArtists: [...new Set(names.map((n) => n.trim()).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b),
      ),
      stored,
      scan,
      presentWorks: new Set(artworks.map((a) => a.artworkInvNo)),
      exhibitionSaved: exhibitionStore
        .readExhibitions(home)
        .exhibitions.some((e) => e.record.eventId === stored.exhibition?.eventId),
    });
  }

  /** Saves what the person confirmed in a review. The PDF is only read. */
  async savePdfReview(input: SavePdfReviewInput): Promise<SavePdfReviewResult> {
    this.assertNotReadOnly();
    const run = this.documentImports.then(() => this.savePdfReviewNow(input));
    this.documentImports = run.catch(() => undefined);
    return run;
  }

  private async savePdfReviewNow(input: SavePdfReviewInput): Promise<SavePdfReviewResult> {
    const home = this.archiveRootRaw;
    if (!home) throw new Error(CLOSED_MESSAGE);
    const decisions = checkDecisions(input);
    await this.assertVaultWritable();
    const data = await this.readPdfForPicking(input.documentId);
    const documentSha256 = crypto.createHash('sha256').update(data).digest('hex');
    if (documentSha256 !== input.documentSha256) {
      throw new Error(
        'This PDF has changed since you reviewed it, so nothing was saved. Close it, open it again and check the suggestions.',
      );
    }
    const stored = readStoredReview(home, documentSha256);
    const report = await this.readPdfLayout(data, documentSha256);
    const result: SavePdfReviewResult = {
      saved: 0,
      alreadySaved: 0,
      ignored: 0,
      unsupported: 0,
      exhibition: null,
    };

    const saving = decisions.filter((d) => d.action === 'save');
    const decoded = new Map<string, DecodedPicture>();
    const picks = saving.flatMap((d) => d.pictures);
    if (picks.length > 0) {
      const read = await this.pdfPictureRunner({ kind: 'decode', data, picks });
      if (read.kind !== 'decode') throw new Error('TEKA could not read these pictures.');
      result.unsupported = read.unsupported;
      for (const picture of read.pictures) decoded.set(`${picture.page}:${picture.index}`, picture);
    }

    const known = this.presentPickedPictures(home);
    const artworks = this.listArtworks();
    const pictures: PickedPictureImport[] = [];
    /** The work of this list that first took a picture, so the same pixels are saved once. */
    const taken = new Map<string, string>();
    const works: { decision: PdfReviewDecision; invNo: string }[] = [];
    for (const decision of saving) {
      const found = decision.pictures.flatMap((p) => decoded.get(`${p.page}:${p.index}`) ?? []);
      if (found.length === 0) continue;
      let existing = '';
      let twin = '';
      const fresh: { hash: string; picture: DecodedPicture }[] = [];
      const own: string[] = [];
      for (const picture of found) {
        const hash = pictureHash(picture);
        const record = known.find((r) => pixelHashesOf(r).includes(hash));
        if (record) existing = record.artworkInvNo;
        else if (taken.has(hash)) twin = taken.get(hash)!;
        else if (!own.includes(hash)) {
          fresh.push({ hash, picture });
          own.push(hash);
        }
      }
      if (fresh.length === 0) {
        result.alreadySaved += 1;
        works.push({ decision, invNo: existing || twin });
        continue;
      }
      // A work number of its own: the import must never match a title to one of the owner's works.
      const held = artworks.find((a) => a.artworkInvNo === existing);
      const artwork = pictureArtwork({
        ...decision.values,
        ...(held ? { title: held.title, year: held.year ?? '' } : {}),
        invNo: existing || generateArtworkInvNo(decision.values.year || null),
      });
      for (const hash of own) taken.set(hash, artwork.invNo);
      works.push({ decision, invNo: artwork.invNo });
      pictures.push(...fresh.map((f) => ({ ...f, artwork })));
      result.saved += 1;
    }
    if (pictures.length > 0) {
      await this.importPickedPictures(home, input.documentId, documentSha256, pictures);
    }

    const suggested = new Map(report.works.map((w) => [w.captionId, w.fields]));
    const captions = new Map(report.pages.flatMap((p) => p.blocks.map((b) => [b.id, b] as const)));
    const chosen = (decision: PdfReviewDecision) => ({
      page:
        captions.get(decision.id)?.page ??
        decision.pictures[0]?.page ??
        stored.items[decision.id]?.page ??
        1,
      caption: captions.get(decision.id)?.text ?? '',
      values: decision.values,
      pictures: decision.pictures.map((p) => (p.region ? { ...p, method: 'cv' as const } : p)),
      provenance: provenanceOf(suggested.get(decision.id) ?? [], decision.values),
    });
    for (const decision of decisions) {
      if (decision.action === 'ignore') {
        stored.items[decision.id] = { ...chosen(decision), status: 'ignored' };
        result.ignored += 1;
      } else if (
        decision.action === 'undecided' &&
        stored.items[decision.id]?.status === 'ignored'
      ) {
        delete stored.items[decision.id];
      }
    }
    for (const { decision, invNo } of works) {
      stored.items[decision.id] = { ...chosen(decision), status: 'saved', artworkInvNo: invNo };
    }
    writeStoredReview(home, stored);

    if (input.exhibition) {
      try {
        result.exhibition = await this.recordPdfExhibition(home, input, report, stored);
      } catch (err) {
        if (works.length === 0) throw err;
        console.warn('[TEKA] The exhibition of a PDF was not recorded:', err);
        throw new Error(
          'TEKA saved your choices and the accepted works, but could not record the exhibition. Open the PDF again and confirm the exhibition once more.',
          { cause: err },
        );
      }
    }
    return result;
  }

  /** The exhibition the PDF is about, with the works saved from it. Never a second record. */
  private async recordPdfExhibition(
    home: string,
    input: SavePdfReviewInput,
    report: PdfLayoutReport,
    stored: StoredReview,
  ): Promise<'created' | 'updated' | 'unchanged' | 'exists'> {
    // The exhibition store writes to the open vault, so it must still be the one the works went to.
    if (this.archiveRootRaw !== home || this.readOnly) {
      throw new Error('The open vault changed, so the exhibition was not recorded.');
    }
    const values = input.exhibition!;
    const title = values.title.trim();
    const saved = Object.values(stored.items).filter((i) => i.status === 'saved');
    const artworks = this.listArtworks();
    const attachments: ExhibitionAttachment[] = [
      ...new Set(saved.map((i) => i.artworkInvNo)),
    ].flatMap((invNo) => {
      const work = artworks.find((a) => a.artworkInvNo === invNo);
      return work
        ? [{ kind: 'work' as const, artworkInvNo: work.artworkInvNo, title: work.title }]
        : [];
    });
    const { exhibitions } = exhibitionStore.readExhibitions(home);
    const own = exhibitions.find((e) => e.record.eventId === stored.exhibition?.eventId);
    if (own) {
      const held = new Set(
        own.record.attachments.flatMap((a) => (a.kind === 'work' ? [a.artworkInvNo] : [])),
      );
      const added = attachments.filter((a) => a.kind === 'work' && !held.has(a.artworkInvNo));
      if (added.length === 0) return 'unchanged';
      // The store writes its own schema version over the one carried along.
      const { eventId, ...details } = own.record;
      await this.saveExhibition(
        eventId,
        { ...details, attachments: [...details.attachments, ...added] },
        own.revision,
      );
      return 'updated';
    }
    const same = exhibitions.some(
      (e) =>
        e.record.title.toLocaleLowerCase() === title.toLocaleLowerCase() &&
        e.record.startDate === values.startDate,
    );
    if (same) return 'exists';
    const page = report.exhibition.find((f) => f.field === 'exhibition')?.page ?? 1;
    const archives = this.listLinkedArchives();
    const last = values.endDate || values.startDate;
    const created = await this.createExhibition({
      ...emptyExhibitionDetails(),
      ...values,
      title,
      status: last && last < new Date().toISOString().slice(0, 10) ? 'past' : 'planned',
      artists: [...new Set(saved.flatMap((i) => i.values.artists))].map((name) => {
        const linked = archives.find((a) => a.name === name);
        return linked ? { name, archiveId: linked.archiveId } : { name };
      }),
      attachments: [
        ...attachments,
        pdfPageAttachment(home, await this.documentPath(input.documentId), page),
      ],
    });
    writeStoredReview(home, {
      ...stored,
      exhibition: { eventId: created.record.eventId, values: { ...values, title } },
    });
    return 'created';
  }

  /** Shows a linked archive read-only; `switchVault` goes back to an own vault. */
  async openLinkedArchive(archiveId: string): Promise<VaultSwitchResult> {
    const entry = this.listLinkedArchives().find((a) => a.archiveId === archiveId);
    if (!entry) throw new Error('That artist archive is not linked any more. Nothing was changed.');
    if (readVaultId(entry.path) !== entry.vaultId) {
      throw new Error(
        `The archive "${entry.name}" is no longer at ${entry.path}. Nothing was changed. Put the folder back, or remove the link and add it again.`,
      );
    }
    const summary = await this.openArchive(entry.path, { readOnly: true });
    if (this.linkedFrom) this.linkedFrom.archiveId = archiveId;
    return { state: this.getVaultState(), summary, identityStatus: this.getVaultIdentityStatus() };
  }

  /** A folder an own vault links to must never be opened or filled as if it were one's own. */
  private isLinkedVaultFolder(folder: string): boolean {
    const vaultId = readVaultId(folder);
    if (!vaultId) return false;
    const { vaults } = this.readVaultRegistry();
    if (vaults.some((v) => v.id === vaultId)) return false;
    const homes = [this.archivesHome(), ...vaults.map((v) => v.path)];
    return homes.some(
      (home) => home !== null && readLinkedArchives(home).some((a) => a.vaultId === vaultId),
    );
  }

  getVaultState(): VaultState {
    const { vaults, activeVaultId } = this.readVaultRegistry();
    const archives = this.listLinkedArchives();
    const viewing = this.readOnly ? this.linkedFrom?.archiveId : null;
    return {
      ...(archives.length > 0 ? { archives } : {}),
      ...(viewing ? { viewingArchiveId: viewing } : {}),
      vaults: vaults.map((vault) => ({
        ...toVaultEntry(vault),
        ...(isVaultMissing(vault) ? { missing: true as const } : {}),
      })),
      activeVaultId,
    };
  }

  /** What a folder is to the list of vaults; reads only. */
  checkVaultFolder(folderPath: string): VaultFolderCheck {
    const { status, vault } = this.matchVaultFolder(path.resolve(folderPath));
    return vault ? { status, vault: toVaultEntry(vault) } : { status };
  }

  /** Folders that hold this vault now, at or beside the places it was before; reads only. */
  findVault(vaultId: string): string[] {
    const vault = this.readVaultRegistry().vaults.find((v) => v.id === vaultId);
    return vault ? findVaultFolders(vault) : [];
  }

  private matchVaultFolder(folder: string): VaultFolderCheck<StoredVault> {
    return checkVaultFolder(this.readVaultRegistry().vaults, folder, (vaultId) =>
      readRecordedVaultRoot(
        resolveArchiveCachePaths(this.platform.getCacheBaseDir(), folder, {
          dataBaseDir: this.platform.getDataBaseDir(),
          vaultId,
        }),
      ),
    );
  }

  /** The list as stored. Its paths are where each vault was last seen, not proof that it is there. */
  private readVaultRegistry(): { vaults: StoredVault[]; activeVaultId: string | null } {
    const prefs = this.readPreferences();
    if (Array.isArray(prefs.vaults)) {
      const seen = new Set<string>();
      const vaults: StoredVault[] = [];
      for (const raw of prefs.vaults) {
        if (!raw || typeof raw.path !== 'string' || !raw.path.trim()) continue;
        const resolved = path.resolve(raw.path);
        const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : makeVaultId(resolved);
        if (seen.has(id)) continue;
        seen.add(id);
        const label =
          typeof raw.label === 'string' && raw.label.trim()
            ? raw.label.trim()
            : defaultVaultLabel(resolved);
        const artistName =
          typeof raw.artistName === 'string' && raw.artistName.trim()
            ? raw.artistName.trim()
            : null;
        const previousPaths = Array.isArray(raw.previousPaths)
          ? raw.previousPaths.filter((p) => typeof p === 'string' && path.isAbsolute(p))
          : [];
        vaults.push({
          id,
          path: resolved,
          label,
          artistName,
          ...(previousPaths.length > 0 ? { previousPaths } : {}),
        });
      }
      const activeVaultId =
        typeof prefs.activeVaultId === 'string' && vaults.some((v) => v.id === prefs.activeVaultId)
          ? prefs.activeVaultId
          : (vaults[0]?.id ?? null);
      return { vaults, activeVaultId };
    }

    // Additive, idempotent migration from legacy preferences.json with only lastArchivePath
    if (typeof prefs.lastArchivePath === 'string' && prefs.lastArchivePath.trim().length > 0) {
      const resolved = path.resolve(prefs.lastArchivePath);
      const id = makeVaultId(resolved);
      return {
        vaults: [
          {
            id,
            path: resolved,
            label: defaultVaultLabel(resolved),
            artistName: null,
          },
        ],
        activeVaultId: id,
      };
    }

    return { vaults: [], activeVaultId: null };
  }

  async addVault(input: AddVaultInput): Promise<VaultMutationResult> {
    const folder = path.resolve(input.path);
    // Read before the open, which already saves the new path as the last one.
    const listed = this.readVaultRegistry().vaults;
    const { status, vault: match } = this.matchVaultFolder(folder);
    if (status === 'not-a-vault' && input.requireVault) {
      throw new VaultFolderError(
        'NOT_A_VAULT',
        `This folder is not a TEKA vault, so nothing was changed: ${folder}`,
      );
    }
    if (status === 'copy' && !input.copy) {
      throw new VaultFolderError(
        'VAULT_COPY',
        `This folder is a copy of the vault at ${match!.path}. Choose whether to use it instead or as a separate vault.`,
      );
    }
    if (status === 'copy' && input.copy === 'separate') replaceVaultId(folder);
    const existing = status === 'copy' && input.copy === 'separate' ? undefined : match;
    const moved = status === 'moved' || (status === 'copy' && existing !== undefined);
    // The same folder reached through a link keeps the path the list already has.
    const target = existing && !moved ? existing.path : folder;

    // A vault that was found again goes on with its own history; D-76's boundary is for switching vaults.
    const historyMode =
      moved || (existing && this.archiveRootRaw === null)
        ? 'resume'
        : 'reset';
    // Open it first: if that fails, the previous vault stays open and preferences stay untouched.
    const summary = await this.openArchive(target, { historyMode });

    const keptLabel =
      existing && !(moved && existing.label === defaultVaultLabel(existing.path))
        ? existing.label
        : defaultVaultLabel(target);
    const previousPaths = existing ? previousPathsAfterMove(existing, target) : [];
    const vault: StoredVault = {
      id: this.requireOpenVaultUuid(),
      path: target,
      label: input.label?.trim() || keptLabel,
      artistName:
        input.artistName !== undefined
          ? input.artistName?.trim() || null
          : (existing?.artistName ?? null),
      ...(previousPaths.length > 0 ? { previousPaths } : {}),
    };
    this.rememberOpenVault(listed, vault, existing?.id ?? null);
    if (existing && moved) {
      this.writePreferences({
        exportDestinations: this.exportDestinationsAfterMove(existing.path, target),
      });
    }
    const historyCleared = this.openedElsewhere?.historyCleared ?? false;
    return {
      vault: toVaultEntry(vault),
      state: this.getVaultState(),
      summary,
      identityStatus: this.getVaultIdentityStatus(),
      ...(moved || historyCleared
        ? { relocated: { from: existing?.path ?? this.openedElsewhere!.from, historyCleared } }
        : {}),
    };
  }

  /** The id of the vault that has just been opened. */
  private requireOpenVaultUuid(): string {
    if (this.openVaultUuid === null) throw new Error(CLOSED_MESSAGE);
    return this.openVaultUuid;
  }

  /** Saves the open vault's entry in `vaults`, in place of the one with `replacedId`; one entry per id. */
  private rememberOpenVault(
    vaults: readonly StoredVault[],
    vault: StoredVault,
    replacedId: string | null,
  ): void {
    const next = vaults.some((v) => v.id === replacedId)
      ? vaults.map((v) => (v.id === replacedId ? vault : v))
      : [...vaults, vault];
    this.writePreferences({
      vaults: next.filter((v) => v === vault || v.id !== vault.id),
      activeVaultId: vault.id,
      lastArchivePath: vault.path,
    });
  }

  /** Remembered export folders inside a vault move with it. */
  private exportDestinationsAfterMove(from: string, to: string): Record<string, string> {
    return Object.fromEntries(
      Object.entries(this.getExportDestinations()).map(([key, dir]) => [
        key,
        dir === from || dir.startsWith(from + path.sep) ? to + dir.slice(from.length) : dir,
      ]),
    );
  }

  /**
   * Creates a vault inside `parentFolder`, named after its owner, and opens it. A folder that already
   * exists is refused, never reused or suffixed; any later failure removes the new folder and puts the
   * previous vault and preferences back. Throws `CreateVaultError`.
   */
  async createVault(input: CreateVaultInput): Promise<VaultMutationResult> {
    const name = normalizeVaultNameParts(input.name);
    const target = this.resolveNewVaultPath(input, name);
    const artistName =
      input.artistName?.trim() || (input.role === 'artist' ? vaultNameDisplay(name) : '');

    const previousRoot = this.archiveRootRaw;
    const previousId = this.openVaultUuid;
    const previousPreferences = {
      ...this.readVaultRegistry(),
      lastArchivePath: this.readPreferences().lastArchivePath ?? '',
    };

    try {
      // Not recursive: a folder that appeared since the check fails here instead of being adopted.
      fs.mkdirSync(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw vaultFolderExists(target);
      throw vaultCreateFailed(err);
    }
    try {
      const added = await this.addVault({ path: target, artistName });
      const identityStatus = this.completeFirstRunIdentity(
        { ...input, artistName },
        { nameParts: name, birthDate: input.birthDate },
      );
      return { ...added, identityStatus };
    } catch (err) {
      // Reopened only when it still is that vault: opening would give another folder an id.
      const reopens = previousRoot !== null && readVaultId(previousRoot) === previousId;
      await this.undoVaultCreation(target, reopens ? previousRoot : null, previousPreferences);
      throw vaultCreateFailed(err);
    }
  }

  /** Every refusal that can be decided before anything is written. */
  private resolveNewVaultPath(input: CreateVaultInput, name: VaultNameParts): string {
    const problem = vaultNameProblem(name);
    if (problem) throw new CreateVaultError(problem.code, problem.message);
    if (!isValidProfileRole(input.role)) {
      throw new CreateVaultError('ROLE_REQUIRED', ROLE_REQUIRED_MESSAGE);
    }
    if (input.birthDate !== undefined && !normalizeBirthDate(input.birthDate)) {
      throw new CreateVaultError('BIRTH_DATE_INVALID', 'Enter a real date of birth.');
    }
    try {
      if (input.mainLanguage !== undefined) requireLanguageTag(input.mainLanguage, 'mainLanguage');
      if (input.secondLanguage !== undefined && input.secondLanguage !== null) {
        requireLanguageTag(input.secondLanguage, 'secondLanguage');
      }
    } catch (err) {
      throw new CreateVaultError('LANGUAGE_INVALID', errorText(err), { cause: err });
    }
    // Not null: `vaultNameProblem` has refused a name without a folder name.
    const folderName = buildVaultFolderName(name, input.birthDate)!;

    let parent: string;
    let siblings: string[];
    try {
      if (!input.parentFolder.trim()) throw new Error('No folder was chosen.');
      parent = path.resolve(input.parentFolder);
      siblings = fs.readdirSync(parent);
    } catch (err) {
      throw new CreateVaultError(
        'PARENT_NOT_FOUND',
        `Cannot open the folder for the new vault: ${errorText(err)}`,
        { cause: err },
      );
    }
    const target = path.join(parent, folderName);
    const checked = validateDestinationPaths([target], { rootDir: parent });
    if (!checked.valid) throw new CreateVaultError('NAME_NOT_USABLE', checked.errors.join(' '));
    // Compared without case: the two spellings are one folder on macOS.
    const taken = siblings.find(
      (entry) => normalizePathNfc(entry).toLowerCase() === folderName.toLowerCase(),
    );
    if (taken !== undefined) throw vaultFolderExists(path.join(parent, taken));
    return target;
  }

  /** Best effort at every step, so one failure does not stop the rest of the undo. */
  private async undoVaultCreation(
    target: string,
    previousRoot: string | null,
    preferences: Partial<StoredPreferences>,
  ): Promise<void> {
    const attempt = async (step: string, run: () => unknown): Promise<void> => {
      try {
        await run();
      } catch (err) {
        console.warn(`[TEKA] Undoing vault creation: could not ${step}: ${errorText(err)}`);
      }
    };
    if (this.archiveRootRaw === target) {
      await attempt('close the new vault', () => this.closeArchive());
    }
    await attempt('remove the new folder', () => {
      // Only what TEKA wrote: a file somebody dropped in meanwhile stays, and so does its folder.
      const own = isVaultDirectoryEmpty(target) ? target : path.join(target, '.teka');
      fs.rmSync(own, { recursive: true, force: true });
    });
    if (previousRoot && this.archiveRootRaw !== previousRoot) {
      await attempt('reopen the previous vault', () => this.openArchive(previousRoot));
    }
    await attempt('restore preferences', () => this.writePreferences(preferences));
  }

  /**
   * Changes the name of the person the open vault belongs to. TEKA named the folder after them, so the
   * folder is renamed too, but only when the caller says so (`renameFolder`): links to the old path
   * break. A folder somebody renamed by hand keeps its name. Throws `SaveVaultNameError`.
   */
  async saveVaultName(
    input: SaveVaultNameInput,
  ): Promise<VaultMutationResult & { folder: VaultFolderOutcome }> {
    this.assertExpectedVaultId(input.expectedVaultId);
    const name = normalizeVaultNameParts(input.name);
    const problem = vaultNameProblem(name);
    if (problem) throw new SaveVaultNameError(problem.code, problem.message);
    await this.assertVaultWritable();

    const oldRoot = this.archiveRootRaw;
    const previous = this.readOpenVaultProfile();
    const openVaultId = this.getOpenVaultId();
    const entry = this.readVaultRegistry().vaults.find((v) => v.id === openVaultId);
    let summary = this.getSummary();
    if (!oldRoot || !previous?.nameParts || !entry || !summary) {
      throw new SaveVaultNameError(
        'VAULT_NOT_NAMED',
        'This vault was opened from an existing folder, so there is no name to change.',
      );
    }

    const { birthDate } = previous;
    const handNamed = !isVaultFolderNamedAfter(oldRoot, previous.nameParts, birthDate);
    // Not null: `vaultNameProblem` has refused a name without a folder name.
    const newRoot = handNamed
      ? oldRoot
      : path.join(path.dirname(oldRoot), buildVaultFolderName(name, birthDate)!);
    const moves = newRoot !== oldRoot;
    // Only a value that still says the old name follows; one the user typed is theirs.
    const oldName = vaultNameDisplay(previous.nameParts);
    const follow = (value: string): string =>
      value.trim() === oldName ? vaultNameDisplay(name) : value;
    const previousPaths = previousPathsAfterMove(entry, newRoot);
    const nextEntry: StoredVault = {
      id: entry.id,
      path: newRoot,
      label: entry.label === defaultVaultLabel(oldRoot) ? defaultVaultLabel(newRoot) : entry.label,
      artistName: entry.artistName ? follow(entry.artistName) : null,
      ...(previousPaths.length > 0 ? { previousPaths } : {}),
    };

    let historyCleared = false;
    if (moves) {
      this.assertVaultFolderCanMove(oldRoot, newRoot, input.renameFolder === true);
      summary = await this.moveOpenVaultFolder(oldRoot, nextEntry);
      historyCleared = this.openedElsewhere?.historyCleared ?? false;
    } else {
      this.updateVault(entry.id, { artistName: nextEntry.artistName });
    }
    const oldArtistName = this.readOpenArtistInfo()?.name;
    if (oldArtistName) this.followInArtistInfo({ artistName: follow(oldArtistName) });
    this.writeActiveVaultProfile({
      userProfile: { displayName: follow(previous.displayName), role: previous.role },
      artistProfile: {
        ...previous.artistProfile,
        artistName: follow(previous.artistProfile.artistName),
      },
      nameParts: name,
    });
    return {
      vault: toVaultEntry(nextEntry),
      state: this.getVaultState(),
      summary,
      identityStatus: this.getVaultIdentityStatus(),
      ...(moves ? { relocated: { from: oldRoot, historyCleared } } : {}),
      folder: handNamed ? 'kept-hand-named' : moves ? 'renamed' : 'unchanged',
    };
  }

  /** Every reason not to rename the vault folder, checked before anything is touched. */
  private assertVaultFolderCanMove(oldRoot: string, newRoot: string, confirmed: boolean): void {
    const folderName = path.basename(newRoot);
    const parent = path.dirname(newRoot);
    const checked = validateDestinationPaths([newRoot], { rootDir: parent });
    if (!checked.valid) throw new SaveVaultNameError('NAME_NOT_USABLE', checked.errors.join(' '));
    // Compared without case (one folder on macOS), except with itself: a name may change only its case.
    const taken = fs
      .readdirSync(parent)
      .find(
        (sibling) =>
          sibling !== path.basename(oldRoot) &&
          normalizePathNfc(sibling).toLowerCase() === folderName.toLowerCase(),
      );
    if (taken !== undefined) {
      throw new SaveVaultNameError(
        'VAULT_FOLDER_EXISTS',
        `A folder with this name already exists: ${path.join(parent, taken)}`,
      );
    }
    const busy =
      this.internalMutationDepth > 0 ||
      this.pendingMetadataCommands > 0 ||
      (this.txEngine?.listPendingRecoveryTransactions().length ?? 0) > 0 ||
      listSessions(path.join(oldRoot, 'imports')).some((session) => session.stage === 'commit');
    if (busy) {
      throw new SaveVaultNameError(
        'VAULT_BUSY',
        'TEKA has unfinished writing in this vault. Finish the import or recovery, then change the name.',
      );
    }
    if (!confirmed) {
      throw new SaveVaultNameError(
        'RENAME_NOT_CONFIRMED',
        `Changing the name renames the vault folder to ${folderName} and may break links to it.`,
        { folderName },
      );
    }
  }

  /**
   * Renames the open vault's folder and opens it at the new path. The index follows, because it is keyed
   * by the vault's own id, and so does undo, whose paths are relative to the vault (D-165).
   */
  private async moveOpenVaultFolder(oldRoot: string, next: StoredVault): Promise<ArchiveSummary> {
    const before = {
      ...this.readVaultRegistry(),
      lastArchivePath: oldRoot,
      exportDestinations: this.getExportDestinations(),
    };
    let moved = false;
    try {
      await this.closeArchive();
      fs.renameSync(oldRoot, next.path);
      moved = true;
      this.writePreferences({
        vaults: before.vaults.map((v) => (v.id === next.id ? next : v)),
        activeVaultId: next.id,
        lastArchivePath: next.path,
        exportDestinations: this.exportDestinationsAfterMove(oldRoot, next.path),
      });
      return await this.openArchive(next.path, { historyMode: 'resume' });
    } catch (err) {
      let undoFailure = '';
      try {
        if (moved) {
          await this.closeArchive();
          fs.renameSync(next.path, oldRoot);
        }
        this.writePreferences(before);
        await this.openArchive(oldRoot);
      } catch (undoErr) {
        undoFailure = ` Putting it back failed too: ${errorText(undoErr)}`;
      }
      throw new SaveVaultNameError(
        'RENAME_FAILED',
        `The vault folder could not be renamed: ${errorText(err)}${undoFailure}`,
        { cause: err },
      );
    }
  }

  async switchVault(vaultId: string): Promise<VaultSwitchResult> {
    const { vaults } = this.readVaultRegistry();
    const target = vaults.find((v) => v.id === vaultId);
    if (!target) {
      throw new Error(`Vault not found: ${vaultId}`);
    }
    // Opening gives a folder without an id a new one, so whatever is at the old place is left alone.
    if (fs.existsSync(target.path) && isVaultMissing(target)) {
      throw new VaultFolderError(
        'VAULT_MISSING',
        `The vault "${target.label}" is no longer at ${target.path}. Nothing was changed.`,
      );
    }

    const summary = await this.openArchive(target.path, { historyMode: 'reset' });
    this.rememberOpenVault(vaults, { ...target, id: this.requireOpenVaultUuid() }, target.id);
    return { state: this.getVaultState(), summary, identityStatus: this.getVaultIdentityStatus() };
  }

  updateVault(
    vaultId: string,
    patch: { label?: string; artistName?: string | null },
  ): VaultState {
    const currentState = this.readVaultRegistry();
    const nextVaults = currentState.vaults.map((v) => {
      if (v.id !== vaultId) return v;
      return {
        ...v,
        label: patch.label !== undefined ? patch.label.trim() || defaultVaultLabel(v.path) : v.label,
        artistName:
          patch.artistName !== undefined ? patch.artistName?.trim() || null : (v.artistName ?? null),
      };
    });
    this.writePreferences({
      vaults: nextVaults,
      activeVaultId: currentState.activeVaultId,
    });
    return this.getVaultState();
  }

  async removeVault(vaultId: string): Promise<VaultRemoveResult> {
    const currentState = this.readVaultRegistry();
    const nextVaults = currentState.vaults.filter((v) => v.id !== vaultId);
    const wasActive = currentState.activeVaultId === vaultId;

    if (!wasActive) {
      this.writePreferences({
        vaults: nextVaults,
        activeVaultId: currentState.activeVaultId,
      });
      return { state: this.getVaultState(), summary: this.getSummary(), identityStatus: this.getVaultIdentityStatus() };
    }

    if (this.internalMutationDepth > 0 || this.pendingMetadataCommands > 0) {
      throw new Error('TEKA is still saving, so the vault was not changed. Try again in a moment.');
    }
    await this.assertNoRecoveryLeftBehind();

    await this.closeArchive();
    const fallback = nextVaults.find((v) => !isVaultMissing(v));
    let summary: ArchiveSummary | null = null;
    if (fallback) {
      try {
        summary = await this.openArchive(fallback.path, { historyMode: 'reset' });
      } catch {
        summary = null;
      }
    }
    if (fallback && summary) {
      const opened = { ...fallback, id: this.requireOpenVaultUuid() };
      this.rememberOpenVault(nextVaults, opened, fallback.id);
    } else {
      this.writePreferences({ vaults: nextVaults, activeVaultId: null, lastArchivePath: '' });
    }
    return { state: this.getVaultState(), summary, identityStatus: this.getVaultIdentityStatus() };
  }

  /** D-143: the vault profile is the only source that tells a secondary title from a foreign one. */
  private readVaultSecondLanguage(): string | null {
    return this.readOpenVaultProfile()?.secondLanguage ?? null;
  }

  /** The open vault's profile; as last read while the folder is not there or is somebody else's. */
  private readOpenVaultProfile(): VaultProfile | null {
    const root = this.archiveRootRaw;
    if (root === null) return null;
    const linked = this.guard === null || this.guard.link.state === 'ok';
    if (!linked || (this.lastVaultProfile && !fs.existsSync(vaultStatePath(root)))) {
      return this.lastVaultProfile;
    }
    this.lastVaultProfile = readVaultProfile(root, DEFAULT_ARTIST_PROFILE);
    return this.lastVaultProfile;
  }

  private readGlobalUserProfile(): UserProfile {
    return normalizeUserProfile(
      this.readPreferences().userProfile as Partial<UserProfile> | undefined,
    );
  }

  private writeActiveVaultProfile(patch: {
    userProfile?: UserProfile;
    artistProfile?: ArtistProfile;
    languages?: VaultLanguages;
    nameParts?: VaultNameParts;
    birthDate?: string;
  }): VaultProfile | null {
    if (!this.archiveRootRaw) return null;
    this.guard?.assertWritableSync();
    // Refuses a profile that is there but cannot be read: defaults would replace what it holds.
    readJsonObjectForUpdate(vaultProfilePath(this.archiveRootRaw));
    const existing = this.readOpenVaultProfile();
    const user = patch.userProfile ?? (existing ? { displayName: existing.displayName, role: existing.role } : this.readGlobalUserProfile());
    const artistProfile: ArtistProfile = patch.artistProfile
      ? patch.artistProfile
      : existing
        ? existing.artistProfile
        : isVaultDirectoryEmpty(this.archiveRootRaw)
          ? {
              ...DEFAULT_ARTIST_PROFILE,
              artistName:
                user.role === 'artist' && !isDefaultUserDisplayName(user.displayName)
                  ? user.displayName.trim()
                  : '',
            }
          : { ...DEFAULT_ARTIST_PROFILE, ...(this.readPreferences().artistProfile ?? {}) };
    const languages: VaultLanguages = patch.languages
      ? { mainLanguage: patch.languages.mainLanguage, secondLanguage: patch.languages.secondLanguage }
      : {
          mainLanguage: existing?.mainLanguage ?? DEFAULT_MAIN_LANGUAGE,
          secondLanguage: existing?.secondLanguage ?? null,
        };
    return writeVaultProfile(this.archiveRootRaw, {
      schemaVersion: VAULT_PROFILE_SCHEMA_VERSION, displayName: user.displayName, role: user.role,
      // D-143: every profile save preserves the vault's languages; only Settings changes them.
      mainLanguage: languages.mainLanguage,
      secondLanguage: languages.secondLanguage,
      artistProfile, nameParts: patch.nameParts ?? existing?.nameParts,
      birthDate: patch.birthDate ?? existing?.birthDate, initializedAt: existing?.initializedAt,
    }, DEFAULT_ARTIST_PROFILE);
  }

  getVaultIdentityStatus(vaultRootOverride?: string): VaultIdentityStatus {
    // A folder that is not there has no profile either; that is no reason to ask who the artist is.
    if (!vaultRootOverride && this.lastIdentityStatus && this.guard && this.guard.link.state !== 'ok') {
      return this.lastIdentityStatus;
    }
    const status = computeVaultIdentityStatus(vaultRootOverride ? path.resolve(vaultRootOverride) : this.archiveRootRaw, this.readGlobalUserProfile(), DEFAULT_ARTIST_PROFILE);
    // Looking at an archive never asks who its artist is.
    if (this.readOnly && !vaultRootOverride) status.needsFirstRunIdentity = false;
    if (!vaultRootOverride) this.lastIdentityStatus = status;
    return status;
  }

  completeFirstRunIdentity(
    input: CompleteFirstRunIdentityInput,
    person: { nameParts?: VaultNameParts; birthDate?: string } = {},
  ): VaultIdentityStatus {
    const validated = validateFirstRunIdentity(input);
    if (!validated.ok) throw new Error(validated.error);
    if (!this.archiveRootRaw) throw new Error('Open a vault before setting its identity.');
    const existing = this.readOpenVaultProfile();
    const baseArtist: ArtistProfile = existing ? existing.artistProfile : { ...DEFAULT_ARTIST_PROFILE };
    let artistProfile: ArtistProfile = baseArtist;
    const defaults = validated.archiveDefaults;
    if (defaults) {
      const nextArtist: ArtistProfile = { ...baseArtist };
      if (defaults.artistName !== undefined) {
        const clean = isDefaultUserDisplayName(defaults.artistName) ? '' : defaults.artistName;
        if (clean) nextArtist.artistName = clean;
      }
      if (defaults.defaultTypes !== undefined) {
        nextArtist.defaultTypes = deduplicateMultiValues(defaults.defaultTypes)
          .map((t) => normalizeArtworkTypeValue(t))
          .filter(Boolean);
      }
      if (defaults.defaultMedia !== undefined || defaults.defaultMedium !== undefined) {
        const rawMedia =
          defaults.defaultMedia !== undefined
            ? deduplicateMultiValues(defaults.defaultMedia)
            : parseMultiValueString(defaults.defaultMedium ?? '');
        const defaultMediumParts = mergeMediumParts(parseMediumParts(rawMedia.join('; ')));
        const renderedDefaultMedium = renderMediumParts(defaultMediumParts);
        nextArtist.defaultMedium = renderedDefaultMedium || rawMedia[0] || '';
        nextArtist.defaultMedia = renderedDefaultMedium ? [renderedDefaultMedium] : rawMedia;
        nextArtist.defaultMediumParts = defaultMediumParts;
      }
      if (defaults.defaultCity !== undefined) nextArtist.defaultCity = defaults.defaultCity;
      if (defaults.defaultCountry !== undefined) nextArtist.defaultCountry = defaults.defaultCountry;
      if (defaults.defaultCopyright !== undefined) nextArtist.defaultCopyright = defaults.defaultCopyright;
      if (defaults.defaultCreditLine !== undefined) {
        nextArtist.defaultCreditLine = defaults.defaultCreditLine;
        nextArtist.defaultCreditTemplate = defaults.defaultCreditLine;
      }
      if (defaults.defaultPhotographer !== undefined) nextArtist.defaultPhotographer = defaults.defaultPhotographer;
      if (defaults.representedGalleries !== undefined) {
        nextArtist.representedGalleries = normalizeRepresentedGalleries(defaults.representedGalleries);
      } else {
        nextArtist.representedGalleries = normalizeRepresentedGalleries(baseArtist.representedGalleries);
      }
      artistProfile = nextArtist;
      this.followInArtistInfo({
        artistName: defaults.artistName || undefined,
        representedGalleries: defaults.representedGalleries,
      });
    }
    this.writeActiveVaultProfile({
      userProfile: validated.profile,
      artistProfile,
      ...person,
      // D-143: first run is where the vault's two title languages are chosen.
      ...(input.mainLanguage !== undefined || input.secondLanguage !== undefined
        ? {
            languages: {
              mainLanguage: input.mainLanguage ?? existing?.mainLanguage ?? DEFAULT_MAIN_LANGUAGE,
              secondLanguage:
                input.secondLanguage !== undefined
                  ? input.secondLanguage
                  : (existing?.secondLanguage ?? null),
            },
          }
        : {}),
    });
    if (input.accent !== undefined) {
      try {
        writeVaultAccent(this.archiveRootRaw, normalizeAccent(input.accent));
      } catch (err) {
        // A colour is not worth refusing the whole identity over; it can be chosen again in Settings.
        console.warn('[TEKA] The accent colour was not saved:', err);
      }
    }
    if (
      defaults &&
      (defaults.defaultMedia !== undefined ||
        defaults.defaultMedium !== undefined ||
        defaults.defaultTypes !== undefined ||
        defaults.defaultCreditLine !== undefined)
    ) {
      const vocabPatch: Partial<VaultDefaults> = {};
      if (defaults.defaultMedia !== undefined || defaults.defaultMedium !== undefined) {
        vocabPatch.defaultMedia = artistProfile.defaultMedia ?? [];
      }
      if (defaults.defaultTypes !== undefined) {
        vocabPatch.defaultTypes = artistProfile.defaultTypes ?? [];
      }
      if (defaults.defaultCreditLine !== undefined) {
        vocabPatch.creditTemplate = artistProfile.defaultCreditLine ?? '';
      }
      this.vocabulary.setDefaults(vocabPatch);
    }
    return this.getVaultIdentityStatus();
  }

  /** D-143: the active vault's title languages (main drives names, second is display-only). */
  getVaultLanguages(): VaultLanguages {
    const vp = this.readOpenVaultProfile();
    if (vp) return { mainLanguage: vp.mainLanguage, secondLanguage: vp.secondLanguage };
    return { mainLanguage: DEFAULT_MAIN_LANGUAGE, secondLanguage: null };
  }

  /** The open vault's accent colour; `null` is black and white. */
  getVaultAccent(): string | null {
    return this.archiveRootRaw ? readVaultAccent(this.archiveRootRaw) : null;
  }

  saveVaultAccent(accent: string | null, expectedVaultId?: string | null): string | null {
    this.assertExpectedVaultId(expectedVaultId);
    if (!this.archiveRootRaw) throw new Error('Open a vault before choosing its colour.');
    const chosen = normalizeAccent(accent);
    if (accent !== null && !chosen) throw new Error('TEKA cannot use that as a colour.');
    this.guard?.assertWritableSync();
    writeVaultAccent(this.archiveRootRaw, chosen);
    return chosen;
  }

  getOpenVaultId(): string | null {
    const root = this.archiveRootRaw;
    const uuid = this.openVaultUuid;
    if (root === null || uuid === null) return null;
    const { vaults } = this.readVaultRegistry();
    if (vaults.some((v) => v.id === uuid)) return uuid;
    // Opened directly, without the list: an entry with a path-derived id may still stand for it.
    return vaults.find((v) => !isVaultId(v.id) && isSamePath(v.path, root))?.id ?? uuid;
  }

  private assertExpectedVaultId(expectedVaultId?: string | null): void {
    if (expectedVaultId === undefined) return;
    const openVaultId = this.getOpenVaultId();
    if (expectedVaultId !== openVaultId) {
      throw new Error(
        `Cannot save vault settings: expected active vault "${expectedVaultId ?? 'none'}", but open vault is "${openVaultId ?? 'none'}".`,
      );
    }
  }

  saveVaultLanguages(
    languages: VaultLanguages,
    expectedVaultId?: string | null,
  ): VaultLanguages {
    this.assertExpectedVaultId(expectedVaultId);
    if (!this.archiveRootRaw) throw new Error('Open a vault before setting its languages.');
    // `writeVaultProfile` validates both tags and refuses an invalid one instead of storing it.
    const written = this.writeActiveVaultProfile({
      languages: {
        mainLanguage: languages.mainLanguage,
        secondLanguage: languages.secondLanguage,
      },
    });
    if (!written) throw new Error('Open a vault before setting its languages.');
    return { mainLanguage: written.mainLanguage, secondLanguage: written.secondLanguage };
  }

  getUserProfile(): UserProfile {
    const vp = this.readOpenVaultProfile();
    return vp ? { displayName: vp.displayName, role: vp.role } : this.readGlobalUserProfile();
  }

  saveUserProfile(profile: UserProfile): UserProfile {
    const normalized = normalizeUserProfile(profile);
    if (this.archiveRootRaw) {
      this.writeActiveVaultProfile({ userProfile: normalized });
      return normalized;
    }
    this.writePreferences({ userProfile: normalized });
    return normalized;
  }

  getExportDestinations(): Record<string, string> {
    const raw = this.readPreferences().exportDestinations;
    if (!raw || typeof raw !== 'object') return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof k === 'string' && k.trim() && typeof v === 'string' && v.trim()) {
        out[k.trim()] = v.trim();
      }
    }
    return out;
  }

  saveExportDestination(exportType: string, folderPath: string): Record<string, string> {
    const key = exportType.trim();
    const cleanDir = folderPath.trim();
    if (!key) return this.getExportDestinations();
    const next = this.getExportDestinations();
    if (cleanDir) {
      next[key] = path.resolve(cleanDir);
    } else {
      delete next[key];
    }
    this.writePreferences({ exportDestinations: next });
    return next;
  }

  /**
   * Ensures exports never write inside the active vault's artwork folders.
   * Allowed destinations: `<activeVaultRoot>/_exports/...` or any path outside the active vault.
   */
  private assertSafeExportDestination(destinationPath: string): void {
    if (!this.archiveRootNfc) return;
    const resolvedNfc = normalizePathNfc(path.resolve(destinationPath));
    const vaultRoot = this.archiveRootNfc;
    const vaultPrefix = vaultRoot.endsWith(path.sep) ? vaultRoot : `${vaultRoot}${path.sep}`;
    const isInsideVault = resolvedNfc === vaultRoot || resolvedNfc.startsWith(vaultPrefix);
    if (!isInsideVault) return;

    const exportsRoot = normalizePathNfc(path.join(vaultRoot, '_exports'));
    const exportsPrefix = exportsRoot.endsWith(path.sep)
      ? exportsRoot
      : `${exportsRoot}${path.sep}`;
    const isInsideExports =
      resolvedNfc === exportsRoot || resolvedNfc.startsWith(exportsPrefix);
    if (!isInsideExports) {
      throw new Error(
        `Export destination cannot be inside the vault's artwork folders (${resolvedNfc}). Choose "${exportsRoot}" or a folder outside the vault.`,
      );
    }
    this.guard?.assertWritableSync();
  }

  private getPreferredCountry(): string | null {
    const profileCountry = this.getArtistProfile().defaultCountry?.trim();
    if (profileCountry) return profileCountry;

    if (!this.db) return null;
    const counts = new Map<string, number>();
    for (const ev of this.db.getAllEventRows()) {
      const c = ev.country?.trim();
      if (!c) continue;
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    let best: string | null = null;
    let bestCount = 0;
    for (const [country, cnt] of counts.entries()) {
      if (cnt > bestCount) {
        best = country;
        bestCount = cnt;
      }
    }
    return best;
  }

  searchCities(query: string, limit = 10): CitySuggestion[] {
    if (limit <= 0) return [];
    const qNorm = normalizeGeoText(query);

    const preferredCountry = this.getPreferredCountry();
    const archiveCities = this.getSummary()?.cities ?? [];
    const results: CitySuggestion[] = [];
    const seen = new Set<string>();

    const addCandidate = (item: CitySuggestion) => {
      const key = `${normalizeGeoText(item.city)}::${item.countryCode}`;
      if (seen.has(key)) return;
      seen.add(key);
      results.push(item);
    };

    if (!qNorm) {
      for (const city of archiveCities) {
        const derived = countryForCity(city, preferredCountry);
        const geoMatch = searchGazetteerCities(city, 1)[0];
        addCandidate({
          city,
          countryCode: derived.countryCode ?? '',
          countryName: derived.countryName ?? '',
          lat: geoMatch?.lat ?? 0,
          lon: geoMatch?.lon ?? 0,
          population: geoMatch?.population ?? 0,
          source: 'archive',
        });
        if (results.length >= limit) return results;
      }
      const defaultHubs = [
        'Warsaw',
        'Kraków',
        'Berlin',
        'London',
        'Paris',
        'New York',
        'Vienna',
        'Zurich',
      ];
      for (const hub of defaultHubs) {
        const hit = searchGazetteerCities(hub, 1)[0];
        if (hit) addCandidate({ ...hit, source: 'gazetteer' });
        if (results.length >= limit) break;
      }
      return results.slice(0, limit);
    }

    const matchedArchive = archiveCities
      .map((city) => ({ city, norm: normalizeGeoText(city) }))
      .filter((c) => c.norm.includes(qNorm))
      .sort((a, b) => {
        const aPref = a.norm.startsWith(qNorm) ? 0 : 1;
        const bPref = b.norm.startsWith(qNorm) ? 0 : 1;
        if (aPref !== bPref) return aPref - bPref;
        return a.city.localeCompare(b.city);
      });

    for (const item of matchedArchive) {
      const derived = countryForCity(item.city, preferredCountry);
      const geoMatch = searchGazetteerCities(item.city, 1)[0];
      addCandidate({
        city: item.city,
        countryCode: derived.countryCode ?? '',
        countryName: derived.countryName ?? '',
        lat: geoMatch?.lat ?? 0,
        lon: geoMatch?.lon ?? 0,
        population: geoMatch?.population ?? 0,
        source: 'archive',
      });
      if (results.length >= limit) return results;
    }

    const geoHits = searchGazetteerCities(query, limit * 2);
    for (const hit of geoHits) {
      addCandidate({ ...hit, source: 'gazetteer' });
      if (results.length >= limit) break;
    }

    return results.slice(0, limit);
  }

  deriveCountryForCity(cityName: string): CountryDerivationResult {
    return countryForCity(cityName, this.getPreferredCountry());
  }

  getArchiveFieldSuggestions(): ArchiveFieldSuggestions {
    if (!this.db) {
      return {
        people: [],
        venues: [],
        cities: [],
        countries: [],
        curators: [],
        photographers: [],
        credits: [],
        eventNames: [],
        mediums: [],
      };
    }
    return this.db.getArchiveSuggestionPool();
  }

  searchPeople(query: string, limit = 8): string[] {
    if (!this.db) return [];
    const pool = this.db.getArchiveSuggestionPool().people;
    return matchPeopleSuggestions(query, pool, limit);
  }

  suggestField(field: SuggestField, query: string, limit = 10): FieldSuggestion[] {
    const pool = this.db ? this.db.getArchiveSuggestionPool() : null;
    let extraArchive: string[] = [];
    if (pool) {
      switch (field) {
        case 'medium':
          extraArchive = pool.mediums;
          break;
        case 'artwork_type':
          extraArchive = pool.artworkTypes ?? [];
          break;
        case 'view_kind':
          extraArchive = pool.viewKinds ?? [];
          break;
        case 'venue':
          extraArchive = pool.venues;
          break;
        case 'curator':
          extraArchive = pool.curators;
          break;
        case 'city':
          extraArchive = pool.cities;
          break;
        case 'country':
          extraArchive = pool.countries;
          break;
        case 'photographer':
          extraArchive = pool.photographers;
          break;
        case 'person':
          extraArchive = pool.people;
          break;
        case 'work_title':
          extraArchive = [
            ...this.listArtworks().map((a) => a.title),
            ...(pool.workTitles ?? []),
          ];
          break;
        default:
          extraArchive = [];
          break;
      }
    }
    return this.vocabulary.suggest(field, query, limit, extraArchive);
  }

  recordSessionSuggestion(field: SuggestField, value: string): void {
    this.vocabulary.recordSessionValue(field, value);
  }

  async flushVaultVocabulary(): Promise<boolean> {
    return this.vocabulary.flush();
  }

  getArtistProfile(): ArtistProfile {
    const vp = this.readOpenVaultProfile();
    const stored = vp ? vp.artistProfile : this.readPreferences().artistProfile;
    const merged = { ...DEFAULT_ARTIST_PROFILE, ...(stored ?? {}) };
    const userProfile = this.getUserProfile();
    // Under the artist role the signed-in person is the artist; the profile field stays editable,
    // but the cosmetic `TEKA` display-name placeholder is never synthesized as an artist name.
    // `artist.json` owns the name and galleries; the profile's copy is what older versions read.
    const artistInfo = this.readOpenArtistInfo();
    const effectiveArtistName = resolveCreditArtistName({
      artistName: artistInfo?.name || stored?.artistName,
      displayName: userProfile.role === 'artist' ? userProfile.displayName : '',
    });
    const defaultMedia = Array.isArray(stored?.defaultMedia)
      ? deduplicateMultiValues(stored.defaultMedia)
      : stored?.defaultMedium !== undefined
        ? parseMultiValueString(stored.defaultMedium)
        : [...(DEFAULT_ARTIST_PROFILE.defaultMedia ?? [])];
    const defaultMediumParts = mergeMediumParts(
      Array.isArray(stored?.defaultMediumParts) && stored.defaultMediumParts.length > 0
        ? stored.defaultMediumParts
        : parseMediumParts(defaultMedia.join('; ')),
    );
    const renderedStoredMedium = renderMediumParts(defaultMediumParts);
    const defaultTypes = Array.isArray(stored?.defaultTypes)
      ? deduplicateMultiValues(stored.defaultTypes)
          .map((t) => normalizeArtworkTypeValue(t))
          .filter(Boolean)
      : [...(DEFAULT_ARTIST_PROFILE.defaultTypes ?? [])];
    const creditFields = migrateProfileCreditFields(stored);
    if (stored && creditFields.migratedFromLegacy) {
      const migratedArtist = { ...stored, defaultPhotographer: creditFields.defaultPhotographer, defaultCreditLine: creditFields.defaultCreditLine };
      if (vp && this.archiveRootRaw) {
        // This is a read: it answers without a vault folder too, and migrates another time.
        if (this.isVaultWritable()) this.writeActiveVaultProfile({ artistProfile: migratedArtist });
      } else this.writePreferences({ artistProfile: migratedArtist });
    }
    return {
      ...merged,
      artistName: effectiveArtistName,
      defaultMedium: renderedStoredMedium || defaultMedia[0] || '',
      defaultMedia: renderedStoredMedium ? [renderedStoredMedium] : defaultMedia,
      defaultMediumParts,
      defaultTypes,
      defaultPhotographer: creditFields.defaultPhotographer,
      defaultCreditLine: creditFields.defaultCreditLine,
      defaultCreditTemplate: creditFields.defaultCreditLine,
      representedGalleries: normalizeRepresentedGalleries(
        artistInfo ? orderedGalleries(artistInfo).map((g) => g.name) : stored?.representedGalleries,
      ),
    };
  }

  /** The open vault's `artist.json`; null when it has none, or it cannot be read right now. */
  private readOpenArtistInfo(): ArtistInfo | null {
    if (!this.archiveRootRaw) return null;
    try {
      return readArtistInfo(this.archiveRootRaw)?.info ?? null;
    } catch {
      return null;
    }
  }

  /** Carries a name or gallery change made through the artist defaults into `artist.json`, if there is one. */
  private followInArtistInfo(next: { artistName?: string; representedGalleries?: string[] }): void {
    const info = this.readOpenArtistInfo();
    if (!info || !this.archiveRootRaw) return;
    const before = this.getArtistProfile();
    const name = next.artistName?.trim();
    const renamed = name !== undefined && name !== before.artistName;
    const key = (names: string[]) => names.map((n) => n.toLowerCase()).sort().join('\n');
    const names = next.representedGalleries && normalizeRepresentedGalleries(next.representedGalleries);
    const regalleried = names !== undefined && key(names) !== key(before.representedGalleries ?? []);
    if (!renamed && !regalleried) return;
    this.guard?.assertWritableSync();
    writeArtistInfo(this.archiveRootRaw, {
      ...info,
      ...(renamed ? { name } : {}),
      ...(regalleried ? { galleries: galleriesFromNames(names, info.galleries) } : {}),
    });
  }

  /** The artist's profile for Me, Portfolio and other publishers. Reading never writes. */
  getArtistInfo(): ArtistInfoDocument {
    const root = this.archiveRootRaw;
    if (!root) throw new Error('Open a vault to see the artist profile.');
    const stored = readArtistInfo(root);
    const vp = this.readOpenVaultProfile();
    const { mainLanguage, secondLanguage } = this.getVaultLanguages();
    const info = stored?.info ?? artistInfoFromProfile(this.getArtistProfile());
    let portraitAvailable = false;
    if (info.portrait?.relativePath) {
      const resolved = resolveArtistPortraitPath(root, info.portrait.relativePath);
      if (resolved) {
        try {
          portraitAvailable = fs.statSync(resolved).isFile();
        } catch {
          portraitAvailable = false;
        }
      }
    }
    return {
      info,
      revision: stored?.revision ?? '',
      languages: [mainLanguage, secondLanguage ?? (mainLanguage === 'pl' ? 'en' : 'pl')],
      vaultBirthDate: vp?.birthDate ?? null,
      portraitAvailable,
    };
  }

  async setArtistPortraitFromDisk(
    sourceFilePath: string,
    expectedRevision?: string,
    expectedVaultId?: string | null,
  ): Promise<ArtistPortraitActionResult> {
    // Serialize with other metadata commands so a vault switch cannot interleave with
    // the awaited image processing below.
    return this.enqueueMetadataCommand(() =>
      this.setArtistPortraitFromDiskInner(sourceFilePath, expectedRevision, expectedVaultId),
    );
  }

  private async setArtistPortraitFromDiskInner(
    sourceFilePath: string,
    expectedRevision?: string,
    expectedVaultId?: string | null,
  ): Promise<ArtistPortraitActionResult> {
    this.assertExpectedVaultId(expectedVaultId);
    const root = this.archiveRootRaw;
    if (!root) {
      return {
        ok: false,
        reason: 'VAULT_CLOSED',
        message: 'Open a vault before choosing a portrait.',
      };
    }
    this.guard?.assertWritableSync();

    let stored: ReturnType<typeof readArtistInfo>;
    try {
      stored = readArtistInfo(root);
    } catch (err) {
      return {
        ok: false,
        reason: 'UNREADABLE_PROFILE',
        message: err instanceof Error ? err.message : 'TEKA could not read your artist profile.',
      };
    }
    if (expectedRevision !== undefined && expectedRevision !== (stored?.revision ?? '')) {
      return {
        ok: false,
        reason: 'CHANGED_ELSEWHERE',
        message:
          'Your artist profile changed outside this window, so TEKA did not save over it. ' +
          'Copy anything you want to keep, choose Cancel, then edit again.',
      };
    }

    // Resolve the base profile before the first await, from this vault's stored profile.
    const baseInfo = stored?.info ?? artistInfoFromProfile(this.getArtistProfile());
    const baseName = path.basename(sourceFilePath);
    let stat;
    try {
      stat = await this.platform.statEntry(sourceFilePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      return {
        ok: false,
        reason: code === 'ENOENT' ? 'SOURCE_NOT_FOUND' : 'UNREADABLE_IMAGE',
        message:
          code === 'ENOENT'
            ? `Could not find “${baseName}”. Choose another picture and try again.`
            : `Could not open “${baseName}”. Choose another picture and try again.`,
      };
    }
    if (!stat.isFile) {
      return {
        ok: false,
        reason: 'UNREADABLE_IMAGE',
        message: `“${baseName}” is not an image file. Choose a JPEG, PNG, TIFF, WebP, or HEIC picture and try again.`,
      };
    }
    if (stat.isDataless) {
      return {
        ok: false,
        reason: 'CLOUD_ONLY',
        message: `${onlyInDriveMessage(baseName)} ${ONLY_IN_DRIVE_NEXT_STEP}`,
      };
    }

    const tekaDir = path.join(path.resolve(root), '.teka');
    ensureDirInVault(root, tekaDir);
    const ext = path.extname(sourceFilePath).toLowerCase();
    let processed: { tmpPath: string; imageDataHash: string };
    try {
      processed = await processArtistPortraitToTemp(sourceFilePath, tekaDir, {
        isRaw: RAW_EXTENSIONS.has(ext),
        exiftool: this.exiftool,
      });
    } catch (err) {
      if (err instanceof ArtistPortraitError) {
        return { ok: false, reason: err.code, message: err.message };
      }
      return {
        ok: false,
        reason: 'UNREADABLE_IMAGE',
        message: `TEKA could not read “${baseName}” as an image. Choose a JPEG, PNG, TIFF, WebP, or HEIC picture and try again.`,
      };
    }

    if (this.archiveRootRaw !== root) {
      await fs.promises.rm(processed.tmpPath, { force: true }).catch(() => undefined);
      return {
        ok: false,
        reason: 'VAULT_CLOSED',
        message: 'The vault changed before the portrait could be saved. Choose the portrait again.',
      };
    }
    try {
      this.assertExpectedVaultId(expectedVaultId);
      this.guard?.assertWritableSync();
    } catch (err) {
      await fs.promises.rm(processed.tmpPath, { force: true }).catch(() => undefined);
      return {
        ok: false,
        reason: 'VAULT_CLOSED',
        message:
          err instanceof Error
            ? err.message
            : 'The vault is no longer writable. Choose the portrait again.',
      };
    }

    let previousBytes: Buffer | null;
    try {
      previousBytes = commitArtistPortraitFile(root, processed.tmpPath);
    } catch (err) {
      await fs.promises.rm(processed.tmpPath, { force: true }).catch(() => undefined);
      return {
        ok: false,
        reason: 'UNREADABLE_IMAGE',
        message:
          err instanceof Error
            ? err.message
            : 'TEKA could not save your portrait picture. Check free space and try again.',
      };
    }

    try {
      writeArtistInfo(
        root,
        {
          ...baseInfo,
          portrait: {
            relativePath: ARTIST_PORTRAIT_RELATIVE_PATH,
            imageDataHash: processed.imageDataHash,
          },
        },
        expectedRevision,
      );
    } catch (err) {
      restoreOrRemoveArtistPortraitFile(root, previousBytes);
      const message = err instanceof Error ? err.message : 'TEKA could not update your artist profile.';
      return {
        ok: false,
        reason: /changed outside/i.test(message) ? 'CHANGED_ELSEWHERE' : 'UNREADABLE_PROFILE',
        message,
      };
    }

    return { ok: true, doc: this.getArtistInfo() };
  }

  removeArtistPortrait(
    expectedRevision?: string,
    expectedVaultId?: string | null,
  ): ArtistPortraitActionResult {
    this.assertExpectedVaultId(expectedVaultId);
    const root = this.archiveRootRaw;
    if (!root) {
      return {
        ok: false,
        reason: 'VAULT_CLOSED',
        message: 'Open a vault before removing a portrait.',
      };
    }
    this.guard?.assertWritableSync();

    let stored: ReturnType<typeof readArtistInfo>;
    try {
      stored = readArtistInfo(root);
    } catch (err) {
      return {
        ok: false,
        reason: 'UNREADABLE_PROFILE',
        message: err instanceof Error ? err.message : 'TEKA could not read your artist profile.',
      };
    }
    if (expectedRevision !== undefined && expectedRevision !== (stored?.revision ?? '')) {
      return {
        ok: false,
        reason: 'CHANGED_ELSEWHERE',
        message:
          'Your artist profile changed outside this window, so TEKA did not save over it. ' +
          'Copy anything you want to keep, choose Cancel, then edit again.',
      };
    }
    if (!stored?.info.portrait) {
      return { ok: true, doc: this.getArtistInfo() };
    }

    const previousRelativePath = stored.info.portrait.relativePath;
    try {
      writeArtistInfo(root, { ...stored.info, portrait: null }, expectedRevision);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'TEKA could not update your artist profile.';
      return {
        ok: false,
        reason: /changed outside/i.test(message) ? 'CHANGED_ELSEWHERE' : 'UNREADABLE_PROFILE',
        message,
      };
    }

    try {
      removeStoredArtistPortraitFile(root, previousRelativePath);
    } catch (err) {
      console.warn('[teka] portrait removed from profile but file cleanup failed:', err);
    }
    return { ok: true, doc: this.getArtistInfo() };
  }

  saveArtistInfo(
    info: ArtistInfo,
    expectedRevision?: string,
    expectedVaultId?: string | null,
  ): ArtistInfoDocument {
    this.assertExpectedVaultId(expectedVaultId);
    const root = this.archiveRootRaw;
    if (!root) throw new Error('Open a vault before saving the artist profile.');
    this.guard?.assertWritableSync();
    // Both files are checked before either is written.
    readJsonObjectForUpdate(vaultProfilePath(root));
    const base: ArtistProfile = this.readOpenVaultProfile()?.artistProfile ?? {
      ...DEFAULT_ARTIST_PROFILE,
      ...(this.readPreferences().artistProfile ?? {}),
    };
    const saved = writeArtistInfo(root, info, expectedRevision).info;
    this.writeActiveVaultProfile({
      artistProfile: {
        ...base,
        artistName: saved.name,
        representedGalleries: orderedGalleries(saved).map((g) => g.name),
      },
    });
    const vaultId = this.getOpenVaultId();
    if (vaultId && this.readVaultRegistry().vaults.some((v) => v.id === vaultId)) {
      this.updateVault(vaultId, { artistName: saved.name || null });
    }
    return this.getArtistInfo();
  }

  saveArtistProfile(
    profile: ArtistProfile,
    expectedVaultId?: string | null,
  ): ArtistProfile {
    this.assertExpectedVaultId(expectedVaultId);
    // A caller that leaves the name or galleries out keeps them: they are edited under Me.
    const current = this.getArtistProfile();
    const artistName = profile.artistName ?? current.artistName;
    const representedGalleries = profile.representedGalleries ?? current.representedGalleries;
    this.followInArtistInfo({ artistName, representedGalleries });
    const defaultMedia = Array.isArray(profile.defaultMedia)
      ? deduplicateMultiValues(profile.defaultMedia)
      : parseMultiValueString(profile.defaultMedium);
    const defaultMediumParts = mergeMediumParts(
      Array.isArray(profile.defaultMediumParts) && profile.defaultMediumParts.length > 0
        ? profile.defaultMediumParts
        : parseMediumParts(defaultMedia.join('; ')),
    );
    const renderedDefaultMedium = renderMediumParts(defaultMediumParts);
    const defaultTypes = Array.isArray(profile.defaultTypes)
      ? deduplicateMultiValues(profile.defaultTypes)
          .map((t) => normalizeArtworkTypeValue(t))
          .filter(Boolean)
      : [];
    const creditFields = migrateProfileCreditFields(profile);
    const normalized: ArtistProfile = {
      ...profile,
      artistName,
      defaultMedium: renderedDefaultMedium || defaultMedia[0] || '',
      defaultMedia: renderedDefaultMedium ? [renderedDefaultMedium] : defaultMedia,
      defaultMediumParts,
      defaultTypes,
      defaultPhotographer: creditFields.defaultPhotographer.trim(),
      defaultCreditLine: creditFields.defaultCreditLine,
      defaultCreditTemplate: creditFields.defaultCreditLine,
      representedGalleries: normalizeRepresentedGalleries(representedGalleries),
    };
    if (this.archiveRootRaw) this.writeActiveVaultProfile({ artistProfile: normalized });
    else this.writePreferences({ artistProfile: normalized });
    // Keep the synced vault state in step with the profile (one file holds the prefills).
    this.vocabulary.setDefaults({
      defaultMedia: normalized.defaultMedia ?? [],
      defaultTypes: normalized.defaultTypes ?? [],
      creditTemplate: normalized.defaultCreditLine ?? '',
    });
    return normalized;
  }

  /** Vault defaults merged with the artist profile and app settings (vault wins when configured). */
  getIngestDefaults(): IngestDefaults {
    const vault = this.vocabulary.getDefaults();
    const artist = this.getArtistProfile();
    const settings = this.getAppSettings();
    const defaultPhotographer = (artist.defaultPhotographer ?? '').trim();
    const vaultCredit =
      vault.creditTemplate !== undefined &&
      vault.creditTemplate !== null &&
      vault.creditTemplate !== ''
        ? vault.creditTemplate
        : undefined;
    const defaultCreditLine =
      vaultCredit ??
      (artist.defaultCreditLine !== undefined && artist.defaultCreditLine !== null
        ? artist.defaultCreditLine
        : artist.defaultCreditTemplate !== undefined && artist.defaultCreditTemplate !== null
          ? artist.defaultCreditTemplate
          : DEFAULT_CREDIT_TEMPLATE);
    return {
      defaultMedia: vault.defaultMedia.length > 0 ? vault.defaultMedia : (artist.defaultMedia ?? []),
      defaultTypes: vault.defaultTypes.length > 0 ? vault.defaultTypes : (artist.defaultTypes ?? []),
      defaultPhotographer,
      defaultCreditLine,
      creditTemplate: defaultCreditLine,
      requiredFields:
        vault.requiredFields.length > 0 ? vault.requiredFields : (settings.requiredFields ?? []),
      viewKinds: vault.viewKinds.length > 0 ? vault.viewKinds : [...VIEW_KIND_SEEDS],
    };
  }

  /** Writes a vault defaults patch into `<vault>/.teka/vault.json` (debounced atomic write). */
  saveIngestDefaults(patch: Partial<IngestDefaults>): IngestDefaults {
    const explicitCredit =
      patch.defaultCreditLine !== undefined ? patch.defaultCreditLine : patch.creditTemplate;
    const vocabPatch: Partial<VaultDefaults> = {
      ...(patch.defaultMedia !== undefined ? { defaultMedia: patch.defaultMedia } : {}),
      ...(patch.defaultTypes !== undefined ? { defaultTypes: patch.defaultTypes } : {}),
      ...(explicitCredit !== undefined ? { creditTemplate: explicitCredit } : {}),
      ...(patch.requiredFields !== undefined ? { requiredFields: patch.requiredFields } : {}),
      ...(patch.viewKinds !== undefined ? { viewKinds: patch.viewKinds } : {}),
    };
    this.guard?.assertWritableSync();
    this.vocabulary.setDefaults(vocabPatch);
    if (explicitCredit !== undefined && explicitCredit.trim() === '') {
      const current = this.getArtistProfile();
      if (current.defaultCreditLine !== '') {
        const updated: ArtistProfile = {
          ...current,
          defaultCreditLine: '',
          defaultCreditTemplate: '',
        };
        if (this.archiveRootRaw) this.writeActiveVaultProfile({ artistProfile: updated });
        else this.writePreferences({ artistProfile: updated });
      }
    }
    return this.getIngestDefaults();
  }

  getVaultDefaults(): VaultDefaults {
    return this.vocabulary.getDefaults();
  }

  getAppSettings(): AppSettings {
    // Legacy compat: pre-rename preferences stored webJpegLongEdge; migrate on read.
    const raw = (this.readPreferences().appSettings ?? {}) as Partial<AppSettings> & {
      webJpegLongEdge?: number;
    };
    const packs: ExportPackDefinition[] = Array.isArray(raw.exportPacks)
      ? raw.exportPacks.map((p) => ({
          slug: sanitizeSlugAscii(p.slug || p.label || 'pack') || 'pack',
          label: (p.label || p.slug || 'Pack').trim(),
          destinations: Array.isArray(p.destinations) ? [...p.destinations] : [],
          includeTexts: Boolean(p.includeTexts),
          format: p.format === 'zip' ? 'zip' : 'folder',
        }))
      : DEFAULT_EXPORT_PACKS.map((p) => ({ ...p, destinations: [...p.destinations] }));
    const merged: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      ...raw,
      jpegLongEdge: raw.jpegLongEdge ?? raw.webJpegLongEdge ?? DEFAULT_APP_SETTINGS.jpegLongEdge,
      exportPacks: packs,
      requiredFields: normalizeRequiredFields(raw.requiredFields),
    };
    // Strip deprecated preference key on read
    delete (merged as Partial<AppSettings> & { webJpegLongEdge?: number }).webJpegLongEdge;
    return {
      ...merged,
      gridColumns: clampGridColumns(merged.gridColumns),
      interfaceScale: normalizeInterfaceScale(merged.interfaceScale),
      theme: normalizeTheme(merged.theme),
      checkForUpdatesOnStartup: merged.checkForUpdatesOnStartup !== false,
      installUpdatesAutomatically: merged.installUpdatesAutomatically === true,
    };
  }

  saveAppSettings(settings: AppSettings): AppSettings {
    const packs: ExportPackDefinition[] = Array.isArray(settings.exportPacks)
      ? settings.exportPacks.map((p) => ({
          slug: sanitizeSlugAscii(p.slug || p.label || 'pack') || 'pack',
          label: (p.label || p.slug || 'Pack').trim(),
          destinations: Array.from(new Set(p.destinations ?? [])),
          includeTexts: Boolean(p.includeTexts),
          format: p.format === 'zip' ? 'zip' : 'folder',
        }))
      : DEFAULT_EXPORT_PACKS.map((p) => ({ ...p, destinations: [...p.destinations] }));
    const normalized: AppSettings = {
      ...settings,
      gridColumns: clampGridColumns(settings.gridColumns),
      interfaceScale: normalizeInterfaceScale(settings.interfaceScale),
      theme: normalizeTheme(settings.theme),
      exportPacks: packs,
      requiredFields: normalizeRequiredFields(settings.requiredFields),
      checkForUpdatesOnStartup: settings.checkForUpdatesOnStartup !== false,
      installUpdatesAutomatically: settings.installUpdatesAutomatically === true,
    };
    this.writePreferences({ appSettings: normalized });
    this.vocabulary.setDefaults({
      requiredFields: normalized.requiredFields ?? [],
    });
    return normalized;
  }

  allowIncomingFolder(folderPath: string): void {
    try {
      const real = fs.realpathSync(path.resolve(folderPath));
      this.allowedIncomingRoots.add(normalizePathNfc(real));
    } catch {
      this.allowedIncomingRoots.add(normalizePathNfc(path.resolve(folderPath)));
    }
  }

  async scanIncomingFolder(inputFolder: string): Promise<IngestCard[]> {
    this.allowIncomingFolder(inputFolder);
    return scanIncomingDir(inputFolder, this.platform);
  }

  /**
   * Prepares an ingest source: a plain folder, or a .zip delivery extracted read-only into cache staging.
   * The zip file itself is never modified; extraction is cached by fingerprint so re-selecting the same zip
   * does not re-extract.
   */
  async prepareIncomingSource(
    sourcePath: string,
    kind?: 'folder' | 'zip',
  ): Promise<IngestSourceSummary> {
    const resolvedSource = path.resolve(sourcePath);
    const sourceKind: 'folder' | 'zip' =
      kind ?? (resolvedSource.toLowerCase().endsWith('.zip') ? 'zip' : 'folder');

    let deliveryRoot = resolvedSource;
    let stagingDir: string | null = null;
    let detectedRootName = path.basename(resolvedSource);

    if (sourceKind === 'zip') {
      await assertFilesLocal(this.platform, [resolvedSource]);
      const extraction = await extractZipSource(resolvedSource, this.platform.getCacheBaseDir(), {
        platform: this.platform.platformName === 'other' ? 'linux' : this.platform.platformName,
      });
      deliveryRoot = extraction.deliveryRoot;
      stagingDir = extraction.stagingDir;
      detectedRootName = extraction.detectedRootName;
    } else {
      let st;
      try {
        st = await this.platform.statEntry(resolvedSource);
      } catch {
        throw new Error(`Incoming folder not found or unreadable: ${resolvedSource}`);
      }
      if (!st.isDirectory) {
        throw new Error(`Incoming source is not a folder: ${resolvedSource}`);
      }
    }

    /**
     * Phase 2 of the pre-process (docs/69, D-96): if the selected folder carries `import.json`, read it and scan the
     * `edited/` subfolder — that is what the artist exported into. An import folder whose edit is not finished yet is
     * reported rather than scanned as empty.
     */
    let importContext: ImportContextFile | null = null;
    let importAwaitingEdit = false;
    if (sourceKind === 'folder') {
      const detected = detectImportContext(resolvedSource);
      if (detected) {
        importContext = detected.context;
        const editedDir = path.join(detected.folderPath, IMPORT_EDITED_DIR);
        const editedHasFiles = directoryHasFileRecursive(editedDir);
        if (editedHasFiles) {
          deliveryRoot = editedDir;
          detectedRootName = path.basename(detected.folderPath);
        } else {
          importAwaitingEdit = true;
        }
      }
    }

    // Nothing to scan until the artist has exported: reporting this beats scanning a folder of camera originals.
    if (importAwaitingEdit) {
      return {
        sourceKind,
        sourcePath: resolvedSource,
        resolvedRootPath: deliveryRoot,
        stagingDir,
        detectedRootName,
        fileCount: 0,
        stackCount: 0,
        subfolderCount: 0,
        cards: [],
        detectedYear: null,
        detectedYearSource: null,
        detectedCity: null,
        detectedCountryCode: null,
        detectedCountryName: null,
        detectedCountryAmbiguous: false,
        detectedGps: null,
        importContext,
        importAwaitingEdit: true,
      };
    }

    const cards = await this.scanIncomingFolder(deliveryRoot);
    const fileCount = cards.reduce((total, card) => total + card.files.length, 0);
    const subfolderCount = await countSubfolders(deliveryRoot);

    const largestRasterPaths = cards
      .map((c) => pickLargestRasterFile(c)?.rawFsPath ?? null)
      .filter((p): p is string => Boolean(p));
    const tagsByPath =
      largestRasterPaths.length > 0
        ? await this.exiftool.readRawTagsBatch(largestRasterPaths)
        : new Map();
    /**
     * Each shot carries its own capture date once the tags are read, so planning can name an untitled work after the day
     * it was actually photographed rather than the day it was imported (D-99).
     */
    const cardsWithDates: IngestCard[] = cards.map((card) => {
      const largest = pickLargestRasterFile(card);
      const cardDate = largest
        ? extractCaptureDateIso(tagsByPath.get(path.resolve(largest.rawFsPath)))
        : null;
      return {
        ...card,
        files: card.files.map((file) => {
          const own = extractCaptureDateIso(tagsByPath.get(path.resolve(file.rawFsPath)));
          return { ...file, capturedAtIso: own ?? cardDate };
        }),
      };
    });

    const yearDetection = detectSourceYear(cardsWithDates, tagsByPath);
    const gpsDetection = detectSourceCityFromGps(cards, tagsByPath, 60);

    return {
      sourceKind,
      sourcePath: resolvedSource,
      resolvedRootPath: deliveryRoot,
      stagingDir,
      detectedRootName,
      fileCount,
      stackCount: cards.length,
      subfolderCount,
      cards: cardsWithDates,
      detectedYear: yearDetection.year,
      detectedYearSource: yearDetection.source,
      detectedCity: gpsDetection.city,
      detectedCountryCode: gpsDetection.countryCode,
      detectedCountryName: gpsDetection.countryName,
      detectedCountryAmbiguous: gpsDetection.ambiguous,
      detectedGps: gpsDetection.gps,
      importContext,
      importAwaitingEdit,
    };
  }

  private getCachedIncomingPreview(key: string): Buffer | undefined {
    const cached = this.incomingPreviewCache.get(key);
    if (!cached) return undefined;
    this.incomingPreviewCache.delete(key);
    this.incomingPreviewCache.set(key, cached);
    return cached;
  }

  private setCachedIncomingPreview(key: string, buffer: Buffer): void {
    this.incomingPreviewCache.delete(key);
    this.incomingPreviewCache.set(key, buffer);
    while (this.incomingPreviewCache.size > INCOMING_PREVIEW_CACHE_MAX_ENTRIES) {
      const oldestKey = this.incomingPreviewCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.incomingPreviewCache.delete(oldestKey);
    }
  }

  async getIncomingPreview(
    rawFsPath: string,
    maxEdge = 420,
  ): Promise<
    | { status: 'ready'; buffer: Buffer; mimeType: 'image/jpeg' }
    | { status: 'forbidden' | 'cloud_only' | 'unsupported' }
  > {
    if (!rawFsPath || this.allowedIncomingRoots.size === 0) {
      return { status: 'forbidden' };
    }

    let st;
    try {
      st = await this.platform.statEntry(rawFsPath);
    } catch {
      return { status: 'unsupported' };
    }
    if (st.isSymlink || !st.isFile) {
      return { status: 'forbidden' };
    }

    let realPathNfc: string;
    try {
      realPathNfc = normalizePathNfc(fs.realpathSync(rawFsPath));
    } catch {
      return { status: 'forbidden' };
    }

    const isAllowed = Array.from(this.allowedIncomingRoots).some((root) => {
      const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
      return realPathNfc === root || realPathNfc.startsWith(prefix);
    });
    if (!isAllowed) {
      return { status: 'forbidden' };
    }

    if (st.isDataless) {
      return { status: 'cloud_only' };
    }

    const { extension, isSidecar } = extractBaseStemNfc(path.basename(rawFsPath));
    const family = classifyMediaFamily(extension, isSidecar);

    const normalizedMaxEdge = Number.isFinite(maxEdge) ? maxEdge : 420;
    const edge = Math.max(120, Math.min(2400, Math.round(normalizedMaxEdge)));
    const cacheKey = `${realPathNfc}\0${st.stMtimeMs}\0${st.stSize}\0${edge}`;
    const cached = this.getCachedIncomingPreview(cacheKey);
    if (cached) {
      return { status: 'ready', buffer: cached, mimeType: 'image/jpeg' };
    }

    try {
      if (family === 'raw') {
        const previewBuf = await extractRawEmbeddedPreview(rawFsPath, this.exiftool);
        if (!previewBuf) return { status: 'unsupported' };
        const buf = await sharp(previewBuf, { failOn: 'none' })
          .rotate()
          .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
          .toColorspace('srgb')
          .jpeg({ quality: 80 })
          .toBuffer();
        this.setCachedIncomingPreview(cacheKey, buf);
        return { status: 'ready', buffer: buf, mimeType: 'image/jpeg' };
      }

      if (family === 'raster') {
        const buf = await runWithRasterFallback(
          rawFsPath,
          { failOn: 'none', sequentialRead: true },
          (input) =>
            input
              .rotate()
              .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
              .toColorspace('srgb')
              .jpeg({ quality: 80 })
              .toBuffer(),
        );
        this.setCachedIncomingPreview(cacheKey, buf);
        return { status: 'ready', buffer: buf, mimeType: 'image/jpeg' };
      }
      return { status: 'unsupported' };
    } catch {
      return { status: 'unsupported' };
    }
  }

  /** R-09 / P-4: built plans live HERE, identified — the renderer gets a handle, never the payload. */
  private ingestPlans = new Map<string, IngestPlan>();
  /** Bounded: 32 pending plans is far past any real session; the oldest evicts when the cap is hit. */
  private static readonly INGEST_PLAN_LIMIT = 32;

  /** Inspect a pending plan (diagnostics). Not part of the renderer contract — the renderer gets handles. */
  getPendingIngestPlan(planId: string): IngestPlan | null {
    return this.ingestPlans.get(planId) ?? null;
  }

  private storeIngestPlan(plan: IngestPlan): string {
    const planId = crypto.randomUUID();
    while (this.ingestPlans.size >= ArchiveService.INGEST_PLAN_LIMIT) {
      const oldest = this.ingestPlans.keys().next().value;
      if (oldest === undefined) break;
      this.ingestPlans.delete(oldest);
    }
    this.ingestPlans.set(planId, plan);
    return planId;
  }

  async planIngest(request: IngestRequest): Promise<IngestPlanHandle> {
    const cards = await scanIncomingDir(request.inputFolder, this.platform);
    const existingArtworks = this.db ? this.listArtworks() : [];
    const sessionId = request.sessionId?.trim();
    const sessionProvenance = sessionId
      ? loadImportSessionProvenance(
          this.platform,
          sessionId,
          request.importSessionLabel?.trim() || sessionId,
        )
      : null;
    const hasExplicitRequestTemplate =
      request.batchDefaults?.creditTemplate !== undefined ||
      request.exhibition?.creditTemplate !== undefined ||
      request.studio?.creditTemplate !== undefined;
    const configuredCreditLine = hasExplicitRequestTemplate
      ? undefined
      : this.getIngestDefaults().defaultCreditLine;
    const requestWithDefaults: IngestRequest = {
      ...request,
      ...(configuredCreditLine !== undefined
        ? request.batchDefaults
          ? {
              batchDefaults: {
                ...request.batchDefaults,
                creditTemplate: configuredCreditLine,
              },
            }
          : request.exhibition
            ? {
                exhibition: {
                  ...request.exhibition,
                  creditTemplate: configuredCreditLine,
                },
              }
            : request.studio
              ? {
                  studio: {
                    ...request.studio,
                    creditTemplate: configuredCreditLine,
                  },
                }
              : {}
        : {}),
      settings: { ...this.getAppSettings(), ...(request.settings ?? {}) },
    };
    // Another folder's events are not in this index, so its photos get no event id (PlanIngestOptions).
    const targetIsOpenArchive =
      Boolean(this.db && this.archiveRootNfc) &&
      normalizePathNfc(path.resolve(request.targetArchiveRoot)) === this.archiveRootNfc;
    const plan = await buildIngestPlan(
      requestWithDefaults,
      cards,
      existingArtworks,
      {
        platform: this.platform,
        ...(sessionProvenance ? { sessionProvenance } : {}),
        appVersion: readAppVersionFromPackageJson(),
        ...(targetIsOpenArchive ? { existingEvents: this.listEvents() } : {}),
      },
    );
    const planId = this.storeIngestPlan(plan);
    return {
      planId,
      summary: {
        branch: plan.branch,
        targetArchiveRoot: plan.targetArchiveRoot,
        operationCount: plan.operations.length,
        excludedCount: plan.excludedCount,
        skippedIdempotentCount: plan.skippedIdempotentCount,
        missingJpegTargets: plan.missingJpegTargets,
        warnings: plan.warnings,
        validation: plan.validation,
        ...(plan.failedCards ? { failedCards: plan.failedCards } : {}),
      },
    };
  }

  async executeIngest(planId: string): Promise<IngestExecutionResult> {
    const plan = this.ingestPlans.get(planId);
    if (!plan) {
      throw new Error(
        'Unknown ingest plan — it was already executed or the plan was evicted. Re-plan and try again.',
      );
    }
    this.ingestPlans.delete(planId); // single-use: taken now, even if execution fails later

    // R-09: re-validate occupancy against the disk BEFORE the first op — a file that appeared (or a
    // work that was imported) between "Review Summary" and "Commit" must be refused, never
    // overwritten. The index needs no separate check: every index row comes from a scan of this same
    // disk, so a live file at the target would be on disk too.
    const occupied: string[] = [];
    for (const op of plan.operations) {
      if (fs.existsSync(op.targetPath)) occupied.push(op.targetPath);
    }
    if (occupied.length > 0) {
      const preview = occupied.slice(0, 3).join(', ');
      throw new Error(
        `Nothing was imported, because the vault already has ${occupied.length === 1 ? 'a file' : `${occupied.length} files`} with the same name (${preview}${occupied.length > 3 ? ', ...' : ''}). The vault changed after this import was prepared. Go back and prepare it again.`,
      );
    }

    const stagingRootDir = path.join(this.platform.getCacheBaseDir(), 'staging');
    const sameArchive =
      Boolean(this.archiveRootNfc) &&
      normalizePathNfc(path.resolve(plan.targetArchiveRoot)) === this.archiveRootNfc;

    this.internalMutationDepth += 1;
    this.indexGeneration += 1;
    this.checkPass.beginMutation(); // P-5: our own writes are identified and dropped at drain
    let tempOps: OpsDb | null = null;
    let targetVaultId: string | undefined;
    try {
      let txEngineForIngest = sameArchive ? this.txEngine ?? undefined : undefined;
      if (sameArchive) await this.assertVaultWritable();
      if (!txEngineForIngest) {
        const { ops, paths: targetPaths, guard } = openVaultOps(
          this.platform,
          plan.targetArchiveRoot,
        );
        tempOps = ops;
        targetVaultId = guard.vaultId;
        txEngineForIngest = new WalTransactionEngine({
          ops,
          platform: this.platform,
          exiftool: this.exiftool,
          stagingRootDir: targetPaths.stagingRootDir,
          backupRootDir: targetPaths.backupRootDir,
          journal: new MetadataJournal(ops),
          vaultRoot: plan.targetArchiveRoot,
          guard,
        });
      }

      const result = await executeIngestPlan(plan, {
        platform: this.platform,
        exiftool: this.exiftool,
        stagingRootDir,
        txEngine: txEngineForIngest,
      });
      if (sameArchive) {
        for (const op of plan.operations) {
          if (op.metadata) {
            this.vocabulary.recordFromMetadata(op.metadata);
          }
        }
        await this.rescanAfterWrite();
      } else {
        const targetVocab = new VaultVocabularyService();
        targetVocab.openVault(plan.targetArchiveRoot, { vaultId: targetVaultId });
        for (const op of plan.operations) {
          if (op.metadata) {
            targetVocab.recordFromMetadata(op.metadata);
          }
        }
        await targetVocab.flush();
        targetVocab.closeVault();
      }
      return result;
    } finally {
      if (tempOps) tempOps.close();
      this.internalMutationDepth = Math.max(0, this.internalMutationDepth - 1);
      // P-5: marks recorded during the mutation (e.g. the watcher saw our own writes) are judged
      // HERE, at drain time — the mutation has refreshed the state they describe, so they are
      // dropped; a real external change observed mid-mutation is drained now.
      if (this.internalMutationDepth === 0) {
        this.checkPass.endMutation();
        void this.checkPass.drain();
      }
    }
  }

  setExternalChangeListener(listener: (() => void) | null): void {
    this.externalChangeListener = listener;
  }

  async checkStackExternalConflict(
    shotKey: string,
    expectedFiles?: readonly ExternalConflictFileBaseline[],
  ): Promise<{ hasConflict: boolean; files: string[] }> {
    if (!this.db) return { hasConflict: false, files: [] };
    const files = this.db.getFilesByShotKey(shotKey);
    const conflicted: string[] = [];
    const pushUnique = (name: string) => {
      if (!conflicted.includes(name)) conflicted.push(name);
    };

    if (!expectedFiles) {
      for (const file of files) {
        if (file.isDataless || !isWritableMetadataExtension(file.extension)) continue;
        try {
          const res = await checkExternalEditConflict(file, this.platform);
          if (res.hasConflict) {
            pushUnique(file.fileNameNfc);
          }
        } catch {
          pushUnique(file.fileNameNfc);
        }
      }
      return { hasConflict: conflicted.length > 0, files: conflicted };
    }

    const expectedById = new Map(expectedFiles.map((f) => [f.fileId, f]));
    const seenIds = new Set<string>();
    for (const file of files) {
      if (file.isDataless || !isWritableMetadataExtension(file.extension)) continue;
      seenIds.add(file.fileId);
      const expected = expectedById.get(file.fileId);
      if (!expected) {
        pushUnique(file.fileNameNfc);
        continue;
      }
      try {
        const st = await this.platform.statEntry(file.rawFsPath);
        const changedFromExpected =
          st.stMtimeMs !== expected.stMtimeMs || st.stSize !== expected.stSize;
        const changedFromIndex = st.stMtimeMs !== file.stMtimeMs || st.stSize !== file.stSize;
        const hashChanged = Boolean(
          expected.headTailHash &&
            file.headTailHash &&
            expected.headTailHash !== file.headTailHash,
        );
        if (changedFromExpected || changedFromIndex || hashChanged) {
          pushUnique(file.fileNameNfc);
        }
      } catch {
        pushUnique(file.fileNameNfc);
      }
    }
    for (const expected of expectedFiles) {
      if (!seenIds.has(expected.fileId)) {
        pushUnique(expected.fileNameNfc);
      }
    }
    return { hasConflict: conflicted.length > 0, files: conflicted };
  }

  /** Changes to the vault's link status, also those nobody asked about (a write, a retry, the watcher). */
  setVaultLinkListener(listener: ((status: VaultLinkStatus) => void) | null): void {
    this.vaultLinkListener = listener;
  }

  /** As last answered; see `checkVaultLink` for asking the disk. */
  getVaultLinkStatus(): VaultLinkStatus {
    const link = this.guard?.link;
    if (!link) return LINKED_VAULT_STATUS;
    return {
      state: link.state,
      path: this.archiveRootRaw,
      found: link.found,
      scanProblem: this.scanProblem,
    };
  }

  /** Asks the disk whether the open vault is still at its folder, and goes on where it was if so. */
  async checkVaultLink(): Promise<VaultLinkStatus> {
    const link = await this.guard?.check();
    if (link?.state === 'ok' && this.scanProblem !== null) {
      await this.rescanArchive().catch((err: unknown) => {
        if (!isVaultUnavailable(err)) throw err;
      });
      // The window still shows the list from before everything could be read again.
      if (this.scanProblem === null) this.externalChangeListener?.();
    }
    return this.getVaultLinkStatus();
  }

  /** Throws `VaultLinkError` unless the open vault may be written. Without an open vault it does nothing. */
  async assertVaultWritable(): Promise<void> {
    await this.guard?.assertWritable();
  }

  private isVaultWritable(): boolean {
    try {
      this.guard?.assertWritableSync();
      return true;
    } catch {
      return false;
    }
  }

  /** Puts the open vault's id, and what TEKA still remembers of `.teka`, back into the same folder. */
  async restoreVaultIdentity(): Promise<VaultLinkStatus> {
    const { guard } = this;
    if (!guard) throw new Error(CLOSED_MESSAGE);
    this.assertNotReadOnly();
    const { state } = await guard.check();
    if (state === 'ok') return this.getVaultLinkStatus();
    if (state !== 'identity-missing') throw new VaultLinkError(state);
    restoreVaultId(guard.root, guard.vaultId);
    if (this.lastVaultProfile && !fs.existsSync(vaultProfilePath(guard.root))) {
      writeVaultProfile(guard.root, this.lastVaultProfile, DEFAULT_ARTIST_PROFILE);
    }
    this.vocabulary.saveEverythingAgain();
    guard.acceptFolder();
    return this.getVaultLinkStatus();
  }

  /** The answer to `two-folders`: go on with the folder at the old place. */
  async keepVaultFolder(): Promise<VaultLinkStatus> {
    const link = await this.guard?.check();
    if (link?.state === 'two-folders') this.guard?.acceptFolder();
    else if (link && link.state !== 'ok') throw new VaultLinkError(link.state);
    return this.getVaultLinkStatus();
  }

  private onVaultLinkChange(guard: VaultRootGuard, link: VaultLink): void {
    if (this.guard !== guard) return;
    this.vaultLinkListener?.(this.getVaultLinkStatus());
    if (link.state !== 'ok') {
      this.linkRetryTimer ??= setInterval(() => void guard.check(), ArchiveService.LINK_RETRY_MS);
      this.linkRetryTimer.unref();
      return;
    }
    this.stopLinkRetry();
    void this.resumeVault();
  }

  private stopLinkRetry(): void {
    if (this.linkRetryTimer) clearInterval(this.linkRetryTimer);
    this.linkRetryTimer = null;
  }

  /** The vault folder is back, or was replaced by the same vault: nothing observed before counts. */
  private async resumeVault(): Promise<void> {
    if (this.archiveRootRaw === null) return;
    this.startWatching(this.archiveRootRaw);
    try {
      await this.rescanArchive();
      await this.vocabulary.flush();
      this.externalChangeListener?.();
    } catch (err) {
      if (isVaultUnavailable(err) || errorText(err) === CLOSED_MESSAGE) return;
      console.error('[TEKA] The vault is back, but could not be read again:', err);
    }
  }

  private startWatching(root: string): void {
    // Nothing that changed before the watch began is ever reported.
    this.requireFullScan();
    this.watcher.start(root, (changedPaths) => this.notifyExternalChange(root, changedPaths));
  }

  /**
   * An interrupted write is finished before its vault is left. When the folder is not there it cannot be:
   * the record stays, and is offered again wherever the vault opens next.
   */
  private async assertNoRecoveryLeftBehind(): Promise<void> {
    if (!this.txEngine || this.txEngine.listPendingRecoveryTransactions().length === 0) return;
    if (this.guard && (await this.guard.check()).state !== 'ok') return;
    throw new Error(
      'The last save in this vault was interrupted, so the vault was not changed. Finish or undo that save first.',
    );
  }

  async closeArchive(): Promise<void> {
    this.watcher.stop();
    this.guard?.close();
    this.guard = null;
    this.stopLinkRetry();
    this.cancelCompletenessScan();
    this.scanProblem = null;
    this.lastVaultProfile = null;
    this.lastIdentityStatus = null;
    await this.vocabulary.flush().catch(() => false);
    this.vocabulary.closeVault();
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    if (this.ops) {
      this.ops.close();
      this.ops = null;
    }
    this.journal = null;
    this.cachePaths = null;
    this.thumbnails = null;
    this.venueCoverStore = null;
    this.txEngine = null;
    this.archiveRootRaw = null;
    this.archiveRootNfc = null;
    this.openVaultUuid = null;
    this.openedElsewhere = null;
    this.readOnly = false;
    this.linkedFrom = null;
    this.cachedStacks = [];
    this.stackIndex = new Map();
    this.eventShotCounts = null;
    this.lastIndexedAt = 0;
    this.recentSelfWrites.clear();
    this.changedSinceScan.clear();
    this.fullScanDue = 0;
    this.historySessionId = null;
    this.historyNextSequence = 1;
    if (this.navigationStore) {
      this.navigationStore.flush();
      this.navigationStore = null;
    }
  }

  async openArchive(
    folderPath: string,
    options: OpenArchiveOptions = {},
  ): Promise<ArchiveSummary> {
    const historyMode = options.historyMode ?? 'resume';
    const readOnly = options.readOnly === true;
    const resolvedRaw = path.resolve(folderPath);

    // §2.1: a writer must never leak across the vault boundary. Refuse BEFORE closing the current
    // archive so the caller keeps a usable, consistent vault after the rejection.
    if (this.internalMutationDepth > 0 || this.pendingMetadataCommands > 0) {
      throw new Error('TEKA is still saving, so the vault was not changed. Try again in a moment.');
    }
    await this.assertNoRecoveryLeftBehind();

    if (!fs.existsSync(resolvedRaw)) {
      throw new Error(`The vault folder is not there: ${resolvedRaw}`);
    }
    let st: fs.Stats;
    try {
      st = fs.statSync(resolvedRaw);
    } catch (err) {
      throw new Error(
        `Cannot access vault folder (${resolvedRaw}): ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
    if (!st.isDirectory()) {
      throw new Error(`Vault path is not a directory: ${resolvedRaw}`);
    }
    try {
      fs.accessSync(resolvedRaw, fs.constants.R_OK);
    } catch (err) {
      throw new Error(
        `Vault folder is not readable (${resolvedRaw}): ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }

    if (!readOnly && this.isLinkedVaultFolder(resolvedRaw)) {
      throw new Error(
        'That folder is linked as an artist archive, so it can only be looked at. Open it from the list of artist archives.',
      );
    }

    const previousRootRaw = this.archiveRootRaw;
    const previousId = this.openVaultUuid;
    const previousLink = this.readOnly ? this.linkedFrom : null;
    const home = this.archivesHome();
    await this.closeArchive();

    try {
      const cacheBaseDir = this.platform.getCacheBaseDir();
      const wasEmpty = isVaultDirectoryEmpty(resolvedRaw);
      // D-113 / D-148: the vault's identity lives in the vault (`.teka/vault.json`), minted once at
      // first open. The index and `ops.sqlite` (crash recovery + metadata journal/undo history) live
      // in app data keyed by `vaultId`. Nothing is written under `<vault>/.teka/journal/`.
      // A linked vault is only read: no id is minted and nothing in the folder is migrated.
      const vaultId = readOnly ? readVaultId(resolvedRaw) : readOrCreateVaultId(resolvedRaw);
      if (!vaultId) throw new Error('That folder is not a TEKA vault, so it was not opened.');
      this.readOnly = readOnly;
      this.linkedFrom = readOnly && home ? { root: home, archiveId: null } : null;
      const guard: VaultRootGuard = new VaultRootGuard(resolvedRaw, vaultId, {
        platform: this.platform,
        readOnly,
        previousPaths: this.readVaultRegistry().vaults.find((v) => v.id === vaultId)?.previousPaths,
        onChange: (link) => this.onVaultLinkChange(guard, link),
      });
      this.guard = guard;
      // The index of a linked vault is kept apart from that of a vault opened for writing.
      const dataBaseDir = this.platform.getDataBaseDir();
      const cachePaths = resolveArchiveCachePaths(
        readOnly ? path.join(cacheBaseDir, 'linked') : cacheBaseDir,
        resolvedRaw,
        { dataBaseDir: readOnly ? path.join(dataBaseDir, 'linked') : dataBaseDir, vaultId },
      );
      this.cachePaths = cachePaths;
      this.archiveRootRaw = resolvedRaw;
      this.archiveRootNfc = normalizePathNfc(resolvedRaw);
      if (!wasEmpty && !readOnly) {
        const prefs = this.readPreferences();
        migrateLegacyProfileToVaultOnce(
          resolvedRaw,
          { userProfile: prefs.userProfile, artistProfile: prefs.artistProfile },
          DEFAULT_ARTIST_PROFILE,
        );
      }

      // A linked vault gets no recovery record and no history: there is nothing to write or undo.
      const recordedRoot = readOnly ? null : readRecordedVaultRoot(cachePaths);
      const ops = readOnly ? null : new OpsDb(cachePaths.opsDbPath);
      this.ops = ops;
      this.openVaultUuid = vaultId;
      if (ops) {
        // Before anything reads the undo and recovery records: those from before D-165 hold absolute paths.
        this.openedElsewhere = relocateVaultRecords(ops, recordedRoot, resolvedRaw);
        if (migrateLegacyVaultJournalOnce(ops, resolvedRaw).migrated) {
          storeHistoryPathsRelative(ops, resolvedRaw);
        }
        this.journal = new MetadataJournal(ops);
      }
      this.db = new CacheDb(
        cachePaths.dbPath,
        cachePaths.archiveCacheDir,
        ops ? (covers) => carryRetiredShotCovers(resolvedRaw, covers, ops) : undefined,
      );
      this.db.setMeta('archive_root_nfc', this.archiveRootNfc);
      this.db.setMeta('vault_id', vaultId);
      this.thumbnails = new ThumbnailService(cachePaths.thumbsDir, this.exiftool);
      this.venueCoverStore = new FunctionalImageStore(cachePaths.imagesDir, VENUE_COVER_CATEGORY);
      if (ops && this.journal) {
        this.txEngine = new WalTransactionEngine({
          ops,
          platform: this.platform,
          exiftool: this.exiftool,
          stagingRootDir: cachePaths.stagingRootDir,
          backupRootDir: cachePaths.backupRootDir,
          journal: this.journal,
          vaultRoot: this.archiveRootRaw,
          guard,
        });

        // Clean up any aborted PLANNED/STAGING artifacts on startup before scanning
        await this.txEngine.cleanupAbortedStagingTransactions();

        // Heal any completed/rolled-back/aborted vault copy records against ops.sqlite.
        try {
          reconcileVaultTransfers(resolvedRaw, ops, cachePaths.stagingRootDir);
        } catch (err) {
          console.warn('[TEKA] Could not reconcile vault copy records on open:', err);
        }

        this.vocabulary.openVault(resolvedRaw, { vaultId });
        this.saveLastArchivePath(resolvedRaw);
      }
      const summary = await this.firstScan(resolvedRaw);
      // §2.1: the target vault is open now, so activate/resume its history session. This never
      // fails the open on journal corruption — browsing stays available and the health getter
      // reports HISTORY_CORRUPT.
      if (!readOnly) await this.activateHistorySession(historyMode);
      this.startWatching(resolvedRaw);
      return summary;
    } catch (err) {
      await this.closeArchive();
      // Only when it still is that vault: opening would give another folder an id.
      if (previousRootRaw && previousId !== null && readVaultId(previousRootRaw) === previousId) {
        try {
          await this.openArchive(previousRootRaw, { readOnly: previousLink !== null });
          if (previousLink) this.linkedFrom = previousLink;
        } catch {
          // best-effort restore of previous vault
        }
      }
      throw err;
    }
  }

  /** One folder in the vault that cannot be read does not close the vault: the last index is shown instead. */
  private async firstScan(root: string): Promise<ArchiveSummary> {
    try {
      return await this.rescanArchive();
    } catch (err) {
      if (!(err instanceof ScanRefusedError) || isSamePath(err.folder, root)) throw err;
      this.refreshInMemoryStacks();
      await this.reconcileVenueCovers(this.db);
      return this.getSummary()!;
    }
  }

  /**
   * §2.1 session activation. `resume` adopts the journal's last valid session record in file order,
   * then the last v2 command's session id, and only then mints+persists one. `reset` is the explicit
   * boundary: it mints a new id and chains `previousSessionId` to what resume would have adopted.
   * Crash recovery never calls this. Journal corruption is surfaced through
   * {@link getHistoryHealth}, not thrown from openArchive.
   */
  private async activateHistorySession(mode: 'resume' | 'reset'): Promise<void> {
    if (!this.journal) return;
    let read: JournalReadResult;
    try {
      read = await this.journal.readHistoryRecords();
    } catch (err) {
      console.warn(
        `[TEKA] Could not read history journal during session activation; starting with an empty session: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      const activeId = crypto.randomUUID();
      this.historySessionId = activeId;
      this.historyNextSequence = 1;
      this.navigationStore =
        this.archiveRootRaw !== null
          ? new NavigationStore(this.archiveRootRaw, { historySessionId: activeId })
          : null;
      return;
    }
    const resumedId = resumedHistoryId(read.v2Records);

    let activeId: string;
    let navStore: NavigationStore | null;
    if (mode === 'reset') {
      activeId = crypto.randomUUID();
      await this.appendSessionRecordIfPossible({
        historySessionId: activeId,
        previousSessionId: resumedId,
      });
      navStore =
        this.archiveRootRaw !== null
          ? new NavigationStore(this.archiveRootRaw, { historySessionId: activeId })
          : null;
      // A4: an explicit supersession folds every other session into checkpoint rows; the new
      // active session stays live and its (empty) stacks are untouched.
      await this.compactSupersededHistorySessions(activeId);
    } else {
      activeId = resumedId ?? crypto.randomUUID();
      if (resumedId === null) {
        await this.appendSessionRecordIfPossible({
          historySessionId: activeId,
          previousSessionId: null,
        });
      }
      // A4: normal resume never rewrites history; only an over-ceiling journal is compacted, and
      // the active session is excluded by compactSupersededHistorySessions.
      if (this.journalExceedsIdleCompactionCeiling()) {
        await this.compactSupersededHistorySessions(activeId);
      }
      navStore =
        this.archiveRootRaw !== null
          ? new NavigationStore(this.archiveRootRaw, { historySessionId: activeId })
          : null;
    }

    let settledRecords: JournalRecordV2[] = read.v2Records;
    try {
      const settled = await this.journal.readHistoryRecords();
      settledRecords = settled.v2Records;
    } catch (err) {
      console.warn(
        `[TEKA] Could not re-read history journal after session activation: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    this.historySessionId = activeId;
    this.historyNextSequence = nextHistorySequence(settledRecords, activeId);
    this.navigationStore = navStore;
  }

  /** Returns false when corruption or journal unavailability refused the append; the journal stays unchanged. */
  private async appendSessionRecordIfPossible(input: {
    historySessionId: string;
    previousSessionId: string | null;
  }): Promise<boolean> {
    if (!this.journal) return false;
    try {
      await this.journal.appendSessionRecord({
        schemaVersion: 2,
        recordType: 'session',
        activationId: crypto.randomUUID(),
        historySessionId: input.historySessionId,
        previousSessionId: input.previousSessionId,
        timestamp: new Date().toISOString(),
      });
      return true;
    } catch (error) {
      // §2.5: corruption or journal unavailability refuses history writes, never browsing/recovery.
      if (!(error instanceof HistoryCorruptError)) {
        console.warn(
          `[TEKA] Could not append history session record: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      return false;
    }
  }

  /**
   * A4: fold every session except the active one. The H2a compaction API refuses the active id and
   * keeps all command outcomes plus the last file record per DocumentId in a `journal_checkpoints` row.
   */
  private async compactSupersededHistorySessions(activeSessionId: string): Promise<void> {
    if (!this.journal) return;
    let read: JournalReadResult;
    try {
      read = await this.journal.readHistoryRecords();
    } catch (error) {
      if (!(error instanceof HistoryCorruptError)) {
        console.warn(
          `[TEKA] Could not read history journal for compaction: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      return;
    }
    if (read.corruption !== null) return;

    const superseded = new Set<string>();
    for (const record of read.v2Records) {
      if (record.historySessionId !== activeSessionId) superseded.add(record.historySessionId);
    }

    for (const sessionId of superseded) {
      try {
        await this.journal.compactSupersededSession(sessionId, { activeSessionId });
      } catch (error) {
        if (!(error instanceof HistoryCorruptError)) {
          console.warn(
            `[TEKA] Could not compact superseded history session ${sessionId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
        return;
      }
    }
  }

  private journalExceedsIdleCompactionCeiling(): boolean {
    if (!this.journal) return false;
    try {
      return this.journal.getByteSize() > HISTORY_IDLE_COMPACTION_BYTES;
    } catch {
      return false;
    }
  }

  /**
   * §2.1/§2.5 corruption gate surface. Browse stays available; H4's save/undo/redo path will call
   * this before touching media. The mirror is validated through the H1 store but never supplies the
   * session id — the NDJSON journal is the only durable carrier.
   */
  async getHistoryHealth(): Promise<HistoryHealth> {
    if (this.archiveRootRaw === null) {
      return { historySessionId: this.historySessionId, corrupt: false, message: null };
    }
    const corruption = await this.detectHistoryCorruption();
    return {
      historySessionId: this.historySessionId,
      corrupt: corruption !== null,
      message: corruption !== null ? HISTORY_CORRUPT_SAVE_MESSAGE : null,
    };
  }

  /** The active session plus the next sequence H4's command path must write. */
  getHistorySessionState(): HistorySessionState {
    return {
      historySessionId: this.historySessionId,
      nextSequence: this.historyNextSequence,
    };
  }

  private emptyNavigationStatus(): NavigationStatus {
    return {
      present: null,
      canBack: false,
      canForward: false,
      pendingCoalesced: false,
    };
  }

  private static isLiveIndexedFile(file: FileRecord): boolean {
    return file.isDataless || fs.existsSync(file.rawFsPath);
  }

  private isLiveShotKey(shotKey: string): boolean {
    const stack = this.stackIndex.get(shotKey);
    return stack !== undefined && stack.files.some(ArchiveService.isLiveIndexedFile);
  }

  private folderPathExists(folderPathNfc: string): boolean {
    if (!this.archiveRootNfc) return false;
    const target = normalizePathNfc(folderPathNfc);
    if (target === this.archiveRootNfc) {
      return this.cachedStacks.some(
        (s) => !s.relativeFolderNfc && s.files.some(ArchiveService.isLiveIndexedFile),
      );
    }
    const prefix = target.endsWith('/') ? target : `${target}/`;
    return this.cachedStacks.some((s) => {
      if (!s.relativeFolderNfc) return false;
      const stackFolder = normalizePathNfc(path.join(this.archiveRootNfc!, s.relativeFolderNfc));
      return (
        (stackFolder === target || stackFolder.startsWith(prefix)) &&
        s.files.some(ArchiveService.isLiveIndexedFile)
      );
    });
  }

  private sanitizeNavigationLocation(location: NavigationLocation): NavigationLocation {
    if (!this.db || !this.archiveRootNfc) return location;
    // While the vault folder is not there no file is live, and the user keeps browsing what was read.
    if (this.guard && !(this.guard.link.state === 'ok' && fs.existsSync(this.guard.root))) {
      return location;
    }
    const sel = location.selection;
    const needsEntityCheck =
      sel.artworkInvNo !== null ||
      sel.eventId !== null ||
      sel.venueKey !== null ||
      sel.personKey !== null;

    let artworkInvNo = sel.artworkInvNo;
    let eventId = sel.eventId;
    let venueKey = sel.venueKey;
    let personKey = sel.personKey;

    if (needsEntityCheck) {
      const liveFileIds = new Set(
        this.db
          .getAllFiles()
          .filter(ArchiveService.isLiveIndexedFile)
          .map((f) => f.fileId),
      );
      const liveFileArtworkLinks = this.db.getAllFileArtworkLinks();
      const liveFileEventLinks = this.db.getAllFileEventLinks();

      const hasLiveArtwork = (invNo: string): boolean =>
        this.listArtworks().some((a) => a.artworkInvNo === invNo) &&
        (liveFileArtworkLinks.some(
          (l) => l.artwork_inv_no === invNo && liveFileIds.has(l.file_id),
        ) ||
          this.cachedStacks.some(
            (s) =>
              (s.metadata?.artworks.some((a) => a.invNo === invNo) ||
                `${s.relativeFolderNfc}::${s.parsed.title ?? s.displayTitle}` === invNo) &&
              s.files.some(ArchiveService.isLiveIndexedFile),
          ));

      const hasLiveEvent = (evId: string): boolean =>
        this.listEvents().some((e) => e.eventId === evId) &&
        (liveFileEventLinks.some((l) => l.event_id === evId && liveFileIds.has(l.file_id)) ||
          this.cachedStacks.some(
            (s) =>
              s.relativeFolderNfc === evId && s.files.some(ArchiveService.isLiveIndexedFile),
          ));

      artworkInvNo = sel.artworkInvNo !== null && hasLiveArtwork(sel.artworkInvNo) ? sel.artworkInvNo : null;
      eventId = sel.eventId !== null && hasLiveEvent(sel.eventId) ? sel.eventId : null;

      if (sel.venueKey !== null) {
        const venue = this.listVenues().find((v) => v.venueKey === sel.venueKey);
        venueKey =
          venue !== undefined && venue.events.some((e) => hasLiveEvent(e.eventId))
            ? sel.venueKey
            : null;
      }

      if (sel.personKey !== null) {
        const person = this.listPeople().find((p) => p.personKey === sel.personKey);
        personKey =
          person !== undefined &&
          (person.artworkInvNos.some((inv) => hasLiveArtwork(inv)) ||
            person.eventIds.some((evId) => hasLiveEvent(evId)))
            ? sel.personKey
            : null;
      }
    }

    return {
      ...location,
      selection: {
        folderPathNfc:
          sel.folderPathNfc !== null && this.folderPathExists(sel.folderPathNfc)
            ? normalizePathNfc(sel.folderPathNfc)
            : null,
        artworkInvNo,
        eventId,
        venueKey,
        personKey,
        shotKeys: sel.shotKeys.filter((key) => this.isLiveShotKey(key)),
        loupeShotKey:
          sel.loupeShotKey !== null && this.isLiveShotKey(sel.loupeShotKey)
            ? sel.loupeShotKey
            : null,
      },
    };
  }

  private readNavigationStatus(): NavigationStatus {
    if (!this.navigationStore) return this.emptyNavigationStatus();
    const raw = this.navigationStore.status();
    return raw.present === null
      ? raw
      : { ...raw, present: this.sanitizeNavigationLocation(raw.present) };
  }

  navigationStatus(): NavigationStatus {
    if (!this.navigationStore) return this.emptyNavigationStatus();
    return this.readNavigationStatus();
  }

  navigationCommit(
    location: NavigationLocation,
    options?: NavigationCommitOptions,
  ): NavigationStatus {
    if (!this.navigationStore) return this.emptyNavigationStatus();
    this.navigationStore.commit(location, options);
    return this.readNavigationStatus();
  }

  navigationBack(): NavigationStatus {
    if (!this.navigationStore) return this.emptyNavigationStatus();
    this.navigationStore.back();
    return this.readNavigationStatus();
  }

  navigationForward(): NavigationStatus {
    if (!this.navigationStore) return this.emptyNavigationStatus();
    this.navigationStore.forward();
    return this.readNavigationStatus();
  }

  navigationFlush(): NavigationStatus {
    if (!this.navigationStore) return this.emptyNavigationStatus();
    this.navigationStore.flush();
    return this.readNavigationStatus();
  }

  private enqueueMetadataCommand<T>(fn: () => Promise<T>): Promise<T> {
    this.pendingMetadataCommands += 1;
    const run = this.metadataCommandQueue.then(fn, fn);
    const settled = run.finally(() => {
      this.pendingMetadataCommands = Math.max(0, this.pendingMetadataCommands - 1);
    });
    this.metadataCommandQueue = settled.then(
      () => undefined,
      () => undefined,
    );
    return settled;
  }

  async getMetadataHistoryStatus(): Promise<MetadataHistoryStatus> {
    await this.metadataCommandQueue;
    if (!this.db || !this.txEngine || !this.journal || !this.historySessionId) {
      return {
        historySessionId: null,
        canUndo: false,
        canRedo: false,
        undoLabel: null,
        redoLabel: null,
        undoCommand: null,
        redoCommand: null,
        undoDepth: 0,
        redoDepth: 0,
        undoFileOps: 0,
        blockedReason: null,
        blockedMessage: null,
        nextSteps: null,
      };
    }

    const pendingCount = this.txEngine.listPendingRecoveryTransactions().length;
    const corruption = await this.detectHistoryCorruption();
    let read: JournalReadResult;
    try {
      read = await this.journal.readHistoryRecords();
    } catch {
      read = parseJournalRecords('', this.journal.journalPath);
    }
    const stack = MetadataHistoryStack.fromJournal(read, this.historySessionId);
    if (!stack.isCorrupt()) {
      this.historyNextSequence = Math.max(this.historyNextSequence, stack.getNextSequence());
    }
    return stack.toStatus({
      pendingRecoveryCount: pendingCount,
      externalCorruptionMessage: corruption ? HISTORY_CORRUPT_SAVE_MESSAGE : null,
    });
  }

  private async detectHistoryCorruption(): Promise<HistoryStoreError | null> {
    if (!this.journal) return null;
    try {
      return await this.journal.detectHistoryCorruption();
    } catch (error) {
      if (error instanceof HistoryCorruptError) return error;
      throw error;
    }
  }

  /**
   * Reads the vault again and updates the index. When the vault folder, or a folder in it, cannot be read
   * it throws and the index stays as it was: missing is not empty. A folder TEKA is not allowed to open is
   * left out instead: the rest is updated, no row is dropped, and `scanProblem` says so.
   *
   * `changedPathsOnly` reads only what the watcher reported, and reads everything whenever that could give a
   * different result.
   */
  async rescanArchive(options: { changedPathsOnly?: boolean } = {}): Promise<ArchiveSummary> {
    const { db } = this;
    if (options.changedPathsOnly) {
      const summary = await this.scanChangedIntoIndex().catch((err: unknown) => {
        if (this.db !== db) throw new Error(CLOSED_MESSAGE, { cause: err });
        console.warn('[TEKA] Reading only the changed files failed; reading the whole vault:', err);
        return null;
      });
      if (summary) {
        await this.reconcileVenueCovers(db);
        return summary;
      }
    }
    this.fullScansInFlight += 1;
    try {
      const unreadableFolders: string[] = [];
      const summary = await this.scanIntoIndex(unreadableFolders);
      this.setScanProblem(
        unreadableFolders.length > 0 ? partialScanMessage(unreadableFolders) : null,
      );
      await this.reconcileVenueCovers(db);
      return summary;
    } catch (err) {
      // What went wrong in a vault that was closed says nothing about the one that may be open now.
      if (this.db !== db) throw new Error(CLOSED_MESSAGE, { cause: err });
      this.requireFullScan();
      // Not tried again by itself: the next report, or the return of the vault folder, reads everything.
      this.cancelCompletenessScan();
      if (err instanceof ScanRefusedError) {
        // A folder that vanished during the scan is the guard's to explain.
        await this.guard?.check();
        this.setScanProblem(err.message);
      }
      throw err;
    } finally {
      this.fullScansInFlight -= 1;
    }
  }

  private requireFullScan(): void {
    this.fullScanDue = ++this.changeNumber;
  }

  /** Forgets what a committed scan covered: what was reported before it started. */
  private settleChanges(upTo: number, wasFull: boolean): void {
    for (const [changed, number] of this.changedSinceScan) {
      if (number <= upTo) this.changedSinceScan.delete(changed);
    }
    if (!wasFull) {
      this.scheduleCompletenessScan();
      return;
    }
    if (this.fullScanDue <= upTo) this.fullScanDue = 0;
    this.cancelCompletenessScan();
  }

  /** Waits for quiet, from now; the maximum counts from the first call. */
  private scheduleCompletenessScan(): void {
    // Monotonic: a corrected system clock must not postpone the scan.
    const now = performance.now();
    this.incompleteSince ??= now;
    const untilLatest = this.incompleteSince + ArchiveService.COMPLETENESS_MAX_MS - now;
    if (this.completenessTimer) clearTimeout(this.completenessTimer);
    this.completenessTimer = setTimeout(
      () => this.runCompletenessScan(),
      Math.max(0, Math.min(ArchiveService.COMPLETENESS_QUIET_MS, untilLatest)),
    );
    this.completenessTimer.unref();
  }

  private cancelCompletenessScan(): void {
    if (this.completenessTimer) clearTimeout(this.completenessTimer);
    this.completenessTimer = null;
    this.incompleteSince = null;
  }

  private runCompletenessScan(): void {
    this.cancelCompletenessScan();
    if (!this.db || !this.archiveRootRaw) return;
    // It stays scheduled until a full scan commits: a save in the meantime makes this one void.
    this.scheduleCompletenessScan();
    if (
      this.internalMutationDepth > 0 ||
      this.pendingMetadataCommands > 0 ||
      this.fullScansInFlight > 0
    ) {
      return;
    }
    this.requireFullScan();
    this.checkPass.markDirty('archive', this.archiveRootRaw);
    this.drainCheckPass('if-changed');
  }

  private setScanProblem(problem: string | null): void {
    if (problem === this.scanProblem) return;
    this.scanProblem = problem;
    if (this.guard) this.vaultLinkListener?.(this.getVaultLinkStatus());
  }

  /** After a write that succeeded: a folder that went away since does not turn it into a failure. */
  private async rescanAfterWrite(): Promise<void> {
    try {
      await this.rescanArchive();
    } catch (err) {
      if (!isVaultUnavailable(err)) throw err;
    }
  }

  private async assertVaultReadable(): Promise<void> {
    const link = await this.guard?.check();
    if (link && link.state !== 'ok') throw new VaultLinkError(link.state);
  }

  /** Adds the folders it had to leave out to `unreadableFolders`. */
  private async scanIntoIndex(unreadableFolders: string[]): Promise<ArchiveSummary> {
    const db = this.db;
    if (!db) throw new Error(CLOSED_MESSAGE);
    await this.assertVaultReadable();
    if (this.db !== db || !this.archiveRootRaw || !this.archiveRootNfc || !this.cachePaths) {
      throw new Error(CLOSED_MESSAGE);
    }

    const indexedBefore = db.getAllFiles();
    const prevByPath = new Map(indexedBefore.map((f) => [f.canonicalNfcPath, asScanHint(f)]));
    const changesBefore = this.changeNumber;

    // After a move the rows still hold the old paths, so those of an unreadable folder would not be found.
    const rootPrefix = `${this.archiveRootNfc}/`;
    const canLeaveOut = indexedBefore.every((f) => f.canonicalNfcPath.startsWith(rootPrefix));

    const generation = this.indexGeneration;
    const scanSeq = ++this.scanSequence;
    const scanned = await scanArchiveDirectory(this.archiveRootRaw, this.platform, undefined, {
      existingFilesByPath: prevByPath,
      onUnreadableFolder: canLeaveOut
        ? (folder) => void unreadableFolders.push(folder)
        : undefined,
    });
    // closeArchive() can run while the scan or the ExifTool read is in flight, and it nulls `this.db`.
    // Every `this.db.x` after an await is therefore a potential null dereference — re-check on the
    // far side of each one and report the close as the ordinary "no archive open" condition.
    if (this.db !== db) throw new Error(CLOSED_MESSAGE);

    const parsedMetadataByPath = await this.readChangedMetadata(scanned, prevByPath);

    if (this.db !== db) throw new Error(CLOSED_MESSAGE);
    // What was scanned must still be this vault, or its rows would be replaced by those of another folder.
    await this.assertVaultReadable();
    if (this.db !== db) throw new Error(CLOSED_MESSAGE);
    if (this.indexGeneration !== generation) {
      // A rename, save or ingest committed while this scan was reading: the scan describes an
      // archive that no longer exists. Keep the newer truth and re-mark so the next drain re-indexes.
      this.requireFullScan();
      this.checkPass.markDirty('archive', this.archiveRootRaw);
      return this.getSummary()!;
    }
    if (scanSeq < this.lastCommittedScanSequence) {
      // A newer scan already committed a fresher snapshot of the archive; drop this older one.
      return this.getSummary()!;
    }
    db.syncScannedFiles(scanned, parsedMetadataByPath, unreadableFolders.map(normalizePathNfc));
    this.settleChanges(changesBefore, true);
    return this.finishScan(db, scanSeq, indexedBefore);
  }

  /**
   * Updates the index from the reported paths alone. Null means only a full scan can tell, among others when
   * an indexed file is no longer at its path: it may have been moved to where nothing was reported.
   */
  private async scanChangedIntoIndex(): Promise<ArchiveSummary | null> {
    const db = this.db;
    const root = this.archiveRootRaw;
    const rootNfc = this.archiveRootNfc;
    const needsFullScan = (): boolean =>
      this.fullScanDue > 0 || this.scanProblem !== null || this.fullScansInFlight > 0;
    const reported = this.changedSinceScan.size;
    if (!db || !root || !rootNfc || needsFullScan()) return null;
    if (reported === 0 || reported > ArchiveService.MAX_SCOPED_PATHS) return null;
    await this.assertVaultReadable();
    if (this.db !== db) throw new Error(CLOSED_MESSAGE);

    const indexed = db.getAllFiles();
    if (!indexed.every((f) => f.canonicalNfcPath.startsWith(`${rootNfc}/`))) return null;
    const prevByPath = new Map(indexed.map((f) => [f.canonicalNfcPath, asScanHint(f)]));
    const changesBefore = this.changeNumber;
    const scopes = new Set(this.changedSinceScan.keys());
    // What could not be read completely the last time is tried again, as a full scan would.
    for (const f of indexed) {
      const incomplete =
        f.isDataless ||
        f.headTailHash === null ||
        (classifyMediaFamily(f.extension, f.imageRole === 'sidecar') === 'raster' &&
          f.imageDataHash === null) ||
        (f.metadataJson === null && isWritableMetadataExtension(f.extension));
      if (incomplete) scopes.add(f.canonicalNfcPath);
    }
    if (scopes.size > ArchiveService.MAX_EXPANDED_SCOPES) return null;

    const generation = this.indexGeneration;
    const scanSeq = ++this.scanSequence;
    const changed = await scanChangedPaths(root, this.platform, scopes, {
      existingFilesByPath: prevByPath,
    });
    if (!changed) return null;
    if (this.db !== db) throw new Error(CLOSED_MESSAGE);
    const parsedMetadataByPath = await this.readChangedMetadata(changed, prevByPath);
    if (this.db !== db) throw new Error(CLOSED_MESSAGE);
    if (await this.mayHaveMovedHere(changed, indexed, parsedMetadataByPath)) return null;
    if (this.db !== db) throw new Error(CLOSED_MESSAGE);
    await this.assertVaultReadable();
    if (this.db !== db) throw new Error(CLOSED_MESSAGE);
    if (this.indexGeneration !== generation) {
      this.checkPass.markDirty('archive', root);
      return this.getSummary()!;
    }
    if (scanSeq < this.lastCommittedScanSequence) return this.getSummary()!;
    if (needsFullScan()) return null;

    // The rows are read again with nothing awaited before the commit, so no older row is written back.
    const current = db.getAllFiles();
    const changedByPath = new Map(changed.map((f) => [f.canonicalNfcPath, f]));
    const gone = current.some(
      (f) => !changedByPath.has(f.canonicalNfcPath) && isInScope(f.canonicalNfcPath, scopes),
    );
    if (gone) return null;

    const currentByPath = new Map(current.map((f) => [f.canonicalNfcPath, f]));
    const differs = changed.some((f) => {
      const row = currentByPath.get(f.canonicalNfcPath);
      return (
        !row ||
        row.stSize !== f.stSize ||
        row.stMtimeMs !== f.stMtimeMs ||
        row.stDev !== f.stDev ||
        row.stIno !== f.stIno ||
        row.isDataless !== f.isDataless ||
        row.headTailHash !== f.headTailHash ||
        row.imageDataHash !== f.imageDataHash
      );
    });
    if (differs || parsedMetadataByPath.size > 0) {
      const carried = current
        .filter((f) => !changedByPath.has(f.canonicalNfcPath))
        .map((f) => carryIndexedRecord(f, rootNfc));
      db.syncScannedFiles(assembleScanRecords([...carried, ...changed]), parsedMetadataByPath);
    }
    this.settleChanges(changesBefore, false);
    return this.finishScan(db, scanSeq, current);
  }

  /**
   * True when a file that arrived at a reported path is known to the index from another path and is no longer
   * there. The watcher may report only the new name of a move, and adding it as a new file would lose the id,
   * cover and order it had. A copy, whose original is still in its place, is no move.
   */
  private async mayHaveMovedHere(
    changed: readonly FileRecord[],
    indexed: readonly FileRecord[],
    metadataByPath: ReadonlyMap<string, DualLayerMetadata>,
  ): Promise<boolean> {
    const inodeKey = (f: FileRecord): string => `${f.stDev}:${f.stIno}`;
    const sampleKey = (f: FileRecord): string => `${f.stSize}:${f.headTailHash}`;
    const rowByPath = new Map(indexed.map((f) => [f.canonicalNfcPath, f]));
    const pathsByInode = new Map<string, Set<string>>();
    const contents = new Set<string>();
    const samples = new Set<string>();
    const documentIds = new Set<string>();
    for (const file of changed) {
      const row = rowByPath.get(file.canonicalNfcPath);
      if (
        row &&
        inodeKey(row) === inodeKey(file) &&
        (file.imageDataHash === null || row.imageDataHash === file.imageDataHash)
      ) {
        continue;
      }
      if (file.stIno > 0) {
        const paths = pathsByInode.get(inodeKey(file)) ?? new Set<string>();
        pathsByInode.set(inodeKey(file), paths.add(file.canonicalNfcPath.toLowerCase()));
      }
      if (file.imageDataHash) contents.add(file.imageDataHash);
      if (file.headTailHash) samples.add(sampleKey(file));
      const documentId = metadataByPath.get(file.canonicalNfcPath)?.documentId;
      if (documentId) documentIds.add(documentId);
    }

    const readPaths = new Set(changed.map((f) => f.canonicalNfcPath));
    for (const row of indexed) {
      if (readPaths.has(row.canonicalNfcPath)) continue;
      const sameInode = pathsByInode.get(inodeKey(row));
      const isKnown =
        sameInode !== undefined ||
        (row.imageDataHash !== null && contents.has(row.imageDataHash)) ||
        (row.headTailHash !== null && samples.has(sampleKey(row))) ||
        (row.xmpDocId !== null && documentIds.has(row.xmpDocId));
      if (!isKnown) continue;
      // On a disk that ignores upper and lower case, the old name still answers after a change of case.
      if (sameInode?.has(row.canonicalNfcPath.toLowerCase())) return true;
      try {
        const stat = await this.platform.statEntry(row.rawFsPath);
        if (stat.stIno !== row.stIno || stat.stDev !== row.stDev) return true;
      } catch {
        return true; // Gone, or not to be told: a full scan answers it.
      }
    }
    return false;
  }

  /** The embedded metadata of the scanned files that are new or differ from what is indexed. */
  private async readChangedMetadata(
    scanned: readonly FileRecord[],
    prevByPath: ReadonlyMap<string, ReturnType<typeof asScanHint>>,
  ): Promise<Map<string, DualLayerMetadata>> {
    // Read embedded Dual-Layer XMP/IPTC metadata BEFORE committing to SQLite so file rows
    // and derived artwork/event links commit together inside one single WAL transaction.
    const toRead = scanned.filter((f) => {
      if (f.isDataless || !isWritableMetadataExtension(f.extension)) return false;
      const prev = prevByPath.get(f.canonicalNfcPath);
      if (!prev) return true;
      if (prev.metadataJson === null) return true;
      return (
        prev.stSize !== f.stSize ||
        prev.stMtimeMs !== f.stMtimeMs ||
        (f.headTailHash !== null && prev.headTailHash !== f.headTailHash)
      );
    });

    const parsedMetadataByPath = new Map<string, DualLayerMetadata>();
    // D-143: the reader can only tell the vault's second-language title from a foreign language
    // member when the vault profile names it. With no second language, no member is guessed.
    const secondLanguage = this.readVaultSecondLanguage();
    if (toRead.length > 0) {
      const tagMap = await this.exiftool.readRawTagsBatch(toRead.map((f) => f.rawFsPath));
      for (const file of toRead) {
        const rawTags = tagMap.get(path.resolve(file.rawFsPath));
        if (!rawTags) continue;
        parsedMetadataByPath.set(
          file.canonicalNfcPath,
          parseDualLayerMetadata(rawTags, { secondLanguage }),
        );
      }
    }
    return parsedMetadataByPath;
  }

  private finishScan(db: CacheDb, scanSeq: number, indexedBefore: FileRecord[]): ArchiveSummary {
    this.lastCommittedScanSequence = scanSeq;
    this.lastIndexedAt = Date.now();
    db.setMeta('last_scan_at', String(this.lastIndexedAt));

    this.refreshInMemoryStacks(indexedBefore);
    this.syncDraftSuggestions();
    return this.getSummary()!;
  }

  /**
   * S5B-08 / S7: rebuilds the disposable draft suggestions from the vault's paused import sessions.
   * Missing `imports/` clears the table and yields 0; the cache is disposable, so callers may
   * ignore failures and let the next rescan repair it.
   */
  syncDraftSuggestions(): number {
    if (!this.db || !this.archiveRootRaw) return 0;
    return syncDraftSuggestionsForImports(path.join(this.archiveRootRaw, 'imports'), this.db);
  }

  private isRecentSelfWrite(rawPath: string): boolean {
    const key = normalizePathNfc(path.resolve(rawPath));
    const entry = this.recentSelfWrites.get(key);
    if (!entry) return false;
    if (Date.now() > entry.expiresAt) {
      this.recentSelfWrites.delete(key);
      return false;
    }
    try {
      const st = fs.lstatSync(rawPath);
      return (
        Number(st.size) === entry.stSize &&
        Math.round(st.mtimeMs) === entry.stMtimeMs &&
        Number(st.dev) === entry.stDev &&
        Number(st.ino) === entry.stIno
      );
    } catch {
      return false;
    }
  }

  private drainCheckPass(notifyListener: boolean | 'if-changed' = false): void {
    const { db, cachedStacks: shown } = this;
    // A running drain is waited for: asking again until it ends would give it no chance to end.
    const drained = this.activeDrain
      ? this.activeDrain.catch(() => undefined).then(() => this.checkPass.drain())
      : this.checkPass.drain();
    void drained
      .then(() => {
        const notify =
          notifyListener === true ||
          (notifyListener === 'if-changed' && !showsTheSame(shown, this.cachedStacks));
        if (notify && this.db === db && this.getVaultLinkStatus().state === 'ok') {
          this.externalChangeListener?.();
        }
        if (
          this.db &&
          this.internalMutationDepth === 0 &&
          this.checkPass.pendingCount() > 0
        ) {
          this.drainCheckPass(notifyListener);
        }
      })
      .catch((err) => {
        console.error('[TEKA][checkPass] Background rescan failed:', err);
      });
  }

  /**
   * P-5 / P-9 / P-10: an observed archive change marks dirty instead of rescanning immediately.
   * Events whose reported paths all match TEKA's recent self-writes (same size/mtime/dev/ino) are
   * suppressed even after the mutation's depth counter returns to zero. Drain rejections are caught
   * and any marks arriving mid-drain trigger a follow-up drain.
   */
  protected notifyExternalChange(root: string, changedPaths?: readonly string[] | null): void {
    if (Array.isArray(changedPaths) && changedPaths.length > 0) {
      // Our own writes are kept too: reading them again with a later scan costs little.
      const number = ++this.changeNumber;
      for (const changed of changedPaths) this.changedSinceScan.set(changed, number);
      if (this.completenessTimer) this.scheduleCompletenessScan();
      const externalPaths = changedPaths.filter((p) => !this.isRecentSelfWrite(p));
      if (externalPaths.length === 0) return;
    } else {
      this.requireFullScan();
    }
    this.checkPass.markDirty('archive', root);
    if (this.internalMutationDepth === 0) {
      this.drainCheckPass(true);
    }
  }

  /** `before`: the files as last known, so covers and shot order can follow photos that changed. */
  protected refreshInMemoryStacks(
    before: readonly FileRecord[] = this.cachedStacks.flatMap((stack) => stack.files),
  ): void {
    if (!this.db || !this.archiveRootNfc || !this.archiveRootRaw) return;
    // Covers and shot order are read from the vault, and may be written back: the last view stays instead.
    if (this.readOnly ? this.guard?.link.state !== 'ok' : !this.isVaultWritable()) return;
    const persisted = this.db.getAllFiles();
    const { orderByFileId, coverByShotKey } = loadShotPresentation(
      this.archiveRootRaw,
      before,
      persisted,
      !this.readOnly,
    );
    this.db.setStackOrders(orderByFileId);
    for (const file of persisted) file.stackOrder = orderByFileId.get(file.fileId) ?? null;

    // D-147: a cover deleted from disk before the index noticed falls back to the automatic pick. The
    // choice itself is kept: the photo may only be waiting for the sync client.
    const byId = new Map(persisted.map((file) => [file.fileId, file]));
    for (const [shotKey, fileId] of coverByShotKey) {
      if (!fs.existsSync(byId.get(fileId)!.rawFsPath)) coverByShotKey.delete(shotKey);
    }

    const targetLongEdge = this.getAppSettings().jpegLongEdge || 2400;
    this.cachedStacks = buildImageStacks(
      persisted,
      this.archiveRootNfc,
      targetLongEdge,
      coverByShotKey,
    );
    this.stackIndex = buildStackIndex(this.cachedStacks);
    this.eventShotCounts = null;
  }

  /**
   * Day-2 metadata editing for a stack:
   * - Writes Dual-Layer IPTC/XMP to every writable local file in the stack (.tif, .jpg, .png, .dng)
   *   via local staging (`-o <stagingPath>`) + double validation (ExifTool readback + sharp decode)
   *   + coordinated replace.
   * - Strictly skips proprietary RAW files (read-only) and aborts if any target is SF_DATALESS.
   */
  /** P-5 slice 2: derived-index rebuild counters from the last scan or save. */
  getLastRebuildStats(): { filesScanned: number; artworkRowsWritten: number; eventRowsWritten: number } | null {
    return this.db?.getLastRebuildStats() ?? null;
  }

  private static toFileFingerprint(stat: {
    stSize: number;
    stMtimeMs: number;
    stDev: number;
    stIno: number;
  }): FileFingerprint {
    return {
      stSize: stat.stSize,
      stMtimeMs: stat.stMtimeMs,
      stDev: stat.stDev,
      stIno: stat.stIno,
    };
  }

  private async checkHistoryCommandGate(): Promise<MetadataHistoryRefusal | null> {
    if (!this.db || !this.cachePaths || !this.archiveRootNfc || !this.txEngine || !this.journal || !this.historySessionId) {
      throw new Error('No vault is open. Open a vault, then try again.');
    }

    try {
      await this.assertVaultWritable();
    } catch (err) {
      if (!(err instanceof VaultLinkError)) throw err;
      return {
        ok: false,
        code: 'VAULT_NOT_AVAILABLE',
        message: err.message,
        nextSteps: 'Your unsaved changes stay here until the vault folder is found.',
      };
    }

    if (this.txEngine.listPendingRecoveryTransactions().length > 0) {
      return {
        ok: false,
        code: 'HISTORY_RECOVERY_REQUIRED',
        message: UNFINISHED_SAVE_MESSAGE,
        nextSteps: UNFINISHED_SAVE_NEXT_STEP,
      };
    }

    const externalCorruption = await this.detectHistoryCorruption();
    if (externalCorruption !== null) {
      return {
        ok: false,
        code: 'HISTORY_CORRUPT',
        message: HISTORY_CORRUPT_SAVE_MESSAGE,
        nextSteps: HISTORY_UNREADABLE_NEXT_STEP,
      };
    }

    const read = await this.journal.readHistoryRecords();
    const folded = foldSessionHistory(read, this.historySessionId);
    if (folded.corrupt) {
      return {
        ok: false,
        code: 'HISTORY_CORRUPT',
        message: HISTORY_CORRUPT_SAVE_MESSAGE,
        nextSteps: HISTORY_UNREADABLE_NEXT_STEP,
      };
    }

    this.historyNextSequence = Math.max(this.historyNextSequence, folded.nextSequence);
    return null;
  }

  private async executeSaveMetadataCommand(
    input: MetadataSaveCommandInput,
    options?: {
      txOptions?: TxExecuteOptions;
      /** Per-file metadata override keyed by FileRecord.fileId (setFieldLocks). */
      perFileMetadata?: ReadonlyMap<string, DualLayerMetadata>;
    },
  ): Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number }>> {
    const gateRefusal = await this.checkHistoryCommandGate();
    if (gateRefusal !== null) return gateRefusal;
    if (!this.db || !this.txEngine || !this.journal || !this.historySessionId) {
      throw new Error('No vault is open. Open a vault, then try again.');
    }

    interface PlannedTarget {
      file: FileRecord;
      metadata: DualLayerMetadata;
      desiredKeywords?: string[];
      lockPatch?: LockPatch;
    }
    const plannedByPath = new Map<string, PlannedTarget>();
    const normalizedVocabSamples: DualLayerMetadata[] = [];
    /** Each save item's shot files, kept for the variant-rename plan below. */
    const shotFilesByKey = new Map<string, FileRecord[]>();
    /** The last item per shot key is the one whose metadata the transaction writes (same as `plannedByPath`). */
    const saveItemsByShotKey = new Map<string, MetadataSaveCommandInput['items'][number]>();
    /** Each save item as the event assignment needs it: its photo before and after the save. */
    const savedShots = new Map<string, SavedShot>();

    const vaultSecondLanguage = this.readVaultSecondLanguage();
    const normalizeMeta = (metadata: DualLayerMetadata): DualLayerMetadata => ({
      ...metadata,
      artworks: metadata.artworks.map((a) => ({
        ...a,
        invNo: a.invNo?.trim() || generateArtworkInvNo(a.year),
        // D-143: the profile names the tag a typed second title is written under.
        ...(a.titleSecondary?.trim() && !a.titleSecondaryLang && vaultSecondLanguage
          ? { titleSecondaryLang: vaultSecondLanguage }
          : {}),
      })),
    });
    for (const item of input.items) {
      const normalizedMeta: DualLayerMetadata = normalizeMeta(item.metadata);
      normalizedVocabSamples.push(normalizedMeta);

      const files = this.db.getFilesByShotKey(item.shotKey);
      shotFilesByKey.set(item.shotKey, files);
      saveItemsByShotKey.set(item.shotKey, item);
      const writableFiles = files.filter((f) => isWritableMetadataExtension(f.extension));
      savedShots.delete(item.shotKey);
      for (const file of writableFiles) {
        if (file.isDataless) {
          return {
            ok: false,
            code: 'HISTORY_CONFLICT',
            message: onlyInDriveMessage(file.fileNameNfc),
            nextSteps: ONLY_IN_DRIVE_NEXT_STEP,
            affectedPaths: [file.rawFsPath],
          };
        }

        let freshStat;
        try {
          freshStat = await this.platform.statEntry(file.rawFsPath);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            return {
              ok: false,
              code: 'HISTORY_FILE_MISSING',
              message: `TEKA cannot find “${file.fileNameNfc}”. Nothing was changed.`,
              nextSteps: 'Put the file back, or rescan the vault if it was moved, then save again.',
              affectedPaths: [file.rawFsPath],
            };
          }
          throw err;
        }
        if (freshStat.isDataless) {
          return {
            ok: false,
            code: 'HISTORY_CONFLICT',
            message: onlyInDriveMessage(file.fileNameNfc),
            nextSteps: ONLY_IN_DRIVE_NEXT_STEP,
            affectedPaths: [file.rawFsPath],
          };
        }

        const rawOnDisk = await this.exiftool.readRawTags(file.rawFsPath);
        const rawDocId =
          typeof rawOnDisk['XMP-xmpMM:DocumentID'] === 'string'
            ? rawOnDisk['XMP-xmpMM:DocumentID']
            : null;
        const rawPreservedName =
          typeof rawOnDisk['XMP-xmpMM:PreservedFileName'] === 'string' &&
          rawOnDisk['XMP-xmpMM:PreservedFileName'].trim()
            ? rawOnDisk['XMP-xmpMM:PreservedFileName'].trim()
            : null;

        const normPath = normalizePathNfc(path.resolve(file.rawFsPath));
        const onDisk = parseDualLayerMetadata(rawOnDisk, { secondLanguage: vaultSecondLanguage });
        const describedBy = savedShots.get(item.shotKey);
        // The first photo that names an event speaks for the shot.
        if (!describedBy || (!describedBy.onDisk.eventTitle && onDisk.eventTitle)) {
          savedShots.set(item.shotKey, {
            shotKey: item.shotKey,
            files,
            relativeNfcPath: file.relativeNfcPath,
            onDisk,
            next: applyFieldLocks(normalizedMeta, onDisk, input.lockPatch),
            followsOriginal: files.some((f) => this.conflictOriginalOf(f) !== null),
          });
        }
        const perFileOverride = options?.perFileMetadata?.get(file.fileId);
        const fileMeta = perFileOverride ? normalizeMeta(perFileOverride) : normalizedMeta;
        if (perFileOverride) normalizedVocabSamples.push(fileMeta);
        const finalMeta: DualLayerMetadata = {
          ...fileMeta,
          ...(rawPreservedName ?? fileMeta.preservedFileName
            ? { preservedFileName: rawPreservedName ?? fileMeta.preservedFileName }
            : {}),
          documentId: rawDocId ?? (writableFiles.length === 1 ? fileMeta.documentId : null),
        };
        plannedByPath.set(normPath, {
          file,
          metadata: finalMeta,
          ...(fileMeta.keywords !== undefined
            ? { desiredKeywords: [...fileMeta.keywords] }
            : {}),
          ...(input.lockPatch !== undefined ? { lockPatch: input.lockPatch } : {}),
        });
      }
    }

    // Per-file overrides re-emit what each photo already says (setFieldLocks), its event id included.
    const eventAssignment = assignEventIds(
      options?.perFileMetadata ? [] : [...savedShots.values()],
      this.db,
    );
    for (const [shotKey, eventId] of eventAssignment.eventIdByShotKey) {
      for (const file of shotFilesByKey.get(shotKey) ?? []) {
        const planned = plannedByPath.get(normalizePathNfc(path.resolve(file.rawFsPath)));
        if (planned) planned.metadata = { ...planned.metadata, eventId };
      }
    }

    if (input.propagate) {
      const { artworkInvNo, updatedArtwork } = input.propagate;
      const refs = this.db.getReferencingFilesForArtwork(artworkInvNo);
      const byFileId = new Map<string, FileRecord>();
      for (const r of refs) {
        if (isWritableMetadataExtension(r.file.extension)) {
          byFileId.set(r.file.fileId, r.file);
        }
      }

      for (const file of byFileId.values()) {
        const normPath = normalizePathNfc(path.resolve(file.rawFsPath));
        const existingPlan = plannedByPath.get(normPath);
        if (existingPlan) {
          existingPlan.metadata = {
            ...existingPlan.metadata,
            artworks: existingPlan.metadata.artworks.map((entry) =>
              entry.invNo === artworkInvNo
                ? { ...entry, ...updatedArtwork, invNo: artworkInvNo }
                : entry,
            ),
          };
          continue;
        }

        if (file.isDataless) {
          return {
            ok: false,
            code: 'HISTORY_CONFLICT',
            message: onlyInDriveMessage(file.fileNameNfc),
            nextSteps: ONLY_IN_DRIVE_NEXT_STEP,
            affectedPaths: [file.rawFsPath],
          };
        }

        let freshStat;
        try {
          freshStat = await this.platform.statEntry(file.rawFsPath);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            return {
              ok: false,
              code: 'HISTORY_FILE_MISSING',
              message: `TEKA cannot find “${file.fileNameNfc}”. Nothing was changed.`,
              nextSteps: 'Put the file back, or rescan the vault if it was moved, then save again.',
              affectedPaths: [file.rawFsPath],
            };
          }
          throw err;
        }
        if (freshStat.isDataless) {
          return {
            ok: false,
            code: 'HISTORY_CONFLICT',
            message: onlyInDriveMessage(file.fileNameNfc),
            nextSteps: ONLY_IN_DRIVE_NEXT_STEP,
            affectedPaths: [file.rawFsPath],
          };
        }

        const rawOnDisk = await this.exiftool.readRawTags(file.rawFsPath);
        const currentMeta = parseDualLayerMetadata(rawOnDisk);
        if (!currentMeta.artworks.some((entry) => entry.invNo === artworkInvNo)) {
          continue;
        }
        const rawDocId =
          typeof rawOnDisk['XMP-xmpMM:DocumentID'] === 'string'
            ? rawOnDisk['XMP-xmpMM:DocumentID']
            : null;
        const rawPreservedName =
          typeof rawOnDisk['XMP-xmpMM:PreservedFileName'] === 'string' &&
          rawOnDisk['XMP-xmpMM:PreservedFileName'].trim()
            ? rawOnDisk['XMP-xmpMM:PreservedFileName'].trim()
            : null;

        const mergedMeta: DualLayerMetadata = {
          ...currentMeta,
          artworks: currentMeta.artworks.map((entry) =>
            entry.invNo === artworkInvNo
              ? { ...entry, ...updatedArtwork, invNo: artworkInvNo }
              : entry,
          ),
          documentId: rawDocId ?? currentMeta.documentId,
          ...(rawPreservedName ?? currentMeta.preservedFileName
            ? { preservedFileName: rawPreservedName ?? currentMeta.preservedFileName }
            : {}),
        };
        normalizedVocabSamples.push(mergedMeta);
        plannedByPath.set(normPath, {
          file,
          metadata: mergedMeta,
        });
      }
    }

    if (input.propagateEvent) {
      for (const target of input.propagateEvent.targets) {
        const file = target.file;
        const normPath = normalizePathNfc(path.resolve(file.rawFsPath));

        if (file.isDataless) {
          return {
            ok: false,
            code: 'HISTORY_CONFLICT',
            message: onlyInDriveMessage(file.fileNameNfc),
            nextSteps: ONLY_IN_DRIVE_NEXT_STEP,
            affectedPaths: [file.rawFsPath],
          };
        }

        let freshStat;
        try {
          freshStat = await this.platform.statEntry(file.rawFsPath);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            return {
              ok: false,
              code: 'HISTORY_FILE_MISSING',
              message: `TEKA cannot find “${file.fileNameNfc}”. Nothing was changed.`,
              nextSteps: 'Put the file back, or rescan the vault if it was moved, then save again.',
              affectedPaths: [file.rawFsPath],
            };
          }
          throw err;
        }
        if (freshStat.isDataless) {
          return {
            ok: false,
            code: 'HISTORY_CONFLICT',
            message: onlyInDriveMessage(file.fileNameNfc),
            nextSteps: ONLY_IN_DRIVE_NEXT_STEP,
            affectedPaths: [file.rawFsPath],
          };
        }

        const rawOnDisk = await this.exiftool.readRawTags(file.rawFsPath);
        const rawDocId =
          typeof rawOnDisk['XMP-xmpMM:DocumentID'] === 'string'
            ? rawOnDisk['XMP-xmpMM:DocumentID']
            : null;
        const rawPreservedName =
          typeof rawOnDisk['XMP-xmpMM:PreservedFileName'] === 'string' &&
          rawOnDisk['XMP-xmpMM:PreservedFileName'].trim()
            ? rawOnDisk['XMP-xmpMM:PreservedFileName'].trim()
            : null;

        const finalMeta: DualLayerMetadata = {
          ...target.metadata,
          documentId: rawDocId ?? target.metadata.documentId,
          ...(rawPreservedName ?? target.metadata.preservedFileName
            ? { preservedFileName: rawPreservedName ?? target.metadata.preservedFileName }
            : {}),
        };
        normalizedVocabSamples.push(finalMeta);
        plannedByPath.set(normPath, {
          file,
          metadata: finalMeta,
        });
      }
    }

    // The event of a saved shot has just received its permanent id: its other photos get it too, and
    // nothing else changes in them. One that cannot be written now (read-only, cloud-only, missing) stays
    // in the event through its title, year and venue, and gets the id when the event is saved again.
    // Nor is a conflict copy beside its original: it is in the event through that file only.
    for (const { file, eventId } of eventAssignment.carryOver.values()) {
      if (!isWritableMetadataExtension(file.extension) || file.isDataless) continue;
      if (this.conflictOriginalOf(file) !== null) continue;
      const normPath = normalizePathNfc(path.resolve(file.rawFsPath));
      const planned = plannedByPath.get(normPath);
      if (planned) {
        if (planned.metadata.eventTitle?.trim()) {
          planned.metadata = { ...planned.metadata, eventId };
        }
        continue;
      }
      let onDisk: DualLayerMetadata;
      try {
        if ((await this.platform.statEntry(file.rawFsPath)).isDataless) continue;
        onDisk = parseDualLayerMetadata(await this.exiftool.readRawTags(file.rawFsPath), {
          secondLanguage: vaultSecondLanguage,
        });
      } catch {
        continue;
      }
      if (!onDisk.eventTitle?.trim()) continue;
      const metadata: DualLayerMetadata =
        file.assetRole === 'other' && onDisk.assetType !== 'other'
          ? { ...onDisk, assetType: 'other', eventId }
          : { ...onDisk, eventId };
      plannedByPath.set(normPath, { file, metadata });
    }

    const targets = Array.from(plannedByPath.values());
    if (targets.length === 0) {
      return {
        ok: false,
        code: 'HISTORY_UNSUPPORTED',
        message: 'TEKA cannot write to any file of this shot, so nothing was saved.',
        nextSteps: 'Choose a shot that has a TIFF, JPEG, PNG or DNG file on this computer.',
      };
    }

    /**
     * D-139 / S3c: saving an artwork-level edit also renames the folder, its `_master` child and the files named after
     * it when the title, dimensions or year changed. A shot-level variant edit does the same for that shot's files.
     * Both plans are built here, after the per-file resolution and before anything is written, so a collision or a
     * preview leaves the archive completely untouched.
     */
    const renamesMode = input.renames ?? 'apply';
    const norm = (value: string): string => normalizePathNfc(path.resolve(value));

    let artworkFileRenames: FileRename[] = [];
    let artworkSubfolderRenames: FileRename[] = [];
    let artworkFolderRename: FileRename | null = null;
    let previewCurrentFolder = '';
    let previewFolderName = '';

    if (input.propagate) {
      const { artworkInvNo, updatedArtwork } = input.propagate;
      const folderPath = this.findArtworkFolderForInvNo(artworkInvNo);
      if (folderPath !== null) {
        const resolution = resolveArtworkSubject(this.db, folderPath);
        if (resolution.kind === 'resolved' && resolution.subject.artworkInvNo === artworkInvNo) {
          const resolved = resolution.subject;
          const currentYearDirName = path.basename(path.dirname(resolved.folderPath));
          const explicitYear =
            updatedArtwork.year && updatedArtwork.year.trim()
              ? updatedArtwork.year.trim()
              : null;
          if (
            explicitYear !== null &&
            (explicitYear === '.' || explicitYear === '..' || /[\\/]/.test(explicitYear))
          ) {
            return {
              ok: false,
              code: 'RENAME_CONFLICT',
              message: `"${explicitYear}" is not a usable year folder name.`,
              nextSteps: 'Choose a plain year name such as 2026 before saving.',
            };
          }
          const targetYearDir =
            explicitYear !== null && explicitYear !== currentYearDirName
              ? path.join(this.archiveRootNfc ?? path.dirname(resolved.folderPath), explicitYear)
              : undefined;

          const siblingDir = targetYearDir ?? path.dirname(resolved.folderPath);
          const siblings = fs.existsSync(siblingDir)
            ? fs
                .readdirSync(siblingDir, { withFileTypes: true })
                .filter((entry) => entry.isDirectory())
                .map((entry) => entry.name)
            : [];

          const plan = planArtworkRename({
            folderPath: resolved.folderPath,
            filePaths: resolved.filePaths,
            newTitle: updatedArtwork.title ?? '',
            siblingFolderNames: siblings,
            year: explicitYear ?? resolved.year ?? currentYearDirName,
            heightCm: updatedArtwork.heightCm,
            widthCm: updatedArtwork.widthCm,
            depthCm: updatedArtwork.depthCm,
            ...(targetYearDir ? { targetYearDir } : {}),
          });

          const changedFiles = plan.fileRenames.filter(
            (rename) =>
              rename.from !== rename.to && !isReadOnlyMasterExtension(path.extname(rename.from)),
          );
          const changedSubfolders = plan.subfolderRenames.filter(
            (rename) => rename.from !== rename.to,
          );
          const folderMoved = plan.folderRename.from !== plan.folderRename.to;
          const hasRenames =
            folderMoved || changedSubfolders.length > 0 || changedFiles.length > 0;

          if (hasRenames) {
            const affectedPaths = [
              ...new Set([
                ...(folderMoved ? [plan.folderRename.to] : []),
                ...changedFiles.map((rename) => rename.to),
              ]),
            ];

            if (plan.conflicts.length > 0) {
              return {
                ok: false,
                code: 'RENAME_CONFLICT',
                message: plan.conflicts.join(' '),
                nextSteps:
                  'Move or rename the folder that already uses the target name, then save again.',
                affectedPaths,
              };
            }

            const dataless = this.db
              .getFilesUnderFolder(resolved.folderPath)
              .find((file) => file.isDataless);
            if (dataless) {
              return {
                ok: false,
                code: 'RENAME_CONFLICT',
                message: onlyInDriveMessage(dataless.fileNameNfc),
                nextSteps: ONLY_IN_DRIVE_NEXT_STEP,
                affectedPaths: [dataless.rawFsPath],
              };
            }

            artworkFileRenames = changedFiles;
            artworkSubfolderRenames = changedSubfolders;
            artworkFolderRename = folderMoved ? plan.folderRename : null;
            previewCurrentFolder = path.basename(resolved.folderPath);
            previewFolderName = path.basename(plan.folderRename.to);
          }
        }
      }
    }

    // A shot's variant lives in the file name as well as in the XMP. The names on disk are the current truth: parse
    // them, and when a saved variant differs, plan that shot's files to move with it. Variant plans run on the names
    // the artwork plan produces, so a combined edit never plans against a path that will not exist.
    const artworkFileByFrom = new Map(
      artworkFileRenames.map((rename) => [norm(rename.from), rename.to] as const),
    );
    const variantFileRenames: FileRename[] = [];
    const variantConflicts: string[] = [];
    const variantAffectedPaths: string[] = [];
    const plannedVariantTargets = new Set<string>();
    /** Original paths of files belonging to a shot whose variant plan moves at least one file. */
    const variantRenamedSources = new Set<string>();

    for (const item of saveItemsByShotKey.values()) {
      // Other has no variants, so there is none to bring into its file name.
      if (item.metadata.assetType === 'other') continue;
      const files = shotFilesByKey.get(item.shotKey) ?? [];
      if (files.length === 0) continue;

      const folderPath = files[0].logicalParentDirNfc;
      const resolution = resolveArtworkSubject(this.db, folderPath);
      if (resolution.kind !== 'resolved') continue;
      const subject = resolution.subject;

      const fromDisk = shotVariantsFromFiles(files);
      const fromShotNorm = sanitizeSlugAscii(fromDisk.shotVariant);
      const fromImageNorm = normalizeImageVariantForFilename(fromDisk.imageVariant, fromShotNorm);
      const toShotRaw = item.metadata.shotVariant ?? null;
      const toImageRaw = item.metadata.imageVariant ?? null;
      const toShotNorm = sanitizeSlugAscii(toShotRaw ?? '');
      const toImageNorm = normalizeImageVariantForFilename(toImageRaw, toShotNorm);
      if (fromShotNorm === toShotNorm && fromImageNorm === toImageNorm) continue;

      if (!previewCurrentFolder) previewCurrentFolder = path.basename(subject.folderPath);
      if (!previewFolderName) previewFolderName = previewCurrentFolder;

      const renamableShotFiles = files.filter(
        (file) =>
          file.imageRole !== 'raw' && !isReadOnlyMasterExtension(file.extension),
      );
      const postArtworkPaths = renamableShotFiles.map(
        (file) => artworkFileByFrom.get(norm(file.rawFsPath)) ?? file.rawFsPath,
      );
      const propagated =
        artworkFileRenames.length > 0 && input.propagate?.artworkInvNo === subject.artworkInvNo
          ? input.propagate.updatedArtwork
          : null;
      const planInput = {
        folderPath: subject.folderPath,
        // The files already carry the renamed base in this plan; the folder itself moves last.
        ...(propagated && artworkFolderRename
          ? { folderName: path.basename(artworkFolderRename.to) }
          : {}),
        filePaths: postArtworkPaths,
        title: propagated ? propagated.title : (subject.currentTitle ?? ''),
        year: propagated ? (propagated.year ?? subject.year ?? '') : (subject.year ?? ''),
        heightCm: propagated ? propagated.heightCm : subject.heightCm,
        widthCm: propagated ? propagated.widthCm : subject.widthCm,
        depthCm: propagated ? (propagated.depthCm ?? null) : subject.depthCm,
        fromVariant: fromDisk.shotVariant,
        toVariant: toShotRaw,
        fromImageVariant: fromDisk.imageVariant,
        toImageVariant: toImageRaw,
      };
      // `planShotVariantRename` swaps or drops an existing segment; adding one to a plain shot is the companion plan.
      const hasFromVariant = Boolean(fromShotNorm || fromImageNorm);
      const plan = hasFromVariant
        ? planShotVariantRename(planInput)
        : planShotVariantAdd(planInput);

      if (plan.conflicts.length > 0) {
        variantConflicts.push(...plan.conflicts);
        variantAffectedPaths.push(...postArtworkPaths);
        continue;
      }

      // The plan only sees the shot it was given. A target already used by another file in the artwork folder is a
      // collision too — renaming over it would silently lose that file. The archive may sit on APFS, so compare
      // case-insensitively and include files the index has not seen yet.
      const ownFrom = new Set(plan.fileRenames.map((rename) => norm(rename.from).toLowerCase()));
      const folderFiles = new Set(subject.filePaths.map((filePath) => norm(filePath).toLowerCase()));
      const diskEntries = new Map<string, Set<string>>();
      const diskNamesIn = (dir: string): Set<string> => {
        let names = diskEntries.get(dir);
        if (!names) {
          try {
            names = new Set(
              fs.readdirSync(dir).map((name) => name.normalize('NFC').toLowerCase()),
            );
          } catch {
            names = new Set();
          }
          diskEntries.set(dir, names);
        }
        return names;
      };
      for (const rename of plan.fileRenames) {
        const target = norm(rename.to).toLowerCase();
        if (ownFrom.has(target)) continue;
        const targetName = path.basename(rename.to).normalize('NFC').toLowerCase();
        const taken =
          folderFiles.has(target) ||
          fs.existsSync(rename.to) ||
          diskNamesIn(path.dirname(rename.to)).has(targetName);
        if (taken) {
          variantConflicts.push(
            `The new name "${path.basename(rename.to)}" is already used in ${path.basename(subject.folderPath)}, so nothing is renamed.`,
          );
          variantAffectedPaths.push(rename.to);
          continue;
        }
        if (plannedVariantTargets.has(target)) {
          variantConflicts.push(
            `Two shots in this save would be renamed to the same name: "${path.basename(rename.to)}".`,
          );
          variantAffectedPaths.push(rename.to);
          continue;
        }
        plannedVariantTargets.add(target);
      }

      variantFileRenames.push(...plan.fileRenames);
      if (plan.fileRenames.length > 0) {
        // Even a shot file the plan left untouched may carry a metadata write; writing it in place before the moves
        // keeps the transaction free of two ops that claim the same destination.
        for (const file of files) variantRenamedSources.add(norm(file.rawFsPath));
      }
    }

    if (variantConflicts.length > 0) {
      return {
        ok: false,
        code: 'RENAME_CONFLICT',
        message: variantConflicts.join(' '),
        nextSteps:
          'Move or rename the file that already uses the new name, or choose another variant, then save again.',
        affectedPaths: Array.from(new Set(variantAffectedPaths)),
      };
    }

    const fileMoveCount = artworkFileRenames.length + variantFileRenames.length;
    const folderMoveCount =
      artworkSubfolderRenames.length + (artworkFolderRename !== null ? 1 : 0);

    if (renamesMode === 'preview' && fileMoveCount + folderMoveCount > 0) {
      const currentFolder = previewCurrentFolder || path.basename(this.archiveRootNfc ?? '');
      const folderName = previewFolderName || currentFolder;
      const counts = `${folderMoveCount} folder${folderMoveCount === 1 ? '' : 's'}, ${fileMoveCount} file${fileMoveCount === 1 ? '' : 's'}`;
      return {
        ok: false,
        code: 'RENAME_CONFIRMATION_REQUIRED',
        message:
          folderMoveCount > 0
            ? `Saving will rename ${currentFolder} to ${folderName} (${counts}).`
            : `Saving will rename ${fileMoveCount} file${fileMoveCount === 1 ? '' : 's'} in ${currentFolder}.`,
        nextSteps: 'Confirm the rename to save, or cancel and keep the current names.',
        renamePreview: {
          folderName,
          currentFolder,
          folderCount: folderMoveCount,
          fileCount: fileMoveCount,
        },
      };
    }

    const variantFileByFrom = new Map(
      variantFileRenames.map((rename) => [norm(rename.from), rename.to] as const),
    );

    // Where a file ends up: artwork file rename, variant rename, then child folder, then folder.
    const finalPathOf = (filePath: string): string => {
      let current = artworkFileByFrom.get(norm(filePath)) ?? filePath;
      current = variantFileByFrom.get(norm(current)) ?? current;
      for (const rename of artworkSubfolderRenames) {
        const from = norm(rename.from);
        if (current === from || current.startsWith(`${from}${path.sep}`)) {
          current = `${rename.to}${current.slice(from.length)}`;
        }
      }
      if (artworkFolderRename !== null) {
        const from = norm(artworkFolderRename.from);
        if (current === from || current.startsWith(`${from}${path.sep}`)) {
          current = `${artworkFolderRename.to}${current.slice(from.length)}`;
        }
      }
      return current;
    };

    // Moves: every file rename (artwork base, then variant), then `_master`, then the folder. One transaction, so a
    // crash leaves the old name everywhere or the new one everywhere — never half.
    const fileMoves = [...artworkFileRenames, ...variantFileRenames];
    const folderMoves = [
      ...artworkSubfolderRenames,
      ...(artworkFolderRename !== null ? [artworkFolderRename] : []),
    ];
    const renameOps: TxOpInput[] = [
      ...fileMoves.flatMap((move) => safeMoveOps(move, 'rename')),
      ...folderMoves.flatMap((move) => safeMoveOps(move, 'rename_dir')),
    ];

    const writeOp = (target: PlannedTarget, targetPath: string): TxOpInput => ({
      opType: 'metadata_write' as const,
      sourcePath: target.file.rawFsPath,
      targetPath,
      metadata: target.metadata,
      ...(target.desiredKeywords !== undefined
        ? { desiredKeywords: target.desiredKeywords }
        : {}),
      ...(target.lockPatch !== undefined ? { lockPatch: target.lockPatch } : {}),
    });
    // A case-only artwork rename has the same problem as a variant move below: the file rename's target and the final
    // path differ only by case, so the file is written in place first.
    const isEarlyWrite = (filePath: string): boolean => {
      if (variantRenamedSources.has(norm(filePath))) return true;
      const renamedTo = artworkFileByFrom.get(norm(filePath));
      return (
        renamedTo !== undefined &&
        norm(renamedTo).toLowerCase() === norm(finalPathOf(filePath)).toLowerCase()
      );
    };
    const earlyMetadataOps = targets
      .filter((target) => isEarlyWrite(target.file.rawFsPath))
      .map((target) => writeOp(target, target.file.rawFsPath));
    const lateMetadataOps = targets
      .filter((target) => !isEarlyWrite(target.file.rawFsPath))
      .map((target) => writeOp(target, finalPathOf(target.file.rawFsPath)));

    // A variant-only move has no folder rename to keep the file rename's target and the metadata write's target apart.
    // Writing such a file in place first and moving it afterwards keeps the transaction free of two ops that claim the
    // same destination; artwork renames keep the established order (moves first, then writes at their final paths).
    const txOps: TxOpInput[] = [...earlyMetadataOps, ...renameOps, ...lateMetadataOps];
    const historyFileOps = toStoredFileOps(this.archiveRootRaw ?? '', [
      ...fileMoves.map((move) => ({ from: move.from, to: move.to, kind: 'file' as const })),
      ...folderMoves.map((move) => ({ from: move.from, to: move.to, kind: 'dir' as const })),
    ]);

    const label = formatSaveCommandLabel(input);

    this.internalMutationDepth += 1;
    this.indexGeneration += 1;
    this.checkPass.beginMutation(); // P-5: our own writes are identified and dropped at drain
    try {
      let result: { txId: string; opsCompleted: number };
      try {
        result = await this.txEngine.execute('metadata_save', txOps, {
          ...options?.txOptions,
          historyContext: {
            historySessionId: this.historySessionId,
            kind: 'save',
            targetTxId: null,
            label,
            sequence: this.historyNextSequence,
            enforceClass3Immutability: true,
            ...(historyFileOps.length > 0 ? { fileOps: historyFileOps } : {}),
          },
        });
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('SIMULATED_CRASH_')) {
          throw err;
        }
        if (err instanceof HistoryCorruptError) {
          return {
            ok: false,
            code: 'HISTORY_CORRUPT',
            message: HISTORY_CORRUPT_SAVE_MESSAGE,
            nextSteps: HISTORY_UNREADABLE_NEXT_STEP,
            ...(err.filePath ? { affectedPaths: [err.filePath] } : {}),
          };
        }
        if (err instanceof HistoryUnsupportedError) {
          return {
            ok: false,
            code: 'HISTORY_UNSUPPORTED',
            message: 'This save would change the record of where the photo comes from, so TEKA did not save it.',
            nextSteps: 'Rescan the vault, then make your change again.',
            details: err.message,
            ...(err.filePath ? { affectedPaths: [err.filePath] } : {}),
          };
        }
        if (err instanceof HistoryConflictError || err instanceof ConcurrentFileModificationError) {
          return {
            ok: false,
            code: 'HISTORY_CONFLICT',
            message: 'A file changed outside TEKA during the save, so TEKA did not finish it.',
            nextSteps: 'Rescan the vault to see the newer version, then save again.',
            details: err.message,
            ...(err.filePath ? { affectedPaths: [err.filePath] } : {}),
          };
        }
        throw err;
      }

      this.historyNextSequence += txOps.length + 1;
      if (renameOps.length > 0) {
        // The index still points at the pre-move paths; a full rescan is the honest refresh and records the row at
        // the new path the journal already holds.
        await this.rescanAfterWrite();
      } else {
        await this.refreshDbFilesFromDisk(targets.map((t) => t.file));
      }
      for (const sample of normalizedVocabSamples) {
        this.vocabulary.recordFromMetadata(sample);
      }
      this.refreshInMemoryStacks();

      return {
        ok: true,
        data: { txId: result.txId, updatedFiles: targets.length },
      };
    } finally {
      this.internalMutationDepth = Math.max(0, this.internalMutationDepth - 1);
      // P-5: marks recorded during the mutation (e.g. the watcher saw our own writes) are judged
      // HERE, at drain time — the mutation has refreshed the state they describe, so they are
      // dropped; a real external change observed mid-mutation is drained now.
      if (this.internalMutationDepth === 0) {
        this.checkPass.endMutation();
        void this.checkPass.drain();
      }
    }
  }

  async saveMetadataCommand(
    input: MetadataSaveCommandInput,
  ): Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number }>> {
    return this.enqueueMetadataCommand(async () => {
      const res = await this.executeSaveMetadataCommand(input);
      if (!res.ok) return res;
      return { ok: true, data: { txId: res.data.txId, updatedFiles: res.data.updatedFiles } };
    });
  }

  /**
   * S5B-08 §3: sets or clears field locks on every writable file of a shot. The write re-emits the
   * current metadata so only the bag changes; existing locks still hold their on-disk values. A
   * patch that resolves to the on-disk set on every file writes nothing.
   */
  async setFieldLocks(
    shotKey: string,
    lockPatch: LockPatch,
  ): Promise<{ txId: string; updatedFiles: number; lockedFields: string[] }> {
    return this.enqueueMetadataCommand(async () => {
      if (!this.db || !this.txEngine) throw new Error('No vault is open. Open a vault, then try again.');
      const files = this.db.getFilesByShotKey(shotKey);
      const writableFiles = files.filter((f) => isWritableMetadataExtension(f.extension));
      if (writableFiles.length === 0) {
        return { txId: '', updatedFiles: 0, lockedFields: [] };
      }
      const primary =
        writableFiles.find((f) => f.imageRole === 'master') ?? writableFiles[0];
      if (!primary) return { txId: '', updatedFiles: 0, lockedFields: [] };

      // Validate the patch through the S2 helper before reading files, so an unknown key or a
      // lock+unlock conflict propagates without touching disk.
      applyFieldLocks(parseDualLayerMetadata({}), parseDualLayerMetadata({}), lockPatch);

      const secondLanguage = this.readVaultSecondLanguage();
      let primaryResolved: string[] = [];
      let primaryMeta: DualLayerMetadata | null = null;
      let anyChange = false;
      const perFileMetadata = new Map<string, DualLayerMetadata>();

      for (const file of writableFiles) {
        const raw = await this.exiftool.readRawTags(file.rawFsPath);
        const onDiskMeta = parseDualLayerMetadata(raw, { secondLanguage });
        const onDiskLocks = parseLockedFields(raw);
        const resolvedMeta = applyFieldLocks(
          { ...onDiskMeta, lockedFields: onDiskLocks },
          onDiskMeta,
          lockPatch,
        );
        const resolved = resolvedMeta.lockedFields ?? [];
        const same =
          resolved.length === onDiskLocks.length &&
          resolved.every((key, index) => key === onDiskLocks[index]);
        if (!same) anyChange = true;
        perFileMetadata.set(file.fileId, resolvedMeta);
        if (file.fileId === primary.fileId) {
          primaryResolved = resolved;
          primaryMeta = resolvedMeta;
        }
      }

      if (!anyChange) {
        return { txId: '', updatedFiles: 0, lockedFields: primaryResolved };
      }
      if (!primaryMeta) {
        return { txId: '', updatedFiles: 0, lockedFields: primaryResolved };
      }

      const res = await this.executeSaveMetadataCommand(
        {
          items: [{ shotKey, metadata: primaryMeta }],
          lockPatch,
        },
        { perFileMetadata },
      );
      if (!res.ok) {
        if (res.code === 'HISTORY_CORRUPT') {
          throw new HistoryCorruptError(this.journal?.journalPath ?? null, res.message);
        }
        throw new Error(res.message);
      }
      return {
        txId: res.data.txId,
        updatedFiles: res.data.updatedFiles,
        lockedFields: primaryResolved,
      };
    });
  }

  async undoMetadataSave(
    options?: MetadataHistoryExecuteOptions,
  ): Promise<MetadataHistoryResult<{ txId: string; fileOpsReversed: number }>> {
    return this.enqueueMetadataCommand(() => this.executeHistoryRestore('undo', options));
  }

  async redoMetadataSave(
    options?: MetadataHistoryExecuteOptions,
  ): Promise<MetadataHistoryResult<{ txId: string; fileOpsReversed: number }>> {
    return this.enqueueMetadataCommand(() => this.executeHistoryRestore('redo', options));
  }

  private async executeHistoryRestore(
    direction: 'undo' | 'redo',
    options?: MetadataHistoryExecuteOptions,
  ): Promise<MetadataHistoryResult<{ txId: string; fileOpsReversed: number }>> {
    const gateRefusal = await this.checkHistoryCommandGate();
    if (gateRefusal !== null) return gateRefusal;
    if (!this.db || !this.txEngine || !this.journal || !this.historySessionId) {
      throw new Error('No vault is open. Open a vault, then try again.');
    }

    const read = await this.journal.readHistoryRecords();
    const stack = MetadataHistoryStack.fromJournal(read, this.historySessionId);
    if (stack.isCorrupt()) {
      return {
        ok: false,
        code: 'HISTORY_CORRUPT',
        message: HISTORY_CORRUPT_SAVE_MESSAGE,
        nextSteps: HISTORY_UNREADABLE_NEXT_STEP,
      };
    }
    this.historyNextSequence = Math.max(this.historyNextSequence, stack.getNextSequence());

    const entry = direction === 'undo' ? stack.peekUndo() : stack.peekRedo();
    if (!entry) {
      return {
        ok: false,
        code: 'HISTORY_EMPTY',
        message: direction === 'undo' ? 'Nothing to undo.' : 'Nothing to redo.',
        nextSteps: 'Changes you save appear here.',
      };
    }

    if (entry.saveFiles.length !== entry.latestFiles.length || entry.saveFiles.length === 0) {
      return {
        ok: false,
        code: 'HISTORY_CORRUPT',
        message: HISTORY_CORRUPT_SAVE_MESSAGE,
        nextSteps: HISTORY_UNREADABLE_NEXT_STEP,
      };
    }

    // D-139(c): a renaming save is undone by moving the files back, as part of the SAME transaction
    // as the metadata restore. The saved command holds the moves in execution order; undo runs the
    // inverse set in reverse order, redo runs the original set forward. An old command without
    // `fileOps` reverses nothing, exactly as before.
    const vaultRoot = this.archiveRootRaw;
    if (vaultRoot === null) throw new Error(CLOSED_MESSAGE);
    const refuseOutside = (outsidePath: string): MetadataHistoryResult<never> => ({
      ok: false,
      code: 'HISTORY_CONFLICT',
      message: `Cannot ${direction}: this change names a file outside the open vault. Nothing was changed.`,
      nextSteps: SKIP_CHANGE_NEXT_STEP,
      commandTxId: entry.saveCommand.txId,
      affectedPaths: [outsidePath],
    });
    // The journal syncs with the vault, so its paths are claims: nothing is planned until each one resolves inside.
    const savedFileOps: HistoryFileOp[] = [];
    for (const op of entry.saveCommand.fileOps ?? []) {
      const from = resolveVaultPath(vaultRoot, op.from);
      const to = resolveVaultPath(vaultRoot, op.to);
      if (from === null || to === null) return refuseOutside(from === null ? op.from : op.to);
      savedFileOps.push({ from, to, kind: op.kind });
    }

    const fileOps =
      direction === 'undo' ? invertHistoryFileOps(savedFileOps) : [...savedFileOps];

    const fileOpConflict = findHistoryFileOpConflict(vaultRoot, fileOps);
    if (fileOpConflict?.kind === 'outside') return refuseOutside(fileOpConflict.path);
    if (fileOpConflict !== null) {
      const name = path.basename(fileOpConflict.path);
      return {
        ok: false,
        code: 'HISTORY_FILE_MISSING',
        message:
          fileOpConflict.kind === 'missing'
            ? `Cannot ${direction}: “${name}” is not where TEKA left it. Nothing was changed.`
            : `Cannot ${direction}: “${name}” is already there. Nothing was changed.`,
        nextSteps:
          'Restore the missing file or move the other file out of the way, then try again.',
        commandTxId: entry.saveCommand.txId,
        affectedPaths: [fileOpConflict.path],
      };
    }

    const usedInstanceIds = stack.getUsedInstanceIds();
    let allIndexedFiles = this.db.getAllFiles();
    let rescannedOnce = false;
    const txOps: TxOpInput[] = [];
    const resolvedDbFiles: FileRecord[] = [];
    let needsFallbackRescan = false;

    for (let i = 0; i < entry.saveFiles.length; i += 1) {
      const saveFile = entry.saveFiles[i];
      const latestFile = entry.latestFiles[i];
      if (saveFile.documentId !== latestFile.documentId) {
        return {
          ok: false,
          code: 'HISTORY_CORRUPT',
          message: HISTORY_CORRUPT_SAVE_MESSAGE,
          nextSteps: HISTORY_UNREADABLE_NEXT_STEP,
        };
      }
      const latestDocRecord = stack.getLatestFileForDocument(saveFile.documentId) ?? latestFile;

      let liveMatches = allIndexedFiles.filter(
        (f) => f.xmpDocId === saveFile.documentId && (f.isDataless || fs.existsSync(f.rawFsPath)),
      );
      if (!rescannedOnce && liveMatches.length === 0) {
        rescannedOnce = true;
        const dbBeforeRescan: CacheDb | null = this.db;
        await this.rescanArchive();
        // The rescan awaits ExifTool; a vault close (or switch) during it must not be read as a live
        // index — the transaction that follows would run against a closed or foreign database.
        if (this.db !== dbBeforeRescan || !dbBeforeRescan) throw new Error(CLOSED_MESSAGE);
        allIndexedFiles = dbBeforeRescan.getAllFiles();
        liveMatches = allIndexedFiles.filter(
          (f) => f.xmpDocId === saveFile.documentId && (f.isDataless || fs.existsSync(f.rawFsPath)),
        );
      }

      if (liveMatches.length > 1) {
        return {
          ok: false,
          code: 'HISTORY_AMBIGUOUS_ID',
          message: `Cannot ${direction}: this photo has several copies, and TEKA cannot tell which one to change.`,
          nextSteps: `Remove the extra copies and try again, or choose “${SKIP_CHANGE_LABEL}”.`,
          commandTxId: entry.saveCommand.txId,
          affectedPaths: liveMatches.map((m) => m.rawFsPath),
        };
      }

      let targetFile: FileRecord | null = liveMatches.length === 1 ? liveMatches[0] : null;
      let targetPath: string;
      if (targetFile !== null) {
        targetPath = targetFile.rawFsPath;
      } else {
        const storedPath = latestDocRecord.filePath;
        const fallbackPath = resolveVaultPath(vaultRoot, storedPath);
        if (
          fallbackPath === null ||
          !isReallyInside(vaultRoot, fallbackPath) ||
          !fs.existsSync(fallbackPath)
        ) {
          return {
            ok: false,
            code: 'HISTORY_FILE_MISSING',
            message: `Cannot ${direction}: TEKA cannot find “${path.basename(storedPath)}”.`,
            nextSteps: `Put the file back and try again, or choose “${SKIP_CHANGE_LABEL}”.`,
            commandTxId: entry.saveCommand.txId,
            affectedPaths: [fallbackPath ?? storedPath],
          };
        }
        const normFallback = normalizePathNfc(path.resolve(fallbackPath));
        const byPath = allIndexedFiles.find((f) => f.canonicalNfcPath === normFallback) ?? null;
        if (byPath && byPath.xmpDocId && byPath.xmpDocId !== saveFile.documentId) {
          return {
            ok: false,
            code: 'HISTORY_FILE_MISSING',
            message: `Cannot ${direction}: another photo is now in the place of “${path.basename(fallbackPath)}”.`,
            nextSteps: `Put the original file back and try again, or choose “${SKIP_CHANGE_LABEL}”.`,
            commandTxId: entry.saveCommand.txId,
            affectedPaths: [fallbackPath],
          };
        }
        targetFile = byPath;
        targetPath = fallbackPath;
        if (!targetFile) needsFallbackRescan = true;
      }

      if (!isWritableMetadataExtension(path.extname(targetPath))) {
        return {
          ok: false,
          code: 'HISTORY_UNSUPPORTED',
          message: `Cannot ${direction}: TEKA cannot write to “${path.basename(targetPath)}”.`,
          nextSteps: 'You can type the earlier text in again and save it.',
          commandTxId: entry.saveCommand.txId,
          affectedPaths: [targetPath],
        };
      }

      if (targetFile?.isDataless) {
        return {
          ok: false,
          code: 'HISTORY_CONFLICT',
          message: `Cannot ${direction}. ${onlyInDriveMessage(path.basename(targetPath))}`,
          nextSteps: ONLY_IN_DRIVE_NEXT_STEP,
          commandTxId: entry.saveCommand.txId,
          affectedPaths: [targetPath],
        };
      }

      let currentStat;
      try {
        currentStat = await this.platform.statEntry(targetPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return {
            ok: false,
            code: 'HISTORY_FILE_MISSING',
            message: `Cannot ${direction}: TEKA cannot find “${path.basename(targetPath)}”.`,
            nextSteps: `Put the file back and try again, or choose “${SKIP_CHANGE_LABEL}”.`,
            commandTxId: entry.saveCommand.txId,
            affectedPaths: [targetPath],
          };
        }
        throw err;
      }
      if (currentStat.isDataless) {
        return {
          ok: false,
          code: 'HISTORY_CONFLICT',
          message: `Cannot ${direction}. ${onlyInDriveMessage(path.basename(targetPath))}`,
          nextSteps: ONLY_IN_DRIVE_NEXT_STEP,
          commandTxId: entry.saveCommand.txId,
          affectedPaths: [targetPath],
        };
      }

      const currentRaw = await this.exiftool.readRawTags(targetPath);
      const currentDocId =
        typeof currentRaw['XMP-xmpMM:DocumentID'] === 'string'
          ? currentRaw['XMP-xmpMM:DocumentID']
          : null;
      if (currentDocId !== saveFile.documentId) {
        return {
          ok: false,
          code: 'HISTORY_CONFLICT',
          message: `Cannot ${direction}: “${path.basename(targetPath)}” was changed outside TEKA.`,
          nextSteps: SKIP_CHANGE_NEXT_STEP,
          details: `The file no longer has DocumentID ${saveFile.documentId}.`,
          commandTxId: entry.saveCommand.txId,
          affectedPaths: [targetPath],
        };
      }

      const targetSnapshot = direction === 'undo' ? saveFile.before : saveFile.after;
      const expectedCurrentSnapshot = latestFile.after;
      const expectedCurrentInstanceId = latestDocRecord.instanceIdAfter;
      const expectedCurrentStat = latestDocRecord.afterStat;

      const currentSnapshot = extractRestorableSnapshot(currentRaw);
      if (currentSnapshot.digest !== expectedCurrentSnapshot.digest) {
        const v1After = read.v1Entries.some(
          (v1) =>
            v1.documentId === saveFile.documentId &&
            Date.parse(v1.timestamp) >= Date.parse(latestDocRecord.timestamp),
        );
        const tekaReviewNote = v1After ? ' TEKA also recorded a later change to it.' : '';
        return {
          ok: false,
          code: 'HISTORY_CONFLICT',
          message: `Cannot ${direction}: the text in “${path.basename(targetPath)}” has changed since then.`,
          nextSteps: SKIP_CHANGE_NEXT_STEP,
          details: `The metadata differs from the last recorded change.${tekaReviewNote}`,
          commandTxId: entry.saveCommand.txId,
          affectedPaths: [targetPath],
        };
      }

      const currentInstanceId =
        typeof currentRaw['XMP-xmpMM:InstanceID'] === 'string'
          ? currentRaw['XMP-xmpMM:InstanceID']
          : null;
      if (currentInstanceId !== expectedCurrentInstanceId) {
        return {
          ok: false,
          code: 'HISTORY_CONFLICT',
          message: `Cannot ${direction}: “${path.basename(targetPath)}” was changed outside TEKA.`,
          nextSteps: SKIP_CHANGE_NEXT_STEP,
          details: 'The InstanceID differs from the last recorded change.',
          commandTxId: entry.saveCommand.txId,
          affectedPaths: [targetPath],
        };
      }

      const currentFingerprint = ArchiveService.toFileFingerprint(currentStat);
      const expectedContentSha256 = latestDocRecord.afterContentSha256;
      if (expectedContentSha256 !== undefined) {
        const currentContentSha256 = await hashFileStream(targetPath);
        if (currentContentSha256 !== expectedContentSha256) {
          return {
            ok: false,
            code: 'HISTORY_CONFLICT',
            message: `Cannot ${direction}: “${path.basename(targetPath)}” was changed outside TEKA.`,
            nextSteps: SKIP_CHANGE_NEXT_STEP,
            details: 'The file contents differ from the last recorded change.',
            commandTxId: entry.saveCommand.txId,
            affectedPaths: [targetPath],
          };
        }
      } else if (!fingerprintsEqual(currentFingerprint, expectedCurrentStat)) {
        return {
          ok: false,
          code: 'HISTORY_CONFLICT',
          message: `Cannot ${direction}: “${path.basename(targetPath)}” was changed outside TEKA.`,
          nextSteps: SKIP_CHANGE_NEXT_STEP,
          details: 'The file size or date differs from the last recorded change (legacy entry without content hash).',
          commandTxId: entry.saveCommand.txId,
          affectedPaths: [targetPath],
        };
      }

      const planResult = buildRestorePlan({
        target: targetSnapshot,
        currentRaw,
        recordIdentity: {
          documentId: saveFile.documentId,
          originalDocumentId: saveFile.originalDocumentId,
        },
        mintInstanceId: () => mintDistinctInstanceId(usedInstanceIds, currentInstanceId),
      });

      if (isRestoreRefusal(planResult)) {
        return {
          ok: false,
          code: planResult.kind,
          message: `Cannot ${direction}: TEKA cannot safely put back the earlier text in “${path.basename(targetPath)}”.`,
          nextSteps:
            planResult.kind === 'HISTORY_CONFLICT'
              ? SKIP_CHANGE_NEXT_STEP
              : 'You can type the earlier text in again and save it.',
          details: planResult.message,
          commandTxId: entry.saveCommand.txId,
          affectedPaths: [targetPath],
        };
      }

      txOps.push({
        opType: 'exif_args_write',
        sourcePath: targetPath,
        targetPath,
        args: planResult.args,
        jsonPayload: planResult.jsonPayload,
        stampIptcDigest: true,
        operation: direction === 'undo' ? 'metadata_undo' : 'metadata_redo',
        expectedRawTags: planResult.expectedRawTags,
        expectedCurrentDigest: expectedCurrentSnapshot.digest,
        expectedCurrentInstanceId,
        expectedCurrentStat: currentFingerprint,
      });

      if (targetFile) resolvedDbFiles.push(targetFile);
    }

    // The metadata writes run at the file's CURRENT path; the moves then put it back (undo) or
    // forward (redo). Same transaction, so a failure leaves both sides where they were.
    for (const op of fileOps) {
      txOps.push(...safeMoveOps(op, op.kind === 'dir' ? 'rename_dir' : 'rename'));
    }
    if (fileOps.length > 0) {
      // The index still points at the pre-move paths; a full rescan is the honest refresh.
      needsFallbackRescan = true;
    }

    // D-164: the last gate. Whatever the journal or the index said, every file this action would write or
    // move is inside the open vault with links followed, or none of it runs.
    const escaping = txOps
      .flatMap((op) => [op.sourcePath, op.targetPath])
      .find((entry) => !isReallyInside(vaultRoot, entry));
    if (escaping !== undefined) return refuseOutside(escaping);

    if (options?.beforeEngineExecute) {
      await options.beforeEngineExecute();
    }

    this.internalMutationDepth += 1;
    this.indexGeneration += 1;
    this.checkPass.beginMutation();
    try {
      let txResult: { txId: string; opsCompleted: number };
      try {
        txResult = await this.txEngine.execute(
          direction === 'undo' ? 'metadata_undo' : 'metadata_redo',
          txOps,
          {
            ...options?.txOptions,
            historyContext: {
              historySessionId: this.historySessionId,
              kind: direction,
              targetTxId: entry.saveCommand.txId,
              label: entry.saveCommand.label,
              sequence: this.historyNextSequence,
              ...(fileOps.length > 0 ? { fileOps: toStoredFileOps(vaultRoot, fileOps) } : {}),
            },
          },
        );
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('SIMULATED_CRASH_')) {
          throw err;
        }
        if (err instanceof HistoryCorruptError) {
          return {
            ok: false,
            code: 'HISTORY_CORRUPT',
            message: HISTORY_CORRUPT_SAVE_MESSAGE,
            nextSteps: HISTORY_UNREADABLE_NEXT_STEP,
            ...(err.filePath ? { affectedPaths: [err.filePath] } : {}),
          };
        }
        if (err instanceof HistoryUnsupportedError) {
          return {
            ok: false,
            code: 'HISTORY_UNSUPPORTED',
            message: `Cannot ${direction}: TEKA cannot safely put back the earlier text.`,
            nextSteps: 'You can type the earlier text in again and save it.',
            details: err.message,
            commandTxId: entry.saveCommand.txId,
            ...(err.filePath ? { affectedPaths: [err.filePath] } : {}),
          };
        }
        if (
          err instanceof HistoryConflictError ||
          err instanceof ConcurrentFileModificationError ||
          err instanceof MetadataValidationError
        ) {
          return {
            ok: false,
            code: 'HISTORY_CONFLICT',
            message: `Cannot ${direction}: a file changed meanwhile, or TEKA could not write to it safely.`,
            nextSteps: `Rescan the vault and try again, or choose “${SKIP_CHANGE_LABEL}”.`,
            details: err.message,
            commandTxId: entry.saveCommand.txId,
            ...('filePath' in err && typeof err.filePath === 'string'
              ? { affectedPaths: [err.filePath] }
              : {}),
          };
        }
        throw err;
      }

      this.historyNextSequence += txOps.length + 1;
      if (needsFallbackRescan) {
        await this.rescanAfterWrite();
      } else {
        await this.refreshDbFilesFromDisk(resolvedDbFiles);
        this.refreshInMemoryStacks();
      }

      return {
        ok: true,
        code: 'HISTORY_RESTORE_VERIFIED',
        data: { txId: txResult.txId, fileOpsReversed: fileOps.length },
      };
    } finally {
      this.internalMutationDepth = Math.max(0, this.internalMutationDepth - 1);
      if (this.internalMutationDepth === 0) {
        this.checkPass.endMutation();
        void this.checkPass.drain();
      }
    }
  }

  async retireMetadataHistoryCommand(
    targetTxId: string,
    reason: MetadataRetirementReason,
  ): Promise<MetadataHistoryResult<{ retirementId: string; targetTxId: string }>> {
    return this.enqueueMetadataCommand(async () => {
      const gateRefusal = await this.checkHistoryCommandGate();
      if (gateRefusal !== null) return gateRefusal;
      if (!this.historySessionId || !this.journal) throw new Error('No vault is open. Open a vault, then try again.');

      const read = await this.journal.readHistoryRecords();
      const stack = MetadataHistoryStack.fromJournal(read, this.historySessionId);
      if (stack.isCorrupt()) {
        return {
          ok: false,
          code: 'HISTORY_CORRUPT',
          message: HISTORY_CORRUPT_SAVE_MESSAGE,
          nextSteps: HISTORY_UNREADABLE_NEXT_STEP,
        };
      }

      const undoTop = stack.peekUndo();
      const redoTop = stack.peekRedo();
      const matchesActive =
        undoTop?.saveCommand.txId === targetTxId || redoTop?.saveCommand.txId === targetTxId;
      if (!matchesActive) {
        return {
          ok: false,
          code: 'HISTORY_EMPTY',
          message: 'This change is no longer in the undo list. Nothing was changed.',
          nextSteps: 'You can close this message and go on.',
        };
      }

      const retirementId = crypto.randomUUID();
      const sequence = Math.max(this.historyNextSequence, stack.getNextSequence());
      try {
        await this.journal.appendRetirementRecord({
          schemaVersion: 2,
          recordType: 'retirement',
          retirementId,
          historySessionId: this.historySessionId,
          sequence,
          targetTxId,
          timestamp: new Date().toISOString(),
          reason,
        });
      } catch (err) {
        if (err instanceof HistoryCorruptError) {
          return {
            ok: false,
            code: 'HISTORY_CORRUPT',
            message: HISTORY_CORRUPT_SAVE_MESSAGE,
            nextSteps: HISTORY_UNREADABLE_NEXT_STEP,
            ...(err.filePath ? { affectedPaths: [err.filePath] } : {}),
          };
        }
        throw err;
      }
      this.historyNextSequence = sequence + 1;

      return {
        ok: true,
        data: { retirementId, targetTxId },
      };
    });
  }

  async saveStackMetadata(
    shotKey: string,
    metadata: DualLayerMetadata,
  ): Promise<ImageStack | null> {
    if (!this.db || !this.cachePaths || !this.archiveRootNfc || !this.txEngine) {
      throw new Error('No vault is open. Open a vault, then try again.');
    }

    const files = this.db.getFilesByShotKey(shotKey);
    if (files.length === 0) return null;

    const writableFiles = files.filter((f) => isWritableMetadataExtension(f.extension));
    if (writableFiles.length === 0) {
      this.db.rebuildDerivedIndexes();
      this.vocabulary.recordFromMetadata(metadata);
      this.refreshInMemoryStacks();
      return this.stackIndex.get(shotKey) ?? null;
    }

    const res = await this.saveMetadataCommand({ items: [{ shotKey, metadata }] });
    if (!res.ok) {
      if (res.code === 'HISTORY_CORRUPT') {
        throw new HistoryCorruptError(this.journal?.journalPath ?? null, res.message);
      }
      throw new Error(res.message);
    }
    return this.stackIndex.get(shotKey) ?? null;
  }

  async batchSaveStackMetadata(
    shotKeys: string[],
    patch: BatchMetadataPatch,
  ): Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number; updatedStacks: number }>> {
    return this.enqueueMetadataCommand(async () => {
      const gateRefusal = await this.checkHistoryCommandGate();
      if (gateRefusal !== null) return gateRefusal;
      if (!this.db || !this.cachePaths || !this.archiveRootNfc || !this.txEngine) {
        throw new Error('No vault is open. Open a vault, then try again.');
      }

      const items: Array<{ shotKey: string; metadata: DualLayerMetadata }> = [];
      const secondLanguage = this.readVaultSecondLanguage();
      for (const key of shotKeys) {
        const stack = this.stackIndex.get(key);
        if (!stack) continue;

        const writable = this.db
          .getFilesByShotKey(key)
          .filter((f) => isWritableMetadataExtension(f.extension));
        const primary = writable.find((f) => f.imageRole === 'master') ?? writable[0] ?? null;

        let freshDiskMeta: DualLayerMetadata | null = null;
        if (primary && !primary.isDataless && fs.existsSync(primary.rawFsPath)) {
          try {
            const st = await this.platform.statEntry(primary.rawFsPath);
            if (!st.isDataless) {
              const rawTags = await this.exiftool.readRawTags(primary.rawFsPath);
              freshDiskMeta = parseDualLayerMetadata(rawTags, { secondLanguage });
            }
          } catch {
            freshDiskMeta = null;
          }
        }

        const isOther = stack.assetRole === 'other';
        if (isOther && patch.assignArtwork) {
          throw new Error(
            `"${stack.baseName}" is classified as Other, so it cannot be assigned to an artwork. Nothing was saved.`,
          );
        }

        const defaultArtworks =
          stack.assetRole === 'exhibition_view' || isOther
            ? []
            : [
                {
                  invNo: generateArtworkInvNo(stack.year),
                  title: stack.displayTitle,
                  creator: null,
                  year: stack.year,
                  medium: null,
                  heightCm: null,
                  widthCm: null,
                  depthCm: null,
                  dimensionsRaw: stack.parsed.dimensionsRaw,
                  copyright: null,
                },
              ];

        const base: DualLayerMetadata =
          freshDiskMeta &&
          (freshDiskMeta.artworks.length > 0 ||
            freshDiskMeta.eventTitle !== null ||
            freshDiskMeta.documentId !== null ||
            stack.metadata !== null)
            ? freshDiskMeta
            : stack.metadata ?? {
                assetType: stack.assetRole === 'exhibition_view' ? 'view' : 'artwork',
                shotVariant: freshDiskMeta?.shotVariant ?? stack.parsed.shotVariant,
                artworks: defaultArtworks,
                eventTitle: freshDiskMeta?.eventTitle ?? null,
                eventKind: freshDiskMeta?.eventKind ?? null,
                showKind: freshDiskMeta?.showKind ?? null,
                venue: freshDiskMeta?.venue ?? stack.parsed.venue,
                city: freshDiskMeta?.city ?? null,
                country: freshDiskMeta?.country ?? null,
                curator: freshDiskMeta?.curator ?? null,
                photographer: freshDiskMeta?.photographer ?? null,
                credit: freshDiskMeta?.credit ?? null,
                copyright: freshDiskMeta?.copyright ?? null,
                destinations: freshDiskMeta?.destinations ?? [],
                autoGeneratedJpeg: freshDiskMeta?.autoGeneratedJpeg ?? false,
                captionExtra: freshDiskMeta?.captionExtra ?? null,
                documentId: freshDiskMeta?.documentId ?? null,
                instanceId: freshDiskMeta?.instanceId ?? null,
              };

        const nextDests = new Set(base.destinations);
        for (const d of patch.addDestinations ?? []) {
          nextDests.add(d);
        }

        const nextMeta: DualLayerMetadata = {
          ...base,
          // A file without a type tag reads as an artwork; the path already said it is not one.
          ...(isOther ? { assetType: 'other' as const } : {}),
          eventTitle: patch.eventTitle !== undefined ? patch.eventTitle : base.eventTitle,
          eventKind: patch.eventKind !== undefined ? patch.eventKind : base.eventKind ?? null,
          showKind:
            patch.eventParticipants !== undefined
              ? deriveEventComposition(patch.eventParticipants)
              : patch.showKind !== undefined
                ? patch.showKind
                : base.showKind ?? null,
          ...(patch.eventParticipants !== undefined
            ? { eventParticipants: patch.eventParticipants }
            : base.eventParticipants
              ? { eventParticipants: base.eventParticipants }
              : {}),
          venue: patch.venue !== undefined ? patch.venue : base.venue,
          city: patch.city !== undefined ? patch.city : base.city,
          country: patch.country !== undefined ? patch.country : base.country,
          curator:
            patch.curator === undefined
              ? base.curator
              : patch.curator === null
                ? null
                : replaceFirstPerson(base.curator, patch.curator),
          photographer: patch.photographer !== undefined ? patch.photographer : base.photographer,
          credit: patch.credit !== undefined ? patch.credit : base.credit,
          copyright: patch.copyright !== undefined ? patch.copyright : base.copyright,
          destinations: Array.from(nextDests),
          artworks: patch.assignArtwork ? [patch.assignArtwork] : base.artworks,
        };

        items.push({ shotKey: key, metadata: nextMeta });
      }

      const res = await this.executeSaveMetadataCommand({ items });
      if (!res.ok) return res;
      return {
        ok: true,
        data: {
          txId: res.data.txId,
          updatedFiles: res.data.updatedFiles,
          updatedStacks: items.length,
        },
      };
    });
  }

  private async refreshDbFilesFromDisk(files: readonly FileRecord[]): Promise<void> {
    if (!this.db || files.length === 0) return;
    const updates: Array<{
      fileId: string;
      meta: DualLayerMetadata;
      stat: {
        stSize: number;
        stMtimeMs: number;
        stDev: number;
        stIno: number;
        headTailHash: string | null;
      };
    }> = [];
    const secondLanguage = this.readVaultSecondLanguage();

    for (const file of files) {
      const freshTags = await this.exiftool.readRawTags(file.rawFsPath);
      const parsed = parseDualLayerMetadata(freshTags, { secondLanguage });
      const st = await this.platform.statEntry(file.rawFsPath);
      this.recentSelfWrites.set(normalizePathNfc(path.resolve(file.rawFsPath)), {
        stSize: st.stSize,
        stMtimeMs: st.stMtimeMs,
        stDev: st.stDev,
        stIno: st.stIno,
        expiresAt: Date.now() + ArchiveService.SELF_WRITE_SUPPRESS_TTL_MS,
      });
      const headTailHash = await hashSample(file.rawFsPath).catch(() => null);
      updates.push({
        fileId: file.fileId,
        meta: parsed,
        stat: {
          stSize: st.stSize,
          stMtimeMs: st.stMtimeMs,
          stDev: st.stDev,
          stIno: st.stIno,
          headTailHash,
        },
      });
    }
    this.db.updateFilesMetadataBatch(updates);
  }

  /**
   * D-147 / S14b-2: remember which file presents a shot on its card. This is a presentation
   * preference, not a document edit — it is saved in `.teka/presentation.json`, touches no photo and
   * never enters the undo history. `null` clears the choice and restores the automatic pick.
   */
  setShotCover(shotKey: string, fileId: string | null): ImageStack | null {
    if (!this.db || !this.archiveRootRaw) {
      throw new Error('No vault is open. Open a vault, then try again.');
    }
    const files = this.db.getFilesByShotKey(shotKey);
    if (files.length === 0) return null;

    let cover: FileRecord | null = null;
    if (fileId !== null) {
      cover = files.find((candidate) => candidate.fileId === fileId) ?? null;
      if (!cover) {
        throw new Error(`File ${fileId} does not belong to shot ${shotKey}.`);
      }
      if (!canServeAsShotCover(cover)) {
        throw new Error(`File ${fileId} cannot present a shot (sidecars are not images).`);
      }
    }
    this.guard?.assertWritableSync();
    saveShotCover(this.archiveRootRaw, this.db.getAllFiles(), files, cover);

    this.refreshInMemoryStacks();
    return this.stackIndex.get(shotKey) ?? null;
  }

  /**
   * Saves the display position of a shot (`>= 1`, or `null` to clear) in `.teka/presentation.json`.
   * No photo is written, so nothing is uploaded again and the undo history is unaffected.
   */
  async setStackOrder(shotKey: string, order: number | null): Promise<ImageStack | null> {
    if (order !== null && (!Number.isInteger(order) || order < 1)) {
      throw new RangeError(
        `StackOrder must be a positive integer or null (received ${String(order)}).`,
      );
    }
    if (!this.db || !this.archiveRootRaw) {
      throw new Error('No vault is open. Open a vault, then try again.');
    }
    const files = this.db.getFilesByShotKey(shotKey);
    if (files.length === 0) return null;

    this.guard?.assertWritableSync();
    saveShotOrders(this.archiveRootRaw, this.db.getAllFiles(), [{ files, order }]);
    this.refreshInMemoryStacks();
    return this.stackIndex.get(shotKey) ?? null;
  }

  /** Assigns the display positions `1..N` across `orderedShotKeys` in one write; see `setStackOrder`. */
  async reorderStacks(orderedShotKeys: string[]): Promise<void> {
    if (!this.db || !this.archiveRootRaw) {
      throw new Error('No vault is open. Open a vault, then try again.');
    }
    const uniqueKeys = [...new Set(orderedShotKeys)].filter(Boolean);
    if (uniqueKeys.length === 0) return;

    const { db } = this;
    this.guard?.assertWritableSync();
    saveShotOrders(
      this.archiveRootRaw,
      db.getAllFiles(),
      uniqueKeys.map((shotKey, idx) => ({ files: db.getFilesByShotKey(shotKey), order: idx + 1 })),
    );
    this.refreshInMemoryStacks();
  }

  private resolveCleanupCandidates(
    targetPaths?: string[],
  ): Array<{ filePath: string; fileRecord?: FileRecord }> {
    if (targetPaths) {
      const byNormPath = new Map<string, FileRecord>();
      if (this.db) {
        for (const f of this.db.getAllFiles()) {
          byNormPath.set(normalizePathNfc(path.resolve(f.rawFsPath)), f);
        }
      }
      return targetPaths.map((rawPath) => {
        const resolved = path.resolve(rawPath);
        return {
          filePath: resolved,
          fileRecord: byNormPath.get(normalizePathNfc(resolved)),
        };
      });
    }

    if (!this.db) {
      throw new Error('No vault is open. Open a vault, then try again.');
    }

    return this.db
      .getAllFiles()
      .filter((f) => isWritableMetadataExtension(f.extension))
      .map((f) => ({ filePath: f.rawFsPath, fileRecord: f }));
  }

  /**
   * Read-only scan counting exact closed-vocabulary legacy TEKA tokens (`isLegacyTekaToken`)
   * before running `cleanLegacyKeywords()`. Never modifies disk.
   */
  async previewLegacyKeywordCleanup(targetPaths?: string[]): Promise<LegacyCleanupPreview> {
    const candidates = this.resolveCleanupCandidates(targetPaths);
    const localWritablePaths: string[] = [];

    for (const c of candidates) {
      if (c.fileRecord?.isDataless) continue;
      if (!isWritableMetadataExtension(path.extname(c.filePath))) continue;
      if (!fs.existsSync(c.filePath)) continue;
      try {
        const st = await this.platform.statEntry(c.filePath);
        if (st.isDataless || !st.isFile) continue;
      } catch {
        continue;
      }
      localWritablePaths.push(c.filePath);
    }

    const tokenCounts: Record<string, number> = {};
    const affectedPaths: string[] = [];
    let affectedFiles = 0;
    let totalTokensToRemove = 0;

    if (localWritablePaths.length > 0) {
      const tagMap = await this.exiftool.readRawTagsBatch(localWritablePaths);
      for (const filePath of localWritablePaths) {
        const raw = tagMap.get(path.resolve(filePath));
        if (!raw) continue;
        const { xmpSubject, iptcKeywords } = extractRawKeywordSets(raw);
        const tokens = extractLegacyTekaTokens([...xmpSubject, ...iptcKeywords]);
        if (tokens.length === 0) continue;

        affectedFiles += 1;
        affectedPaths.push(filePath);
        totalTokensToRemove += tokens.length;
        for (const token of tokens) {
          tokenCounts[token] = (tokenCounts[token] ?? 0) + 1;
        }
      }
    }

    return {
      totalFiles: localWritablePaths.length,
      affectedFiles,
      tokenCounts,
      totalTokensToRemove,
      affectedPaths,
    };
  }

  /**
   * Migrates any legacy v0.1.1 token state into `XMP-teka:*` and removes ONLY exact
   * closed-vocabulary legacy tokens (`isLegacyTekaToken`) from `XMP-dc:Subject` & `IPTC:Keywords`,
   * preserving all foreign/look-alike keywords verbatim and logging before/after snapshots to the journal.
   */
  async cleanLegacyKeywords(targetPaths?: string[]): Promise<LegacyCleanupResult> {
    const candidates = this.resolveCleanupCandidates(targetPaths);
    const skippedFiles: Array<{ filePath: string; reason: string }> = [];
    const writableCandidates: Array<{ filePath: string; fileRecord?: FileRecord }> = [];

    for (const c of candidates) {
      if (c.fileRecord?.isDataless) {
        skippedFiles.push({ filePath: c.filePath, reason: 'Only in Google Drive, not on this computer' });
        continue;
      }
      if (!isWritableMetadataExtension(path.extname(c.filePath))) {
        skippedFiles.push({ filePath: c.filePath, reason: 'Unsupported or read-only format' });
        continue;
      }
      if (!fs.existsSync(c.filePath)) {
        skippedFiles.push({ filePath: c.filePath, reason: 'File not found' });
        continue;
      }
      try {
        const st = await this.platform.statEntry(c.filePath);
        if (st.isDataless) {
          skippedFiles.push({ filePath: c.filePath, reason: 'Only in Google Drive, not on this computer' });
          continue;
        }
        if (!st.isFile) {
          skippedFiles.push({ filePath: c.filePath, reason: 'Not a regular file' });
          continue;
        }
      } catch (err) {
        skippedFiles.push({
          filePath: c.filePath,
          reason: err instanceof Error ? err.message : String(err),
        });
        continue;
      }
      writableCandidates.push(c);
    }

    const txOps: TxOpInput[] = [];
    const cleanedRecords: FileRecord[] = [];
    let tokensRemoved = 0;

    if (writableCandidates.length > 0) {
      const tagMap = await this.exiftool.readRawTagsBatch(
        writableCandidates.map((c) => c.filePath),
      );
      for (const c of writableCandidates) {
        const raw = tagMap.get(path.resolve(c.filePath));
        if (!raw) continue;
        const { xmpSubject, iptcKeywords } = extractRawKeywordSets(raw);
        const tokens = extractLegacyTekaTokens([...xmpSubject, ...iptcKeywords]);
        if (tokens.length === 0) continue;

        const parsed = parseDualLayerMetadata(raw);
        const args = buildCleanLegacyTokensArgs(raw, parsed);
        if (args.length === 0) continue;

        tokensRemoved += tokens.length;
        if (c.fileRecord) cleanedRecords.push(c.fileRecord);
        txOps.push({
          opType: 'exif_args_write',
          sourcePath: c.filePath,
          targetPath: c.filePath,
          args,
          stampIptcDigest: true,
          operation: 'legacy_cleanup',
          expectedTeka: extractExpectedTekaFromWritePlan(undefined, args),
        });
      }
    }

    if (txOps.length === 0) {
      return {
        txId: '',
        processedFiles: writableCandidates.length,
        cleanedFiles: 0,
        tokensRemoved: 0,
        skippedFiles,
      };
    }

    this.internalMutationDepth += 1;
    this.indexGeneration += 1;
    this.checkPass.beginMutation(); // P-5: our own writes are identified and dropped at drain
    try {
      // R-18: one write path. The legacy cleanup runs through the WAL engine — always, because the
      // cleanup only ever runs with an archive (and therefore an engine) open.
      if (!this.txEngine) {
        throw new Error('No vault is open. Open a vault, then try again.');
      }
      const res = await this.txEngine.execute('legacy_cleanup', txOps);
      const txId = res.txId;

      if (this.db && cleanedRecords.length > 0) {
        await this.refreshDbFilesFromDisk(cleanedRecords);
        this.refreshInMemoryStacks();
      }

      return {
        txId,
        processedFiles: writableCandidates.length,
        cleanedFiles: txOps.length,
        tokensRemoved,
        skippedFiles,
      };
    } finally {
      this.internalMutationDepth = Math.max(0, this.internalMutationDepth - 1);
      // P-5: marks recorded during the mutation (e.g. the watcher saw our own writes) are judged
      // HERE, at drain time — the mutation has refreshed the state they describe, so they are
      // dropped; a real external change observed mid-mutation is drained now.
      if (this.internalMutationDepth === 0) {
        this.checkPass.endMutation();
        void this.checkPass.drain();
      }
    }
  }

  /**
   * Restores exact removed legacy tokens verbatim from the app-data JSONL journal
   * for the latest (or specified) `legacy_cleanup` batch, resolving moved files via `xmpMM:DocumentID`.
   */
  async undoLegacyKeywordCleanup(txId?: string): Promise<LegacyUndoResult> {
    const vaultRoot = this.archiveRootRaw;
    if (!this.journal || vaultRoot === null) {
      return { txId: txId ?? '', restoredFiles: 0, skippedFiles: [] };
    }
    const batch = await this.journal.findLatestLegacyCleanupBatch(txId);
    if (batch.length === 0) {
      return { txId: txId ?? '', restoredFiles: 0, skippedFiles: [] };
    }

    const batchTxId = batch[0].txId;
    const skippedFiles: Array<{ filePath: string; reason: string }> = [];
    const txOps: TxOpInput[] = [];
    const affectedRecords: FileRecord[] = [];

    const dbFiles = this.db?.getAllFiles() ?? [];
    const dbByPath = new Map(
      dbFiles.map((f) => [normalizePathNfc(path.resolve(f.rawFsPath)), f]),
    );
    const dbByDocId = new Map<string, FileRecord>();
    for (const f of dbFiles) {
      if (f.xmpDocId && !dbByDocId.has(f.xmpDocId)) {
        dbByDocId.set(f.xmpDocId, f);
      }
    }

    for (const entry of batch) {
      const recordedPath = resolveVaultPath(vaultRoot, entry.filePath);
      let targetPath = recordedPath ?? entry.filePath;
      let dbRecord = dbByPath.get(normalizePathNfc(path.resolve(targetPath)));

      const outside = recordedPath === null || !isReallyInside(vaultRoot, recordedPath);
      if (outside || !fs.existsSync(targetPath)) {
        const byDoc =
          entry.documentId && !entry.documentId.startsWith('path:')
            ? dbByDocId.get(entry.documentId)
            : undefined;
        if (byDoc && fs.existsSync(byDoc.rawFsPath) && isReallyInside(vaultRoot, byDoc.rawFsPath)) {
          targetPath = byDoc.rawFsPath;
          dbRecord = byDoc;
        } else {
          skippedFiles.push({
            filePath: targetPath,
            reason: 'File not found (moved or deleted)',
          });
          continue;
        }
      }

      if (!isWritableMetadataExtension(path.extname(targetPath))) {
        skippedFiles.push({ filePath: targetPath, reason: 'Unsupported or read-only format' });
        continue;
      }

      try {
        const st = await this.platform.statEntry(targetPath);
        if (st.isDataless) {
          skippedFiles.push({ filePath: targetPath, reason: 'Only in Google Drive, not on this computer' });
          continue;
        }
      } catch (err) {
        skippedFiles.push({
          filePath: targetPath,
          reason: err instanceof Error ? err.message : String(err),
        });
        continue;
      }

      const args = buildUndoLegacyCleanupArgs(entry);
      if (args.length === 0) continue;

      if (dbRecord) affectedRecords.push(dbRecord);
      txOps.push({
        opType: 'exif_args_write',
        sourcePath: targetPath,
        targetPath,
        args,
        stampIptcDigest: true,
        operation: 'legacy_cleanup_undo',
        expectedTeka: {},
      });
    }

    if (txOps.length === 0) {
      return { txId: batchTxId, restoredFiles: 0, skippedFiles };
    }

    this.internalMutationDepth += 1;
    this.indexGeneration += 1;
    this.checkPass.beginMutation(); // P-5: our own writes are identified and dropped at drain
    try {
      if (!this.txEngine) {
        throw new Error('No vault is open. Open a vault, then try again.');
      }
      await this.txEngine.execute('legacy_cleanup_undo', txOps);

      if (this.db && affectedRecords.length > 0) {
        await this.refreshDbFilesFromDisk(affectedRecords);
        this.refreshInMemoryStacks();
      }

      return {
        txId: batchTxId,
        restoredFiles: txOps.length,
        skippedFiles,
      };
    } finally {
      this.internalMutationDepth = Math.max(0, this.internalMutationDepth - 1);
      // P-5: marks recorded during the mutation (e.g. the watcher saw our own writes) are judged
      // HERE, at drain time — the mutation has refreshed the state they describe, so they are
      // dropped; a real external change observed mid-mutation is drained now.
      if (this.internalMutationDepth === 0) {
        this.checkPass.endMutation();
        void this.checkPass.drain();
      }
    }
  }

  formatTombstoneCaption(metadata: DualLayerMetadata): string {
    return formatTombstoneCaption(metadata);
  }

  checkStackRenameWarnings(shotKey: string): string[] {
    if (!this.db) return [];
    const files = this.db.getFilesByShotKey(shotKey);
    const rawPaths = files.filter((f) => f.imageRole === 'raw').map((f) => f.rawFsPath);
    return detectCaptureOneWarnings(rawPaths);
  }

  /**
   * Atomically renames the archive files of a shot (master, web, anything else TEKA placed) via WAL tx.
   *
   * D-82/D-94: a camera original never belongs to TEKA's naming. D-94 tolerates a hand-dropped original joining its
   * shot on disk, so the filter is on the measured role, not on absence: raws and sidecars are reported back as
   * `leftUntouched` and stay under the camera's name, exactly like `planArtworkRename` treats a hand-dropped original.
   */
  async renameShotImages(
    shotKey: string,
    newBaseName: string,
    options: TxExecuteOptions = {},
  ): Promise<{ txId: string; leftUntouched: string[] }> {
    if (!this.db || !this.txEngine) {
      throw new Error('No vault is open. Open a vault, then try again.');
    }
    const files = this.db.getFilesByShotKey(shotKey);
    if (files.length === 0) {
      throw new Error('This shot is no longer in the vault. Rescan the vault, then try again.');
    }

    const cleanNewBase = toNfc(newBaseName).trim();
    const renamable = files.filter(
      (file) =>
        file.imageRole !== 'raw' &&
        file.imageRole !== 'sidecar' &&
        !isReadOnlyMasterExtension(file.extension) &&
        file.rawFsPath,
    );
    const leftUntouched = files
      .filter((file) => !renamable.includes(file))
      .map((file) => file.rawFsPath);

    const rawPairs = renamable.map((file) => {
      const targetName = buildRenamedFileName(file.fileNameNfc, cleanNewBase);
      const targetPath = path.join(path.dirname(file.rawFsPath), targetName);
      return { sourcePath: file.rawFsPath, targetPath };
    });

    const ordered = planSafeRenameOrder(rawPairs);
    const txOps: TxOpInput[] = ordered.map((p) => ({
      opType: 'rename',
      sourcePath: p.sourcePath,
      targetPath: p.targetPath,
    }));

    this.internalMutationDepth += 1;
    this.indexGeneration += 1;
    this.checkPass.beginMutation(); // P-5: our own writes are identified and dropped at drain
    try {
      const result = await this.txEngine.execute('shot_rename', txOps, options);
      await this.rescanAfterWrite();
      return { txId: result.txId, leftUntouched };
    } finally {
      this.internalMutationDepth = Math.max(0, this.internalMutationDepth - 1);
      // P-5: marks recorded during the mutation (e.g. the watcher saw our own writes) are judged
      // HERE, at drain time — the mutation has refreshed the state they describe, so they are
      // dropped; a real external change observed mid-mutation is drained now.
      if (this.internalMutationDepth === 0) {
        this.checkPass.endMutation();
        void this.checkPass.drain();
      }
    }
  }

  /**
   * Resolves the artwork folder that owns `artworkInvNo` from the index. The primary files' logical parent is the
   * artwork folder — a master file in `<work>_master/` already nests under it — and `resolveArtworkSubject` re-checks
   * that the folder really is the work's box. A work whose primary files do not share a folder is left alone.
   */
  private findArtworkFolderForInvNo(artworkInvNo: string): string | null {
    if (!this.db) return null;
    const primary = this.db
      .getReferencingFilesForArtwork(artworkInvNo)
      .filter((ref) => ref.refRole === 'primary');
    const candidates = Array.from(
      new Set(primary.map((ref) => normalizePathNfc(path.resolve(ref.file.logicalParentDirNfc)))),
    );
    for (const candidate of candidates) {
      const resolution = resolveArtworkSubject(this.db, candidate);
      if (resolution.kind === 'resolved' && resolution.subject.artworkInvNo === artworkInvNo) {
        return resolution.subject.folderPath;
      }
    }
    return null;
  }

  /**
   * Resolves the typed rename subject for a folder from the index (P-1 / R-01). The renderer asks for
   * the subject before renaming; a folder that is not one artwork folder throws here already.
   */
  resolveArtworkSubjectForFolder(folderPath: string): {
    artworkInvNo: string;
    folderPath: string;
    year: string | null;
    heightCm: number | null;
    widthCm: number | null;
    depthCm: number | null;
  } {
    if (!this.db) {
      throw new Error('No vault is open. Open a vault, then try again.');
    }
    const resolution = resolveArtworkSubject(this.db, folderPath);
    if (resolution.kind === 'error') {
      throw new Error(resolution.error);
    }
    return resolution.subject;
  }

  /**
   * Renames an artwork and applies the requested label changes: the folder, its `_master` child, and every file named
   * after it, in one journaled transaction (D-81, D-101). The inventory number and every file's content are untouched —
   * a rename is a label change.
   *
   * P-1 / R-01: the subject is TYPED — an inventory number plus the folder that owns it, resolved from the index, not
   * a bare path the UI held. A folder that is not an artwork folder (a show folder holding views of many works, an
   * event folder) is refused here instead of destroying it: the old path-only signature let "rename artwork" on an
   * exhibition view retitle every work in the show.
   *
   * The plan is built from the CURRENT artwork row overlaid with `changes`, so a dimensions-only edit renames the
   * folder and every file (the folder name carries the dimension slug) while the title stays as it is, and a title and
   * a dimension change together land ONE folder name, not two sequential renames. When the year changes the folder
   * moves into `<archiveRoot>/<newYear>/`, checked for collisions in the target year directory.
   *
   * The plan is refused outright on any collision, so a duplicate name cannot merge two works and a half-move cannot
   * happen: either every rename commits or none does.
   */
  async renameArtworkTo(
    subject: { artworkInvNo: string; folderPath: string },
    changes: {
      title?: string;
      heightCm?: number | null;
      widthCm?: number | null;
      depthCm?: number | null;
      year?: string | number | null;
    },
  ): Promise<{ txId: string; metadataTxId: string; folderMoved: boolean; movedTo: string | null }> {
    if (!this.db || !this.txEngine) {
      throw new Error('No vault is open. Open a vault, then try again.');
    }
    const resolution = resolveArtworkSubject(this.db, subject.folderPath);
    if (resolution.kind === 'error') {
      throw new Error(resolution.error);
    }
    const resolved = resolution.subject;
    if (subject.artworkInvNo && subject.artworkInvNo !== resolved.artworkInvNo) {
      throw new Error(
        `The folder ${path.basename(resolved.folderPath)} does not own inventory number ${subject.artworkInvNo} (it owns ${resolved.artworkInvNo}) — refusing.`,
      );
    }
    const folder = resolved.folderPath;
    const folderName = path.basename(folder);
    const parentDir = path.dirname(folder);
    const files = this.db.getFilesUnderFolder(folder);
    if (files.length === 0) {
      throw new Error(`No indexed files under ${folderName}.`);
    }

    // The row overlaid with the requested changes — never parsed out of the folder label.
    const title = changes.title !== undefined ? changes.title.trim() : (resolved.currentTitle ?? '');
    const heightCm = changes.heightCm !== undefined ? changes.heightCm : resolved.heightCm;
    const widthCm = changes.widthCm !== undefined ? changes.widthCm : resolved.widthCm;
    const depthCm = changes.depthCm !== undefined ? changes.depthCm : resolved.depthCm;
    const explicitYear =
      changes.year !== undefined && changes.year !== null && String(changes.year).trim()
        ? String(changes.year).trim()
        : null;
    if (
      explicitYear !== null &&
      (explicitYear === '.' || explicitYear === '..' || /[\\/]/.test(explicitYear))
    ) {
      throw new Error(`"${explicitYear}" is not a usable year folder name.`);
    }
    const currentYearDirName = path.basename(parentDir);
    // Only an explicit different year relocates the work; a dimensions-only edit never changes its year directory.
    const targetYearDir =
      explicitYear !== null && explicitYear !== currentYearDirName
        ? path.join(this.archiveRootNfc ?? parentDir, explicitYear)
        : undefined;

    // Collisions are checked where the folder is going, not where it is coming from — and reading a missing target year
    // directory is not a write.
    const siblingDir = targetYearDir ?? parentDir;
    const siblings = fs.existsSync(siblingDir)
      ? fs
          .readdirSync(siblingDir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
      : [];

    const plan = planArtworkRename({
      folderPath: folder,
      filePaths: resolved.filePaths,
      newTitle: title,
      siblingFolderNames: siblings,
      year: explicitYear ?? resolved.year ?? currentYearDirName,
      heightCm,
      widthCm,
      depthCm,
      ...(targetYearDir ? { targetYearDir } : {}),
    });

    if (plan.conflicts.length > 0) {
      throw new Error(plan.conflicts.join('\n'));
    }
    const folderMoved = plan.folderRename.from !== plan.folderRename.to;
    const filesMoved = plan.fileRenames.some((rename) => rename.from !== rename.to);

    // SF_DATALESS: a cloud-only file cannot be moved, so refuse before anything is touched — before the target year
    // directory is even created.
    if (folderMoved || filesMoved) {
      const dataless = files.find((file) => file.isDataless);
      if (dataless) {
        throw new Error(
          `${onlyInDriveMessage(dataless.fileNameNfc)} ${ONLY_IN_DRIVE_NEXT_STEP}`,
        );
      }
    }

    // A true no-op is "same title, same dimensions, same year" — nothing moves and nothing is embedded differently.
    const dimensionsChanged =
      (changes.heightCm !== undefined && changes.heightCm !== resolved.heightCm) ||
      (changes.widthCm !== undefined && changes.widthCm !== resolved.widthCm) ||
      (changes.depthCm !== undefined && changes.depthCm !== resolved.depthCm);
    const titleChanged = changes.title !== undefined && title !== (resolved.currentTitle ?? '');
    const yearChanged =
      explicitYear !== null && explicitYear !== (resolved.year ?? currentYearDirName);
    if (!folderMoved && !dimensionsChanged && !titleChanged && !yearChanged) {
      return { txId: '', metadataTxId: '', folderMoved: false, movedTo: null };
    }

    // P-3: the whole rename is ONE journaled plan — file renames first, then the child dirs, then the
    // artwork folder — so a crash anywhere leaves a prefix the WAL can finish or roll back, with the
    // journal saying exactly which ops are done. Previously the dir moves were bare fs.renameSync calls
    // after the file tx: a crash in between was recoverable by re-running the rename, but nothing
    // journaled the prefix.
    const activeFileRenames = plan.fileRenames.filter(
      (rename) =>
        rename.from !== rename.to && !isReadOnlyMasterExtension(path.extname(rename.from)),
    );
    const folderMoves = [
      ...plan.subfolderRenames.filter((rename) => rename.from !== rename.to),
      ...(plan.folderRename.from !== plan.folderRename.to ? [plan.folderRename] : []),
    ];
    const moveOps: TxOpInput[] = [
      ...activeFileRenames.flatMap((move) => safeMoveOps(move, 'rename')),
      ...folderMoves.flatMap((move) => safeMoveOps(move, 'rename_dir')),
    ];

    /**
     * The embedded titles follow the rename (D-102), and so do the exhibition views that reference the work: a caption
     * that still carries the old title is the kind of quiet wrongness this project keeps outlawing. The work's inventory
     * number identifies it in every file, so the rewrite is keyed on that and never on the folder name.
     */
    // P-1 / R-01: the rewrite is keyed on the SUBJECT's inventory number only. The old code unioned every
    // invNo found under the folder — which is exactly how renaming an exhibition view rewrote every work
    // visible in the show. A folder is renamed as the ONE work it owns; nothing else is touched.
    const artworkInvNos = new Set<string>([resolved.artworkInvNo]);

    const nextDimensionsRaw = formatDimensionsDisplay(heightCm, widthCm, depthCm);
    /** The subject's entry carries the new labels; every other entry in the file stays exactly as it was. */
    const changedMeta = (current: DualLayerMetadata): DualLayerMetadata => ({
      ...current,
      artworks: current.artworks.map((entry) => {
        if (!artworkInvNos.has(entry.invNo)) return entry;
        const next: ArtworkObjectEntry = { ...entry };
        if (titleChanged) next.title = title;
        if (yearChanged && explicitYear !== null) next.year = explicitYear;
        if (dimensionsChanged) {
          next.heightCm = heightCm;
          next.widthCm = widthCm;
          next.depthCm = depthCm;
          next.dimensionsRaw = nextDimensionsRaw;
        }
        return next;
      }),
    });

    // Files that stay where they are but carry the work's title: the views of the show.
    const referencing = this.db.getReferencingFilesForArtwork(
      Array.from(artworkInvNos)[0] ?? '',
    );
    const externalWritableRefs = artworkInvNos.size
      ? Array.from(
          new Map(
            referencing
              .filter(
                (ref) =>
                  isWritableMetadataExtension(ref.file.extension) &&
                  !path.resolve(ref.file.rawFsPath).startsWith(`${folder}${path.sep}`),
              )
              .map((ref) => [ref.file.fileId, ref.file] as const),
          ).values(),
        )
      : [];

    const earlyMetadataOps: TxOpInput[] = [];
    const lateMetadataOps: TxOpInput[] = [];
    if (titleChanged || dimensionsChanged || yearChanged) {
      const datalessWritable = files.find(
        (file) => isWritableMetadataExtension(file.extension) && file.isDataless,
      );
      if (datalessWritable) {
        throw new Error(
          `${onlyInDriveMessage(datalessWritable.fileNameNfc)} ${ONLY_IN_DRIVE_NEXT_STEP}`,
        );
      }
      const datalessView = externalWritableRefs.find((file) => file.isDataless);
      if (datalessView) {
        throw new Error(
          `${onlyInDriveMessage(datalessView.fileNameNfc)} ${ONLY_IN_DRIVE_NEXT_STEP}`,
        );
      }

      const vaultSecondLanguage = this.readVaultSecondLanguage();
      const readFreshMetadata = async (
        file: FileRecord,
        roleLabel: string,
      ): Promise<DualLayerMetadata | null> => {
        let freshStat;
        try {
          freshStat = await this.platform.statEntry(file.rawFsPath);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            throw new Error(
              `${folderName} was not renamed, because ${roleLabel}${file.fileNameNfc} is missing on disk. Rescan the vault, then try again.`,
              { cause: err },
            );
          }
          throw err;
        }
        if (freshStat.isDataless) {
          throw new Error(
            `${onlyInDriveMessage(file.fileNameNfc)} ${ONLY_IN_DRIVE_NEXT_STEP}`,
          );
        }
        const rawOnDisk = await this.exiftool.readRawTags(file.rawFsPath);
        const parsed = parseDualLayerMetadata(
          rawOnDisk,
          vaultSecondLanguage ? { secondLanguage: vaultSecondLanguage } : undefined,
        );
        if (parsed.artworks.length === 0) return null;
        if (!parsed.artworks.some((entry) => artworkInvNos.has(entry.invNo))) return null;
        const rawDocId =
          typeof rawOnDisk['XMP-xmpMM:DocumentID'] === 'string'
            ? rawOnDisk['XMP-xmpMM:DocumentID']
            : null;
        const rawPreservedName =
          typeof rawOnDisk['XMP-xmpMM:PreservedFileName'] === 'string' &&
          rawOnDisk['XMP-xmpMM:PreservedFileName'].trim()
            ? rawOnDisk['XMP-xmpMM:PreservedFileName'].trim()
            : null;
        return {
          ...parsed,
          documentId: rawDocId ?? parsed.documentId,
          ...(rawPreservedName ?? parsed.preservedFileName
            ? { preservedFileName: rawPreservedName ?? parsed.preservedFileName }
            : {}),
        };
      };

      const newPathByOld = new Map(activeFileRenames.map((r) => [r.from, r.to]));

      /**
       * Where a renamed file ends up once the folder moves happen too: the file rename lands it in the old directory,
       * and the child-folder and folder renames carry it from there. Metadata writes are addressed to that final path.
       */
      const finalPathOf = (filePath: string): string => {
        let current = filePath;
        for (const rename of plan.subfolderRenames) {
          if (current.startsWith(`${rename.from}${path.sep}`)) {
            current = `${rename.to}${current.slice(rename.from.length)}`;
          }
        }
        if (
          plan.folderRename.from !== plan.folderRename.to &&
          current.startsWith(`${plan.folderRename.from}${path.sep}`)
        ) {
          current = `${plan.folderRename.to}${current.slice(plan.folderRename.from.length)}`;
        }
        return current;
      };

      const moveTargetsLower = new Set(
        moveOps
          .filter((op) => !path.basename(op.targetPath).startsWith('.teka-rename-'))
          .map((op) => normalizePathNfc(path.resolve(op.targetPath)).toLowerCase()),
      );
      const isEarlyWrite = (finalTarget: string): boolean =>
        moveTargetsLower.has(normalizePathNfc(path.resolve(finalTarget)).toLowerCase());

      for (const file of files) {
        if (!isWritableMetadataExtension(file.extension)) continue;
        const parsed = await readFreshMetadata(file, '');
        if (!parsed) continue;
        const finalTarget = finalPathOf(newPathByOld.get(file.rawFsPath) ?? file.rawFsPath);
        if (isEarlyWrite(finalTarget)) {
          earlyMetadataOps.push({
            opType: 'metadata_write',
            sourcePath: file.rawFsPath,
            targetPath: file.rawFsPath,
            metadata: changedMeta(parsed),
          });
        } else {
          lateMetadataOps.push({
            opType: 'metadata_write',
            sourcePath: file.rawFsPath,
            targetPath: finalTarget,
            metadata: changedMeta(parsed),
          });
        }
      }
      for (const file of externalWritableRefs) {
        const parsed = await readFreshMetadata(file, 'referencing view ');
        if (!parsed) continue;
        lateMetadataOps.push({
          opType: 'metadata_write',
          sourcePath: file.rawFsPath,
          targetPath: file.rawFsPath,
          metadata: changedMeta(parsed),
        });
      }
    }

    const metadataOpCount = earlyMetadataOps.length + lateMetadataOps.length;
    const txOps: TxOpInput[] = [...earlyMetadataOps, ...moveOps, ...lateMetadataOps];
    if (txOps.length === 0) {
      return { txId: '', metadataTxId: '', folderMoved: false, movedTo: null };
    }

    /**
     * P4 / D-139(c): moves and metadata writes run in ONE journaled `artwork_rename` transaction.
     * The undoable command carries the moves in execution order, so undo brings the folder, its
     * child, every file and every title back together. A rename with no metadata to write stays a
     * plain move with no history entry.
     */
    const historyFileOps = toStoredFileOps(this.archiveRootRaw ?? '', [
      ...activeFileRenames.map((move) => ({ from: move.from, to: move.to, kind: 'file' as const })),
      ...folderMoves.map((move) => ({ from: move.from, to: move.to, kind: 'dir' as const })),
    ]);
    if (metadataOpCount > 0 && this.historySessionId) {
      const gateRefusal = await this.checkHistoryCommandGate();
      if (gateRefusal !== null) throw new Error(gateRefusal.message);
    }
    const historyContext =
      metadataOpCount > 0 && this.historySessionId
        ? {
            historySessionId: this.historySessionId,
            kind: 'save' as const,
            targetTxId: null,
            label: title ? `Rename '${title}'` : `Rename artwork ${resolved.artworkInvNo}`,
            sequence: this.historyNextSequence,
            ...(historyFileOps.length > 0 ? { fileOps: historyFileOps } : {}),
          }
        : undefined;

    // The folder's target parent may not exist yet (first work of a new year); create it only after
    // all pre-checks (cloud-only views, fresh disk reads, history gate) have passed.
    await this.assertVaultWritable();
    if (!this.archiveRootRaw) throw new Error(CLOSED_MESSAGE);
    if (targetYearDir) ensureDirInVault(this.archiveRootRaw, targetYearDir);

    this.internalMutationDepth += 1;
    this.indexGeneration += 1;
    this.checkPass.beginMutation(); // P-5: our own writes are identified and dropped at drain
    try {
      const result = await this.txEngine.execute(
        'artwork_rename',
        txOps,
        historyContext ? { historyContext } : {},
      );
      const metadataTxId = metadataOpCount > 0 ? result.txId : '';
      if (historyContext) this.historyNextSequence += txOps.length + 1;

      await this.rescanAfterWrite();
      return {
        txId: result.txId,
        metadataTxId,
        folderMoved,
        movedTo: folderMoved ? plan.folderRename.to : null,
      };
    } finally {
      this.internalMutationDepth = Math.max(0, this.internalMutationDepth - 1);
      // P-5: marks recorded during the mutation (e.g. the watcher saw our own writes) are judged
      // HERE, at drain time — the mutation has refreshed the state they describe, so they are
      // dropped; a real external change observed mid-mutation is drained now.
      if (this.internalMutationDepth === 0) {
        this.checkPass.endMutation();
        void this.checkPass.drain();
      }
    }
  }

  /**
   * Title-only rename, kept as the existing call sites know it. A thin wrapper over {@link renameArtworkTo}: the row's
   * current dimensions and year are kept, so the folder name only changes because the title did.
   */
  async renameArtwork(
    subject: { artworkInvNo: string; folderPath: string },
    newTitle: string,
  ): Promise<{ txId: string; metadataTxId: string; folderMoved: boolean }> {
    const result = await this.renameArtworkTo(subject, { title: newTitle });
    return {
      txId: result.txId,
      metadataTxId: result.metadataTxId,
      folderMoved: result.folderMoved,
    };
  }

  /**
   * Queries inverted `artwork_references` for every file (artwork shots + exhibition views)
   * referencing `artworkInvNo` before committing a cross-file propagation edit.
   */
  previewArtworkPropagation(artworkInvNo: string): PropagationPreview {
    if (!this.db) throw new Error('No vault is open. Open a vault, then try again.');
    const refs = this.db.getReferencingFilesForArtwork(artworkInvNo);
    const seen = new Set<string>();
    const referencingFiles: PropagationPreview['referencingFiles'] = [];
    for (const r of refs) {
      if (seen.has(r.file.fileId)) continue;
      seen.add(r.file.fileId);
      referencingFiles.push({
        fileId: r.file.fileId,
        fileNameNfc: r.file.fileNameNfc,
        relativeNfcPath: r.file.relativeNfcPath,
        refRole: r.refRole,
        isDataless: r.file.isDataless,
      });
    }
    return {
      artworkInvNo,
      referencingFiles,
      hasDatalessReferences: referencingFiles.some((f) => f.isDataless),
    };
  }

  private async gatherEventCorrection(
    eventId: string,
    correction: EventCorrection,
  ): Promise<{
    files: FileRecord[];
    rawTagsByFileId: Map<string, RawTagRecord>;
    plan: EventCorrectionPlan;
  }> {
    if (!this.db) throw new Error('No vault is open. Open a vault, then try again.');
    const event = this.db.getEventById(eventId);
    // A conflict copy beside its original may name another event; it is neither read nor written here.
    const files = this.db
      .getFilesByEventId(eventId)
      .filter((file) => this.conflictOriginalOf(file) === null);
    const secondLanguage = this.readVaultSecondLanguage();
    const rawTagsByFileId = new Map<string, RawTagRecord>();
    const effectiveFiles: FileRecord[] = [];
    for (const file of files) {
      let freshDataless = false;
      let missing = false;
      try {
        const freshStat = await this.platform.statEntry(file.rawFsPath);
        freshDataless = freshStat.isDataless;
      } catch {
        // ENOENT or unreadable on stat: report as missing, not dataless.
        missing = true;
      }
      if (missing) {
        effectiveFiles.push({ ...file, isDataless: false });
        continue;
      }
      if (freshDataless || file.isDataless) {
        effectiveFiles.push({ ...file, isDataless: true });
        continue;
      }
      effectiveFiles.push({ ...file, isDataless: false });
      try {
        rawTagsByFileId.set(file.fileId, await this.exiftool.readRawTags(file.rawFsPath));
      } catch {
        // A failed read leaves the file out of the map so the planner reports it as `missing`.
      }
    }
    const plan = planEventCorrection(effectiveFiles, rawTagsByFileId, correction, {
      secondLanguage,
      currentEventId: eventId,
      ...(event?.confirmed === 0
        ? { guessed: { title: event.title, year: event.year, venue: event.venue } }
        : {}),
    });
    return { files: effectiveFiles, rawTagsByFileId, plan };
  }

  /** An event as its photos describe it, to start an edit that {@link correctEvent} then saves. */
  getEventFields(eventId: string): EventFields | null {
    if (!this.db) throw new Error(CLOSED_MESSAGE);
    const event = this.db.getEventById(eventId);
    if (!event) return null;
    const photos: DualLayerMetadata[] = [];
    for (const file of this.db.getFilesByEventId(eventId)) {
      if (!file.metadataJson || isConflictCopy(file)) continue;
      try {
        photos.push(JSON.parse(file.metadataJson) as DualLayerMetadata);
      } catch {
        // An unreadable index entry says nothing about the event.
      }
    }
    return summarizeEventFields(event, photos);
  }

  /** The indexed file a conflict copy was set aside from; null for any other file. */
  private conflictOriginalOf(file: FileRecord): FileRecord | null {
    return findConflictOriginal(file, (p) => this.db?.getFileByCanonicalPath(p));
  }

  private countChangedEventTargets(
    plan: EventCorrectionPlan,
    rawTagsByFileId: Map<string, RawTagRecord>,
    secondLanguage?: string | null,
  ): number {
    const language =
      secondLanguage === undefined ? this.readVaultSecondLanguage() : secondLanguage;
    let changed = 0;
    for (const target of plan.targets) {
      const raw = rawTagsByFileId.get(target.fileId);
      if (!raw) continue;
      const onDisk = parseDualLayerMetadata(raw, { secondLanguage: language });
      if (!eventCorrectionMetadataEqual(target.metadata, onDisk)) changed += 1;
    }
    return changed;
  }

  /**
   * S5B-08 / S4: previews an event-level correction without writing. Blockers are reported in
   * the result rather than thrown.
   */
  async previewEventCorrection(
    eventId: string,
    correction: EventCorrection,
  ): Promise<EventCorrectionPreview> {
    const { files, rawTagsByFileId, plan } = await this.gatherEventCorrection(eventId, correction);
    const changedFileCount = this.countChangedEventTargets(plan, rawTagsByFileId);
    return {
      oldEventId: eventId,
      newEventId: isPermanentEventId(eventId) ? eventId : null,
      fileCount: files.length,
      changedFileCount,
      blockers: plan.blockers,
      noop: plan.blockers.length === 0 && changedFileCount === 0,
    };
  }

  /**
   * S5B-08 / S4: corrects the event fields on every linked writable file in ONE transaction. The
   * event keeps its permanent id; one that has none receives it here, on every photo, even when no
   * field changes. Refuses on any dataless, missing or changing-locked file, and when another event
   * already has the corrected title, year and venue. Never moves or renames files.
   */
  async correctEvent(
    eventId: string,
    correction: EventCorrection,
    options: TxExecuteOptions = {},
  ): Promise<EventCorrectionResult> {
    return this.enqueueMetadataCommand(async () => {
      if (!this.db || !this.txEngine) throw new Error('No vault is open. Open a vault, then try again.');
      const { rawTagsByFileId, plan } = await this.gatherEventCorrection(eventId, correction);
      if (plan.blockers.length > 0) {
        throw new EventCorrectionBlockedError(plan.blockers);
      }
      const changedFileCount = this.countChangedEventTargets(plan, rawTagsByFileId);
      if (changedFileCount === 0) {
        return {
          txId: '',
          updatedFiles: 0,
          oldEventId: eventId,
          newEventId: eventId,
          noop: true,
        };
      }
      const event = this.db.getEventById(eventId);
      const oldVenueName = event?.venue ?? null;
      if (plan.newEventKey !== null && event) {
        const sameKey = this.db.findEventsByKey(plan.newEventKey);
        // An event that already has this key is not taking another event's name.
        if (sameKey.length > 0 && !sameKey.some((other) => other.event_id === eventId)) {
          throw new EventCorrectionCollisionError(sameKey[0].event_id);
        }
      }

      const res = await this.executeSaveMetadataCommand(
        {
          items: [],
          propagateEvent: {
            oldEventId: eventId,
            newEventId: plan.newEventId,
            targets: plan.targets,
          },
          label: `Correct event ${event?.title ?? eventId}`,
        },
        { txOptions: options },
      );
      if (!res.ok) {
        if (res.code === 'HISTORY_CORRUPT') {
          throw new HistoryCorruptError(this.journal?.journalPath ?? null, res.message);
        }
        throw new Error(res.message);
      }
      const newVenueName = this.db?.getEventById(plan.newEventId)?.venue ?? null;
      const oldVenueKey = oldVenueName ? normalizeTitleQuery(oldVenueName) : '';
      const newVenueKey = newVenueName ? normalizeTitleQuery(newVenueName) : '';
      const renamedVenue: RenamedVenueHint | undefined =
        oldVenueKey && newVenueKey && oldVenueKey !== newVenueKey && newVenueName
          ? { oldKey: oldVenueKey, newKey: newVenueKey, newName: newVenueName.trim() }
          : undefined;
      await this.reconcileVenueCovers(this.db, renamedVenue);
      return {
        txId: res.data.txId,
        updatedFiles: res.data.updatedFiles,
        oldEventId: eventId,
        newEventId: plan.newEventId,
        noop: false,
      };
    });
  }

  /**
   * S5B-08 / S8: synchronous, read-only preview of renaming the event's folder. Only the leaf is
   * renamed inside its existing parent; any refusal is reported as `canRename: false` + `reason`.
   */
  previewEventFolderRename(
    eventId: string,
    opts?: { targetName?: string },
  ): EventFolderRenamePreview {
    if (!this.db) throw new Error(CLOSED_MESSAGE);
    const event = this.db.getEventById(eventId);
    if (!event) {
      return {
        eventId,
        currentFolderPath: '',
        currentName: '',
        proposedName: opts?.targetName?.trim()
          ? buildEventFolderName({ title: opts.targetName })
          : '',
        targetFolderPath: '',
        noop: false,
        canRename: false,
        reason: 'EVENT_NOT_FOUND',
      };
    }

    const explicitName =
      opts?.targetName?.trim() ? buildEventFolderName({ title: opts.targetName }) : '';
    const proposedName =
      explicitName ||
      buildEventFolderName({ year: event.year, title: event.title, venue: event.venue });
    const rawFolder = event.default_folder_path?.trim() ?? '';
    const currentFolderPath = rawFolder ? normalizeEventFolderPath(rawFolder) : '';
    const currentName = currentFolderPath ? path.posix.basename(currentFolderPath) : '';
    const parentFolderPath = currentFolderPath ? path.posix.dirname(currentFolderPath) : '';
    const targetFolderPath =
      currentFolderPath && proposedName
        ? parentFolderPath === '/'
          ? `/${proposedName}`
          : `${parentFolderPath}/${proposedName}`
        : '';

    const refuse = (reason: EventFolderRenameRefusalCode): EventFolderRenamePreview => ({
      eventId,
      currentFolderPath,
      currentName,
      proposedName,
      targetFolderPath,
      noop: false,
      canRename: false,
      reason,
    });

    const vaultRoot = this.archiveRootNfc ? normalizeEventFolderPath(this.archiveRootNfc) : '';
    if (
      !currentFolderPath ||
      !vaultRoot ||
      normalizeEventFolderPath(currentFolderPath) === vaultRoot
    ) {
      return refuse('NO_DEFAULT_FOLDER');
    }

    let sourceIsDirectory: boolean;
    try {
      sourceIsDirectory = fs.statSync(currentFolderPath).isDirectory();
    } catch {
      sourceIsDirectory = false;
    }
    if (!sourceIsDirectory) return refuse('SOURCE_MISSING');

    if (this.db.eventFolderHasOtherEvent(eventId, currentFolderPath)) {
      return refuse('SHARED_FOLDER_REFUSED');
    }

    if (proposedName.normalize('NFC') === currentName.normalize('NFC')) {
      return {
        eventId,
        currentFolderPath,
        currentName,
        proposedName,
        targetFolderPath,
        noop: true,
        canRename: true,
      };
    }

    const proposedLower = toNfc(proposedName).toLowerCase();
    let collision: boolean;
    try {
      const entries = fs.readdirSync(parentFolderPath);
      collision = entries.some((entry) => toNfc(entry).toLowerCase() === proposedLower);
    } catch {
      collision = false;
    }
    if (collision) return refuse('TARGET_COLLISION');

    return {
      eventId,
      currentFolderPath,
      currentName,
      proposedName,
      targetFolderPath,
      noop: false,
      canRename: true,
    };
  }

  /**
   * S5B-08 / S8: opt-in event-folder rename. Moves the leaf directory through the WAL transaction
   * engine, updates `events.default_folder_path`, then rescans so file paths rebuild from disk.
   */
  renameEventFolder(
    eventId: string,
    opts?: { targetName?: string },
  ): Promise<EventFolderRenameResult> {
    return this.enqueueMetadataCommand(async () => {
      if (!this.db || !this.txEngine) throw new Error(CLOSED_MESSAGE);
      const preview = this.previewEventFolderRename(eventId, opts);
      if (!preview.canRename || (preview.reason !== undefined && !preview.noop)) {
        throw new EventFolderRenameError(preview.reason ?? 'EVENT_NOT_FOUND');
      }
      if (preview.noop) {
        return {
          txId: '',
          eventId,
          oldFolderPath: preview.currentFolderPath,
          newFolderPath: preview.targetFolderPath,
          noop: true,
        };
      }

      this.internalMutationDepth += 1;
      this.indexGeneration += 1;
      this.checkPass.beginMutation();
      try {
        const result = await this.txEngine.execute('event_folder_rename', [
          {
            opType: 'rename_dir',
            sourcePath: preview.currentFolderPath,
            targetPath: preview.targetFolderPath,
          },
        ]);
        this.db.updateEventDefaultFolderPath(eventId, preview.targetFolderPath);
        await this.rescanAfterWrite();
        return {
          txId: result.txId,
          eventId,
          oldFolderPath: preview.currentFolderPath,
          newFolderPath: preview.targetFolderPath,
          noop: false,
        };
      } finally {
        this.internalMutationDepth = Math.max(0, this.internalMutationDepth - 1);
        if (this.internalMutationDepth === 0) {
          this.checkPass.endMutation();
          void this.checkPass.drain();
        }
      }
    });
  }

  /**
   * Atomically updates an artwork entry across its primary stack AND every referencing
   * exhibition view's `ArtworkOrObject[i]` struct + Layer 2 mirrored description in ONE
   * WAL transaction without disturbing other artworks in the same `ArtworkOrObject[]` array.
   */
  async propagateArtworkEdit(
    artworkInvNo: string,
    updatedArtwork: ArtworkObjectEntry,
    options: TxExecuteOptions = {},
  ): Promise<PropagationResult> {
    return this.enqueueMetadataCommand(async () => {
      if (!this.db || !this.txEngine) throw new Error('No vault is open. Open a vault, then try again.');
      const refs = this.db.getReferencingFilesForArtwork(artworkInvNo);
      const hasWritable = refs.some((r) => isWritableMetadataExtension(r.file.extension));
      if (!hasWritable) {
        return { txId: '', updatedFiles: 0 };
      }

      const res = await this.executeSaveMetadataCommand(
        { items: [], propagate: { artworkInvNo, updatedArtwork } },
        { txOptions: options },
      );
      if (!res.ok) {
        if (res.code === 'HISTORY_CORRUPT') {
          throw new HistoryCorruptError(this.journal?.journalPath ?? null, res.message);
        }
        throw new Error(res.message);
      }
      return { txId: res.data.txId, updatedFiles: res.data.updatedFiles };
    });
  }

  async cleanupAbortedStagingTransactions(): Promise<number> {
    if (!this.txEngine) return 0;
    return this.txEngine.cleanupAbortedStagingTransactions();
  }

  listPendingRecoveryTransactions(): PendingTransactionInfo[] {
    if (!this.txEngine) return [];
    return this.txEngine.listPendingRecoveryTransactions();
  }

  listRecentTransactions(limit = 20): PendingTransactionInfo[] {
    if (!this.txEngine) return [];
    return this.txEngine.listRecentTransactions(limit);
  }

  async recoverTransaction(txId: string, action: 'resume' | 'rollback'): Promise<void> {
    if (!this.txEngine) return;
    let conflict: RollbackConflictError | null = null;
    try {
      await this.txEngine.recoverTransaction(txId, action);
    } catch (err) {
      // The rollback finished around the conflicting files, so the index still has to catch up.
      if (!(err instanceof RollbackConflictError)) throw err;
      conflict = err;
    }
    if (this.archiveRootRaw && this.ops) {
      try {
        reconcileVaultTransfers(this.archiveRootRaw, this.ops, this.cachePaths?.stagingRootDir);
      } catch (err) {
        console.warn('[TEKA] Could not reconcile vault copy records after recovery:', err);
      }
    }
    await this.rescanAfterWrite();
    if (this.historySessionId && this.journal) {
      try {
        const read = await this.journal.readHistoryRecords();
        this.historyNextSequence = Math.max(
          this.historyNextSequence,
          nextHistorySequence(read.v2Records, this.historySessionId),
        );
      } catch (err) {
        console.warn(
          `[TEKA] Could not refresh history sequence cursor after recovery: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    if (conflict) throw conflict;
  }

  private resolveStacksForExport(shotKeys: string[] | null): ImageStack[] {
    if (!shotKeys || shotKeys.length === 0) return this.cachedStacks;
    const set = new Set(shotKeys);
    return this.cachedStacks.filter((s) => set.has(s.shotKey));
  }

  async exportCsv(
    shotKeys: string[] | null,
    outputPath: string,
    rememberDestination = false,
  ): Promise<ExportCsvResult> {
    this.assertSafeExportDestination(outputPath);
    const res = await exportInventoryCsv(this.resolveStacksForExport(shotKeys), outputPath);
    if (rememberDestination) {
      this.saveExportDestination('csv', path.dirname(path.resolve(outputPath)));
    }
    return res;
  }

  async exportShareFolder(
    shotKeys: string[] | null,
    outputDir: string,
    includeTexts: boolean,
    rememberDestination = false,
  ): Promise<ExportShareFolderResult> {
    this.assertSafeExportDestination(outputDir);
    const res = await exportSharePackFolder(this.resolveStacksForExport(shotKeys), outputDir, {
      includeTexts,
    });
    if (rememberDestination) {
      this.saveExportDestination('share_folder', path.resolve(outputDir));
    }
    return res;
  }

  async exportShareZip(
    shotKeys: string[] | null,
    outputPath: string,
    includeTexts: boolean,
    rememberDestination = false,
  ): Promise<ExportShareZipResult> {
    this.assertSafeExportDestination(outputPath);
    const res = await exportSharePackZip(this.resolveStacksForExport(shotKeys), outputPath, {
      includeTexts,
    });
    if (rememberDestination) {
      this.saveExportDestination('share_zip', path.dirname(path.resolve(outputPath)));
    }
    return res;
  }

  previewExportPacks(shotKeys: string[] | null): ExportPackPreview[] {
    const packs = this.getAppSettings().exportPacks;
    const scopeStacks = this.resolveStacksForExport(shotKeys);
    const events = this.listEvents();
    return packs.map((pack) =>
      previewExportPack({
        scopeStacks,
        allArchiveStacks: this.cachedStacks,
        events,
        pack,
      }),
    );
  }

  async exportPack(
    packOrSlug: string | ExportPackDefinition,
    shotKeys: string[] | null,
    destinationPath: string,
    rememberDestination = false,
  ): Promise<ExportPackResult> {
    this.assertSafeExportDestination(destinationPath);
    let pack: ExportPackDefinition | undefined;
    if (typeof packOrSlug === 'string') {
      const packs = this.getAppSettings().exportPacks;
      pack = packs.find(
        (p) => p.slug === packOrSlug || formatPackOutputBaseName(p.slug) === packOrSlug,
      );
      if (!pack) {
        throw new Error(`Export pack not found: ${packOrSlug}`);
      }
    } else {
      pack = packOrSlug;
    }

    const res = await exportDestinationPack({
      scopeStacks: this.resolveStacksForExport(shotKeys),
      allArchiveStacks: this.cachedStacks,
      events: this.listEvents(),
      pack,
      destinationPath,
    });
    if (rememberDestination) {
      const dirToRemember =
        pack.format === 'zip'
          ? path.dirname(path.resolve(destinationPath))
          : path.resolve(destinationPath);
      this.saveExportDestination(exportTypeKeyForPack(pack.slug), dirToRemember);
    }
    return res;
  }

  async inspectStackColorProfile(shotKey: string): Promise<ColorInspectionResult | null> {
    if (!this.db) return null;
    const files = this.db.getFilesByShotKey(shotKey);
    const target =
      files.find((f) => f.imageRole === 'master' && !f.isDataless) ??
      files.find((f) => f.imageRole === 'web' && !f.isDataless);
    if (!target) return null;
    return inspectImageColorProfile(target.rawFsPath);
  }

  async generateMissingJpeg(
    shotKey: string,
    assignSourceProfile: SourceProfileChoice = 'srgb',
  ): Promise<GenerateJpegResult> {
    if (!this.db) throw new Error('No vault is open. Open a vault, then try again.');
    const files = this.db.getFilesByShotKey(shotKey);
    const master = files.find((f) => f.imageRole === 'master' && !f.isDataless);
    if (!master) {
      throw new Error('This shot has no master file on this computer.');
    }
    const existingDerivative = files.find((f) => f.imageRole === 'web');
    if (existingDerivative) {
      throw new Error(
        `web JPEG already exists (${existingDerivative.fileNameNfc}); TEKA never re-encodes a delivered web file.`,
      );
    }

    const settings = this.getAppSettings();
    const targetLongEdge = settings.jpegLongEdge || 2400;
    if (!shotNeedsWebImage(files, targetLongEdge)) {
      throw new Error(
        `master (${master.fileNameNfc}) is already within the web target long edge (${targetLongEdge} px).`,
      );
    }

    const masterDir = path.dirname(master.rawFsPath);
    const outputDir = isMasterTierFolder(path.basename(masterDir))
      ? path.dirname(masterDir)
      : masterDir;
    const masterStem = master.fileNameNfc.slice(
      0,
      master.fileNameNfc.length - master.extension.length,
    );
    const outputFileName = TIER_TOKEN_IN_STEM_RE.test(masterStem)
      ? `${masterStem.replace(TIER_TOKEN_IN_STEM_RE, `_${TIER_TOKENS.web}`)}.jpg`
      : `${masterStem}_${TIER_TOKENS.web}.jpg`;
    const outputJpegPath = path.join(outputDir, outputFileName);

    await this.assertVaultWritable();
    let masterPreservedFileName: string | null = null;
    try {
      const rawMasterTags = await this.exiftool.readRawTags(master.rawFsPath);
      if (
        typeof rawMasterTags['XMP-xmpMM:PreservedFileName'] === 'string' &&
        rawMasterTags['XMP-xmpMM:PreservedFileName'].trim()
      ) {
        masterPreservedFileName = toNfc(rawMasterTags['XMP-xmpMM:PreservedFileName'].trim());
      }
    } catch {
      // Fall back to the generated output filename below if tags cannot be read.
    }

    this.internalMutationDepth += 1;
    this.indexGeneration += 1;
    this.checkPass.beginMutation(); // P-5: our own writes are identified and dropped at drain
    try {
      const res = await convertMasterToJpeg({
        masterPath: master.rawFsPath,
        outputJpegPath,
        maxLongEdge: targetLongEdge,
        quality: 90,
        enableTpdfDither: settings.enableTpdfDither,
        assignSourceProfile,
        overwriteExistingJpeg: false,
        preservedFileName: masterPreservedFileName ?? toNfc(outputFileName),
        exiftool: this.exiftool,
        platform: this.platform,
        stagingRootDir: this.cachePaths?.stagingRootDir,
      });

      await this.rescanAfterWrite();
      return res;
    } finally {
      this.internalMutationDepth = Math.max(0, this.internalMutationDepth - 1);
      // P-5: marks recorded during the mutation (e.g. the watcher saw our own writes) are judged
      // HERE, at drain time — the mutation has refreshed the state they describe, so they are
      // dropped; a real external change observed mid-mutation is drained now.
      if (this.internalMutationDepth === 0) {
        this.checkPass.endMutation();
        void this.checkPass.drain();
      }
    }
  }

  async getGamutWarningOverlay(fileId: string): Promise<GamutOverlayResult | null> {
    const file = this.getFileById(fileId);
    if (!file || file.isDataless) return null;
    // Prefer Master raster if the file belongs to a stack that has a local Master
    const stackFiles = this.db?.getFilesByShotKey(file.shotKey) ?? [file];
    const masterOrSelf =
      stackFiles.find((f) => f.imageRole === 'master' && !f.isDataless) ?? file;
    return computeGamutWarningOverlay(masterOrSelf.rawFsPath, 1400);
  }

  getSummary(): ArchiveSummary | null {
    if (!this.db || !this.archiveRootNfc || !this.cachePaths) return null;
    const files = this.db.getAllFiles();
    const yearsSet = new Set<string>();
    const yearCounts: Record<string, number> = {};
    const mediumsSet = new Set<string>();
    const artworkTypesSet = new Set<string>();
    const eventKindsSet = new Set<EventKind>();
    const eventCompositionsSet = new Set<EventComposition>();
    const venuesSet = new Set<string>();
    const citiesSet = new Set<string>();
    const countriesSet = new Set<string>();

    for (const stack of this.cachedStacks) {
      if (stack.year) {
        yearsSet.add(stack.year);
        yearCounts[stack.year] = (yearCounts[stack.year] ?? 0) + 1;
      } else {
        yearCounts.Undated = (yearCounts.Undated ?? 0) + 1;
      }
      // What only a conflict copy knows reaches these lists through the indexed works and events below.
      if (isConflictCopy(stack)) continue;
      if (stack.metadata?.eventKind) eventKindsSet.add(stack.metadata.eventKind);
      if (stack.metadata?.showKind) eventCompositionsSet.add(stack.metadata.showKind);
      if (stack.metadata?.venue?.trim()) venuesSet.add(stack.metadata.venue.trim());
      if (stack.metadata?.city?.trim()) citiesSet.add(stack.metadata.city.trim());
      if (stack.metadata?.country?.trim()) countriesSet.add(stack.metadata.country.trim());
      for (const art of stack.metadata?.artworks ?? []) {
        for (const m of resolveEntryMedia(art)) mediumsSet.add(m);
        for (const t of resolveEntryTypes(art)) artworkTypesSet.add(t);
      }
    }

    const allEvents = this.db.getAllEventRows();
    const allArtworks = this.db.getAllArtworkRows();
    for (const ev of allEvents) {
      if (ev.year?.trim()) yearsSet.add(ev.year.trim());
      if (ev.kind) eventKindsSet.add(ev.kind as EventKind);
      if (ev.composition) eventCompositionsSet.add(ev.composition as EventComposition);
      if (ev.venue?.trim()) venuesSet.add(ev.venue.trim());
      if (ev.city?.trim()) citiesSet.add(ev.city.trim());
      if (ev.country?.trim()) countriesSet.add(ev.country.trim());
    }
    for (const art of allArtworks) {
      if (art.year?.trim()) yearsSet.add(art.year.trim());
      for (const m of resolveEntryMedia({
        medium: art.medium,
        media: art.media_json ? (JSON.parse(art.media_json) as string[]) : undefined,
      })) {
        mediumsSet.add(m);
      }
      for (const t of resolveEntryTypes({
        artworkType: art.artwork_type,
        artworkTypes: art.types_json ? (JSON.parse(art.types_json) as string[]) : undefined,
      })) {
        artworkTypesSet.add(t);
      }
    }

    const eventKindOrder: EventKind[] = ['gallery', 'museum', 'fair', 'biennial', 'auction', 'other'];
    const compOrder: EventComposition[] = ['solo', 'duo', 'group'];

    return {
      archiveRootNfc: this.archiveRootNfc,
      archiveHash: this.cachePaths.archiveHash,
      totalFiles: files.length,
      totalStacks: this.cachedStacks.length,
      unclassifiedCount: this.cachedStacks.filter((s) => s.assetRole === 'unclassified_media')
        .length,
      cloudOnlyCount: this.cachedStacks.filter((s) => s.hasCloudOnlyFiles).length,
      missingJpegCount: this.cachedStacks.filter((s) => s.hasMaster && !s.hasJpeg).length,
      needsDetailsCount: this.stacksNeedingDetails(this.cachedStacks).length,
      otherFilesCount: this.getOtherFileStacks().length,
      watch: {
        degraded: this.watcher.isWatchLimitReached(),
        reason: this.watcher.getWatchLimitReason(),
      },
      years: Array.from(yearsSet).sort((a, b) => b.localeCompare(a)),
      yearCounts,
      mediums: Array.from(mediumsSet).sort((a, b) => a.localeCompare(b)),
      artworkTypes: Array.from(artworkTypesSet).sort((a, b) => a.localeCompare(b)),
      eventKinds: eventKindOrder.filter((k) => eventKindsSet.has(k)),
      eventCompositions: compOrder.filter((c) => eventCompositionsSet.has(c)),
      venues: Array.from(venuesSet).sort((a, b) => a.localeCompare(b)),
      cities: Array.from(citiesSet).sort((a, b) => a.localeCompare(b)),
      countries: Array.from(countriesSet).sort((a, b) => a.localeCompare(b)),
      artworkCount: allArtworks.length,
      eventCount: allEvents.length,
      indexedAt: this.lastIndexedAt,
    };
  }

  /** One rule for both the count and the filter, so the two always agree. */
  private stacksNeedingDetails(stacks: ImageStack[]): ImageStack[] {
    const { requiredFields } = this.getIngestDefaults();
    return stacks.filter((s) => getMissingRequiredFieldsForStack(s, requiredFields).length > 0);
  }

  /** Indexed stacks not reachable through any artwork or event (computed as exact remainder). */
  getOtherFileStacks(): ImageStack[] {
    if (!this.db) return [];
    return partitionIndexedFilesByReachability({
      artworkRows: this.db.getAllArtworkRows(),
      eventRows: this.db.getAllEventRows(),
      files: this.db.getAllFiles(),
      stacks: this.cachedStacks,
      fileArtworks: this.db.getAllFileArtworkLinks(),
      fileEvents: this.db.getAllFileEventLinks(),
    }).otherStacks;
  }

  getDatabaseDiagnostics(): DatabaseDiagnostics {
    if (!this.db) throw new Error('No vault is open. Open a vault, then try again.');
    return this.db.getDiagnostics();
  }

  getFolderTree(): FolderNode[] {
    if (!this.archiveRootNfc) return [];

    const rootMap = new Map<string, FolderNode>();
    const countsByFolder = new Map<string, number>();

    for (const stack of this.cachedStacks) {
      const rel = stack.relativeFolderNfc;
      if (!rel) continue;
      const segments = rel.split('/').filter(Boolean);
      let acc = '';
      for (const seg of segments) {
        acc = acc ? `${acc}/${seg}` : seg;
        countsByFolder.set(acc, (countsByFolder.get(acc) ?? 0) + 1);
      }
    }

    const ensureNode = (relPath: string): FolderNode => {
      const existing = rootMap.get(relPath);
      if (existing) return existing;

      const segments = relPath.split('/').filter(Boolean);
      const name = segments[segments.length - 1] ?? relPath;
      const fullPathNfc = normalizePathNfc(path.join(this.archiveRootNfc!, relPath));
      const node: FolderNode = {
        pathNfc: fullPathNfc,
        relativePathNfc: relPath,
        name,
        isYearFolder: segments.length === 1 && YEAR_FOLDER_RE.test(name),
        stackCount: countsByFolder.get(relPath) ?? 0,
        children: [],
      };
      rootMap.set(relPath, node);

      if (segments.length > 1) {
        const parentRel = segments.slice(0, -1).join('/');
        const parentNode = ensureNode(parentRel);
        if (!parentNode.children.some((c) => c.relativePathNfc === relPath)) {
          parentNode.children.push(node);
        }
      }
      return node;
    };

    for (const relPath of countsByFolder.keys()) {
      ensureNode(relPath);
    }

    const topLevel: FolderNode[] = [];
    for (const [relPath, node] of rootMap.entries()) {
      node.children.sort((a, b) => a.name.localeCompare(b.name));
      if (!relPath.includes('/')) {
        topLevel.push(node);
      }
    }

    topLevel.sort((a, b) => {
      if (a.isYearFolder && b.isYearFolder) return b.name.localeCompare(a.name);
      if (a.isYearFolder) return -1;
      if (b.isYearFolder) return 1;
      return a.name.localeCompare(b.name);
    });

    return topLevel;
  }

  listStacks(filter: FilterQuery = {}): ImageStack[] {
    let items =
      filter.viewMode === 'other_files'
        ? this.getOtherFileStacks()
        : filter.viewMode === 'details_missing'
          ? this.stacksNeedingDetails(this.cachedStacks)
          : this.cachedStacks;
    if (!this.eventShotCounts) {
      // One pass over the cache: count event views visibly containing each artwork (by invNo and normalized title).
      const byInv = new Map<string, number>();
      const byTitle = new Map<string, number>();
      for (const stack of this.cachedStacks) {
        const isView =
          stack.assetRole === 'exhibition_view' || stack.metadata?.assetType === 'view';
        if (!isView || isConflictCopy(stack)) continue;
        const seenInv = new Set<string>();
        const seenTitle = new Set<string>();
        for (const work of stack.metadata?.artworks ?? []) {
          const inv = work.invNo?.trim();
          if (inv && !seenInv.has(inv)) {
            seenInv.add(inv);
            byInv.set(inv, (byInv.get(inv) ?? 0) + 1);
          }
          const titleKey = normalizeTitleQuery(work.title ?? '');
          if (titleKey && !seenTitle.has(titleKey)) {
            seenTitle.add(titleKey);
            byTitle.set(titleKey, (byTitle.get(titleKey) ?? 0) + 1);
          }
        }
      }
      this.eventShotCounts = { byInv, byTitle };
    }
    const eventCounts = this.eventShotCounts;

    // Collection view ('artworks') always spans every folder of the active vault
    if (filter.folderPathNfc && filter.viewMode !== 'artworks') {
      const prefix = normalizePathNfc(filter.folderPathNfc);
      const prefixWithSep = prefix.endsWith(path.sep) ? prefix : `${prefix}${path.sep}`;
      items = items.filter(
        (s) =>
          s.logicalParentDirNfc === prefix || s.logicalParentDirNfc.startsWith(prefixWithSep),
      );
    }

    items = items.map((s) => {
      if (s.assetRole !== 'work_stack') return s;
      const inv = s.metadata?.artworks?.[0]?.invNo?.trim();
      const titleKey = normalizeTitleQuery(
        s.metadata?.artworks?.[0]?.title ?? s.parsed.title ?? '',
      );
      const count =
        (inv ? eventCounts.byInv.get(inv) : undefined) ??
        (titleKey ? eventCounts.byTitle.get(titleKey) : undefined);
      return count ? { ...s, eventShotCount: count } : s;
    });

    if (filter.artworkInvNo) {
      items = items.filter(
        (s) =>
          s.metadata?.artworks.some((a) => a.invNo === filter.artworkInvNo) ||
          `${s.relativeFolderNfc}::${s.parsed.title ?? s.displayTitle}` === filter.artworkInvNo,
      );
    } else if (filter.eventId) {
      const targetEventId = filter.eventId;
      const matchedEvent = this.listEvents().find((e) => e.eventId === targetEventId);
      const eventFolderPrefix = matchedEvent?.defaultFolderPath
        ? matchedEvent.defaultFolderPath.endsWith(path.sep)
          ? matchedEvent.defaultFolderPath
          : `${matchedEvent.defaultFolderPath}${path.sep}`
        : null;
      const linkedFileIds = new Set(
        (this.db?.getAllFileEventLinks() ?? [])
          .filter((l) => l.event_id === targetEventId)
          .map((l) => l.file_id),
      );
      items = items.filter((s) => {
        if (s.files.some((f) => linkedFileIds.has(f.fileId))) {
          return true;
        }
        // A stack with a permanent id is matched by its links above: its title may name another event's.
        // So is a conflict copy, whose title does not count.
        if (s.metadata?.eventTitle && !s.metadata.eventId && !isConflictCopy(s)) {
          const derivedId = deriveEventId({
            title: s.metadata.eventTitle,
            year: s.metadata.eventYear ?? s.year,
            venue: s.metadata.venue,
          });
          const legacySlug =
            sanitizeSlugAscii(s.metadata.eventTitle) || s.metadata.eventTitle.toLowerCase();
          if (derivedId === targetEventId || legacySlug === targetEventId) {
            return true;
          }
        }
        if (s.relativeFolderNfc === targetEventId) {
          return true;
        }
        if (
          eventFolderPrefix &&
          s.assetRole === 'accompanying_text' &&
          (s.logicalParentDirNfc === matchedEvent?.defaultFolderPath ||
            s.logicalParentDirNfc.startsWith(eventFolderPrefix))
        ) {
          return true;
        }
        return false;
      });
    } else if (filter.viewMode === 'artworks') {
      // Whole collection of the active vault (all stacks across all folders);
      // explicit filters (year, assetRole, medium, eventKind, missingJpegOnly, cloudOnly, search) apply below.
    } else if (filter.viewMode === 'events') {
      items = items.filter(
        (s) => s.assetRole === 'exhibition_view' || Boolean(s.metadata?.eventTitle),
      );
    }

    if (filter.assetRole && filter.assetRole !== 'all') {
      items = items.filter((s) => s.assetRole === filter.assetRole);
    }

    if (filter.year) {
      items = items.filter((s) => s.year === filter.year);
    }

    if (filter.medium) {
      const targetMed = toNfc(filter.medium).trim().toLowerCase();
      items = items.filter(
        (s) =>
          s.metadata?.artworks.some((a) =>
            resolveEntryMedia(a).some((m) => toNfc(m).trim().toLowerCase() === targetMed),
          ) ?? false,
      );
    }

    if (filter.eventKind) {
      items = items.filter((s) => s.metadata?.eventKind === filter.eventKind);
    }

    if (filter.missingJpegOnly) {
      items = items.filter((s) => s.hasMaster && !s.hasJpeg);
    }

    if (filter.needsDetailsOnly) {
      items = this.stacksNeedingDetails(items);
    }

    if (filter.cloudOnly) {
      items = items.filter((s) => s.hasCloudOnlyFiles);
    }

    if (filter.search && filter.search.trim().length > 0) {
      const q = toNfc(filter.search.trim()).toLowerCase();
      items = items.filter(
        (s) =>
          s.displayTitle.toLowerCase().includes(q) ||
          s.baseName.toLowerCase().includes(q) ||
          s.relativeFolderNfc.toLowerCase().includes(q) ||
          (s.parsed.dimensionsRaw?.toLowerCase().includes(q) ?? false) ||
          (s.parsed.venue?.toLowerCase().includes(q) ?? false) ||
          (s.metadata?.eventTitle?.toLowerCase().includes(q) ?? false) ||
          (s.metadata?.photographer?.toLowerCase().includes(q) ?? false) ||
          (s.metadata?.artworks.some(
            (a) =>
              a.title.toLowerCase().includes(q) ||
              (a.medium?.toLowerCase().includes(q) ?? false) ||
              (a.creator?.toLowerCase().includes(q) ?? false),
          ) ??
            false) ||
          s.files.some((f) => f.fileNameNfc.toLowerCase().includes(q)),
      );
    }

    return items;
  }

  private buildAllArtworkSummaries(): ArtworkSummary[] {
    if (!this.db) return [];
    return buildArtworkSummaries({
      artworkRows: this.db.getAllArtworkRows(),
      files: this.db.getAllFiles(),
      stacks: this.cachedStacks,
      fileArtworks: this.db.getAllFileArtworkLinks(),
      artworkEvents: this.db.getAllArtworkEventLinks(),
      eventRows: this.db.getAllEventRows(),
    });
  }

  private buildAllEventSummaries(artworkSummaries?: ArtworkSummary[]): EventSummary[] {
    if (!this.db) return [];
    const works = artworkSummaries ?? this.buildAllArtworkSummaries();
    return buildEventSummaries({
      eventRows: this.db.getAllEventRows(),
      files: this.db.getAllFiles(),
      stacks: this.cachedStacks,
      fileEvents: this.db.getAllFileEventLinks(),
      fileArtworks: this.db.getAllFileArtworkLinks(),
      artworkEvents: this.db.getAllArtworkEventLinks(),
      artworkSummaries: works,
      eventParticipants: this.db.getAllEventParticipants(),
    });
  }

  listArtworks(filter?: ArtworkFilter): ArtworkSummary[] {
    const all = this.buildAllArtworkSummaries();
    return filter ? filterArtworks(all, filter) : all;
  }

  listEvents(filter?: EventFilter): EventSummary[] {
    const all = this.buildAllEventSummaries();
    return filter ? filterEvents(all, filter) : all;
  }

  private buildVenueCoverContext(artworkSummaries?: ArtworkSummary[]): VenueCoverContext {
    if (!this.db) {
      return {
        files: [],
        stacks: [],
        fileEvents: [],
        fileArtworks: [],
        artworkEvents: [],
        artworkSummaries: [],
      };
    }
    const works = artworkSummaries ?? this.buildAllArtworkSummaries();
    return {
      files: this.db.getAllFiles(),
      stacks: this.cachedStacks,
      fileEvents: this.db.getAllFileEventLinks(),
      fileArtworks: this.db.getAllFileArtworkLinks(),
      artworkEvents: this.db.getAllArtworkEventLinks(),
      artworkSummaries: works,
    };
  }

  async reconcileVenueCovers(
    expectedDb?: CacheDb | null,
    renamedVenue?: RenamedVenueHint,
  ): Promise<void> {
    if (!this.db || !this.venueCoverStore) return;
    if (expectedDb && this.db !== expectedDb) return;
    if (!this.isVaultWritable()) return;
    const store = this.venueCoverStore;
    try {
      await enqueueVenueCoverAuto(
        store,
        async (renamedVenues) => {
          if (!this.db || this.venueCoverStore !== store) return;
          if (expectedDb && this.db !== expectedDb) return;
          if (!this.isVaultWritable()) return;
          const works = this.buildAllArtworkSummaries();
          const events = this.buildAllEventSummaries(works);
          const venues = buildVenueSummaries(events, this.db.getAllArtworkEventLinks());
          const ctx = this.buildVenueCoverContext(works);
          await reconcileVenueCoversImmediate({
            store,
            venues,
            ctx,
            exiftool: this.exiftool,
            renamedVenues,
          });
        },
        renamedVenue,
      );
    } catch (err) {
      console.warn('[TEKA] Could not update venue cover pictures:', err);
    }
  }

  listVenues(filter?: VenueFilter): VenueSummary[] {
    if (!this.db) return [];
    const works = this.buildAllArtworkSummaries();
    const events = this.buildAllEventSummaries(works);
    const all = buildVenueSummaries(events, this.db.getAllArtworkEventLinks());
    const store = this.venueCoverStore;
    if (store) {
      try {
        const index = store.readIndex();
        const ctx = this.buildVenueCoverContext(works);
        for (const venue of all) {
          venue.cover = buildVenueCoverInfo(venue, index.entries[venue.venueKey] ?? null, store, ctx);
        }
      } catch (err) {
        console.warn('[TEKA] Could not show venue cover pictures:', err);
      }
    }
    return filter ? filterVenues(all, filter) : all;
  }

  listVenueCoverCandidates(
    venueKey: string,
    options?: VenueCoverCandidatesOptions,
  ): VenueCoverCandidate[] {
    if (!this.db) return [];
    const works = this.buildAllArtworkSummaries();
    const events = this.buildAllEventSummaries(works);
    const venues = buildVenueSummaries(events, this.db.getAllArtworkEventLinks());
    const venue = venues.find((v) => v.venueKey === venueKey);
    if (!venue) return [];
    const ctx = this.buildVenueCoverContext(works);
    return listVenueCoverCandidatesForVenue(venue, ctx, options);
  }

  async refreshVenueCover(
    venueKey: string,
    options: { force?: boolean } = {},
  ): Promise<VenueCoverActionResult> {
    const store = this.venueCoverStore;
    if (!this.db || !store) {
      return {
        ok: false,
        venueKey,
        reason: 'VAULT_CLOSED',
        message: 'Open a vault before changing a venue cover picture.',
      };
    }

    return runVenueCoverManual(store, async () => {
      if (!this.db || this.venueCoverStore !== store) {
        return {
          ok: false,
          venueKey,
          reason: 'VAULT_CLOSED',
          message: 'Open a vault before changing a venue cover picture.',
        };
      }
      const works = this.buildAllArtworkSummaries();
      const events = this.buildAllEventSummaries(works);
      const venues = buildVenueSummaries(events, this.db.getAllArtworkEventLinks());
      const venue = venues.find((v) => v.venueKey === venueKey);
      if (!venue) {
        return {
          ok: false,
          venueKey,
          reason: 'NOT_FOUND',
          message: 'That venue could not be found in this vault.',
        };
      }

      let index;
      try {
        index = store.readIndex();
      } catch (err) {
        return unreadableCoverIndex(venueKey, err);
      }
      const existing = index.entries[venueKey] ?? null;
      if (existing && (existing.origin === 'teka' || existing.origin === 'disk') && !options.force) {
        return {
          ok: false,
          venueKey,
          requiresConfirmation: true,
          reason: 'MANUAL_COVER_EXISTS',
          message: 'This venue uses a picture you chose yourself. Replace it with an automatic cover?',
        };
      }

      const ctx = this.buildVenueCoverContext(works);
      const { candidate, skippedCloudOnlyBetter } = selectBestVenueCoverCandidate(venue, ctx);
      if (!candidate) {
        return {
          ok: false,
          venueKey,
          reason: 'NO_LOCAL_PHOTOS',
          message:
            'No downloaded photos were found for this venue. Make a photo available offline in Google Drive or choose a picture from disk.',
        };
      }

      const fileName = allocateFunctionalImageFileName(
        index.entries,
        venueKey,
        venue.name,
        VENUE_COVER_SLOT,
        'venue',
      );
      try {
        await store.processAndWriteJpeg(candidate.file.rawFsPath, fileName, {
          isRaw: candidate.file.imageRole === 'raw',
          exiftool: this.exiftool,
        });
      } catch (err) {
        return {
          ok: false,
          venueKey,
          reason: 'UNREADABLE_IMAGE',
          message:
            err instanceof FunctionalImageError
              ? err.message
              : 'TEKA could not create a cover picture from that photo.',
        };
      }

      const eventIds = Array.from(new Set(venue.events.map((e) => e.eventId))).sort();
      const nextEntry = {
        key: venueKey,
        label: venue.name,
        slot: VENUE_COVER_SLOT,
        fileName,
        origin: 'auto' as const,
        source: buildPhotoSource(candidate.file, candidate.eventId, eventIds),
        selectedAt: new Date().toISOString(),
        missing: false,
        revision: (existing?.revision ?? 0) + 1,
        ...(skippedCloudOnlyBetter ? { pendingRetry: true } : {}),
      };
      store.upsertEntry(nextEntry);
      return {
        ok: true,
        venueKey,
        cover: buildVenueCoverInfo(venue, nextEntry, store, ctx),
      };
    });
  }

  async setVenueCoverFromTeka(
    venueKey: string,
    fileId: string,
  ): Promise<VenueCoverActionResult> {
    const store = this.venueCoverStore;
    if (!this.db || !store) {
      return {
        ok: false,
        venueKey,
        reason: 'VAULT_CLOSED',
        message: 'Open a vault before changing a venue cover picture.',
      };
    }

    return runVenueCoverManual(store, async () => {
      if (!this.db || this.venueCoverStore !== store) {
        return {
          ok: false,
          venueKey,
          reason: 'VAULT_CLOSED',
          message: 'Open a vault before changing a venue cover picture.',
        };
      }
      const works = this.buildAllArtworkSummaries();
      const events = this.buildAllEventSummaries(works);
      const venues = buildVenueSummaries(events, this.db.getAllArtworkEventLinks());
      const venue = venues.find((v) => v.venueKey === venueKey);
      if (!venue) {
        return {
          ok: false,
          venueKey,
          reason: 'NOT_FOUND',
          message: 'That venue could not be found in this vault.',
        };
      }
      const file = this.db.getFileById(fileId);
      if (!file) {
        return {
          ok: false,
          venueKey,
          reason: 'NOT_FOUND',
          message: 'That photo is no longer in the vault.',
        };
      }
      if (file.isDataless) {
        return {
          ok: false,
          venueKey,
          reason: 'CLOUD_ONLY',
          message: `${onlyInDriveMessage(file.fileNameNfc)} ${ONLY_IN_DRIVE_NEXT_STEP}`,
        };
      }

      let index;
      try {
        index = store.readIndex();
      } catch (err) {
        return unreadableCoverIndex(venueKey, err);
      }
      const existing = index.entries[venueKey] ?? null;
      const fileName = allocateFunctionalImageFileName(
        index.entries,
        venueKey,
        venue.name,
        VENUE_COVER_SLOT,
        'venue',
      );
      try {
        await store.processAndWriteJpeg(file.rawFsPath, fileName, {
          isRaw: file.imageRole === 'raw',
          exiftool: this.exiftool,
        });
      } catch (err) {
        return {
          ok: false,
          venueKey,
          reason: 'UNREADABLE_IMAGE',
          message:
            err instanceof FunctionalImageError
              ? err.message
              : 'TEKA could not read that photo as a cover picture.',
        };
      }

      const ctx = this.buildVenueCoverContext(works);
      const eventIds = Array.from(new Set(venue.events.map((e) => e.eventId))).sort();
      const venueEventSet = new Set(eventIds);
      const matchedEventId =
        ctx.fileEvents.find((fe) => fe.file_id === file.fileId && venueEventSet.has(fe.event_id))
          ?.event_id ?? null;
      const nextEntry = {
        key: venueKey,
        label: venue.name,
        slot: VENUE_COVER_SLOT,
        fileName,
        origin: 'teka' as const,
        source: buildPhotoSource(file, matchedEventId, eventIds),
        selectedAt: new Date().toISOString(),
        missing: false,
        revision: (existing?.revision ?? 0) + 1,
      };
      store.upsertEntry(nextEntry);
      return {
        ok: true,
        venueKey,
        cover: buildVenueCoverInfo(venue, nextEntry, store, ctx),
      };
    });
  }

  async setVenueCoverFromDisk(
    venueKey: string,
    sourceFilePath: string,
  ): Promise<VenueCoverActionResult> {
    const store = this.venueCoverStore;
    if (!this.db || !store) {
      return {
        ok: false,
        venueKey,
        reason: 'VAULT_CLOSED',
        message: 'Open a vault before changing a venue cover picture.',
      };
    }

    return runVenueCoverManual(store, async () => {
      if (!this.db || this.venueCoverStore !== store) {
        return {
          ok: false,
          venueKey,
          reason: 'VAULT_CLOSED',
          message: 'Open a vault before changing a venue cover picture.',
        };
      }
      const works = this.buildAllArtworkSummaries();
      const events = this.buildAllEventSummaries(works);
      const venues = buildVenueSummaries(events, this.db.getAllArtworkEventLinks());
      const venue = venues.find((v) => v.venueKey === venueKey);
      if (!venue) {
        return {
          ok: false,
          venueKey,
          reason: 'NOT_FOUND',
          message: 'That venue could not be found in this vault.',
        };
      }

      const baseName = path.basename(sourceFilePath);
      let stat;
      try {
        stat = await this.platform.statEntry(sourceFilePath);
      } catch {
        return {
          ok: false,
          venueKey,
          reason: 'UNREADABLE_IMAGE',
          message: `Could not open “${baseName}”. Choose another picture and try again.`,
        };
      }
      if (!stat.isFile) {
        return {
          ok: false,
          venueKey,
          reason: 'UNREADABLE_IMAGE',
          message: `“${baseName}” is not an image file. Choose a JPEG, PNG, TIFF, WebP, or HEIC picture and try again.`,
        };
      }
      if (stat.isDataless) {
        return {
          ok: false,
          venueKey,
          reason: 'CLOUD_ONLY',
          message: `${onlyInDriveMessage(baseName)} ${ONLY_IN_DRIVE_NEXT_STEP}`,
        };
      }

      let index;
      try {
        index = store.readIndex();
      } catch (err) {
        return unreadableCoverIndex(venueKey, err);
      }
      const existing = index.entries[venueKey] ?? null;
      const fileName = allocateFunctionalImageFileName(
        index.entries,
        venueKey,
        venue.name,
        VENUE_COVER_SLOT,
        'venue',
      );
      const ext = path.extname(sourceFilePath).toLowerCase();
      try {
        await store.processAndWriteJpeg(sourceFilePath, fileName, {
          isRaw: RAW_EXTENSIONS.has(ext),
          exiftool: this.exiftool,
        });
      } catch (err) {
        return {
          ok: false,
          venueKey,
          reason: 'UNREADABLE_IMAGE',
          message:
            err instanceof FunctionalImageError
              ? err.message
              : `TEKA could not read “${baseName}” as an image. Choose a JPEG, PNG, TIFF, WebP, or HEIC picture and try again.`,
        };
      }

      const headTailHash = await hashSample(sourceFilePath).catch(() => null);
      const imageDataHash = await hashImageData(sourceFilePath, classifyMediaFamily(ext, false)).catch(
        () => null,
      );
      const ctx = this.buildVenueCoverContext(works);
      const eventIds = Array.from(new Set(venue.events.map((e) => e.eventId))).sort();
      const nextEntry = {
        key: venueKey,
        label: venue.name,
        slot: VENUE_COVER_SLOT,
        fileName,
        origin: 'disk' as const,
        source: {
          diskPath: baseName,
          ...(imageDataHash ? { imageDataHash } : {}),
          ...(headTailHash ? { headTailHash } : {}),
          eventIds,
        },
        selectedAt: new Date().toISOString(),
        missing: false,
        revision: (existing?.revision ?? 0) + 1,
      };
      store.upsertEntry(nextEntry);
      return {
        ok: true,
        venueKey,
        cover: buildVenueCoverInfo(venue, nextEntry, store, ctx),
      };
    });
  }

  getFunctionalImageFile(
    category: string,
    fileName: string,
  ):
    | { status: 'ready'; path: string; mimeType: string }
    | { status: 'missing' }
    | { status: 'forbidden' } {
    if (category === 'artist' && fileName === 'portrait.jpg') {
      const root = this.archiveRootRaw;
      if (!root) return { status: 'missing' };
      let stored: ReturnType<typeof readArtistInfo>;
      try {
        stored = readArtistInfo(root);
      } catch {
        return { status: 'missing' };
      }
      const relativePath = stored?.info.portrait?.relativePath;
      if (!relativePath) return { status: 'missing' };
      const safePath = resolveArtistPortraitPath(root, relativePath);
      if (!safePath) return { status: 'forbidden' };
      try {
        if (!fs.statSync(safePath).isFile()) return { status: 'missing' };
        return { status: 'ready', path: safePath, mimeType: artistPortraitMimeType(safePath) };
      } catch {
        return { status: 'missing' };
      }
    }
    if (!this.cachePaths) return { status: 'missing' };
    if (category !== VENUE_COVER_CATEGORY) return { status: 'forbidden' };
    const store = this.venueCoverStore ?? new FunctionalImageStore(this.cachePaths.imagesDir, category);
    const safePath = store.resolveSafeFilePath(fileName);
    if (!safePath) return { status: 'forbidden' };
    try {
      if (!fs.statSync(safePath).isFile()) return { status: 'missing' };
      return { status: 'ready', path: safePath, mimeType: 'image/jpeg' };
    } catch {
      return { status: 'missing' };
    }
  }

  listPeople(filter?: PersonFilter): PersonSummary[] {
    if (!this.db) return [];
    const artworkSummaries = this.buildAllArtworkSummaries();
    const eventSummaries = this.buildAllEventSummaries(artworkSummaries);
    // D-142: the Me row is the artist's own name — never the top-bar wordmark — but never unnamed.
    const selfName =
      this.getArtistProfile().artistName.trim() ||
      this.getUserProfile().displayName.trim() ||
      DEFAULT_USER_DISPLAY_NAME;
    const all = buildPeopleSummaries({
      artworkSummaries,
      eventSummaries,
      eventParticipants: this.db.getAllEventParticipants(),
      selfName,
      keeperVault: isKeeperRole(this.getUserProfile().role),
      galleristVault: this.getUserProfile().role === 'gallerist',
    });
    return filter ? filterPeople(all, filter) : all;
  }

  private exhibitionsRoot(): string {
    if (!this.db || !this.archiveRootRaw) throw new Error(CLOSED_MESSAGE);
    return this.archiveRootRaw;
  }

  /** The vault's own exhibition records, with what they point at looked up in the index. */
  listExhibitions(): ExhibitionList {
    const root = this.exhibitionsRoot();
    const { exhibitions, problems } = exhibitionStore.readExhibitions(root);
    const files = this.cachedStacks.flatMap((s) => s.files).filter(ArchiveService.isLiveIndexedFile);
    const byId = new Map(files.map((f) => [f.fileId, f]));
    const works = new Set(this.listArtworks().map((a) => a.artworkInvNo));
    const links = this.db!.getAllFileEventLinks();
    return {
      problems,
      exhibitions: exhibitions.map((stored) => ({
        ...stored,
        attachmentStates: stored.record.attachments.map((a) =>
          attachmentState(root, a, files, works),
        ),
        // By id only: an event with the same title is a different event.
        installationPhotos: links
          .filter((l) => l.event_id === stored.record.eventId)
          .flatMap((l) => {
            const file = byId.get(l.file_id);
            return file ? [{ fileId: file.fileId, label: file.fileNameNfc }] : [];
          }),
      })),
    };
  }

  /** `fromEventId` takes over the id an event's photos already carry, so they appear here. */
  async createExhibition(details: ExhibitionDetails, fromEventId?: string | null) {
    const root = this.exhibitionsRoot();
    await this.assertVaultWritable();
    return exhibitionStore.createExhibition(root, fromEventId ?? `ev_${crypto.randomUUID()}`, details);
  }

  async saveExhibition(eventId: string, details: ExhibitionDetails, expectedRevision: string) {
    const root = this.exhibitionsRoot();
    await this.assertVaultWritable();
    return exhibitionStore.saveExhibition(root, eventId, details, expectedRevision);
  }

  async deleteExhibition(eventId: string, expectedRevision: string): Promise<void> {
    const root = this.exhibitionsRoot();
    await this.assertVaultWritable();
    exhibitionStore.deleteExhibition(root, eventId, expectedRevision);
  }

  /** The vault's venue records. They are files in the vault, not part of the index. */
  listVenueRecords(): VenueRecordList {
    return venueStore.readVenues(this.exhibitionsRoot());
  }

  async createVenueRecord(details: VenueDetails): Promise<StoredVenue> {
    const root = this.exhibitionsRoot();
    await this.assertVaultWritable();
    return venueStore.createVenue(root, readVaultId(root)!, details);
  }

  async saveVenueRecord(id: string, details: VenueDetails, token: string): Promise<StoredVenue> {
    const root = this.exhibitionsRoot();
    await this.assertVaultWritable();
    return venueStore.saveVenue(root, id, details, token);
  }

  async deleteVenueRecord(id: string, token: string): Promise<void> {
    const root = this.exhibitionsRoot();
    await this.assertVaultWritable();
    venueStore.deleteVenue(root, id, token);
  }

  /** Links an event or exhibition (by its permanent id) to one venue; null removes the link. */
  async setEventVenue(eventId: string, venueId: string | null): Promise<void> {
    const root = this.exhibitionsRoot();
    await this.assertVaultWritable();
    venueStore.linkEventVenue(root, eventId, venueId);
  }

  /** The vault's person records. Nothing in them is matched to artworks. */
  listPersonRecords(): PersonRecordList {
    return personStore.readPeople(this.exhibitionsRoot());
  }

  async createPersonRecord(details: PersonDetails): Promise<StoredPerson> {
    const root = this.exhibitionsRoot();
    await this.assertVaultWritable();
    return personStore.createPerson(root, readVaultId(root)!, details);
  }

  async savePersonRecord(id: string, details: PersonDetails, token: string): Promise<StoredPerson> {
    const root = this.exhibitionsRoot();
    await this.assertVaultWritable();
    return personStore.savePerson(root, id, details, token);
  }

  async deletePersonRecord(id: string, token: string): Promise<void> {
    const root = this.exhibitionsRoot();
    await this.assertVaultWritable();
    personStore.deletePerson(root, id, token);
  }

  /** Writes one venue and its public represented artists, public details only, to a file to share. */
  exportVenueRecords(venueId: string, filePath: string): void {
    const root = this.exhibitionsRoot();
    this.assertSafeExportDestination(filePath);
    recordShare.exportVenue(root, venueId, filePath);
  }

  /** What importing a shared records file would do. Reads only. */
  previewRecordsImport(filePath: string): RecordImportPreview {
    return recordShare.previewImport(this.exhibitionsRoot(), filePath);
  }

  async applyRecordsImport(
    filePath: string,
    stamp: string,
    choices: RecordImportChoices,
  ): Promise<RecordImportResult> {
    const root = this.exhibitionsRoot();
    await this.assertVaultWritable();
    return recordShare.applyImport(root, filePath, stamp, choices);
  }

  /** What can be attached to an exhibition from this vault. Reads only. */
  listExhibitionChoices(): ExhibitionChoices {
    this.exhibitionsRoot();
    const artworks = this.listArtworks();
    const shots = this.cachedStacks.flatMap((stack) => {
      const refs = stack.files
        .filter(ArchiveService.isLiveIndexedFile)
        .map(photoRefOf)
        .filter((r) => r.documentId || r.contentHash);
      return refs.length > 0
        ? [{ label: stack.displayTitle, fileId: stack.previewFile?.fileId ?? null, photos: refs }]
        : [];
    });
    const artists = new Map<string, { name: string; archiveId?: string }>();
    for (const artwork of artworks) {
      for (const name of artwork.creators ?? []) artists.set(name, { name });
    }
    for (const a of this.listLinkedArchives()) {
      artists.set(a.name, { name: a.name, archiveId: a.archiveId });
    }
    return {
      shots,
      works: artworks.map((a) => ({ artworkInvNo: a.artworkInvNo, title: a.title })),
      artists: [...artists.values()].sort((a, b) => a.name.localeCompare(b.name)),
      events: this.listEvents()
        .filter((e) => isPermanentEventId(e.eventId))
        .map((e) => ({
          eventId: e.eventId,
          title: e.title,
          year: e.year ?? null,
          venue: e.venue ?? null,
        })),
    };
  }

  describeExhibitionPdfPage(pdfPath: string, page: number): ExhibitionAttachment {
    return pdfPageAttachment(this.exhibitionsRoot(), pdfPath, page);
  }

  /**
   * Lists known non-missing TEKA vaults other than the open vault as copy destinations.
   */
  listCopyTargetVaults(): CopyVaultOption[] {
    const openId = this.openVaultUuid;
    const openRoot = this.archiveRootRaw;
    return this.readVaultRegistry()
      .vaults.filter((vault) => {
        if (isVaultMissing(vault)) return false;
        if (openId && vault.id === openId) return false;
        if (openRoot && isSamePath(vault.path, openRoot)) return false;
        return true;
      })
      .map((vault) => {
        const profile = readVaultProfile(vault.path, DEFAULT_ARTIST_PROFILE);
        return {
          id: vault.id,
          path: vault.path,
          label: vault.label,
          artistName: vault.artistName ?? null,
          role: profile?.role ?? null,
        };
      });
  }

  /** File hashes kept between copy previews, keyed by path, size and change time. */
  private readonly copyHashCache = new Map<string, string>();

  /**
   * Builds a side-effect-free plan to copy selected whole shots or artworks into another TEKA vault.
   */
  async planCopyToVault(
    selection: CopyToVaultSelection,
    destVaultRoot: string,
    decisions?: CopyClashDecisions,
  ): Promise<CopyToVaultPlan> {
    if (!this.db || !this.archiveRootRaw) {
      throw new Error(CLOSED_MESSAGE);
    }
    if (this.isLinkedVaultFolder(destVaultRoot)) throw new ReadOnlyVaultError();
    return runPlanCopyToVault({
      sourceVaultRoot: this.archiveRootRaw,
      destVaultRoot,
      selection,
      platform: this.platform,
      exiftool: this.exiftool,
      sourceStacks: this.cachedStacks,
      sourceFiles: this.db.getAllFiles(),
      sourceFileArtworkLinks: this.db.getAllFileArtworkLinks(),
      decisions,
      hashCache: this.copyHashCache,
    });
  }

  /**
   * Executes a previously planned copy into another TEKA vault. Source files are never mutated.
   */
  async executeCopyToVault(plan: CopyToVaultPlan): Promise<CopyToVaultResult> {
    if (!this.db || !this.archiveRootRaw || !this.openVaultUuid) {
      throw new Error(CLOSED_MESSAGE);
    }
    if (plan.sourceVault.id !== this.openVaultUuid) {
      throw new Error('The open vault changed after the copy preview was prepared. Open the preview again.');
    }
    if (this.isLinkedVaultFolder(plan.destVault.root)) throw new ReadOnlyVaultError();
    return runExecuteCopyToVault(plan, {
      platform: this.platform,
      exiftool: this.exiftool,
    });
  }

  listEventDetail(eventId: string): EventDetail | null {
    if (!this.db) return null;
    const artworkSummaries = this.buildAllArtworkSummaries();
    const eventSummaries = this.buildAllEventSummaries(artworkSummaries);
    return buildEventDetail(eventId, {
      eventSummaries,
      artworkSummaries,
      files: this.db.getAllFiles(),
      stacks: this.cachedStacks,
      fileEvents: this.db.getAllFileEventLinks(),
      fileArtworks: this.db.getAllFileArtworkLinks(),
      artworkEvents: this.db.getAllArtworkEventLinks(),
    });
  }

  listArtworkDetail(artworkInvNo: string): ArtworkDetail | null {
    if (!this.db) return null;
    const artworkSummaries = this.buildAllArtworkSummaries();
    const eventSummaries = this.buildAllEventSummaries(artworkSummaries);
    return buildArtworkDetail(artworkInvNo, {
      artworkSummaries,
      eventSummaries,
      files: this.db.getAllFiles(),
      stacks: this.cachedStacks,
      fileArtworks: this.db.getAllFileArtworkLinks(),
      artworkEvents: this.db.getAllArtworkEventLinks(),
    });
  }

  listDisagreements(filter?: DisagreementFilter): RecordDisagreement[] {
    if (!this.db) return [];
    return detectRecordDisagreements(this.db.getAllFiles(), filter);
  }

  unlinkArtworkFromEvent(artworkInvNo: string, eventId: string): boolean {
    if (!this.db) return false;
    return this.db.unlinkArtworkFromEvent(artworkInvNo, eventId);
  }

  getFileById(fileId: string): FileRecord | null {
    return this.db?.getFileById(fileId) ?? null;
  }

  async getThumbnail(fileId: string, variant: ThumbnailVariant): Promise<ThumbnailResult> {
    if (!this.db || !this.thumbnails) {
      return { status: 'unsupported', reason: 'No vault is open' };
    }
    const file = this.db.getFileById(fileId);
    if (!file) {
      return { status: 'unsupported', reason: 'File not found in index' };
    }
    if (this.guard && this.guard.link.state !== 'ok') {
      // Another folder may be at this path: a new preview could show, and keep, somebody else's photo.
      return (
        this.thumbnails.getCached(file, variant) ?? {
          status: 'unsupported',
          reason: 'The vault folder is not available',
        }
      );
    }
    return this.thumbnails.getOrGenerate(file, variant);
  }

  async readTextSnippet(fileId: string, maxChars = 4000): Promise<TextSnippetResult | null> {
    const file = this.getFileById(fileId);
    if (!file || file.isDataless) return null;

    const ext = file.extension.toLowerCase();
    if (ext === '.txt' || ext === '.md') {
      const fh = await fs.promises.open(file.rawFsPath, 'r').catch(() => null);
      if (!fh) return null;
      const safeMaxChars = Math.max(1, Math.min(maxChars, 64_000));
      const maxBytes = safeMaxChars * 4 + 4;
      try {
        const buf = Buffer.allocUnsafe(maxBytes);
        const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
        const stat = await fh.stat();
        let decoded = buf.subarray(0, bytesRead).toString('utf8');
        if (decoded.startsWith('\uFEFF')) {
          decoded = decoded.slice(1);
        }
        const truncated = decoded.length > safeMaxChars || stat.size > bytesRead;
        return {
          fileId: file.fileId,
          fileName: file.fileNameNfc,
          content: decoded.length > safeMaxChars ? decoded.slice(0, safeMaxChars) : decoded,
          truncated,
          isBinaryDocument: false,
        };
      } finally {
        await fh.close();
      }
    }

    return {
      fileId: file.fileId,
      fileName: file.fileNameNfc,
      content: null,
      truncated: false,
      isBinaryDocument: true,
    };
  }

  async close(): Promise<void> {
    this.pdfScan?.stop.abort();
    this.incomingPreviewCache.clear();
    await this.closeArchive();
    if (this.ownsExiftool) {
      await this.exiftool.close();
    }
  }
}

/**
 * Everything that changes the open vault or its index. While a linked archive is shown these are refused
 * up front, in plain words; the read-only root guard and the missing write engine stand behind them. A new
 * method that writes belongs in this list.
 */
export const WRITING_METHODS = [
  'completeFirstRunIdentity',
  'saveVaultName',
  'saveVaultLanguages',
  'saveUserProfile',
  'recordSessionSuggestion',
  'setArtistPortraitFromDisk',
  'removeArtistPortrait',
  'saveArtistInfo',
  'saveArtistProfile',
  'saveIngestDefaults',
  'planIngest',
  'executeIngest',
  'saveMetadataCommand',
  'setFieldLocks',
  'undoMetadataSave',
  'redoMetadataSave',
  'retireMetadataHistoryCommand',
  'saveStackMetadata',
  'batchSaveStackMetadata',
  'setShotCover',
  'setStackOrder',
  'reorderStacks',
  'cleanLegacyKeywords',
  'undoLegacyKeywordCleanup',
  'renameShotImages',
  'renameArtworkTo',
  'renameArtwork',
  'correctEvent',
  'renameEventFolder',
  'propagateArtworkEdit',
  'cleanupAbortedStagingTransactions',
  'recoverTransaction',
  'generateMissingJpeg',
  'refreshVenueCover',
  'setVenueCoverFromTeka',
  'setVenueCoverFromDisk',
  'unlinkArtworkFromEvent',
  'createExhibition',
  'saveExhibition',
  'deleteExhibition',
  'createVenueRecord',
  'saveVenueRecord',
  'deleteVenueRecord',
  'setEventVenue',
  'createPersonRecord',
  'savePersonRecord',
  'deletePersonRecord',
  'applyRecordsImport',
  'saveGalleristInfo',
  'addDocuments',
  'savePagePictures',
  'savePdfReview',
] as const satisfies ReadonlyArray<keyof ArchiveService>;

for (const name of WRITING_METHODS) {
  const write = ArchiveService.prototype[name] as (...args: unknown[]) => unknown;
  Object.assign(ArchiveService.prototype, {
    [name]: function (this: ArchiveService, ...args: unknown[]) {
      if (this.isReadOnly()) throw new ReadOnlyVaultError();
      return write.apply(this, args);
    },
  });
}
