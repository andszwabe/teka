import path from 'node:path';
import { app, dialog, ipcMain, shell, systemPreferences, type BrowserWindow } from 'electron';
import type { ArchiveService } from '../core/archive-service';
import type {
  CopyClashDecisions,
  CopyToVaultPlan,
  CopyToVaultSelection,
} from '../shared/transfer';
import type { ExhibitionDetails, ExhibitionReply } from '../shared/exhibitions';
import type { SavePicturesInput } from '../shared/documents';
import type { SavePdfReviewInput } from '../shared/pdf-review';
import type { PersonDetails, VenueDetails } from '../shared/entities';
import { IMPORT_EDITED_DIR, IMPORT_RAW_DIR } from '../shared/import-context';
import { deriveSessionCards } from '../core/import-session/cards';
import { commitImport, cleanupEditedCopies } from '../core/import-session/commit';
import { confirmImport } from '../core/import-session/copy';
import { openableFolder } from '../core/import-session/open-folder';
import { listPastImports } from '../core/import-session/past-imports';
import { planImport } from '../core/import-session/plan';
import { isSameOrInside, probeSource } from '../core/import-session/probe';
import {
  createSession,
  decideShot,
  describeShot,
  getSessionWithContext,
  listResumable,
  listSessions,
  nextStudioNameForVault,
  pickMaster,
  setRawsDecision,
  setSource,
  setStage,
  splitShot,
} from '../core/import-session/service';
import { suggestShotClassifications } from '../core/import-session/suggest';
import {
  IMPORT_SESSIONS_DIR,
  ImportRefusalError,
  type ImportStage,
  type RawsDecision,
} from '../core/import-session/types';
import { describeEventCorrectionRefusal } from '../core/events/event-correction';
import { normalizePathNfc } from '../core/naming/unicode';
import { CreateVaultError, SaveVaultNameError } from '../core/profile/vault-profile';
import { resolveOpenableVaultFolder } from '../core/vault/paths';
import { ReadOnlyVaultError, VaultLinkError } from '../core/vault/root-guard';
import type { LinkArtistVaultInput } from '../shared/linked-archive';
import type { GalleristInfo } from '../shared/gallerist';
import type { RecordImportChoices } from '../shared/record-share';
import type {
  ImportCreateInput,
  ImportRefusalReply,
  ImportReply,
  ResumableStageFilter,
  ResumableSummary,
} from '../shared/import-session';
import type { CorrectEventReply, EventCorrection } from '../shared/event-fields';
import type { TaskProgress } from '../shared/progress';
import type {
  MetadataRetirementReason,
  MetadataSaveCommandInput,
  NavigationLocation,
  NavigationStage,
  NavigationViewMode,
} from '../shared/history';
import type {
  CompleteFirstRunIdentityInput,
  CompleteFirstRunIdentityResult,
  CreateVaultInput,
  CreateVaultResult,
  NavigationCommitOptions,
  OpenArchiveIpcOptions,
  SaveVaultNameInput,
  SaveVaultNameResult,
} from '../shared/ipc';
import {
  formatResumePartialProgress,
  summarizeResumableShots,
} from '../shared/import-wizard-rules';
import { normalizePosixLocale } from '../shared/date-format';
import { normalizeFirstRunArchiveDefaults, normalizeVaultNameParts } from '../shared/profile';
import type { VaultLanguages } from '../shared/title-languages';
import type { ArtistInfo } from '../shared/artist-info';
import { isReleaseUrl, RELEASES_URL } from '../shared/updates';
import type { CallTracker, UpdateService } from './update-service';
import { registerPortfolioIpcHandlers } from './portfolio/ipc';
import { PortfolioService } from './portfolio/service';
import { registerWebsiteIpcHandlers } from './website/ipc';
import { WebsiteService } from './website/service';
import type {
  AddVaultInput,
  AppSettings,
  ArtistProfile,
  IngestDefaults,
  ArtworkFilter,
  ArtworkObjectEntry,
  AssetRole,
  BatchMetadataPatch,
  DisagreementFilter,
  DualLayerMetadata,
  EventFilter,
  ExternalConflictFileBaseline,
  FilterQuery,
  IngestRequest,
  PersonFilter,
  SourceProfileChoice,
  SuggestField,
  SystemDateInputs,
  UserProfile,
  UserRole,
  VenueCoverCandidatesOptions,
  VenueFilter,
} from '../shared/types';

/** Import steps that write; refused while a linked archive is shown. */
const IMPORT_WRITE_CHANNELS = new Set([
  'teka:createImportSession',
  'teka:getImportSessionView',
  'teka:setImportSource',
  'teka:setImportStage',
  'teka:setImportRawsDecision',
  'teka:confirmImportCopy',
  'teka:getImportCards',
  'teka:suggestImportClassifications',
  'teka:decideImportShot',
  'teka:describeImportShot',
  'teka:pickImportMaster',
  'teka:splitImportShot',
  'teka:getImportPlan',
  'teka:commitImportSession',
  'teka:cleanupImportEdited',
]);

function requireNonEmptyString(val: unknown, label: string): string {
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new Error(`Invalid IPC argument: ${label} must be a non-empty string`);
  }
  return val;
}

/** A cut-out of a page: left, top, right, bottom as parts of it, or nothing. */
function cleanRegion(value: unknown): [number, number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const [x0, y0, x1, y1] = value.map(Number);
  const inside = [x0, y0, x1, y1].every((v) => v >= 0 && v <= 1);
  return inside && x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : null;
}

/** Only text and numbers of the expected shape cross from the window to the review. */
function cleanPdfReviewInput(input: SavePdfReviewInput): SavePdfReviewInput {
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  const show = input?.exhibition;
  return {
    documentId: requireNonEmptyString(input?.documentId, 'documentId'),
    documentSha256: requireNonEmptyString(input.documentSha256, 'documentSha256'),
    decisions: (Array.isArray(input.decisions) ? input.decisions : []).map((d) => ({
      id: requireNonEmptyString(d?.id, 'id'),
      action: d.action === 'save' || d.action === 'ignore' ? d.action : 'undecided',
      pictures: (Array.isArray(d.pictures) ? d.pictures : []).map((p) => {
        const region = cleanRegion(p.region);
        return { page: Number(p.page), index: Number(p.index), ...(region ? { region } : {}) };
      }),
      values: {
        artists: (Array.isArray(d.values?.artists) ? d.values.artists : []).map(text),
        title: text(d.values?.title),
        year: text(d.values?.year),
        medium: text(d.values?.medium),
        dimensions: text(d.values?.dimensions),
      },
    })),
    exhibition: show
      ? {
          title: text(show.title),
          startDate: text(show.startDate),
          endDate: text(show.endDate),
          venue: text(show.venue),
          city: text(show.city),
        }
      : null,
  };
}

const VALID_NAVIGATION_STAGES = new Set<NavigationStage>(['browse', 'ingest']);
const VALID_NAVIGATION_VIEW_MODES = new Set<NavigationViewMode>([
  'artworks',
  'events',
  'venues',
  'people',
  'details_missing',
  'other_files',
]);
const VALID_NAVIGATION_ASSET_ROLES = new Set<AssetRole | 'all'>([
  'all',
  'work_stack',
  'exhibition_view',
  'other',
  'unclassified_media',
  'accompanying_text',
  'sync_conflict',
]);

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

/** The identity fields first run and vault creation share, copied one by one from an untrusted payload. */
function firstRunIdentityFromIpc(raw: Record<string, unknown>): CompleteFirstRunIdentityInput {
  return {
    ...(typeof raw.displayName === 'string' ? { displayName: raw.displayName } : {}),
    role: raw.role as UserRole,
    ...(raw.mainLanguage !== undefined ? { mainLanguage: raw.mainLanguage as string } : {}),
    ...(raw.secondLanguage !== undefined
      ? { secondLanguage: typeof raw.secondLanguage === 'string' ? raw.secondLanguage : null }
      : {}),
    ...(raw.accent !== undefined
      ? { accent: typeof raw.accent === 'string' ? raw.accent : null }
      : {}),
    ...(normalizeFirstRunArchiveDefaults(raw) ?? {}),
  };
}

const EVENT_CORRECTION_TEXT_KEYS = [
  'title',
  'year',
  'venue',
  'city',
  'country',
  'kind',
  'openingDate',
  'closingDate',
] as const;

/** Copies the known fields one by one; a value of the wrong type is refused, not written. */
function eventCorrectionFromIpc(raw: unknown): EventCorrection {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid IPC argument: correction must be an object');
  }
  const correction: Record<string, unknown> = {};
  for (const key of EVENT_CORRECTION_TEXT_KEYS) {
    const value = raw[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' && (value !== null || key === 'title')) {
      throw new Error(`Invalid IPC argument: correction.${key} must be a string`);
    }
    correction[key] = value;
  }
  for (const key of ['curator', 'exhibitionTextAuthor'] as const) {
    const value = raw[key];
    if (value === undefined) continue;
    const isNameList = Array.isArray(value) && value.every((name) => typeof name === 'string');
    if (value !== null && !isNameList && !(key === 'curator' && typeof value === 'string')) {
      throw new Error(`Invalid IPC argument: correction.${key} must be a list of names`);
    }
    correction[key] = value;
  }
  return correction as EventCorrection;
}

function requireNullableString(val: unknown, label: string): string | null {
  if (val !== null && typeof val !== 'string') {
    throw new Error(`Invalid IPC argument: ${label} must be a string or null`);
  }
  return val;
}

function parseExpectedConflictFiles(raw: unknown): ExternalConflictFileBaseline[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error('Invalid IPC argument: expectedFiles must be an array');
  }
  return raw.map((item, idx) => {
    if (!isPlainObject(item)) {
      throw new Error(`Invalid IPC argument: expectedFiles[${idx}] must be an object`);
    }
    if (typeof item.fileId !== 'string' || !item.fileId.trim()) {
      throw new Error(`Invalid IPC argument: expectedFiles[${idx}].fileId must be a non-empty string`);
    }
    if (typeof item.fileNameNfc !== 'string') {
      throw new Error(`Invalid IPC argument: expectedFiles[${idx}].fileNameNfc must be a string`);
    }
    if (typeof item.stMtimeMs !== 'number' || !Number.isFinite(item.stMtimeMs)) {
      throw new Error(`Invalid IPC argument: expectedFiles[${idx}].stMtimeMs must be a finite number`);
    }
    if (typeof item.stSize !== 'number' || !Number.isFinite(item.stSize)) {
      throw new Error(`Invalid IPC argument: expectedFiles[${idx}].stSize must be a finite number`);
    }
    if (
      item.headTailHash !== undefined &&
      item.headTailHash !== null &&
      typeof item.headTailHash !== 'string'
    ) {
      throw new Error(
        `Invalid IPC argument: expectedFiles[${idx}].headTailHash must be a string or null`,
      );
    }
    return {
      fileId: item.fileId,
      fileNameNfc: item.fileNameNfc,
      stMtimeMs: item.stMtimeMs,
      stSize: item.stSize,
      ...(item.headTailHash !== undefined ? { headTailHash: item.headTailHash } : {}),
    };
  });
}

function validateNavigationLocation(raw: unknown): NavigationLocation {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid IPC argument: location must be an object');
  }
  if (typeof raw.stage !== 'string' || !VALID_NAVIGATION_STAGES.has(raw.stage as NavigationStage)) {
    throw new Error('Invalid IPC argument: location.stage is invalid');
  }
  const isLegacyFolders = raw.viewMode === 'folders';
  if (
    !isLegacyFolders &&
    (typeof raw.viewMode !== 'string' ||
      !VALID_NAVIGATION_VIEW_MODES.has(raw.viewMode as NavigationViewMode))
  ) {
    throw new Error('Invalid IPC argument: location.viewMode is invalid');
  }
  const rawSelection = raw.selection;
  if (!isPlainObject(rawSelection)) {
    throw new Error('Invalid IPC argument: location.selection must be an object');
  }
  if (
    !Array.isArray(rawSelection.shotKeys) ||
    !rawSelection.shotKeys.every((k) => typeof k === 'string')
  ) {
    throw new Error('Invalid IPC argument: location.selection.shotKeys must be an array of strings');
  }
  const rawFilters = raw.filters;
  if (!isPlainObject(rawFilters)) {
    throw new Error('Invalid IPC argument: location.filters must be an object');
  }
  if (typeof rawFilters.search !== 'string') {
    throw new Error('Invalid IPC argument: location.filters.search must be a string');
  }
  if (
    typeof rawFilters.assetRole !== 'string' ||
    !VALID_NAVIGATION_ASSET_ROLES.has(rawFilters.assetRole as AssetRole | 'all')
  ) {
    throw new Error('Invalid IPC argument: location.filters.assetRole is invalid');
  }
  if (typeof rawFilters.missingJpegOnly !== 'boolean') {
    throw new Error('Invalid IPC argument: location.filters.missingJpegOnly must be a boolean');
  }
  if (
    rawFilters.needsDetailsOnly !== undefined &&
    typeof rawFilters.needsDetailsOnly !== 'boolean'
  ) {
    throw new Error('Invalid IPC argument: location.filters.needsDetailsOnly must be a boolean');
  }
  if (typeof rawFilters.cloudOnly !== 'boolean') {
    throw new Error('Invalid IPC argument: location.filters.cloudOnly must be a boolean');
  }
  if (!isPlainObject(rawFilters.artwork)) {
    throw new Error('Invalid IPC argument: location.filters.artwork must be an object');
  }
  if (!isPlainObject(rawFilters.event)) {
    throw new Error('Invalid IPC argument: location.filters.event must be an object');
  }
  if (!isPlainObject(rawFilters.venue)) {
    throw new Error('Invalid IPC argument: location.filters.venue must be an object');
  }
  if (!isPlainObject(rawFilters.person)) {
    throw new Error('Invalid IPC argument: location.filters.person must be an object');
  }

  return {
    stage: raw.stage as NavigationStage,
    viewMode: isLegacyFolders ? 'artworks' : (raw.viewMode as NavigationViewMode),
    selection: {
      folderPathNfc: isLegacyFolders
        ? null
        : requireNullableString(
            rawSelection.folderPathNfc,
            'location.selection.folderPathNfc',
          ),
      artworkInvNo: requireNullableString(
        rawSelection.artworkInvNo,
        'location.selection.artworkInvNo',
      ),
      eventId: requireNullableString(rawSelection.eventId, 'location.selection.eventId'),
      venueKey: requireNullableString(rawSelection.venueKey, 'location.selection.venueKey'),
      personKey: requireNullableString(rawSelection.personKey, 'location.selection.personKey'),
      shotKeys: [...rawSelection.shotKeys],
      loupeShotKey: requireNullableString(
        rawSelection.loupeShotKey,
        'location.selection.loupeShotKey',
      ),
    },
    filters: {
      search: rawFilters.search,
      year: requireNullableString(rawFilters.year, 'location.filters.year'),
      assetRole: rawFilters.assetRole as AssetRole | 'all',
      missingJpegOnly: rawFilters.missingJpegOnly,
      cloudOnly: rawFilters.cloudOnly,
      ...(rawFilters.needsDetailsOnly !== undefined
        ? { needsDetailsOnly: rawFilters.needsDetailsOnly }
        : {}),
      artwork: { ...(rawFilters.artwork as ArtworkFilter) },
      event: { ...(rawFilters.event as EventFilter) },
      venue: { ...(rawFilters.venue as VenueFilter) },
      person: { ...(rawFilters.person as PersonFilter) },
    },
  };
}

function validateNavigationCommitOptions(raw: unknown): NavigationCommitOptions | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainObject(raw)) {
    throw new Error('Invalid IPC argument: options must be an object');
  }
  if (raw.coalesceKey !== undefined) {
    return {
      coalesceKey: requireNonEmptyString(raw.coalesceKey, 'options.coalesceKey'),
    };
  }
  return {};
}

const VALID_METADATA_RETIREMENT_REASONS = new Set<MetadataRetirementReason>([
  'HISTORY_CONFLICT',
  'HISTORY_FILE_MISSING',
  'HISTORY_AMBIGUOUS_ID',
]);

function validateMetadataRetirementReason(raw: unknown): MetadataRetirementReason {
  if (typeof raw !== 'string' || !VALID_METADATA_RETIREMENT_REASONS.has(raw as MetadataRetirementReason)) {
    throw new Error(
      'Invalid IPC argument: reason must be "HISTORY_CONFLICT", "HISTORY_FILE_MISSING", or "HISTORY_AMBIGUOUS_ID"',
    );
  }
  return raw as MetadataRetirementReason;
}

function validateMetadataSaveCommandInput(raw: unknown): MetadataSaveCommandInput {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid IPC argument: input must be an object');
  }
  if (!Array.isArray(raw.items)) {
    throw new Error('Invalid IPC argument: input.items must be an array');
  }

  const items: MetadataSaveCommandInput['items'] = [];
  for (const entry of raw.items) {
    if (!isPlainObject(entry)) {
      throw new Error('Invalid IPC argument: input.items entries must be objects');
    }
    const shotKey = requireNonEmptyString(entry.shotKey, 'input.items[].shotKey');
    if (!isPlainObject(entry.metadata)) {
      throw new Error('Invalid IPC argument: input.items[].metadata must be an object');
    }
    if (
      entry.metadata.assetType !== 'artwork' &&
      entry.metadata.assetType !== 'view' &&
      entry.metadata.assetType !== 'other'
    ) {
      throw new Error('Invalid IPC argument: input.items[].metadata.assetType must be "artwork", "view" or "other"');
    }
    if (!Array.isArray(entry.metadata.artworks) || !entry.metadata.artworks.every((a) => isPlainObject(a))) {
      throw new Error('Invalid IPC argument: input.items[].metadata.artworks must be an array of objects');
    }
    if (!Array.isArray(entry.metadata.destinations) || !entry.metadata.destinations.every((d) => typeof d === 'string')) {
      throw new Error('Invalid IPC argument: input.items[].metadata.destinations must be an array of strings');
    }
    if (
      entry.metadata.keywords !== undefined &&
      (!Array.isArray(entry.metadata.keywords) || !entry.metadata.keywords.every((k) => typeof k === 'string'))
    ) {
      throw new Error('Invalid IPC argument: input.items[].metadata.keywords must be an array of strings');
    }
    items.push({ shotKey, metadata: entry.metadata as unknown as DualLayerMetadata });
  }

  let propagate: MetadataSaveCommandInput['propagate'];
  if (raw.propagate !== undefined) {
    if (!isPlainObject(raw.propagate)) {
      throw new Error('Invalid IPC argument: input.propagate must be an object');
    }
    const artworkInvNo = requireNonEmptyString(raw.propagate.artworkInvNo, 'input.propagate.artworkInvNo');
    if (!isPlainObject(raw.propagate.updatedArtwork)) {
      throw new Error('Invalid IPC argument: input.propagate.updatedArtwork must be an object');
    }
    if (typeof raw.propagate.updatedArtwork.title !== 'string') {
      throw new Error('Invalid IPC argument: input.propagate.updatedArtwork.title must be a string');
    }
    propagate = {
      artworkInvNo,
      updatedArtwork: raw.propagate.updatedArtwork as unknown as ArtworkObjectEntry,
    };
  }

  let label: string | undefined;
  if (raw.label !== undefined) {
    label = requireNonEmptyString(raw.label, 'input.label');
  }

  if (raw.renames !== undefined && raw.renames !== 'preview' && raw.renames !== 'apply') {
    throw new Error('Invalid IPC argument: input.renames must be "preview" or "apply"');
  }

  if (items.length === 0 && propagate === undefined) {
    throw new Error('Invalid IPC argument: input must include at least one item or propagate');
  }

  return {
    items,
    ...(propagate ? { propagate } : {}),
    ...(label !== undefined ? { label } : {}),
    ...(raw.renames !== undefined ? { renames: raw.renames } : {}),
  };
}

function registerSafe<TArgs extends unknown[], TResult>(
  tracker: CallTracker | undefined,
  channel: string,
  fn: (event: Electron.IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> | TResult,
): void {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      const call = () => fn(event, ...(args as TArgs));
      return await (tracker ? tracker.run(call) : call());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(msg, { cause: err });
    }
  });
}

/**
 * Every import-session verb answers with the reply envelope (D-128): a refusal is data, not a
 * thrown exception, so a renderer can print `message` instead of guessing at an error string.
 */
async function importReply<T>(run: () => Promise<T> | T): Promise<ImportReply<T>> {
  try {
    return { schemaVersion: 2, ok: true, data: await run() };
  } catch (error) {
    if (error instanceof ImportRefusalError) {
      return {
        schemaVersion: 2,
        ok: false,
        code: error.code,
        message: error.message,
        nextSteps: error.nextSteps,
        vaultPath: error.vaultPath,
      };
    }
    if (error instanceof VaultLinkError) {
      return {
        schemaVersion: 2,
        ok: false,
        code: 'VAULT_NOT_AVAILABLE',
        message: error.message,
      };
    }
    throw error;
  }
}

/** The sentence the resume banner prints after the em dash — plain words, never a stage code. */
function resumeProgress(stage: ImportStage): string {
  switch (stage) {
    case 'type':
      return 'not started';
    case 'context':
      return 'folder not chosen yet';
    case 'source':
      return 'source chosen, summary not confirmed';
    case 'raws':
      return 'camera originals need a decision';
    case 'summary':
      return 'ready to copy';
    case 'copy':
      return 'copying in progress';
    case 'classify':
      return 'classification in progress';
    case 'describe':
      return 'description in progress';
    case 'review':
      return 'ready to add to your vault';
    case 'commit':
      return 'adding to your vault';
    case 'awaiting-edits':
      return 'waiting for the edited files';
    default:
      return 'finished';
  }
}

async function resumableSummaries(
  importsRoot: string,
  stageFilter?: ResumableStageFilter,
): Promise<ResumableSummary[]> {
  // The filter belongs to the host, not to core `listResumable`: Browse asks for the stop state, the
  // Import entry screen asks for every unfinished session and omits the parameter.
  const records = listResumable(importsRoot).filter(
    (record) => stageFilter === undefined || record.stage === stageFilter,
  );
  return records.map((record) => {
    const shotCounts = summarizeResumableShots(record.shots);
    const progress =
      (shotCounts ? formatResumePartialProgress(shotCounts) : null) ??
      resumeProgress(record.stage);
    return {
      id: record.id,
      name: record.folderName,
      stage: record.stage,
      progress,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      sourcePath: record.sourcePath,
      ...(shotCounts
        ? {
            committedShots: shotCounts.committedShots,
            totalShots: shotCounts.totalShots,
          }
        : {}),
    };
  });
}

export function resolveOsDateLocale(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  getSystemLocale: () => string = () =>
    typeof app?.getSystemLocale === 'function' ? app.getSystemLocale() : '',
): string | null {
  if (platform === 'linux') {
    return normalizePosixLocale(env.LC_ALL || env.LC_TIME || env.LANG);
  }
  return normalizePosixLocale(getSystemLocale());
}

function readMacShortDatePattern(): string | null {
  if (process.platform !== 'darwin') return null;
  try {
    const formats = systemPreferences.getUserDefault('AppleICUDateFormatStrings', 'dictionary');
    const short: unknown = (formats as Record<string, unknown> | null)?.['1'];
    return typeof short === 'string' && short ? short : null;
  } catch {
    return null;
  }
}

function readSystemDateInputs(): SystemDateInputs {
  const { LC_ALL = '', LC_TIME = '', LANG = '' } = process.env;
  return {
    systemLocale: typeof app?.getSystemLocale === 'function' ? app.getSystemLocale() : '',
    customFormat: readMacShortDatePattern(),
    env: { LC_ALL, LC_TIME, LANG },
  };
}

export function registerIpcHandlers(
  archiveService: ArchiveService,
  getMainWindow: () => BrowserWindow | null,
  updateService?: UpdateService,
  portfolioService?: PortfolioService,
  websiteService?: WebsiteService,
): void {
  registerPortfolioIpcHandlers(
    portfolioService ?? new PortfolioService(archiveService),
    updateService?.calls,
  );
  registerWebsiteIpcHandlers(
    websiteService ?? new WebsiteService(archiveService),
    updateService?.calls,
  );
  const handleSafe = <TArgs extends unknown[], TResult>(
    channel: string,
    fn: (event: Electron.IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> | TResult,
  ): void =>
    registerSafe(updateService?.calls, channel, (event, ...args: TArgs) => {
      // Import steps take the vault folder directly, so the engine's own refusal would not reach them.
      if (IMPORT_WRITE_CHANNELS.has(channel) && archiveService.isReadOnly()) {
        throw new ReadOnlyVaultError();
      }
      return fn(event, ...args);
    });

  handleSafe('teka:linkArtistVault', async (_e, input: LinkArtistVaultInput) => {
    requireNonEmptyString(input?.path, 'path');
    return archiveService.linkArtistVault({
      path: input.path,
      ...(typeof input.name === 'string' ? { name: input.name } : {}),
    });
  });
  handleSafe('teka:openLinkedArchive', async (_e, archiveId: string) =>
    archiveService.openLinkedArchive(requireNonEmptyString(archiveId, 'archiveId')),
  );
  handleSafe('teka:unlinkArchive', async (_e, archiveId: string) =>
    archiveService.unlinkArchive(requireNonEmptyString(archiveId, 'archiveId')),
  );

  handleSafe('teka:listDocuments', async (_e, archiveId: string) =>
    archiveService.listDocuments(requireNonEmptyString(archiveId, 'archiveId')),
  );
  // The files to add come from the system dialog only; the renderer never names a path.
  handleSafe('teka:addDocuments', async (_e, archiveId: string) => {
    const id = requireNonEmptyString(archiveId, 'archiveId');
    const options: Electron.OpenDialogOptions = {
      title: 'Add PDFs',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    };
    const win = getMainWindow();
    const picked = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (picked.canceled || picked.filePaths.length === 0) return null;
    return archiveService.addDocuments(id, picked.filePaths);
  });
  handleSafe('teka:readDocument', async (_e, documentId: string) =>
    archiveService.readDocument(requireNonEmptyString(documentId, 'documentId')),
  );
  handleSafe('teka:listPagePictures', async (_e, documentId: string, page: number) =>
    archiveService.listPagePictures(requireNonEmptyString(documentId, 'documentId'), Number(page)),
  );
  handleSafe('teka:savePagePictures', async (_e, input: SavePicturesInput) =>
    archiveService.savePagePictures({
      documentId: requireNonEmptyString(input?.documentId, 'documentId'),
      artistName: requireNonEmptyString(input.artistName, 'artistName'),
      picks: (Array.isArray(input.picks) ? input.picks : []).map((p) => ({
        page: Number(p.page),
        index: Number(p.index),
      })),
    }),
  );
  handleSafe('teka:getPdfReview', async (_e, documentId: string) =>
    archiveService.getPdfReview(requireNonEmptyString(documentId, 'documentId')),
  );
  handleSafe('teka:savePdfReview', async (_e, input: SavePdfReviewInput) =>
    archiveService.savePdfReview(cleanPdfReviewInput(input)),
  );
  handleSafe('teka:readPdfScans', async (_e, documentId: string) =>
    archiveService.readPdfScans(
      requireNonEmptyString(documentId, 'documentId'),
      (progress) => {
        const win = getMainWindow();
        if (win && !win.isDestroyed()) win.webContents.send('teka:pdfScanProgress', progress);
      },
    ),
  );
  handleSafe('teka:readPdfPicture', async (_e, documentId: string, page: number, index: number) =>
    archiveService.readPdfPicture(
      requireNonEmptyString(documentId, 'documentId'),
      Number(page),
      Number(index),
    ),
  );
  handleSafe('teka:cancelPdfScan', async (_e, documentId: string) =>
    archiveService.cancelPdfScan(requireNonEmptyString(documentId, 'documentId')),
  );
  handleSafe('teka:openDocument', async (_e, documentId: string) => {
    const filePath = await archiveService.documentPath(
      requireNonEmptyString(documentId, 'documentId'),
    );
    if (await shell.openPath(filePath)) {
      throw new Error('This computer could not open the PDF. The file is in _documents in your vault.');
    }
  });

  // Update channels stay outside the in-flight count: install waits for everything else to
  // finish. Only openReleasesPage takes an argument, and only a release address.
  if (updateService) {
    registerSafe(undefined, 'teka:getUpdateState', () => updateService.getState());
    registerSafe(undefined, 'teka:checkForUpdates', () => updateService.check({ manual: true }));
    registerSafe(undefined, 'teka:downloadUpdate', () => updateService.download());
    registerSafe(undefined, 'teka:installUpdate', () => updateService.install());
    registerSafe(undefined, 'teka:openReleasesPage', (_event, url?: unknown) => {
      if (url === undefined) return shell.openExternal(RELEASES_URL);
      return isReleaseUrl(url) ? shell.openExternal(url) : undefined;
    });
  }

  const attachSystemLocale = (settings: AppSettings): AppSettings => {
    const systemLocale = resolveOsDateLocale();
    const withInputs = { ...settings, systemDate: readSystemDateInputs() };
    return systemLocale ? { ...withInputs, systemLocale } : withInputs;
  };
  const sendImportTaskProgress = (id: string, progress: TaskProgress): void => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('teka:importTaskProgress', { id, progress });
    }
  };
  const syncDraftSuggestionsQuietly = async (): Promise<void> => {
    try {
      await archiveService.syncDraftSuggestions();
    } catch {
      // Disposable cache: a failed refresh never fails the verb; the next rescan repairs it.
    }
  };

  /** For the import verbs that write into the vault: is its folder still the one that was opened? */
  const importWriteReply = <T>(run: () => Promise<T> | T): Promise<ImportReply<T>> =>
    importReply(async () => {
      await archiveService.assertVaultWritable();
      return run();
    });

  const approvedImportSources = new Set<string>();
  const normalizeFsPath = (targetPath: string): string => normalizePathNfc(path.resolve(targetPath));
  const approveImportSource = (targetPath: string): void => {
    approvedImportSources.add(normalizeFsPath(targetPath));
  };

  // Test-only harness hook (ignored in packaged builds): allows automated verification scripts
  // (e.g. `verify:stages`) to pre-approve fixture delivery paths without a native OS file dialog.
  // Check env vars before touching `app` so unit tests that mock `electron` without `app` still pass.
  if (
    process.env.TEKA_TEST_HARNESS === '1' &&
    process.env.TEKA_TEST_APPROVED_IMPORT_SOURCES &&
    !app?.isPackaged
  ) {
    for (const raw of process.env.TEKA_TEST_APPROVED_IMPORT_SOURCES.split(path.delimiter)) {
      const trimmed = raw.trim();
      if (trimmed) approveImportSource(trimmed);
    }
  }

  const requireOpenVaultRoot = (): string => {
    const openVault = archiveService.getOpenVaultRoot();
    if (!openVault) {
      throw new ImportRefusalError(
        'PROJECT_NOT_FOUND',
        'No vault is currently open.',
        ['Open a vault first.'],
      );
    }
    return normalizeFsPath(openVault);
  };

  const requireOpenVaultPath = (requestedVault?: string): string => {
    const openVault = requireOpenVaultRoot();
    if (requestedVault && requestedVault.trim().length > 0 && normalizeFsPath(requestedVault) !== openVault) {
      throw new ImportRefusalError(
        'PROJECT_NOT_FOUND',
        'The requested vault does not match the currently open vault.',
        ['Switch to that vault before running this import action.'],
      );
    }
    return openVault;
  };

  const resolveOpenVaultImportsRoot = (requestedImportsRoot?: string): string => {
    const expected = normalizeFsPath(path.join(requireOpenVaultRoot(), IMPORT_SESSIONS_DIR));
    if (
      requestedImportsRoot &&
      requestedImportsRoot.trim().length > 0 &&
      normalizeFsPath(requestedImportsRoot) !== expected
    ) {
      throw new ImportRefusalError(
        'PROJECT_NOT_FOUND',
        'The requested import folder does not belong to the currently open vault.',
        ['Reload the import view for the active vault and try again.'],
      );
    }
    return expected;
  };

  const isApprovedSourcePath = (candidatePath: string): boolean => {
    const norm = normalizeFsPath(candidatePath);
    if (approvedImportSources.has(norm)) return true;
    for (const approved of approvedImportSources) {
      if (isSameOrInside(norm, approved)) return true;
    }
    const openVault = archiveService.getOpenVaultRoot();
    if (openVault) {
      const openImportsRoot = normalizeFsPath(path.join(openVault, IMPORT_SESSIONS_DIR));
      if (isSameOrInside(norm, openImportsRoot)) return true;
      try {
        for (const rec of listSessions(openImportsRoot)) {
          if (rec.sourcePath && normalizeFsPath(rec.sourcePath) === norm) {
            return true;
          }
        }
      } catch {
        // An unreadable session directory must not widen trust.
      }
    }
    return false;
  };

  const requireApprovedSourceRefusal = (candidatePath: string): string => {
    if (!isApprovedSourcePath(candidatePath)) {
      throw new ImportRefusalError(
        'SOURCE_UNREADABLE',
        "The selected source path must be chosen through TEKA's file picker.",
        ['Use Choose folder… or Choose .zip… to select the delivery.'],
      );
    }
    return candidatePath;
  };

  const requireApprovedSourceError = (candidatePath: string): string => {
    if (!isApprovedSourcePath(candidatePath)) {
      throw new Error(
        'Access denied: source path must be chosen via a system dialog or belong to the open vault.',
      );
    }
    return candidatePath;
  };

  handleSafe('teka:pickVaultParentFolder', async () => {
    const options: Electron.OpenDialogOptions = {
      title: 'Choose a Folder for the New Vault',
      properties: ['openDirectory', 'createDirectory'],
    };
    const win = getMainWindow();
    const res = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  handleSafe('teka:pickArchiveFolder', async () => {
    const win = getMainWindow();
    const res = win
      ? await dialog.showOpenDialog(win, {
          title: 'Open Vault Folder',
          properties: ['openDirectory'],
        })
      : await dialog.showOpenDialog({
          title: 'Open Vault Folder',
          properties: ['openDirectory'],
        });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  handleSafe(
    'teka:openArchive',
    async (_event, folderPath: string, options?: OpenArchiveIpcOptions) => {
      let historyMode: 'resume' | 'reset' | undefined;
      if (options !== undefined) {
        if (!isPlainObject(options)) {
          throw new Error('Invalid IPC argument: options must be an object');
        }
        if (
          options.historyMode !== undefined &&
          options.historyMode !== 'resume' &&
          options.historyMode !== 'reset'
        ) {
          throw new Error('Invalid IPC argument: options.historyMode must be "resume" or "reset"');
        }
        historyMode = options.historyMode;
      }
      return archiveService.openArchive(
        requireNonEmptyString(folderPath, 'folderPath'),
        historyMode !== undefined ? { historyMode } : undefined,
      );
    },
  );

  handleSafe('teka:rescanArchive', async () => {
    return archiveService.rescanArchive();
  });

  handleSafe('teka:getVaultLinkStatus', async () => archiveService.getVaultLinkStatus());
  handleSafe('teka:checkVaultLink', async () => archiveService.checkVaultLink());
  handleSafe('teka:restoreVaultIdentity', async () => archiveService.restoreVaultIdentity());
  handleSafe('teka:keepVaultFolder', async () => archiveService.keepVaultFolder());

  handleSafe(
    'teka:navigationCommit',
    async (_event, location: NavigationLocation, options?: NavigationCommitOptions) =>
      archiveService.navigationCommit(
        validateNavigationLocation(location),
        validateNavigationCommitOptions(options),
      ),
  );

  handleSafe('teka:navigationBack', async () => archiveService.navigationBack());

  handleSafe('teka:navigationForward', async () => archiveService.navigationForward());

  handleSafe('teka:navigationStatus', async () => archiveService.navigationStatus());

  handleSafe('teka:navigationFlush', async () => archiveService.navigationFlush());

  handleSafe('teka:pickImportSource', async () => {
    const win = getMainWindow();
    const opts: Electron.OpenDialogOptions = {
      title: 'Import a delivery folder or .zip',
      // One button, both kinds; the app detects which one was chosen.
      properties: ['openFile', 'openDirectory'],
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return null;
    approveImportSource(res.filePaths[0]);
    return res.filePaths[0];
  });

  handleSafe('teka:createImportSession', async (_event, input: ImportCreateInput) => {
    if (!input?.context) throw new Error('Invalid IPC argument: context is required');
    if (input.branch !== 'event' && input.branch !== 'studio') {
      throw new Error('Invalid IPC argument: branch must be "event" or "studio"');
    }
    return importWriteReply(() => {
      const vault = requireOpenVaultPath(requireNonEmptyString(input?.vault, 'vault'));
      return createSession({
        vault,
        branch: input.branch,
        context: input.context,
        dateIso: input.dateIso,
        studioName: typeof input.studioName === 'string' ? input.studioName : undefined,
      });
    });
  });

  handleSafe('teka:getImportSessionView', async (_event, importsRoot: string, id: string) =>
    importReply(() =>
      getSessionWithContext(
        resolveOpenVaultImportsRoot(requireNonEmptyString(importsRoot, 'importsRoot')),
        requireNonEmptyString(id, 'id'),
      ),
    ),
  );

  handleSafe(
    'teka:listResumableImports',
    async (_event, importsRoot: string, stageFilter?: ResumableStageFilter) =>
      importReply(() =>
        resumableSummaries(
          resolveOpenVaultImportsRoot(requireNonEmptyString(importsRoot, 'importsRoot')),
          stageFilter === 'awaiting-edits' ? stageFilter : undefined,
        ),
      ),
  );

  handleSafe('teka:listPastImports', async (_event, importsRoot: string) =>
    importReply(() =>
      listPastImports(
        resolveOpenVaultImportsRoot(requireNonEmptyString(importsRoot, 'importsRoot')),
        archiveService.getPlatform(),
      ),
    ),
  );

  handleSafe('teka:probeImportSource', async (_event, sourcePath: string, requestId?: string) => {
    const resolvedPath = requireNonEmptyString(sourcePath, 'path');
    const progressId =
      typeof requestId === 'string' && requestId.trim().length > 0 ? requestId.trim() : null;
    return importReply(() => {
      requireApprovedSourceRefusal(resolvedPath);
      return probeSource(resolvedPath, {
        currentVaultPath: archiveService.getOpenVaultRoot(),
        onProgress: progressId
          ? (progress) => sendImportTaskProgress(progressId, progress)
          : undefined,
      });
    });
  });

  handleSafe(
    'teka:setImportSource',
    async (_event, importsRoot: string, id: string, sourcePath: string, kind: 'folder' | 'zip') => {
      const kindArg = kind === 'zip' ? 'zip' : 'folder';
      return importWriteReply(() =>
        setSource(
          resolveOpenVaultImportsRoot(requireNonEmptyString(importsRoot, 'importsRoot')),
          requireNonEmptyString(id, 'id'),
          requireApprovedSourceRefusal(requireNonEmptyString(sourcePath, 'sourcePath')),
          kindArg,
        ),
      );
    },
  );

  handleSafe(
    'teka:setImportStage',
    async (_event, importsRoot: string, id: string, to: ImportStage) => {
      const reply = await importWriteReply(() =>
        setStage(
          resolveOpenVaultImportsRoot(requireNonEmptyString(importsRoot, 'importsRoot')),
          requireNonEmptyString(id, 'id'),
          to,
        ),
      );
      if (reply.ok) await syncDraftSuggestionsQuietly();
      return reply;
    },
  );

  handleSafe(
    'teka:setImportRawsDecision',
    async (_event, importsRoot: string, id: string, decision: RawsDecision) =>
      importWriteReply(() =>
        setRawsDecision(
          resolveOpenVaultImportsRoot(requireNonEmptyString(importsRoot, 'importsRoot')),
          requireNonEmptyString(id, 'id'),
          decision,
        ),
      ),
  );

  handleSafe('teka:confirmImportCopy', async (_event, importsRoot: string, id: string) => {
    const rawRoot = requireNonEmptyString(importsRoot, 'importsRoot');
    const sessionId = requireNonEmptyString(id, 'id');
    return importWriteReply(() => {
      const root = resolveOpenVaultImportsRoot(rawRoot);
      return confirmImport(root, sessionId, {
        onProgress: (progress) => {
          const win = getMainWindow();
          if (win && !win.isDestroyed()) {
            win.webContents.send('teka:importCopyProgress', { id: sessionId, progress });
          }
        },
        onTaskProgress: (progress) => sendImportTaskProgress(sessionId, progress),
      });
    });
  });

  handleSafe('teka:openImportRawFolder', async (_event, importsRoot: string, id: string) => {
    const sessionId = requireNonEmptyString(id, 'id');
    const rawRoot = requireNonEmptyString(importsRoot, 'importsRoot');
    let root: string;
    try {
      root = resolveOpenVaultImportsRoot(rawRoot);
    } catch (error) {
      if (error instanceof ImportRefusalError) {
        return {
          schemaVersion: 2,
          ok: false,
          code: error.code,
          message: error.message,
          nextSteps: error.nextSteps,
        } satisfies ImportRefusalReply;
      }
      throw error;
    }
    const view = getSessionWithContext(root, sessionId);
    const rawDir = path.join(view.sessionDir, IMPORT_RAW_DIR);
    const check = openableFolder(rawDir);
    if (!check.ok) {
      return { schemaVersion: 2, ok: false, code: check.code, message: check.message } satisfies ImportRefusalReply;
    }
    const openError = await shell.openPath(rawDir);
    if (openError) {
      return {
        schemaVersion: 2,
        ok: false,
        code: 'FOLDER_OPEN_FAILED',
        message: `The system file manager could not open ${rawDir}: ${openError}`,
      } satisfies ImportRefusalReply;
    }
    return { schemaVersion: 2, ok: true, data: { opened: true, rawDir } };
  });

  handleSafe('teka:nextStudioImportName', async (_event, vault: string) =>
    nextStudioNameForVault(requireOpenVaultPath(requireNonEmptyString(vault, 'vault'))),
  );

  handleSafe('teka:getImportCards', async (_event, importsRoot: string, id: string) => {
    const rawRoot = requireNonEmptyString(importsRoot, 'importsRoot');
    const sessionId = requireNonEmptyString(id, 'id');
    return importReply(async () => {
      const root = resolveOpenVaultImportsRoot(rawRoot);
      const view = getSessionWithContext(root, sessionId);
      // The classify screen shows these files through `thumb://incoming`; the copied `edited/`
      // folder is the only one this session's cards can live in.
      archiveService.allowIncomingFolder(path.join(view.sessionDir, IMPORT_EDITED_DIR));
      return deriveSessionCards(root, sessionId);
    });
  });

  handleSafe(
    'teka:suggestImportClassifications',
    async (_event, importsRoot: string, id: string, cardIds?: string[]) => {
      const rawRoot = requireNonEmptyString(importsRoot, 'importsRoot');
      const sessionId = requireNonEmptyString(id, 'id');
      if (
        cardIds !== undefined &&
        (!Array.isArray(cardIds) || cardIds.some((cardId) => typeof cardId !== 'string'))
      ) {
        throw new Error('Invalid IPC argument: cardIds must be an array of strings');
      }
      return importReply(() =>
        suggestShotClassifications(resolveOpenVaultImportsRoot(rawRoot), sessionId, cardIds),
      );
    },
  );

  handleSafe(
    'teka:decideImportShot',
    async (
      _event,
      importsRoot: string,
      id: string,
      cardId: string,
      classification: 'artwork' | 'view' | 'other' | 'reject' | null,
    ) =>
      importWriteReply(() =>
        decideShot(
          resolveOpenVaultImportsRoot(requireNonEmptyString(importsRoot, 'importsRoot')),
          requireNonEmptyString(id, 'id'),
          requireNonEmptyString(cardId, 'cardId'),
          classification,
        ),
      ),
  );

  handleSafe(
    'teka:describeImportShot',
    async (
      _event,
      importsRoot: string,
      id: string,
      cardId: string,
      patch: Record<string, string | string[]>,
    ) => {
      const reply = await importWriteReply(() =>
        describeShot(
          resolveOpenVaultImportsRoot(requireNonEmptyString(importsRoot, 'importsRoot')),
          requireNonEmptyString(id, 'id'),
          requireNonEmptyString(cardId, 'cardId'),
          patch ?? {},
        ),
      );
      if (reply.ok) await syncDraftSuggestionsQuietly();
      return reply;
    },
  );

  handleSafe(
    'teka:pickImportMaster',
    async (_event, importsRoot: string, id: string, cardId: string, fsPath: string) =>
      importWriteReply(() => {
        const root = resolveOpenVaultImportsRoot(requireNonEmptyString(importsRoot, 'importsRoot'));
        const sessionId = requireNonEmptyString(id, 'id');
        const targetFsPath = requireNonEmptyString(fsPath, 'fsPath');
        const view = getSessionWithContext(root, sessionId);
        if (!isSameOrInside(targetFsPath, path.join(view.sessionDir, IMPORT_EDITED_DIR))) {
          throw new ImportRefusalError(
            'SOURCE_UNREADABLE',
            "Master pick must be a file inside this session's edited/ folder.",
          );
        }
        return pickMaster(root, sessionId, requireNonEmptyString(cardId, 'cardId'), targetFsPath);
      }),
  );

  handleSafe(
    'teka:splitImportShot',
    async (
      _event,
      importsRoot: string,
      id: string,
      baseCardId: string,
      cardId: string,
      fsPaths: string[],
    ) => {
      if (
        !Array.isArray(fsPaths) ||
        fsPaths.length === 0 ||
        fsPaths.some((fsPath) => typeof fsPath !== 'string' || fsPath.trim().length === 0)
      ) {
        throw new Error(
          'Invalid IPC argument: fsPaths must be a non-empty array of non-empty strings',
        );
      }
      return importWriteReply(() => {
        const root = resolveOpenVaultImportsRoot(requireNonEmptyString(importsRoot, 'importsRoot'));
        const sessionId = requireNonEmptyString(id, 'id');
        const view = getSessionWithContext(root, sessionId);
        const editedDir = path.join(view.sessionDir, IMPORT_EDITED_DIR);
        for (const fsPath of fsPaths) {
          if (!isSameOrInside(fsPath, editedDir)) {
            throw new ImportRefusalError(
              'SOURCE_UNREADABLE',
              "Split files must reside inside this session's edited/ folder.",
            );
          }
        }
        return splitShot(root, sessionId, {
          baseCardId: requireNonEmptyString(baseCardId, 'baseCardId'),
          cardId: requireNonEmptyString(cardId, 'cardId'),
          fsPaths,
        });
      });
    },
  );

  handleSafe('teka:getImportPlan', async (_event, importsRoot: string, id: string) => {
    const rawRoot = requireNonEmptyString(importsRoot, 'importsRoot');
    const sessionId = requireNonEmptyString(id, 'id');
    return importReply(async () => {
      const root = resolveOpenVaultImportsRoot(rawRoot);
      const view = getSessionWithContext(root, sessionId);
      // The plan reads the session's own copies; they must never be treated as a foreign folder.
      archiveService.allowIncomingFolder(path.join(view.sessionDir, IMPORT_EDITED_DIR));
      // Same archive works the retired wizard path passed: describe-recorded visible-artwork links
      // and title/year auto-linking both need them.
      return planImport(root, sessionId, {
        existingArtworks: archiveService.listArtworks(),
        existingEvents: archiveService.listEvents(),
        settings: archiveService.getAppSettings(),
        onProgress: (progress) => sendImportTaskProgress(sessionId, progress),
      });
    });
  });

  handleSafe(
    'teka:commitImportSession',
    async (_event, importsRoot: string, id: string, planId?: string) => {
      const rawRoot = requireNonEmptyString(importsRoot, 'importsRoot');
      const sessionId = requireNonEmptyString(id, 'id');
      let archiveChanged = false;
      let finished = false;
      const reply = await importWriteReply(async () => {
        const root = resolveOpenVaultImportsRoot(rawRoot);
        const result = await commitImport(
          root,
          sessionId,
          typeof planId === 'string' && planId.length > 0 ? planId : undefined,
          {
            existingArtworks: archiveService.listArtworks(),
            existingEvents: archiveService.listEvents(),
            settings: archiveService.getAppSettings(),
            onProgress: (progress) => sendImportTaskProgress(sessionId, progress),
            onArchiveChanged: () => {
              archiveChanged = true;
            },
          },
        );
        finished = !result.partial;
        return result;
      }).finally(async () => {
        // The rest of this import is planned against the index, so the works and the event that did
        // arrive must be in it. After a complete import the window reopens the archive itself.
        if (archiveChanged && !finished) {
          await archiveService.rescanArchive().catch((err: unknown) => {
            console.warn('[TEKA] Could not refresh the index after a partial import:', err);
          });
        }
      });
      if (reply.ok) await syncDraftSuggestionsQuietly();
      return reply;
    },
  );

  handleSafe('teka:cleanupImportEdited', async (_event, importsRoot: string, id: string) => {
    const reply = await importWriteReply(() =>
      cleanupEditedCopies(
        resolveOpenVaultImportsRoot(requireNonEmptyString(importsRoot, 'importsRoot')),
        requireNonEmptyString(id, 'id'),
      ),
    );
    if (reply.ok) await syncDraftSuggestionsQuietly();
    return reply;
  });

  handleSafe('teka:getSummary', async () => {
    return archiveService.getSummary();
  });

  handleSafe('teka:getFolderTree', async () => {
    return archiveService.getFolderTree();
  });

  handleSafe('teka:listStacks', async (_event, filter: FilterQuery) => {
    return archiveService.listStacks(filter ?? {});
  });

  handleSafe('teka:listArtworks', async (_event, filter?: ArtworkFilter) => {
    return archiveService.listArtworks(filter);
  });

  handleSafe('teka:listEvents', async (_event, filter?: EventFilter) => {
    return archiveService.listEvents(filter);
  });

  handleSafe('teka:listVenues', async (_event, filter?: VenueFilter) => {
    return archiveService.listVenues(filter);
  });

  handleSafe(
    'teka:listVenueCoverCandidates',
    async (_event, venueKey: string, options?: VenueCoverCandidatesOptions) => {
      const key = requireNonEmptyString(venueKey, 'venueKey');
      if (options !== undefined && !isPlainObject(options)) {
        throw new Error('Invalid IPC argument: options must be an object');
      }
      const normalized: VenueCoverCandidatesOptions | undefined = options
        ? {
            scope: options.scope === 'all' ? 'all' : 'venue',
            search: typeof options.search === 'string' ? options.search : undefined,
          }
        : undefined;
      return archiveService.listVenueCoverCandidates(key, normalized);
    },
  );

  handleSafe(
    'teka:refreshVenueCover',
    async (_event, venueKey: string, options?: { force?: boolean }) => {
      const key = requireNonEmptyString(venueKey, 'venueKey');
      const force = isPlainObject(options) ? Boolean(options.force) : false;
      return archiveService.refreshVenueCover(key, { force });
    },
  );

  handleSafe(
    'teka:setVenueCoverFromTeka',
    async (_event, venueKey: string, fileId: string) => {
      const key = requireNonEmptyString(venueKey, 'venueKey');
      const fid = requireNonEmptyString(fileId, 'fileId');
      return archiveService.setVenueCoverFromTeka(key, fid);
    },
  );

  handleSafe('teka:pickVenueCoverFromDisk', async (_event, venueKey: string) => {
    const key = requireNonEmptyString(venueKey, 'venueKey');
    const win = getMainWindow();
    const opts: Electron.OpenDialogOptions = {
      title: 'Choose Venue Cover Picture',
      properties: ['openFile'],
      filters: [
        {
          name: 'Images',
          extensions: ['jpg', 'jpeg', 'png', 'tif', 'tiff', 'webp', 'avif', 'heic', 'heif'],
        },
        { name: 'All Files', extensions: ['*'] },
      ],
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) {
      return { ok: false, venueKey: key, canceled: true };
    }
    return archiveService.setVenueCoverFromDisk(key, res.filePaths[0]);
  });

  handleSafe('teka:listPeople', async (_event, filter?: PersonFilter) => {
    return archiveService.listPeople(filter);
  });

  handleSafe('teka:listEventDetail', async (_event, eventId: string) => {
    return archiveService.listEventDetail(requireNonEmptyString(eventId, 'eventId'));
  });

  handleSafe('teka:listArtworkDetail', async (_event, artworkInvNo: string) => {
    return archiveService.listArtworkDetail(requireNonEmptyString(artworkInvNo, 'artworkInvNo'));
  });

  handleSafe('teka:listDisagreements', async (_event, filter?: DisagreementFilter) => {
    if (filter !== undefined) {
      if (!isPlainObject(filter)) {
        throw new Error('Invalid IPC argument: filter must be an object');
      }
      if (
        filter.entityType !== undefined &&
        filter.entityType !== 'artwork' &&
        filter.entityType !== 'event'
      ) {
        throw new Error('Invalid IPC argument: filter.entityType must be "artwork" or "event"');
      }
      if (filter.entityId !== undefined && typeof filter.entityId !== 'string') {
        throw new Error('Invalid IPC argument: filter.entityId must be a string');
      }
    }
    return archiveService.listDisagreements(filter);
  });

  handleSafe('teka:getEventFields', async (_event, eventId: string) =>
    archiveService.getEventFields(requireNonEmptyString(eventId, 'eventId')),
  );

  handleSafe(
    'teka:correctEvent',
    async (_event, eventId: string, correction: EventCorrection): Promise<CorrectEventReply> => {
      const id = requireNonEmptyString(eventId, 'eventId');
      const clean = eventCorrectionFromIpc(correction);
      try {
        const result = await archiveService.correctEvent(id, clean);
        return { ok: true, eventId: result.newEventId, updatedFiles: result.updatedFiles };
      } catch (err) {
        const refusal = describeEventCorrectionRefusal(err);
        if (refusal) return refusal;
        if (err instanceof VaultLinkError) return { ok: false, message: err.message, files: [] };
        throw err;
      }
    },
  );

  handleSafe(
    'teka:unlinkArtworkFromEvent',
    async (_event, artworkInvNo: string, eventId: string) => {
      return archiveService.unlinkArtworkFromEvent(
        requireNonEmptyString(artworkInvNo, 'artworkInvNo'),
        requireNonEmptyString(eventId, 'eventId'),
      );
    },
  );

  handleSafe('teka:readTextSnippet', async (_event, fileId: string) => {
    return archiveService.readTextSnippet(requireNonEmptyString(fileId, 'fileId'));
  });

  handleSafe('teka:showFolderInFileManager', async (_event, folderPath: string) => {
    const requested = requireNonEmptyString(folderPath, 'folderPath');
    const openVault = archiveService.getOpenVaultRoot();
    if (!openVault) {
      return { ok: false, message: 'Open a vault first before opening a folder.' };
    }
    const resolved = resolveOpenableVaultFolder(openVault, requested);
    if (!resolved.ok) return resolved;
    const openError = await shell.openPath(resolved.fsPath);
    if (openError) {
      return {
        ok: false,
        message: `The file manager could not open this folder: ${openError}`,
      };
    }
    return { ok: true };
  });

  handleSafe('teka:getDiagnostics', async () => {
    try {
      return archiveService.getDatabaseDiagnostics();
    } catch {
      return null;
    }
  });

  handleSafe('teka:getPreferencesPath', async () => {
    return archiveService.getPreferencesPath();
  });

  handleSafe('teka:getLastArchivePath', async () => {
    if (process.env.TEKA_INITIAL_ARCHIVE) {
      return process.env.TEKA_INITIAL_ARCHIVE;
    }
    return archiveService.getLastArchivePath();
  });

  handleSafe(
    'teka:saveStackMetadata',
    async (_event, shotKey: string, metadata: DualLayerMetadata) => {
      return archiveService.saveStackMetadata(
        requireNonEmptyString(shotKey, 'shotKey'),
        metadata,
      );
    },
  );

  handleSafe(
    'teka:batchSaveStackMetadata',
    async (_event, shotKeys: string[], patch: BatchMetadataPatch) => {
      if (!Array.isArray(shotKeys)) throw new Error('Invalid IPC argument: shotKeys must be an array');
      if (!isPlainObject(patch)) throw new Error('Invalid IPC argument: patch must be an object');
      return archiveService.batchSaveStackMetadata(shotKeys, patch);
    },
  );


  handleSafe(
    'teka:reorderStacks',
    async (_event, orderedShotKeys: string[]) => {
      if (!Array.isArray(orderedShotKeys)) {
        throw new Error('Invalid IPC argument: orderedShotKeys must be an array');
      }
      const normalized = orderedShotKeys.map((key, idx) =>
        requireNonEmptyString(key, `orderedShotKeys[${idx}]`),
      );
      return archiveService.reorderStacks(normalized);
    },
  );

  handleSafe(
    'teka:setShotCover',
    async (_event, shotKey: string, fileId: string | null) => {
      const normalizedShotKey = requireNonEmptyString(shotKey, 'shotKey');
      if (fileId !== null && typeof fileId !== 'string') {
        throw new Error('Invalid IPC argument: fileId must be a string or null');
      }
      const normalizedFileId =
        fileId === null ? null : requireNonEmptyString(fileId, 'fileId');
      return archiveService.setShotCover(normalizedShotKey, normalizedFileId);
    },
  );

  handleSafe('teka:getMetadataHistoryStatus', async () => archiveService.getMetadataHistoryStatus());

  handleSafe(
    'teka:saveMetadataCommand',
    async (_event, input: MetadataSaveCommandInput) =>
      archiveService.saveMetadataCommand(validateMetadataSaveCommandInput(input)),
  );

  handleSafe('teka:undoMetadataSave', async () => archiveService.undoMetadataSave());

  handleSafe('teka:redoMetadataSave', async () => archiveService.redoMetadataSave());

  handleSafe(
    'teka:retireMetadataHistoryCommand',
    async (_event, targetTxId: string, reason: MetadataRetirementReason) =>
      archiveService.retireMetadataHistoryCommand(
        requireNonEmptyString(targetTxId, 'targetTxId'),
        validateMetadataRetirementReason(reason),
      ),
  );

  handleSafe('teka:formatTombstoneCaption', async (_event, metadata: DualLayerMetadata) => {
    return archiveService.formatTombstoneCaption(metadata);
  });

  handleSafe('teka:pickIncomingFolder', async () => {
    const win = getMainWindow();
    const res = win
      ? await dialog.showOpenDialog(win, {
          title: 'Select Incoming Delivery Folder',
          properties: ['openDirectory'],
        })
      : await dialog.showOpenDialog({
          title: 'Select Incoming Delivery Folder',
          properties: ['openDirectory'],
        });
    if (res.canceled || res.filePaths.length === 0) return null;
    archiveService.allowIncomingFolder(res.filePaths[0]);
    approveImportSource(res.filePaths[0]);
    return res.filePaths[0];
  });

  handleSafe('teka:pickIncomingZip', async () => {
    const win = getMainWindow();
    const opts: Electron.OpenDialogOptions = {
      title: 'Select Incoming Delivery ZIP',
      properties: ['openFile'],
      filters: [{ name: 'ZIP file', extensions: ['zip'] }],
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return null;
    approveImportSource(res.filePaths[0]);
    return res.filePaths[0];
  });

  handleSafe(
    'teka:prepareIncomingSource',
    async (_e, sourcePath: string, kind?: 'folder' | 'zip') => {
      const src = requireApprovedSourceError(requireNonEmptyString(sourcePath, 'sourcePath'));
      const result = await archiveService.prepareIncomingSource(src, kind);
      approveImportSource(result.resolvedRootPath);
      return result;
    },
  );

  handleSafe('teka:getUserProfile', async () => archiveService.getUserProfile());
  handleSafe('teka:saveUserProfile', async (_e, profile: UserProfile) =>
    archiveService.saveUserProfile(profile),
  );
  handleSafe('teka:getVaultLanguages', async () => archiveService.getVaultLanguages());
  handleSafe(
    'teka:saveVaultLanguages',
    async (_e, languages: VaultLanguages, expectedVaultId?: string | null) => {
      if (
        expectedVaultId !== undefined &&
        expectedVaultId !== null &&
        typeof expectedVaultId !== 'string'
      ) {
        throw new Error('Invalid expectedVaultId');
      }
      return archiveService.saveVaultLanguages(languages, expectedVaultId);
    },
  );
  handleSafe('teka:getVaultAccent', async () => archiveService.getVaultAccent());
  handleSafe(
    'teka:saveVaultAccent',
    async (_e, accent: unknown, expectedVaultId?: unknown) => {
      if (accent !== null && typeof accent !== 'string') throw new Error('Invalid accent');
      return archiveService.saveVaultAccent(
        accent,
        expectedVaultId === undefined
          ? undefined
          : requireNullableString(expectedVaultId, 'expectedVaultId'),
      );
    },
  );
  handleSafe(
    'teka:completeFirstRunIdentity',
    async (_e, input: CompleteFirstRunIdentityInput): Promise<CompleteFirstRunIdentityResult> => {
      const raw: Record<string, unknown> = isPlainObject(input)
        ? (input as unknown as Record<string, unknown>)
        : {};
      try {
        const status = archiveService.completeFirstRunIdentity(firstRunIdentityFromIpc(raw));
        return { ok: true, status };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to save identity.',
        };
      }
    },
  );
  handleSafe('teka:getVaultState', async () => archiveService.getVaultState());
  handleSafe('teka:addVault', async (_e, input: AddVaultInput) => {
    requireNonEmptyString(input?.path, 'vault.path');
    return archiveService.addVault(input);
  });
  handleSafe('teka:checkVaultFolder', async (_e, folderPath: string) =>
    archiveService.checkVaultFolder(requireNonEmptyString(folderPath, 'folderPath')),
  );
  handleSafe('teka:findVault', async (_e, vaultId: string) =>
    archiveService.findVault(requireNonEmptyString(vaultId, 'vaultId')),
  );
  handleSafe('teka:createVault', async (_e, input: CreateVaultInput): Promise<CreateVaultResult> => {
    const raw = (isPlainObject(input) ? input : {}) as Record<string, unknown>;
    try {
      const created = await archiveService.createVault({
        ...firstRunIdentityFromIpc(raw),
        parentFolder: typeof raw.parentFolder === 'string' ? raw.parentFolder : '',
        name: normalizeVaultNameParts(raw.name),
        // Passed on as received: the engine refuses a bad date instead of it being dropped here.
        ...(raw.birthDate !== undefined ? { birthDate: raw.birthDate as string } : {}),
      });
      return { ok: true, ...created };
    } catch (err) {
      if (!(err instanceof CreateVaultError)) throw err;
      return {
        ok: false,
        code: err.code,
        error: err.message,
        ...(err.existingPath ? { existingPath: err.existingPath } : {}),
      };
    }
  });
  handleSafe('teka:saveVaultName', async (_e, input: SaveVaultNameInput): Promise<SaveVaultNameResult> => {
    const raw = (isPlainObject(input) ? input : {}) as Record<string, unknown>;
    try {
      const saved = await archiveService.saveVaultName({
        name: normalizeVaultNameParts(raw.name),
        renameFolder: raw.renameFolder === true,
        ...(raw.expectedVaultId !== undefined
          ? { expectedVaultId: requireNullableString(raw.expectedVaultId, 'expectedVaultId') }
          : {}),
      });
      return { ok: true, ...saved };
    } catch (err) {
      if (!(err instanceof SaveVaultNameError)) throw err;
      return {
        ok: false,
        code: err.code,
        error: err.message,
        ...(err.folderName ? { folderName: err.folderName } : {}),
      };
    }
  });
  handleSafe('teka:switchVault', async (_e, vaultId: string) =>
    archiveService.switchVault(requireNonEmptyString(vaultId, 'vaultId')),
  );
  handleSafe(
    'teka:updateVault',
    async (_e, vaultId: string, patch: { label?: string; artistName?: string | null }) =>
      archiveService.updateVault(requireNonEmptyString(vaultId, 'vaultId'), patch ?? {}),
  );
  handleSafe('teka:removeVault', async (_e, vaultId: string) =>
    archiveService.removeVault(requireNonEmptyString(vaultId, 'vaultId')),
  );
  handleSafe('teka:getArtistProfile', async () => archiveService.getArtistProfile());
  handleSafe('teka:getArtistInfo', async () => archiveService.getArtistInfo());
  handleSafe(
    'teka:saveArtistInfo',
    async (_e, info: ArtistInfo, expectedRevision?: string, expectedVaultId?: string | null) =>
      archiveService.saveArtistInfo(info, expectedRevision, expectedVaultId),
  );
  handleSafe(
    'teka:pickArtistPortraitFromDisk',
    async (_event, expectedRevision?: string, expectedVaultId?: string | null) => {
      const win = getMainWindow();
      const opts: Electron.OpenDialogOptions = {
        title: 'Choose Portrait Picture',
        properties: ['openFile'],
        filters: [
          {
            name: 'Images',
            extensions: ['jpg', 'jpeg', 'png', 'tif', 'tiff', 'webp', 'avif', 'heic', 'heif'],
          },
          { name: 'All Files', extensions: ['*'] },
        ],
      };
      const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      if (res.canceled || res.filePaths.length === 0) {
        return { ok: false, canceled: true };
      }
      return archiveService.setArtistPortraitFromDisk(
        res.filePaths[0],
        expectedRevision,
        expectedVaultId,
      );
    },
  );
  handleSafe(
    'teka:removeArtistPortrait',
    async (_event, expectedRevision?: string, expectedVaultId?: string | null) =>
      archiveService.removeArtistPortrait(expectedRevision, expectedVaultId),
  );
  handleSafe('teka:getIngestDefaults', async () => archiveService.getIngestDefaults());
  handleSafe('teka:saveIngestDefaults', async (_e, patch: Partial<IngestDefaults>) =>
    archiveService.saveIngestDefaults(patch),
  );
  handleSafe(
    'teka:saveArtistProfile',
    async (_e, profile: ArtistProfile, expectedVaultId?: string | null) => {
      if (
        expectedVaultId !== undefined &&
        expectedVaultId !== null &&
        typeof expectedVaultId !== 'string'
      ) {
        throw new Error('Invalid expectedVaultId');
      }
      return archiveService.saveArtistProfile(profile, expectedVaultId);
    },
  );
  handleSafe('teka:searchCities', async (_e, query: string, limit?: number) =>
    archiveService.searchCities(typeof query === 'string' ? query : '', limit),
  );
  handleSafe('teka:deriveCountryForCity', async (_e, cityName: string) =>
    archiveService.deriveCountryForCity(typeof cityName === 'string' ? cityName : ''),
  );
  handleSafe('teka:searchPeople', async (_e, query: string, limit?: number) =>
    archiveService.searchPeople(typeof query === 'string' ? query : '', limit),
  );
  handleSafe('teka:getArchiveFieldSuggestions', async () =>
    archiveService.getArchiveFieldSuggestions(),
  );
  handleSafe(
    'teka:suggestField',
    async (_e, field: SuggestField, query: string, limit?: number) =>
      archiveService.suggestField(
        requireNonEmptyString(field, 'field') as SuggestField,
        typeof query === 'string' ? query : '',
        limit,
      ),
  );
  handleSafe(
    'teka:recordSessionSuggestion',
    async (_e, field: SuggestField, value: string) => {
      archiveService.recordSessionSuggestion(
        requireNonEmptyString(field, 'field') as SuggestField,
        typeof value === 'string' ? value : '',
      );
    },
  );
  handleSafe('teka:getAppSettings', async () =>
    attachSystemLocale(archiveService.getAppSettings()),
  );
  handleSafe('teka:saveAppSettings', async (_e, settings: AppSettings) => {
    const persisted: AppSettings = { ...settings };
    delete persisted.systemLocale;
    delete persisted.systemDate;
    const saved = archiveService.saveAppSettings(persisted);
    // Not awaited: a save must not wait for a download.
    void updateService?.settingsChanged(persisted.installUpdatesAutomatically === true);
    return attachSystemLocale(saved);
  });
  handleSafe('teka:scanIncomingFolder', async (_e, inputFolder: string) =>
    archiveService.scanIncomingFolder(
      requireApprovedSourceError(requireNonEmptyString(inputFolder, 'inputFolder')),
    ),
  );
  handleSafe('teka:planIngest', async (_e, request: IngestRequest) => {
    const targetArchiveRoot = requireOpenVaultPath(
      requireNonEmptyString(request?.targetArchiveRoot, 'request.targetArchiveRoot'),
    );
    const inputFolder = requireApprovedSourceError(
      requireNonEmptyString(request?.inputFolder, 'request.inputFolder'),
    );
    return archiveService.planIngest({ ...request, targetArchiveRoot, inputFolder });
  });
  handleSafe('teka:executeIngest', async (_e, planId: string) =>
    archiveService.executeIngest(planId),
  );

  handleSafe(
    'teka:pickExportDestination',
    async (_e, mode: 'csv' | 'zip' | 'folder', defaultPathOrName?: string) => {
      const win = getMainWindow();
      if (mode === 'folder') {
        const opts: Electron.OpenDialogOptions = {
          title: 'Select Export Destination Folder',
          properties: ['openDirectory', 'createDirectory'],
          ...(defaultPathOrName ? { defaultPath: defaultPathOrName } : {}),
        };
        const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
        return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
      }
      const opts: Electron.SaveDialogOptions = {
        title: mode === 'csv' ? 'Export spreadsheet' : 'Export ZIP file',
        defaultPath:
          defaultPathOrName || (mode === 'csv' ? 'teka-inventory.csv' : 'teka-share-pack.zip'),
        filters:
          mode === 'csv'
            ? [{ name: 'Spreadsheet (CSV)', extensions: ['csv'] }]
            : [{ name: 'ZIP file', extensions: ['zip'] }],
      };
      const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
      return res.canceled || !res.filePath ? null : res.filePath;
    },
  );

  handleSafe('teka:checkStackRenameWarnings', async (_e, shotKey: string) =>
    archiveService.checkStackRenameWarnings(requireNonEmptyString(shotKey, 'shotKey')),
  );

  handleSafe('teka:renameShotImages', async (_e, shotKey: string, newBaseName: string) => {
    await archiveService.renameShotImages(
      requireNonEmptyString(shotKey, 'shotKey'),
      requireNonEmptyString(newBaseName, 'newBaseName'),
    );
  });

  handleSafe('teka:previewArtworkPropagation', async (_e, artworkInvNo: string) =>
    archiveService.previewArtworkPropagation(requireNonEmptyString(artworkInvNo, 'artworkInvNo')),
  );

  handleSafe(
    'teka:propagateArtworkEdit',
    async (_e, artworkInvNo: string, updatedArtwork: ArtworkObjectEntry) =>
      archiveService.propagateArtworkEdit(
        requireNonEmptyString(artworkInvNo, 'artworkInvNo'),
        updatedArtwork,
      ),
  );

  handleSafe(
    'teka:renameArtwork',
    async (
      _e,
      subject: { artworkInvNo?: string; folderPath: string },
      newTitle: string,
    ) =>
      archiveService.renameArtwork(
        {
          // P-1 / R-01: the subject is typed — the invNo plus the folder that owns it.
          artworkInvNo: subject?.artworkInvNo ? requireNonEmptyString(subject.artworkInvNo, 'artworkInvNo') : '',
          folderPath: requireNonEmptyString(subject?.folderPath, 'folderPath'),
        },
        requireNonEmptyString(newTitle, 'newTitle'),
      ),
  );

  handleSafe('teka:listPendingRecoveryTransactions', async () =>
    archiveService.listPendingRecoveryTransactions(),
  );

  // Refusals are answers here, so the window shows the sentence and not Electron's wrapping of it.
  // Venue and person records answer in the same shape.
  const exhibitionReply = async <T>(run: () => T | Promise<T>): Promise<ExhibitionReply<T>> => {
    try {
      return { ok: true, value: await run() };
    } catch (err) {
      console.warn('[TEKA] Request refused:', err);
      const message = err instanceof Error ? err.message : '';
      return {
        ok: false,
        message:
          message && !(err as NodeJS.ErrnoException).code
            ? message
            : 'TEKA could not finish that, so nothing was changed. Check that the vault folder is there and try again.',
      };
    }
  };

  handleSafe('teka:listVenueRecords', () =>
    exhibitionReply(() => archiveService.listVenueRecords()),
  );
  handleSafe('teka:createVenueRecord', (_e, details: VenueDetails) =>
    exhibitionReply(() => archiveService.createVenueRecord(details)),
  );
  handleSafe('teka:saveVenueRecord', (_e, id: string, details: VenueDetails, token: string) =>
    exhibitionReply(() => archiveService.saveVenueRecord(id, details, token)),
  );
  handleSafe('teka:deleteVenueRecord', (_e, id: string, token: string) =>
    exhibitionReply(async () => {
      await archiveService.deleteVenueRecord(id, token);
      return { id };
    }),
  );

  handleSafe('teka:setEventVenue', (_e, eventId: string, venueId: string | null) =>
    exhibitionReply(async () => {
      await archiveService.setEventVenue(eventId, venueId);
      return { eventId };
    }),
  );

  handleSafe('teka:getGalleristInfo', () =>
    exhibitionReply(() => archiveService.getGalleristInfo()),
  );
  handleSafe('teka:saveGalleristInfo', (_e, info: GalleristInfo, expectedRevision: string) =>
    exhibitionReply(() => archiveService.saveGalleristInfo(info, expectedRevision)),
  );

  // The window never names a path: both files are chosen in a system dialog.
  const recordFileFilters = [{ name: 'Shared records', extensions: ['json'] }];
  let recordsImportPath: string | null = null;

  handleSafe('teka:exportVenueRecords', (_e, venueId: string) =>
    exhibitionReply(async () => {
      const win = getMainWindow();
      const opts: Electron.SaveDialogOptions = {
        title: 'Export venue and people records',
        defaultPath: 'venue-records.json',
        filters: recordFileFilters,
      };
      const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
      if (res.canceled || !res.filePath) return { saved: false };
      archiveService.exportVenueRecords(venueId, res.filePath);
      return { saved: true };
    }),
  );
  handleSafe('teka:pickRecordsImport', () =>
    exhibitionReply(async () => {
      const win = getMainWindow();
      const opts: Electron.OpenDialogOptions = {
        title: 'Import venue and people records',
        properties: ['openFile'],
        filters: recordFileFilters,
      };
      const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      if (res.canceled || res.filePaths.length === 0) return null;
      const preview = archiveService.previewRecordsImport(res.filePaths[0]);
      recordsImportPath = res.filePaths[0];
      return preview;
    }),
  );
  handleSafe('teka:applyRecordsImport', (_e, stamp: string, choices: RecordImportChoices) =>
    exhibitionReply(() => {
      if (!recordsImportPath) {
        throw new Error('Choose the file to import again. Nothing was changed.');
      }
      return archiveService.applyRecordsImport(recordsImportPath, stamp, choices ?? {});
    }),
  );

  handleSafe('teka:listPersonRecords', () =>
    exhibitionReply(() => archiveService.listPersonRecords()),
  );
  handleSafe('teka:createPersonRecord', (_e, details: PersonDetails) =>
    exhibitionReply(() => archiveService.createPersonRecord(details)),
  );
  handleSafe('teka:savePersonRecord', (_e, id: string, details: PersonDetails, token: string) =>
    exhibitionReply(() => archiveService.savePersonRecord(id, details, token)),
  );
  handleSafe('teka:deletePersonRecord', (_e, id: string, token: string) =>
    exhibitionReply(async () => {
      await archiveService.deletePersonRecord(id, token);
      return { id };
    }),
  );

  handleSafe('teka:listExhibitions', () =>
    exhibitionReply(() => archiveService.listExhibitions()),
  );
  handleSafe('teka:listExhibitionChoices', () =>
    exhibitionReply(() => archiveService.listExhibitionChoices()),
  );
  handleSafe(
    'teka:createExhibition',
    (_e, details: ExhibitionDetails, fromEventId: string | null) =>
      exhibitionReply(async () => {
        const saved = await archiveService.createExhibition(details, fromEventId);
        return { eventId: saved.record.eventId, revision: saved.revision };
      }),
  );
  handleSafe(
    'teka:saveExhibition',
    (_e, eventId: string, details: ExhibitionDetails, revision: string) =>
      exhibitionReply(async () => {
        const saved = await archiveService.saveExhibition(eventId, details, revision);
        return { eventId, revision: saved.revision };
      }),
  );
  handleSafe('teka:deleteExhibition', (_e, eventId: string, revision: string) =>
    exhibitionReply(async () => {
      await archiveService.deleteExhibition(eventId, revision);
      return { eventId };
    }),
  );
  handleSafe('teka:pickExhibitionPdfPage', (_e, page: number) =>
    exhibitionReply(async () => {
      const state = archiveService.getVaultState();
      const active = state.vaults.find((v) => v.id === state.activeVaultId);
      const picked = await dialog.showOpenDialog({
        title: 'Choose a PDF in this vault',
        ...(active ? { defaultPath: active.path } : {}),
        properties: ['openFile'],
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      const file = picked.canceled ? undefined : picked.filePaths[0];
      return file ? archiveService.describeExhibitionPdfPage(file, page) : null;
    }),
  );

  handleSafe('teka:listCopyTargetVaults', async () => archiveService.listCopyTargetVaults());

  handleSafe(
    'teka:planCopyToVault',
    async (
      _e,
      selection: CopyToVaultSelection,
      destVaultRoot: string,
      decisions?: CopyClashDecisions,
    ) => {
      if (!selection || typeof selection !== 'object') {
        throw new Error('Invalid copy selection');
      }
      return archiveService.planCopyToVault(
        selection,
        requireNonEmptyString(destVaultRoot, 'destVaultRoot'),
        decisions && typeof decisions === 'object' ? decisions : undefined,
      );
    },
  );

  handleSafe('teka:executeCopyToVault', async (_e, plan: CopyToVaultPlan) => {
    if (
      !plan ||
      typeof plan !== 'object' ||
      !plan.sourceVault ||
      !plan.destVault ||
      !Array.isArray(plan.shots)
    ) {
      throw new Error('Invalid copy plan');
    }
    return archiveService.executeCopyToVault(plan);
  });

  handleSafe(
    'teka:recoverTransaction',
    async (_e, txId: string, action: 'resume' | 'rollback') => {
      if (action !== 'resume' && action !== 'rollback') {
        throw new Error('Invalid recovery action');
      }
      return archiveService.recoverTransaction(requireNonEmptyString(txId, 'txId'), action);
    },
  );

  handleSafe('teka:getExportDestinations', async () => archiveService.getExportDestinations());

  handleSafe(
    'teka:saveExportDestination',
    async (_e, exportType: string, folderPath: string) =>
      archiveService.saveExportDestination(
        requireNonEmptyString(exportType, 'exportType'),
        typeof folderPath === 'string' ? folderPath : '',
      ),
  );

  handleSafe(
    'teka:exportCsv',
    async (_e, shotKeys: string[] | null, outputPath: string, rememberDestination?: boolean) =>
      archiveService.exportCsv(
        shotKeys,
        requireNonEmptyString(outputPath, 'outputPath'),
        Boolean(rememberDestination),
      ),
  );

  handleSafe(
    'teka:exportShareFolder',
    async (
      _e,
      shotKeys: string[] | null,
      outputDir: string,
      includeTexts: boolean,
      rememberDestination?: boolean,
    ) =>
      archiveService.exportShareFolder(
        shotKeys,
        requireNonEmptyString(outputDir, 'outputDir'),
        Boolean(includeTexts),
        Boolean(rememberDestination),
      ),
  );

  handleSafe(
    'teka:exportShareZip',
    async (
      _e,
      shotKeys: string[] | null,
      outputPath: string,
      includeTexts: boolean,
      rememberDestination?: boolean,
    ) =>
      archiveService.exportShareZip(
        shotKeys,
        requireNonEmptyString(outputPath, 'outputPath'),
        Boolean(includeTexts),
        Boolean(rememberDestination),
      ),
  );

  handleSafe('teka:previewExportPacks', async (_e, shotKeys: string[] | null) =>
    archiveService.previewExportPacks(shotKeys),
  );

  handleSafe(
    'teka:exportPack',
    async (
      _e,
      packSlug: string,
      shotKeys: string[] | null,
      destinationPath: string,
      rememberDestination?: boolean,
    ) =>
      archiveService.exportPack(
        requireNonEmptyString(packSlug, 'packSlug'),
        shotKeys,
        requireNonEmptyString(destinationPath, 'destinationPath'),
        Boolean(rememberDestination),
      ),
  );

  handleSafe('teka:inspectStackColorProfile', async (_e, shotKey: string) =>
    archiveService.inspectStackColorProfile(requireNonEmptyString(shotKey, 'shotKey')),
  );

  handleSafe(
    'teka:generateMissingJpeg',
    async (_e, shotKey: string, assignSourceProfile?: SourceProfileChoice) =>
      archiveService.generateMissingJpeg(
        requireNonEmptyString(shotKey, 'shotKey'),
        assignSourceProfile,
      ),
  );

  handleSafe(
    'teka:checkStackExternalConflict',
    async (_e, shotKey: string, expectedFiles?: unknown) =>
      archiveService.checkStackExternalConflict(
        requireNonEmptyString(shotKey, 'shotKey'),
        parseExpectedConflictFiles(expectedFiles),
      ),
  );
}
