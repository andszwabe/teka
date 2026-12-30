import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { formatAssetRoleLabel } from '../../shared/asset-roles';
import {
  DEFAULT_CREDIT_TEMPLATE,
  PHOTO_CREDIT_HELP_TEXT,
  resolveCopyrightTemplate,
  resolveCredit,
} from '../../shared/credit';
import { normalizeCreatorList, resolveCreators } from '../../shared/creators';
import {
  deriveEventComposition,
  isSelfPersonName,
  type EventParticipant,
} from '../../shared/event-participants';
import { formatMeasuredRoleLabel, formatPixelDimensions } from '../../shared/media-format';
import {
  TITLE_VALIDATION_MESSAGES,
  validateTitleInput,
  type TitleValidation,
} from '../../shared/name-key';
import { personNames } from '../../shared/person-names';
import {
  ONLY_IN_DRIVE_HELP,
  ONLY_IN_DRIVE_LABEL,
  SKIP_CHANGE_LABEL,
  countWords,
} from '../../shared/plain-words';
import {
  DEFAULT_REQUIRED_FIELDS,
  clearAutofilled,
  markAutofilled,
  normalizeRequiredFields,
} from '../../shared/required-fields';
import {
  mergeMediumParts,
  mediumPartLabel,
  isKnownMediumPart,
  mediumPartSuggestionValues,
  parseMediumInput,
  type MediumPart,
} from '../../shared/medium-parts';
import { ARTWORK_SHOT_VARIANT_VALUES, ARTWORK_SHOT_VARIANTS } from '../../shared/shot-variants';
import { normalizeTitleQuery } from '../../shared/title-matcher';
import { isDefaultUserDisplayName, resolveCreditArtistName } from '../../shared/profile';
import { languageEnglishName } from '../../shared/title-languages';
import { buildDetailsMetadata } from '../../shared/work-draft';
import {
  ARTWORK_TYPE_SEEDS,
  CURATOR_SEEDS,
  PERSON_SEEDS,
  VIEW_KIND_SEEDS,
  deduplicateMultiValues,
  formatArtworkTypeLabel,
  isKnownArtworkType,
  normalizeArtworkTypeValue,
  resolveEntryMediumParts,
  resolveEntryTypes,
  depthFieldIsOptionalHint,
} from '../../shared/vocabularies';
import type {
  ArchiveFieldSuggestions,
  ArchiveSummary,
  ArtistProfile,
  ArtworkObjectEntry,
  ArtworkSummary,
  AssetType,
  BatchMetadataPatch,
  ColorInspectionResult,
  DualLayerMetadata,
  EventKind,
  ExternalConflictFileBaseline,
  IngestDefaults,
  PropagationPreview,
  RecordDisagreement,
  RoutingDestination,
  ShowKind,
  SourceProfileChoice,
  ImageStack,
  SuggestField,
  TextSnippetResult,
} from '../../shared/types';
import type {
  MetadataHistoryRefusal,
  MetadataHistoryResult,
  MetadataHistoryStatus,
  MetadataRetirementReason,
  MetadataSaveCommandInput,
} from '../../shared/history';
import type { DateFormatPreference } from '../../shared/date-format';
import { LARGE_UNDO_FILE_OPS } from '../../shared/history';
import { DraftStore } from '../lib/draft-store';
import { DateField, INCOMPLETE_DATE_SAVE_MESSAGE } from './DateField';
import {
  DisagreementsNotice,
  disagreementsForStack,
  type EventCorrectionActions,
} from './DisagreementsNotice';
import { FieldLabel } from './FieldLabel';
import {
  ShotVariantCombobox,
  SmartCombobox,
  type ComboboxOption,
} from './SmartCombobox';
import { SaveButton, type SaveButtonState } from './SaveButton';
import { useSaveShortcut } from './save-shortcut';

/**
 * Renders a file name so that a long name wraps, but the extension never splits
 * across lines (AUD-27). Breaks are allowed only before the final dot.
 */
const FileName: React.FC<{ name: string; className?: string }> = ({ name, className }) => {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) {
    return <span className={className}>{name}</span>;
  }
  return (
    <span className={className}>
      <span className="break-all">{name.slice(0, dot)}</span>
      <span className="whitespace-nowrap">{name.slice(dot)}</span>
    </span>
  );
};

interface DetailsPanelProps extends EventCorrectionActions {
  testId?: string;
  summary: ArchiveSummary | null;
  selectedStacks: ImageStack[];
  allArtworks: ArtworkSummary[];
  requiredFields?: readonly string[];
  /** Overrides the Settings date format; dates are always saved as ISO. */
  dateFormat?: DateFormatPreference;
  /** D-143: when given, overrides the vault language fetched over IPC (used by SSR/tests). */
  secondLanguage?: string | null;
  /** Optional pre-fetched disagreements; when omitted, DetailsPanel queries IPC directly. */
  disagreements?: readonly RecordDisagreement[];
  onSaveStackMetadata: (shotKey: string, metadata: DualLayerMetadata) => Promise<void>;
  onBatchSaveMetadata: (shotKeys: string[], patch: BatchMetadataPatch) => Promise<void>;
  onRescan?: () => Promise<void>;
  onRefresh?: () => Promise<void>;
  onRevealFolder?: (folderPathNfc: string) => void;
  /** Given when the photo was opened from an event's page; leads back to the event's own details. */
  onBackToEvent?: () => void;
  /** Given where the photo on screen can be shown large, filling the window. */
  onShowLargePhoto?: (shotKey: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function makeDefaultMetadata(stack: ImageStack): DualLayerMetadata {
  if (stack.metadata) return stack.metadata;
  const isView = stack.assetRole === 'exhibition_view';
  const isOther = stack.assetRole === 'other';
  return {
    assetType: isOther ? 'other' : isView ? 'view' : 'artwork',
    shotVariant: isOther ? null : (stack.parsed.shotVariant ?? (isView ? 'install' : 'wall')),
    ...(stack.parsed.imageVariant ? { imageVariant: stack.parsed.imageVariant } : {}),
    artworks: isView || isOther
      ? []
      : [
          {
            invNo: '',
            title: stack.displayTitle,
            creator: null,
            creators: [],
            year: stack.year,
            medium: null,
            heightCm: null,
            widthCm: null,
            depthCm: null,
            dimensionsRaw: stack.parsed.dimensionsRaw,
            copyright: null,
          },
        ],
    eventTitle: isView ? stack.displayTitle : null,
    eventKind: null,
    showKind: null,
    venue: stack.parsed.venue,
    city: null,
    country: null,
    curator: null,
    photographer: null,
    credit: null,
    copyright: null,
    destinations: [],
    autoGeneratedJpeg: false,
    captionExtra: null,
    documentId: null,
    instanceId: null,
  };
}

export const DIRTY_DRAFT_UNDO_MESSAGE = 'Save or discard your changes before undoing.';
export const DIRTY_DRAFT_RENAME_MESSAGE = 'Save or discard your changes before renaming.';
export const OTHER_SHOT_DRAFT_RENAME_MESSAGE =
  'Another photo of this artwork has changes that are not saved yet, so nothing was renamed. Save or discard them, then rename.';

export const EMPTY_METADATA_HISTORY_STATUS: MetadataHistoryStatus = {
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

export interface MetadataHistoryUiContext {
  status: MetadataHistoryStatus;
  busy: boolean;
  refusal: MetadataHistoryRefusal | null;
  dirtyDraftNotice: string | null;
  rehydrateSeq: number;
  onDismissRefusal: () => void;
  onDismissDirtyNotice: () => void;
  onDirtyChange: (dirty: boolean) => void;
  /** Unsaved edits, kept while no panel is on the screen; without it they last as long as the panel. */
  drafts?: DetailsDrafts;
  onSaveMetadataCommand: (
    input: MetadataSaveCommandInput,
  ) => Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number }>>;
  onBatchSaveStackMetadata?: (
    shotKeys: string[],
    patch: BatchMetadataPatch,
  ) => Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number; updatedStacks: number }>>;
  /** The last undo, when it moved many files back; `redoTxId` is the change Redo would bring back. */
  largeUndo?: { fileCount: number; redoTxId: string } | null;
  onUndoMetadataSave: () => Promise<MetadataHistoryResult<{ txId: string }> | null>;
  onRedoMetadataSave: () => Promise<MetadataHistoryResult<{ txId: string }> | null>;
  onRetireMetadataHistoryCommand: (
    targetTxId: string,
    reason: MetadataRetirementReason,
  ) => Promise<MetadataHistoryResult<{ retirementId: string; targetTxId: string }> | null>;
}

export const MetadataHistoryContext = React.createContext<MetadataHistoryUiContext | null>(null);

export async function executeBatchSaveSubmit(
  shotKeys: string[],
  patch: BatchMetadataPatch,
  deps: {
    historyBatchSave?: (
      shotKeys: string[],
      patch: BatchMetadataPatch,
    ) => Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number; updatedStacks: number }>>;
    directBatchSave?: (
      shotKeys: string[],
      patch: BatchMetadataPatch,
    ) => Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number; updatedStacks: number }>>;
    fallbackBatchSave: (shotKeys: string[], patch: BatchMetadataPatch) => Promise<void>;
    onRefresh?: () => Promise<void>;
    resetForm: () => void;
    setStatusNote: (note: string | null) => void;
  },
): Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number; updatedStacks: number }> | null> {
  const res = deps.historyBatchSave
    ? await deps.historyBatchSave(shotKeys, patch)
    : deps.directBatchSave
      ? await deps.directBatchSave(shotKeys, patch)
      : null;
  if (res) {
    if (res.ok) {
      if (!deps.historyBatchSave) await deps.onRefresh?.();
      deps.resetForm();
      deps.setStatusNote(`Saved ${countWords([res.data.updatedStacks, 'shot'])}.`);
    } else {
      deps.setStatusNote(deps.historyBatchSave ? null : res.message);
    }
    return res;
  }
  await deps.fallbackBatchSave(shotKeys, patch);
  deps.resetForm();
  deps.setStatusNote(`Saved ${countWords([shotKeys.length, 'shot'])}.`);
  return null;
}

const WRITABLE_METADATA_EXTENSIONS = new Set([
  '.tif',
  '.tiff',
  '.jpg',
  '.jpeg',
  '.png',
  '.dng',
  '.webp',
  '.avif',
]);

function isWritableMetadataExt(ext: string): boolean {
  return WRITABLE_METADATA_EXTENSIONS.has(ext.toLowerCase());
}

/** Captures the loaded disk state of writable local files so saves can detect external edits even after a rescan. */
export function captureExternalFileBaseline(stack: ImageStack): ExternalConflictFileBaseline[] {
  return stack.files
    .filter((file) => !file.isDataless && isWritableMetadataExt(file.extension))
    .map((file) => ({
      fileId: file.fileId,
      fileNameNfc: file.fileNameNfc,
      stMtimeMs: file.stMtimeMs,
      stSize: file.stSize,
      headTailHash: file.headTailHash ?? null,
    }));
}

/** Returns file names that were added, removed, or changed relative to the baseline captured when a draft was loaded. */
export function detectLoadedDraftExternalChange(
  baseline: readonly ExternalConflictFileBaseline[],
  stack: ImageStack,
): string[] {
  const current = captureExternalFileBaseline(stack);
  const baselineById = new Map(baseline.map((f) => [f.fileId, f]));
  const seenIds = new Set<string>();
  const changed: string[] = [];
  const pushUnique = (name: string) => {
    if (!changed.includes(name)) changed.push(name);
  };

  for (const file of current) {
    seenIds.add(file.fileId);
    const prev = baselineById.get(file.fileId);
    if (!prev) {
      pushUnique(file.fileNameNfc);
      continue;
    }
    const statChanged = file.stMtimeMs !== prev.stMtimeMs || file.stSize !== prev.stSize;
    const hashChanged = Boolean(
      prev.headTailHash && file.headTailHash && prev.headTailHash !== file.headTailHash,
    );
    if (statChanged || hashChanged) {
      pushUnique(file.fileNameNfc);
    }
  }
  for (const prev of baseline) {
    if (!seenIds.has(prev.fileId)) {
      pushUnique(prev.fileNameNfc);
    }
  }
  return changed;
}

export interface DetailsBatchDraft {
  batchEvent: string;
  batchVenue: string;
  batchCurator: string;
  batchPhotographer: string;
  batchAssignArtworkId: string;
}

const EMPTY_BATCH_DRAFT: DetailsBatchDraft = {
  batchEvent: '',
  batchVenue: '',
  batchCurator: '',
  batchPhotographer: '',
  batchAssignArtworkId: '',
};

export interface DetailsDrafts {
  /** One entry per vault and shot. */
  shots: DraftStore<SavedSingleDraftEntry>;
  /** One entry per vault. */
  batch: DraftStore<DetailsBatchDraft>;
  /** One entry per vault and shot: names typed in its rename boxes and not applied yet. */
  renames: DraftStore<DetailsRenameDraft>;
}

export interface DetailsRenameDraft {
  /** The title the shot has now, to say where the unsaved name is. */
  shownTitle: string;
  /** The new file name; null when that box is closed or unchanged. */
  fileName: string | null;
  /** The new artwork title; null when that box is closed or empty. */
  artworkTitle: string | null;
}

export function createDetailsDrafts(): DetailsDrafts {
  return { shots: new DraftStore(), batch: new DraftStore(), renames: new DraftStore() };
}

const shotDraftKey = (vaultKey: string | null, shotKey: string): string =>
  `${vaultKey ?? ''}\0${shotKey}`;

/** The photos of this vault that have typed changes not saved yet, the one on screen included. */
export function unsavedShotKeys(drafts: DetailsDrafts, vaultKey: string | null): string[] {
  const prefix = shotDraftKey(vaultKey, '');
  return drafts.shots
    .unsavedKeys()
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length));
}

export interface SavedSingleDraftEntry {
  draft: DetailsSingleDraftSnapshot;
  baselineJson: string;
  baselineFiles: ExternalConflictFileBaseline[];
  baselinePrefill: DetailsSingleDraftPrefill | undefined;
  creditTouched: boolean;
  autofilledFields: Record<string, boolean>;
  autofilledMediaChips: string[];
  autofilledTypeChips: string[];
  autofilledVisibleWorkKeys: string[];
  externalNotice: boolean;
}

export interface DetailsSingleDraftSnapshot {
  assetType: AssetType;
  title: string;
  /** D-143: the display-only title in the vault's second language (empty when none is typed). */
  titleSecondary: string;
  creators: string[];
  year: string;
  heightStr: string; widthStr: string; depthStr: string;
  mediumParts: MediumPart[]; artworkTypesList: string[]; shotVariant: string; imageVariant: string;
  eventTitle: string; openingDate: string; closingDate: string;
  /** Text in a date field that is not a date yet, else empty. It blocks saving. */
  invalidOpeningDate: string; invalidClosingDate: string;
  eventKind: EventKind | null; showKind: ShowKind | null;
  eventParticipants: EventParticipant[]; participantsEdited: boolean;
  venue: string; city: string; country: string; countryCode: string | null;
  curator: string[]; exhibitionTextAuthor: string[]; photographer: string; credit: string; copyright: string;
  destinations: RoutingDestination[]; captionExtra: string; shotNote: string; visibleWorks: ArtworkObjectEntry[];
}

export function addCreatorToList(current: readonly string[], rawName: string): string[] {
  return normalizeCreatorList([...current, rawName]);
}

export function removeCreatorFromList(current: readonly string[], index: number): string[] {
  if (index < 0 || index >= current.length) return [...current];
  return current.filter((_, i) => i !== index);
}

export function moveCreatorInList(
  current: readonly string[],
  fromIndex: number,
  toIndex: number,
): string[] {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= current.length || toIndex >= current.length) {
    return [...current];
  }
  const next = [...current];
  const [moved] = next.splice(fromIndex, 1);
  if (moved !== undefined) next.splice(toIndex, 0, moved);
  return next;
}

export function buildArtistSuggestionOptions(input: {
  archivePeople?: readonly string[];
  artworks?: readonly ArtworkSummary[];
  selfNames?: readonly string[];
}): ComboboxOption[] {
  const names = normalizeCreatorList([
    ...(input.selfNames ?? []),
    ...(input.artworks ?? []).flatMap((w) => resolveCreators(w)),
    ...(input.archivePeople ?? []),
  ]);
  return names.map((name) => ({ key: `artist-${name}`, value: name, label: name }));
}

export function mergeArtistSuggestionOptions(
  unified: readonly ComboboxOption[],
  fallback: readonly ComboboxOption[],
  query: string,
  limit = 12,
): ComboboxOption[] {
  const out: ComboboxOption[] = [...unified];
  const seen = new Set(
    unified.map((opt) => opt.value.trim().normalize('NFC').toLocaleLowerCase()),
  );
  const hasQuery = query.trim().length > 0;
  const qNorm = hasQuery ? normalizeTitleQuery(query) : '';
  const filteredFallback = hasQuery
    ? fallback.filter((opt) => normalizeTitleQuery(opt.value).includes(qNorm))
    : fallback;
  for (const opt of filteredFallback) {
    const key = opt.value.trim().normalize('NFC').toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(opt);
  }
  return out.slice(0, limit);
}

export interface DetailsCreditDefaults {
  defaultCreditLine: string;
}

export interface DetailsSingleDraftPrefill {
  defaultCreditLine?: string;
  defaultCopyright?: string;
  artistName?: string;
  userDisplayName?: string;
}

export function resolveDetailsCreditDefaults(sources: {
  ingestDefaults?: Pick<IngestDefaults, 'defaultCreditLine' | 'creditTemplate'> | null;
  artistProfile?: Pick<ArtistProfile, 'defaultCreditLine' | 'defaultCreditTemplate'> | null;
}): DetailsCreditDefaults {
  const defaultCreditLine =
    typeof sources.ingestDefaults?.defaultCreditLine === 'string'
      ? sources.ingestDefaults.defaultCreditLine
      : typeof sources.artistProfile?.defaultCreditLine === 'string'
        ? sources.artistProfile.defaultCreditLine
        : typeof sources.ingestDefaults?.creditTemplate === 'string'
          ? sources.ingestDefaults.creditTemplate
          : typeof sources.artistProfile?.defaultCreditTemplate === 'string'
            ? sources.artistProfile.defaultCreditTemplate
            : DEFAULT_CREDIT_TEMPLATE;

  return { defaultCreditLine };
}

export function resolveCreditLineForDetails(input: {
  defaultCreditLine: string;
  artistName?: string | null;
  photographer?: string | null;
  venue?: string | null;
  year?: string | null;
}): string {
  const template = input.defaultCreditLine.trim();
  if (!template) return '';
  if (!/\{(artist|photographer|venue|gallery|year)\}/i.test(template)) {
    return template;
  }
  return resolveCredit({
    template,
    artistName: input.artistName,
    photographer: input.photographer,
    venue: input.venue,
    year: input.year,
  });
}

export function buildInitialSingleDraft(
  stack: ImageStack,
  prefill?: DetailsSingleDraftPrefill,
): DetailsSingleDraftSnapshot {
  const meta = makeDefaultMetadata(stack);
  const firstWork = meta.artworks[0];
  const creators = resolveCreators(firstWork);
  const year = firstWork?.year ?? stack.year ?? '';
  const venue = meta.venue ?? '';
  const savedPhotographer = meta.photographer ?? '';
  const savedCredit = meta.credit ?? '';
  const photographer = savedPhotographer;
  const creditArtistName = prefill
    ? resolveCreditArtistName({
        artistName: prefill.artistName,
        displayName: prefill.userDisplayName,
        fallback: creators[0],
      })
    : '';
  const credit = savedCredit.trim()
    ? savedCredit
    : prefill && typeof prefill.defaultCreditLine === 'string'
      ? resolveCreditLineForDetails({
          defaultCreditLine: prefill.defaultCreditLine,
          artistName: creditArtistName,
          photographer,
          venue,
          year,
        })
      : savedCredit;
  const savedCopyright = (meta.copyright ?? firstWork?.copyright ?? '').trim();
  const copyright = savedCopyright
    ? savedCopyright
    : prefill && typeof prefill.defaultCopyright === 'string'
      ? resolveCopyrightTemplate(prefill.defaultCopyright, {
          artistName: creditArtistName,
          artworkYear: meta.assetType === 'artwork' ? year : null,
          eventYear: meta.openingDate || meta.eventYear || (meta.assetType === 'view' ? year : null),
        })
      : '';
  return {
    assetType: meta.assetType,
    title: firstWork?.title ?? stack.displayTitle,
    titleSecondary: firstWork?.titleSecondary ?? '',
    creators,
    year,
    heightStr: firstWork?.heightCm != null ? String(firstWork.heightCm) : '',
    widthStr: firstWork?.widthCm != null ? String(firstWork.widthCm) : '',
    depthStr: firstWork?.depthCm != null ? String(firstWork.depthCm) : '',
    mediumParts: resolveEntryMediumParts(firstWork),
    artworkTypesList: resolveEntryTypes(firstWork),
    shotVariant:
      meta.shotVariant ??
      (meta.assetType === 'view' ? 'Installation view' : meta.assetType === 'other' ? '' : 'wall'),
    imageVariant: meta.imageVariant ?? stack.parsed.imageVariant ?? '',
    eventTitle: meta.eventTitle ?? '', openingDate: meta.openingDate ?? '', closingDate: meta.closingDate ?? '',
    invalidOpeningDate: '', invalidClosingDate: '',
    eventKind: meta.eventKind ?? null, showKind: meta.showKind ?? null,
    eventParticipants: meta.eventParticipants ?? [], participantsEdited: false,
    venue, city: meta.city ?? '', country: meta.country ?? '', countryCode: meta.countryCode ?? null,
    curator: personNames(meta.curator), exhibitionTextAuthor: personNames(meta.exhibitionTextAuthor), photographer,
    credit, copyright,
    destinations: meta.destinations, captionExtra: meta.captionExtra ?? '', shotNote: meta.shotNote ?? '', visibleWorks: meta.artworks,
  };
}

/**
 * D-143: writes the typed display-only title onto the work entry. The language tag is the vault's
 * second language, so an emptied field clears only that language member (the write plan does the
 * removal) and a folder/file name is never part of this path.
 */
export function applySecondaryTitleToMetadata(
  metadata: DualLayerMetadata,
  input: { titleSecondary: string; secondLanguage: string | null },
): DualLayerMetadata {
  if (!input.secondLanguage || !metadata.artworks[0]) return metadata;
  const trimmed = input.titleSecondary.normalize('NFC').replace(/\s+/g, ' ').trim();
  metadata.artworks[0].titleSecondary = trimmed || null;
  metadata.artworks[0].titleSecondaryLang = input.secondLanguage;
  return metadata;
}

export function isSingleDraftDirty(
  baselineJson: string | null,
  current: DetailsSingleDraftSnapshot,
): boolean {
  return baselineJson !== null && JSON.stringify(current) !== baselineJson;
}

export function isBatchDraftDirty(fields: DetailsBatchDraft): boolean {
  return Boolean(
    fields.batchEvent.trim() ||
      fields.batchVenue.trim() ||
      fields.batchCurator.trim() ||
      fields.batchPhotographer.trim() ||
      fields.batchAssignArtworkId.trim(),
  );
}

export function buildSingleSaveCommandInput(
  shotKey: string,
  draft: DualLayerMetadata,
  propagate: boolean,
  renames?: 'apply' | 'preview',
): MetadataSaveCommandInput {
  return {
    items: [{ shotKey, metadata: draft }],
    ...(propagate && draft.assetType === 'artwork' && draft.artworks[0]?.invNo
      ? {
          propagate: {
            artworkInvNo: draft.artworks[0].invNo,
            updatedArtwork: draft.artworks[0],
          },
        }
      : {}),
    ...(renames ? { renames } : {}),
  };
}

export function isRetirableRefusal(
  refusal: MetadataHistoryRefusal | null,
): refusal is MetadataHistoryRefusal & { code: MetadataRetirementReason; commandTxId: string } {
  return (
    refusal !== null &&
    Boolean(refusal.commandTxId) &&
    (refusal.code === 'HISTORY_CONFLICT' ||
      refusal.code === 'HISTORY_FILE_MISSING' ||
      refusal.code === 'HISTORY_AMBIGUOUS_ID')
  );
}

export function resolveMetadataHistoryButtonAction(input: {
  direction: 'undo' | 'redo';
  isDirty: boolean;
  busy: boolean;
  canUndo: boolean;
  canRedo: boolean;
  blockedReason: MetadataHistoryStatus['blockedReason'];
}): 'ignore' | 'refuse_dirty' | 'undo' | 'redo' {
  if (input.busy || input.blockedReason !== null) return 'ignore';
  const available = input.direction === 'undo' ? input.canUndo : input.canRedo;
  if (!available) return 'ignore';
  if (input.isDirty) return 'refuse_dirty';
  return input.direction;
}

/** Says why something was refused while there is unsaved text, with the way out. */
const DirtyDraftNotice: React.FC<{
  message: string;
  onDiscard: () => void;
  onDismiss: () => void;
}> = ({ message, onDiscard, onDismiss }) => (
  <div data-testid="metadata-dirty-draft-notice" role="status" className="mt-1.5 p-2 border flex flex-col gap-1.5 text-[11px]" style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--surface-app)', color: 'var(--text-primary)' }}>
    <div>{message}</div>
    <div className="flex items-center gap-1.5">
      <button type="button" data-testid="details-discard-draft-btn" onClick={onDiscard} className="h-6 px-2 text-[11px] border cursor-pointer" style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}>
        Discard changes
      </button>
      <button type="button" onClick={onDismiss} className="h-6 px-2 text-[11px] border cursor-pointer" style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}>
        Dismiss
      </button>
    </div>
  </div>
);

interface HistoryControlsProps {
  isDirty: boolean;
  saving: boolean;
  onDiscard: () => void;
  onStatus: (note: string) => void;
  /** The refused-while-unsaved message to show here; null when there is none or it shows elsewhere. */
  dirtyNotice: string | null;
  onLocalDirtyNotice: (message: string) => void;
  onDismissNotice: () => void;
}

/** Undo, Redo and why one of them was refused; the same block in the photo and the event panel. */
export const HistoryControls: React.FC<HistoryControlsProps> = ({
  isDirty,
  saving,
  onDiscard,
  onStatus,
  dirtyNotice,
  onLocalDirtyNotice,
  onDismissNotice,
}) => {
  const historyCtx = useContext(MetadataHistoryContext);
  const historyStatus = historyCtx?.status ?? EMPTY_METADATA_HISTORY_STATUS;
  const historyBusy = historyCtx?.busy ?? false;
  const historyRefusal = historyCtx?.refusal ?? null;

  const handleHistoryButtonClick = async (direction: 'undo' | 'redo') => {
    const action = resolveMetadataHistoryButtonAction({
      direction,
      isDirty,
      busy: historyBusy || saving,
      canUndo: historyStatus.canUndo,
      canRedo: historyStatus.canRedo,
      blockedReason: historyStatus.blockedReason,
    });
    if (action === 'refuse_dirty') {
      historyCtx?.onDismissDirtyNotice();
      onLocalDirtyNotice(DIRTY_DRAFT_UNDO_MESSAGE);
      return;
    }
    if (action === 'ignore') {
      return;
    }
    if (action === 'undo') {
      const res = await historyCtx?.onUndoMetadataSave();
      if (res?.ok) {
        onStatus('Undid last save.');
      }
      return;
    }
    const res = await historyCtx?.onRedoMetadataSave();
    if (res?.ok) {
      onStatus('Redid save.');
    }
  };

  const undoTitle = historyStatus.undoLabel
    ? `${historyStatus.undoLabel} — Metadata history (Ctrl/Cmd+Z)`
    : 'Nothing to undo — Metadata history (Ctrl/Cmd+Z)';
  const largeUndo = historyStatus.undoFileOps > LARGE_UNDO_FILE_OPS;
  const undoButtonTitle = largeUndo
    ? `Undo will move ${historyStatus.undoFileOps} files back`
    : undoTitle;
  const redoTitle = historyStatus.redoLabel
    ? `${historyStatus.redoLabel} — Metadata history (Ctrl/Cmd+Shift+Z)`
    : 'Nothing to redo — Metadata history (Ctrl/Cmd+Shift+Z)';
  const displayedRefusal =
    historyRefusal?.code === 'RENAME_CONFIRMATION_REQUIRED' ? null : historyRefusal;
  const blockedOrRefusal = displayedRefusal !== null || historyStatus.blockedReason !== null;
  const displayMessage = displayedRefusal?.message ?? historyStatus.blockedMessage;
  const displayNextSteps = displayedRefusal?.nextSteps ?? historyStatus.nextSteps;
  // A newer save or undo takes the change off the top of the redo list, and the notice with it.
  const largeUndone =
    historyCtx?.largeUndo && historyCtx.largeUndo.redoTxId === historyStatus.redoCommand?.txId
      ? historyCtx.largeUndo
      : null;
  const historyBtnClass =
    'w-full h-7 px-2 text-[11px] border text-left truncate cursor-pointer disabled:opacity-40 disabled:cursor-default';
  const historyBtnStyle = { backgroundColor: 'var(--surface-app)', borderColor: 'var(--border-hairline)', color: 'var(--text-primary)' };

  return (
    <div data-testid="details-history-controls" className="flex flex-col gap-1.5 pt-2 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
      <div className="flex flex-col gap-1.5">
        <button
          type="button"
          data-testid="metadata-undo-btn"
          disabled={!historyStatus.canUndo || historyBusy || saving || Boolean(historyStatus.blockedReason)}
          title={undoButtonTitle}
          onClick={() => void handleHistoryButtonClick('undo')}
          className={historyBtnClass}
          style={historyBtnStyle}
        >
          {historyStatus.undoLabel ?? 'Undo'}
        </button>
        <button
          type="button"
          data-testid="metadata-redo-btn"
          disabled={!historyStatus.canRedo || historyBusy || saving || Boolean(historyStatus.blockedReason)}
          title={redoTitle}
          onClick={() => void handleHistoryButtonClick('redo')}
          className={historyBtnClass}
          style={historyBtnStyle}
        >
          {historyStatus.redoLabel ?? 'Redo'}
        </button>
      </div>

      {largeUndone !== null && (
        <div
          data-testid="large-undo-notice"
          role="status"
          className="p-2.5 border flex flex-col gap-2 text-[11px]"
          style={{
            borderColor: 'var(--border-strong)',
            backgroundColor: 'var(--surface-app)',
          }}
        >
          <div>
            {`${largeUndone.fileCount} files are back to their previous names. Links to them — an image placed in InDesign, a file opened from Photoshop — will break again.`}
          </div>
          <button
            type="button"
            data-testid="large-undo-redo"
            disabled={!historyStatus.canRedo || historyBusy || saving}
            onClick={() => void handleHistoryButtonClick('redo')}
            className="self-start h-7 px-3 border cursor-pointer disabled:opacity-40"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
          >
            Redo
          </button>
        </div>
      )}

      {dirtyNotice !== null && (
        <DirtyDraftNotice message={dirtyNotice} onDiscard={onDiscard} onDismiss={onDismissNotice} />
      )}

      {blockedOrRefusal && (
        <div data-testid="metadata-history-refusal" role="alert" className="p-2.5 border flex flex-col gap-1.5 text-[11px]" style={{ borderColor: 'var(--alert-error)', backgroundColor: 'var(--surface-app)', color: 'var(--text-primary)' }}>
          {displayMessage && <div>{displayMessage}</div>}
          {displayNextSteps && <div style={{ color: 'var(--text-secondary)' }}>{displayNextSteps}</div>}
          {displayedRefusal?.affectedPaths && displayedRefusal.affectedPaths.length > 0 && (
            <ul data-testid="metadata-refusal-paths" className="m-0 pl-4 flex flex-col gap-0.5 text-[10px] font-mono" style={{ color: 'var(--text-secondary)' }}>
              {displayedRefusal.affectedPaths.map((p) => (
                <li key={p} className="break-all">{p}</li>
              ))}
            </ul>
          )}
          {displayedRefusal?.details && (
            <details className="text-[10px]" style={{ color: 'var(--text-secondary)' }}>
              <summary className="cursor-pointer">Details</summary>
              <div className="break-all">{displayedRefusal.details}</div>
            </details>
          )}
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {isRetirableRefusal(displayedRefusal) && historyStatus.blockedReason === null && (
              <button
                type="button"
                data-testid="metadata-retire-conflict-btn"
                disabled={historyBusy || saving}
                onClick={() => void historyCtx?.onRetireMetadataHistoryCommand(displayedRefusal.commandTxId, displayedRefusal.code)}
                className="h-6 px-2 text-[11px] border cursor-pointer disabled:opacity-40"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
              >
                {SKIP_CHANGE_LABEL}
              </button>
            )}
            {displayedRefusal !== null && (
              <button type="button" data-testid="metadata-refusal-dismiss-btn" onClick={() => historyCtx?.onDismissRefusal()} className="h-6 px-2 text-[11px] border cursor-pointer" style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}>
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export const DetailsPanel: React.FC<DetailsPanelProps> = ({
  testId,
  summary,
  selectedStacks,
  allArtworks,
  requiredFields = DEFAULT_REQUIRED_FIELDS,
  onSaveStackMetadata,
  onBatchSaveMetadata,
  onRescan,
  onRefresh,
  onRevealFolder,
  onBackToEvent,
  onShowLargePhoto,
  onEditEvent,
  onCorrectEvent,
  dateFormat,
  secondLanguage: secondLanguageOverride,
  disagreements: disagreementsProp,
}) => {
  const reqFieldSet = useMemo(
    () => new Set(normalizeRequiredFields(requiredFields)),
    [requiredFields],
  );
  const isReq = (key: string) => reqFieldSet.has(key);

  const selectedStack = selectedStacks.length === 1 ? selectedStacks[0] : null;
  const isMulti = selectedStacks.length > 1;

  const historyCtx = useContext(MetadataHistoryContext);
  const rehydrateSeq = historyCtx?.rehydrateSeq ?? 0;
  const [ownDrafts] = useState(createDetailsDrafts);
  const drafts = historyCtx?.drafts ?? ownDrafts;

  const [textSnippet, setTextSnippet] = useState<TextSnippetResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [singleSaveState, setSingleSaveState] = useState<SaveButtonState>('idle');
  const [batchSaveState, setBatchSaveState] = useState<SaveButtonState>('idle');
  const [renameStackSaveState, setRenameStackSaveState] = useState<SaveButtonState>('idle');
  const [renameArtworkSaveState, setRenameArtworkSaveState] = useState<SaveButtonState>('idle');
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [localDirtyNotice, setLocalDirtyNotice] = useState<string | null>(null);
  const activeDirtyNotice = historyCtx?.dirtyDraftNotice ?? localDirtyNotice;
  const [baselineDraftJson, setBaselineDraftJson] = useState<string | null>(null);
  const [copiedNote, setCopiedNote] = useState(false);
  const [externalConflictFiles, setExternalConflictFiles] = useState<string[] | null>(null);
  const [externalModifiedWhileDirty, setExternalModifiedWhileDirty] = useState(false);
  const [propagationPreview, setPropagationPreview] = useState<{
    preview: PropagationPreview;
    draft: DualLayerMetadata;
  } | null>(null);
  const [renameConfirmation, setRenameConfirmation] = useState<{
    draft: DualLayerMetadata;
    propagate: boolean;
    preview: NonNullable<MetadataHistoryRefusal['renamePreview']>;
  } | null>(null);
  useSaveShortcut(
    isMulti
      ? '[data-testid="batch-apply-btn"]'
      : selectedStack
        ? '[data-testid="details-save-btn"]'
        : null,
  );
  const [renaming, setRenaming] = useState(false);
  const [renamingArtwork, setRenamingArtwork] = useState(false);
  const [artworkRenameValue, setArtworkRenameValue] = useState('');
  const [renameBase, setRenameBase] = useState('');
  const [renameWarnings, setRenameWarnings] = useState<string[]>([]);
  const [renameBlockedNote, setRenameBlockedNote] = useState<string | null>(null);
  const [colorInfo, setColorInfo] = useState<ColorInspectionResult | null>(null);
  const [fetchedDisagreements, setFetchedDisagreements] = useState<RecordDisagreement[]>([]);
  const [assignProfile, setAssignProfile] = useState<SourceProfileChoice>('srgb');
  const [generatingJpeg, setGeneratingJpeg] = useState(false);

  useEffect(() => {
    if (disagreementsProp !== undefined) return;
    if (typeof window === 'undefined' || typeof window.teka?.listDisagreements !== 'function') {
      setFetchedDisagreements([]);
      return;
    }
    let active = true;
    void window.teka
      .listDisagreements()
      .then((list) => {
        if (active) setFetchedDisagreements(list);
      })
      .catch(() => {
        if (active) setFetchedDisagreements([]);
      });
    return () => {
      active = false;
    };
  }, [disagreementsProp, summary?.indexedAt, selectedStack?.shotKey, rehydrateSeq]);

  const activeDisagreements = useMemo(
    () =>
      selectedStack
        ? disagreementsForStack(
            disagreementsProp ?? fetchedDisagreements,
            selectedStack,
            allArtworks,
          )
        : [],
    [disagreementsProp, fetchedDisagreements, selectedStack, allArtworks],
  );

  // Single-stack form state
  const [assetType, setAssetType] = useState<AssetType>('artwork');
  const [title, setTitle] = useState('');
  const [titleSecondary, setTitleSecondary] = useState('');
  const [vaultSecondLanguage, setVaultSecondLanguage] = useState<string | null>(null);
  const [creators, setCreators] = useState<string[]>(() =>
    selectedStack ? buildInitialSingleDraft(selectedStack).creators : [],
  );
  const [year, setYear] = useState('');
  const [heightStr, setHeightStr] = useState('');
  const [widthStr, setWidthStr] = useState('');
  const [depthStr, setDepthStr] = useState('');
  const [mediumParts, setMediumParts] = useState<MediumPart[]>([]);
  const [artworkTypesList, setArtworkTypesList] = useState<string[]>([]);
  const [shotVariant, setShotVariant] = useState('wall');
  const [imageVariant, setImageVariant] = useState(selectedStack?.metadata?.imageVariant ?? selectedStack?.parsed.imageVariant ?? '');
  const [eventTitle, setEventTitle] = useState('');
  // Seeded from the saved metadata so the first paint already shows the saved dates; hydrateSingleDraft keeps them in step.
  const [openingDate, setOpeningDate] = useState(selectedStack?.metadata?.openingDate ?? '');
  const [closingDate, setClosingDate] = useState(selectedStack?.metadata?.closingDate ?? '');
  const [invalidOpeningDate, setInvalidOpeningDate] = useState('');
  const [invalidClosingDate, setInvalidClosingDate] = useState('');
  const [eventKind, setEventKind] = useState<EventKind | null>(null);
  const [showKind, setShowKind] = useState<ShowKind | null>(null);
  const [eventParticipants, setEventParticipants] = useState<EventParticipant[]>([]);
  const [participantsEdited, setParticipantsEdited] = useState(false);
  const [selfNames, setSelfNames] = useState<string[]>([]);
  const [artistName, setArtistName] = useState('');
  const [userDisplayName, setUserDisplayName] = useState('');
  const [archiveSuggestions, setArchiveSuggestions] = useState<ArchiveFieldSuggestions>({
    people: [],
    venues: [],
    cities: [],
    countries: [],
    curators: [],
    photographers: [],
    credits: [],
    eventNames: [],
    mediums: [],
  });
  const [venue, setVenue] = useState('');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('');
  const [countryCode, setCountryCode] = useState<string | null>(null);
  const [countryAmbiguous, setCountryAmbiguous] = useState(false);
  const [curator, setCurator] = useState<string[]>([]);
  const [exhibitionTextAuthor, setExhibitionTextAuthor] = useState<string[]>([]);
  const [photographer, setPhotographer] = useState('');
  const [credit, setCredit] = useState('');
  const [creditTouched, setCreditTouched] = useState(false);
  const [creditTemplate, setCreditTemplate] = useState(DEFAULT_CREDIT_TEMPLATE);
  const [defaultCopyright, setDefaultCopyright] = useState('');
  const [defaultsLoaded, setDefaultsLoaded] = useState(false);
  const [copyright, setCopyright] = useState('');
  const [destinations, setDestinations] = useState<RoutingDestination[]>([]);
  const [captionExtra, setCaptionExtra] = useState('');
  const [shotNote, setShotNote] = useState(selectedStack?.metadata?.shotNote ?? '');
  const [visibleWorks, setVisibleWorks] = useState<ArtworkObjectEntry[]>([]);
  const [autofilledFields, setAutofilledFields] = useState<Record<string, boolean>>({});
  const [autofilledMediaChips, setAutofilledMediaChips] = useState<string[]>([]);
  const [autofilledTypeChips, setAutofilledTypeChips] = useState<string[]>([]);
  const [autofilledVisibleWorkKeys, setAutofilledVisibleWorkKeys] = useState<string[]>([]);

  // Multi-select batch edit state
  const [openedBatch] = useState(
    () => drafts.batch.get(summary?.archiveHash ?? '') ?? EMPTY_BATCH_DRAFT,
  );
  const [batchEvent, setBatchEvent] = useState(openedBatch.batchEvent);
  const [batchVenue, setBatchVenue] = useState(openedBatch.batchVenue);
  const [batchCurator, setBatchCurator] = useState(openedBatch.batchCurator);
  const [batchPhotographer, setBatchPhotographer] = useState(openedBatch.batchPhotographer);
  const [batchAssignArtworkId, setBatchAssignArtworkId] = useState(
    openedBatch.batchAssignArtworkId,
  );
  const applyBatchDraft = useCallback((d: DetailsBatchDraft) => {
    setBatchEvent(d.batchEvent);
    setBatchVenue(d.batchVenue);
    setBatchCurator(d.batchCurator);
    setBatchPhotographer(d.batchPhotographer);
    setBatchAssignArtworkId(d.batchAssignArtworkId);
  }, []);
  const batchDraft: DetailsBatchDraft = {
    batchEvent,
    batchVenue,
    batchCurator,
    batchPhotographer,
    batchAssignArtworkId,
  };
  const latestBatchDraftRef = useRef(batchDraft);
  latestBatchDraftRef.current = batchDraft;

  const prevShotKeyRef = useRef<string | null>(null);
  const prevRehydrateSeqRef = useRef<number>(rehydrateSeq);
  const isDirtyRef = useRef<boolean>(false);
  const baselineDraftJsonRef = useRef<string | null>(null);
  const baselineFileStatesRef = useRef<ExternalConflictFileBaseline[]>([]);
  // The prefill the baseline was built with: late-loading defaults must not read as a change on disk.
  const baselinePrefillRef = useRef<DetailsSingleDraftPrefill | undefined>(undefined);
  // The stack of the latest render: a save awaits a refresh, so its own closure may hold the pre-write stack.
  const latestSelectedStackRef = useRef<ImageStack | null>(selectedStack);
  latestSelectedStackRef.current = selectedStack;
  const prevArchiveHashRef = useRef<string | null>(summary?.archiveHash ?? null);
  const prevCanEditSingleRef = useRef<boolean>(false);
  const latestDraftFieldsRef = useRef<{
    draft: DetailsSingleDraftSnapshot;
    creditTouched: boolean;
    autofilledFields: Record<string, boolean>;
    autofilledMediaChips: string[];
    autofilledTypeChips: string[];
    autofilledVisibleWorkKeys: string[];
    externalNotice: boolean;
  } | null>(null);

  const secondLanguage =
    secondLanguageOverride !== undefined ? secondLanguageOverride : vaultSecondLanguage;

  // The typed artwork title is checked before it can reach a save; an empty field keeps the existing
  // required-field behaviour (untitled is a real state), a typed value must pass Layer 1.
  const titleValidation: TitleValidation =
    assetType !== 'other' && title.trim() ? validateTitleInput(title) : { ok: true };
  const titleValidationMessage =
    !titleValidation.ok && titleValidation.reason
      ? TITLE_VALIDATION_MESSAGES[titleValidation.reason]
      : null;

  const hasInvalidDate =
    assetType !== 'other' && Boolean(invalidOpeningDate || invalidClosingDate);

  const artworkRenameCheck: TitleValidation = artworkRenameValue.trim()
    ? validateTitleInput(artworkRenameValue)
    : { ok: true };
  const artworkRenameProblem =
    !artworkRenameCheck.ok && artworkRenameCheck.reason
      ? TITLE_VALIDATION_MESSAGES[artworkRenameCheck.reason]
      : null;

  const draftPrefill = useMemo<DetailsSingleDraftPrefill | undefined>(
    () =>
      defaultsLoaded
        ? {
            defaultCreditLine: creditTemplate,
            defaultCopyright,
            artistName,
            userDisplayName,
          }
        : undefined,
    [defaultsLoaded, creditTemplate, defaultCopyright, artistName, userDisplayName],
  );

  const applySingleDraftSnapshot = useCallback(
    (
      d: DetailsSingleDraftSnapshot,
      extras: {
        baselineJson: string;
        baselineFiles: ExternalConflictFileBaseline[];
        baselinePrefill: DetailsSingleDraftPrefill | undefined;
        creditTouched: boolean;
        autofilledFields: Record<string, boolean>;
        autofilledMediaChips: string[];
        autofilledTypeChips: string[];
        autofilledVisibleWorkKeys: string[];
        externalNotice: boolean;
      },
    ) => {
      setAssetType(d.assetType); setTitle(d.title); setTitleSecondary(d.titleSecondary); setCreators(d.creators); setYear(d.year);
      setHeightStr(d.heightStr); setWidthStr(d.widthStr); setDepthStr(d.depthStr);
      setMediumParts(d.mediumParts); setArtworkTypesList(d.artworkTypesList); setShotVariant(d.shotVariant); setImageVariant(d.imageVariant);
      setEventTitle(d.eventTitle); setOpeningDate(d.openingDate); setClosingDate(d.closingDate);
      setInvalidOpeningDate(d.invalidOpeningDate); setInvalidClosingDate(d.invalidClosingDate);
      setEventKind(d.eventKind); setShowKind(d.showKind);
      setEventParticipants(d.eventParticipants); setParticipantsEdited(d.participantsEdited);
      setVenue(d.venue); setCity(d.city); setCountry(d.country); setCountryCode(d.countryCode);
      setCountryAmbiguous(false);
      setCurator(d.curator); setExhibitionTextAuthor(d.exhibitionTextAuthor); setPhotographer(d.photographer);
      setCredit(d.credit); setCreditTouched(extras.creditTouched); setCopyright(d.copyright);
      setDestinations(d.destinations); setCaptionExtra(d.captionExtra); setShotNote(d.shotNote); setVisibleWorks(d.visibleWorks);
      setAutofilledFields(extras.autofilledFields);
      setAutofilledMediaChips(extras.autofilledMediaChips);
      setAutofilledTypeChips(extras.autofilledTypeChips);
      setAutofilledVisibleWorkKeys(extras.autofilledVisibleWorkKeys);
      setExternalModifiedWhileDirty(extras.externalNotice);
      baselineDraftJsonRef.current = extras.baselineJson;
      baselineFileStatesRef.current = extras.baselineFiles;
      baselinePrefillRef.current = extras.baselinePrefill;
      setBaselineDraftJson(extras.baselineJson);
      // In step with the baseline at once: a panel that goes away before it renders again must not stash old fields.
      latestDraftFieldsRef.current = {
        draft: d,
        creditTouched: extras.creditTouched,
        autofilledFields: extras.autofilledFields,
        autofilledMediaChips: extras.autofilledMediaChips,
        autofilledTypeChips: extras.autofilledTypeChips,
        autofilledVisibleWorkKeys: extras.autofilledVisibleWorkKeys,
        externalNotice: extras.externalNotice,
      };
    },
    [],
  );

  /** Puts the unsaved edits of the shot in the form into the store, or drops its entry when there are none. */
  const stashShotDraft = useCallback(() => {
    const shotKey = prevShotKeyRef.current;
    const latest = latestDraftFieldsRef.current;
    const baselineJson = baselineDraftJsonRef.current;
    if (!shotKey || !latest || !baselineJson) return;
    const key = shotDraftKey(prevArchiveHashRef.current, shotKey);
    if (!isSingleDraftDirty(baselineJson, latest.draft)) {
      drafts.shots.delete(key);
    } else if (prevCanEditSingleRef.current) {
      drafts.shots.set(key, {
        ...latest,
        baselineJson,
        baselineFiles: baselineFileStatesRef.current,
        baselinePrefill: baselinePrefillRef.current,
      });
    }
  }, [drafts]);

  const stashBatchDraft = useCallback(() => {
    const key = prevArchiveHashRef.current ?? '';
    if (isBatchDraftDirty(latestBatchDraftRef.current)) {
      drafts.batch.set(key, latestBatchDraftRef.current);
    } else {
      drafts.batch.delete(key);
    }
  }, [drafts]);

  // Rewritten on every render of the shot it belongs to (below, beside `prevCanEditSingleRef`).
  const renameDraftRef = useRef<DetailsRenameDraft | null>(null);
  const stashRenameDraft = useCallback(() => {
    const shotKey = prevShotKeyRef.current;
    if (!shotKey) return;
    const key = shotDraftKey(prevArchiveHashRef.current, shotKey);
    if (renameDraftRef.current) drafts.renames.set(key, renameDraftRef.current);
    else drafts.renames.delete(key);
  }, [drafts]);

  const loadRenameWarnings = useCallback((shotKey: string) => {
    setRenameWarnings([]);
    if (typeof window.teka?.checkStackRenameWarnings !== 'function') return;
    void window.teka
      .checkStackRenameWarnings(shotKey)
      .then((warnings) => {
        if (prevShotKeyRef.current === shotKey) setRenameWarnings(warnings);
      })
      .catch(() => undefined);
  }, []);

  const hydrateSingleDraft = useCallback(
    (stack: ImageStack) => {
      const d = buildInitialSingleDraft(stack, draftPrefill);
      const hasSavedCredit = Boolean((stack.metadata?.credit ?? '').trim());
      applySingleDraftSnapshot(d, {
        baselineJson: JSON.stringify(d),
        baselineFiles: captureExternalFileBaseline(stack),
        baselinePrefill: draftPrefill,
        creditTouched: hasSavedCredit,
        autofilledFields: {
          ...(!hasSavedCredit && d.credit.trim() ? { credit: true } : {}),
        },
        autofilledMediaChips: [],
        autofilledTypeChips: [],
        autofilledVisibleWorkKeys: [],
        externalNotice: false,
      });
    },
    [draftPrefill, applySingleDraftSnapshot],
  );

  useEffect(() => {
    const archiveHash = summary?.archiveHash ?? null;
    const prevArchiveHash = prevArchiveHashRef.current;
    const vaultChanged = archiveHash !== prevArchiveHash;

    const nextKey = selectedStack?.shotKey ?? null;
    const keyChanged = vaultChanged || nextKey !== prevShotKeyRef.current;
    const rehydrateBumped = rehydrateSeq !== prevRehydrateSeqRef.current;
    prevRehydrateSeqRef.current = rehydrateSeq;
    // A bump (save, undo, redo) re-reads the selected shot only. Other shots keep their stashed drafts: their own
    // file baselines report it if the command touched them.
    if (rehydrateBumped && prevShotKeyRef.current) {
      drafts.shots.delete(shotDraftKey(prevArchiveHash, prevShotKeyRef.current));
    }

    if (keyChanged) {
      if (!rehydrateBumped) stashShotDraft();
      stashRenameDraft();
      if (vaultChanged) {
        stashBatchDraft();
        prevArchiveHashRef.current = archiveHash;
        applyBatchDraft(drafts.batch.get(archiveHash ?? '') ?? EMPTY_BATCH_DRAFT);
      }
      prevShotKeyRef.current = nextKey;
      setStatusNote(null);
      setCopiedNote(false);
      setExternalConflictFiles(null);
      setPropagationPreview(null);
      const typedNames = nextKey
        ? (drafts.renames.get(shotDraftKey(archiveHash, nextKey)) ?? null)
        : null;
      renameDraftRef.current = typedNames;
      setRenaming(Boolean(typedNames?.fileName));
      setRenameBase(typedNames?.fileName ?? '');
      setRenamingArtwork(Boolean(typedNames?.artworkTitle));
      setArtworkRenameValue(typedNames?.artworkTitle ?? '');
      setRenameBlockedNote(null);
      if (nextKey && typedNames?.fileName) loadRenameWarnings(nextKey);
      else setRenameWarnings([]);
      setLocalDirtyNotice(null);
      if (!selectedStack) {
        baselineDraftJsonRef.current = null;
        baselineFileStatesRef.current = [];
        setBaselineDraftJson(null);
        setExternalModifiedWhileDirty(false);
        return;
      }

      const stashed = drafts.shots.get(shotDraftKey(archiveHash, selectedStack.shotKey));
      if (stashed) {
        const changedFiles = detectLoadedDraftExternalChange(stashed.baselineFiles, selectedStack);
        const incomingJson = JSON.stringify(
          buildInitialSingleDraft(selectedStack, stashed.baselinePrefill),
        );
        applySingleDraftSnapshot(stashed.draft, {
          baselineJson: stashed.baselineJson,
          baselineFiles: stashed.baselineFiles,
          baselinePrefill: stashed.baselinePrefill,
          creditTouched: stashed.creditTouched,
          autofilledFields: stashed.autofilledFields,
          autofilledMediaChips: stashed.autofilledMediaChips,
          autofilledTypeChips: stashed.autofilledTypeChips,
          autofilledVisibleWorkKeys: stashed.autofilledVisibleWorkKeys,
          externalNotice:
            stashed.externalNotice || changedFiles.length > 0 || incomingJson !== stashed.baselineJson,
        });
      } else {
        hydrateSingleDraft(selectedStack);
      }
      return;
    }

    if (!selectedStack) return;

    if (rehydrateBumped) {
      hydrateSingleDraft(selectedStack);
    } else if (!isDirtyRef.current) {
      const incomingJson = JSON.stringify(buildInitialSingleDraft(selectedStack, draftPrefill));
      if (incomingJson !== baselineDraftJsonRef.current) {
        hydrateSingleDraft(selectedStack);
      } else {
        baselineFileStatesRef.current = captureExternalFileBaseline(selectedStack);
        baselinePrefillRef.current = draftPrefill;
      }
    } else {
      const changedFiles = detectLoadedDraftExternalChange(
        baselineFileStatesRef.current,
        selectedStack,
      );
      const incomingJson = JSON.stringify(
        buildInitialSingleDraft(selectedStack, baselinePrefillRef.current),
      );
      if (changedFiles.length > 0 || incomingJson !== baselineDraftJsonRef.current) {
        setExternalModifiedWhileDirty(true);
      }
    }
  }, [selectedStack, summary?.archiveHash, rehydrateSeq, hydrateSingleDraft, applySingleDraftSnapshot, draftPrefill, drafts, stashShotDraft, stashRenameDraft, loadRenameWarnings, stashBatchDraft, applyBatchDraft]);

  // Every screen has its own panel, so what is typed here goes into the store when this one goes away.
  useEffect(() => {
    const detachShots = drafts.shots.attach(stashShotDraft);
    const detachBatch = drafts.batch.attach(stashBatchDraft);
    const detachRenames = drafts.renames.attach(stashRenameDraft);
    return () => {
      detachShots();
      detachBatch();
      detachRenames();
      // StrictMode runs the effects twice on one panel; the second run has to read the store again.
      prevShotKeyRef.current = null;
    };
  }, [drafts, stashShotDraft, stashBatchDraft, stashRenameDraft]);

  useEffect(() => {
    let active = true;
    const ingestDefaultsPromise =
      typeof window.teka.getIngestDefaults === 'function'
        ? window.teka.getIngestDefaults().catch(() => null)
        : Promise.resolve(null);
    const artistProfilePromise =
      typeof window.teka.getArtistProfile === 'function'
        ? window.teka.getArtistProfile().catch(() => null)
        : Promise.resolve(null);
    const userProfilePromise =
      typeof window.teka.getUserProfile === 'function'
        ? window.teka.getUserProfile().catch(() => null)
        : Promise.resolve(null);

    void Promise.all([ingestDefaultsPromise, artistProfilePromise, userProfilePromise]).then(
      ([ingestDefaults, artistProfile, userProfile]) => {
        if (!active) return;
        if (artistProfile || userProfile) {
          const names: string[] = [];
          if (artistProfile?.artistName && !isDefaultUserDisplayName(artistProfile.artistName)) {
            names.push(artistProfile.artistName);
          }
          if (userProfile?.displayName && !isDefaultUserDisplayName(userProfile.displayName)) {
            names.push(userProfile.displayName);
          }
          setArtistName(artistProfile?.artistName || '');
          setUserDisplayName(userProfile?.displayName || '');
          setSelfNames(names);
        }
        if (ingestDefaults || artistProfile) {
          const resolved = resolveDetailsCreditDefaults({ ingestDefaults, artistProfile });
          setCreditTemplate(resolved.defaultCreditLine);
          setDefaultCopyright(artistProfile?.defaultCopyright ?? '');
          setDefaultsLoaded(true);
        }
      },
    );
    if (typeof window.teka.getArchiveFieldSuggestions === 'function') {
      void window.teka.getArchiveFieldSuggestions().then((suggestions) => {
        if (active) setArchiveSuggestions(suggestions);
      });
    }
    return () => {
      active = false;
    };
  }, [summary]);

  useEffect(() => {
    if (secondLanguageOverride !== undefined) return undefined;
    let active = true;
    if (typeof window.teka?.getVaultLanguages !== 'function') return undefined;
    void window.teka
      .getVaultLanguages()
      .then((languages) => {
        if (active) setVaultSecondLanguage(languages.secondLanguage);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [secondLanguageOverride, summary]);

  useEffect(() => {
    let active = true;
    setTextSnippet(null);

    if (selectedStack?.assetRole === 'accompanying_text' && selectedStack.files[0]) {
      void window.teka.readTextSnippet(selectedStack.files[0].fileId).then((res) => {
        if (active) setTextSnippet(res);
      });
    }

    setColorInfo(null);
    setAssignProfile('srgb');
    if (
      selectedStack &&
      (selectedStack.hasMaster || selectedStack.hasJpeg) &&
      typeof window.teka.inspectStackColorProfile === 'function'
    ) {
      void window.teka
        .inspectStackColorProfile(selectedStack.shotKey)
        .then((res) => {
          if (active) setColorInfo(res);
        })
        .catch(() => {
          if (active) setColorInfo(null);
        });
    }

    return () => {
      active = false;
    };
  }, [selectedStack]);

  const canEditSingle = useMemo(() => {
    if (!selectedStack) return false;
    if (selectedStack.assetRole === 'accompanying_text') return false;
    return selectedStack.files.some(
      (f) => f.imageRole === 'master' || f.imageRole === 'web' || f.extension === '.dng',
    );
  }, [selectedStack]);

  const currentSingleDraftSnapshot: DetailsSingleDraftSnapshot = { assetType, title, titleSecondary, creators, year, heightStr, widthStr, depthStr, mediumParts, artworkTypesList, shotVariant, imageVariant, eventTitle, openingDate, closingDate, invalidOpeningDate, invalidClosingDate, eventKind, showKind, eventParticipants, participantsEdited, venue, city, country, countryCode, curator, exhibitionTextAuthor, photographer, credit, copyright, destinations, captionExtra, shotNote, visibleWorks };

  latestDraftFieldsRef.current = {
    draft: currentSingleDraftSnapshot,
    creditTouched,
    autofilledFields,
    autofilledMediaChips,
    autofilledTypeChips,
    autofilledVisibleWorkKeys,
    externalNotice: externalModifiedWhileDirty,
  };
  const typedFileName =
    renaming && renameBase.trim() && renameBase.trim() !== selectedStack?.baseName
      ? renameBase
      : null;
  const typedArtworkTitle = renamingArtwork && artworkRenameValue.trim() ? artworkRenameValue : null;
  if (selectedStack && selectedStack.shotKey === prevShotKeyRef.current) {
    prevCanEditSingleRef.current = canEditSingle;
    renameDraftRef.current =
      typedFileName !== null || typedArtworkTitle !== null
        ? {
            shownTitle: selectedStack.displayTitle,
            fileName: typedFileName,
            artworkTitle: typedArtworkTitle,
          }
        : null;
  }

  const isDirty = isMulti
    ? isBatchDraftDirty(batchDraft)
    : canEditSingle && selectedStack
      ? isSingleDraftDirty(baselineDraftJson, currentSingleDraftSnapshot)
      : false;

  isDirtyRef.current = isDirty;

  const onDirtyChangeRef = useRef(historyCtx?.onDirtyChange);
  onDirtyChangeRef.current = historyCtx?.onDirtyChange;

  const selectedShotKey = selectedStack?.shotKey ?? null;
  const selectedKeysSignature = selectedStacks.map((s) => s.shotKey).join('\0');

  useEffect(() => {
    setSingleSaveState('idle');
    setRenameStackSaveState('idle');
    setRenameArtworkSaveState('idle');
  }, [selectedShotKey, isMulti]);

  useEffect(() => {
    setBatchSaveState('idle');
  }, [selectedKeysSignature, isMulti]);

  useEffect(() => {
    isDirtyRef.current = isDirty;
    onDirtyChangeRef.current?.(isDirty);
    if (!isDirty) {
      setLocalDirtyNotice(null);
    } else if (isMulti) {
      setBatchSaveState((prev) => (prev === 'saved' || prev === 'error' ? 'idle' : prev));
    } else {
      setSingleSaveState((prev) => (prev === 'saved' || prev === 'error' ? 'idle' : prev));
    }
  }, [isDirty, isMulti]);

  useEffect(() => {
    return () => {
      onDirtyChangeRef.current?.(false);
    };
  }, []);

  const handleDiscardDraft = () => {
    // An open question still holds the text being thrown away.
    setPropagationPreview(null);
    setRenameConfirmation(null);
    if (isMulti) {
      applyBatchDraft(EMPTY_BATCH_DRAFT);
      setBatchSaveState('idle');
    } else if (selectedStack) {
      drafts.shots.delete(shotDraftKey(prevArchiveHashRef.current, selectedStack.shotKey));
      setExternalModifiedWhileDirty(false);
      setExternalConflictFiles(null);
      hydrateSingleDraft(selectedStack);
      setSingleSaveState('idle');
    }
    setLocalDirtyNotice(null);
    historyCtx?.onDismissDirtyNotice();
  };

  const buildDraftMetadata = (): DualLayerMetadata => {
    if (!selectedStack) throw new Error('No shot is selected.');
    const metadata = buildDetailsMetadata(
      {
        assetType,
        title,
        creators,
        year,
        heightStr,
        widthStr,
        depthStr,
        mediumParts,
        artworkTypesList,
        shotVariant,
        imageVariant,
        visibleWorks,
        eventTitle,
        openingDate,
        closingDate,
        eventKind: assetType === 'other' ? eventKind : (eventKind ?? 'gallery'),
        eventParticipants,
        participantsEdited,
        venue,
        city,
        country,
        countryCode,
        curator,
        exhibitionTextAuthor,
        photographer,
        credit,
        copyright,
        destinations,
        captionExtra,
        shotNote,
      },
      {
        metadata: selectedStack.metadata,
        dimensionsRawFallback: selectedStack.parsed.dimensionsRaw,
      },
    );
    return applySecondaryTitleToMetadata(metadata, { titleSecondary, secondLanguage });
  };

  /** Rebases the draft baseline after a save, on the refreshed stack when it rendered while the save was awaited. */
  const settleBaselineAfterSave = (savedStack: ImageStack) => {
    drafts.shots.delete(shotDraftKey(prevArchiveHashRef.current, savedStack.shotKey));
    const latest = latestSelectedStackRef.current;
    // Another shot is selected by now (or a rename re-keyed this one): its baseline was set when it loaded.
    if (latest?.shotKey !== savedStack.shotKey) return;
    setExternalModifiedWhileDirty(false);
    setExternalConflictFiles(null);
    isDirtyRef.current = false;
    const savedJson = JSON.stringify(currentSingleDraftSnapshot);
    const refreshed =
      detectLoadedDraftExternalChange(captureExternalFileBaseline(savedStack), latest).length > 0;
    if (refreshed && JSON.stringify(latestDraftFieldsRef.current?.draft) === savedJson) {
      hydrateSingleDraft(latest);
      return;
    }
    // Not refreshed yet: the saved form is the baseline until the new stack renders. Refreshed but edited again
    // meanwhile: the disk state is the baseline and the newer edits stay unsaved.
    const nextJson = refreshed
      ? JSON.stringify(buildInitialSingleDraft(latest, draftPrefill))
      : savedJson;
    baselineDraftJsonRef.current = nextJson;
    setBaselineDraftJson(nextJson);
    baselineFileStatesRef.current = captureExternalFileBaseline(latest);
    baselinePrefillRef.current = draftPrefill;
  };

  /** After a rename the shot has a new key; a name typed under the old one would only keep asking on close. */
  const forgetTypedNames = (shotKey: string) => {
    drafts.renames.delete(shotDraftKey(prevArchiveHashRef.current, shotKey));
    if (prevShotKeyRef.current !== shotKey) return;
    renameDraftRef.current = null;
    setRenaming(false);
    setRenamingArtwork(false);
    setArtworkRenameValue('');
  };

  /** A rename gives the shot a new key, so unsaved edits are settled first, as before an event is saved. */
  const refuseRenameForDraft = (): boolean => {
    if (!isDirty) return false;
    historyCtx?.onDismissDirtyNotice();
    setLocalDirtyNotice(DIRTY_DRAFT_RENAME_MESSAGE);
    return true;
  };

  const commitSingleSave = async (
    draft: DualLayerMetadata,
    propagate: boolean,
    renames: 'preview' | 'apply' = 'preview',
  ) => {
    // Text that is not a date yet is never written, and saving around it would drop it.
    if (!selectedStack || hasInvalidDate) return;
    setSaving(true);
    setSingleSaveState('saving');
    setStatusNote(null);
    setExternalConflictFiles(null);
    setPropagationPreview(null);
    try {
      const input = buildSingleSaveCommandInput(selectedStack.shotKey, draft, propagate, renames);
      const res = historyCtx
        ? await historyCtx.onSaveMetadataCommand(input)
        : typeof window.teka.saveMetadataCommand === 'function'
          ? await window.teka.saveMetadataCommand(input)
          : null;
      if (res) {
        if (res.ok) {
          setRenameConfirmation(null);
          settleBaselineAfterSave(selectedStack);
          if (renames === 'apply') forgetTypedNames(selectedStack.shotKey);
          if (!historyCtx) await onRefresh?.();
          setSingleSaveState('saved');
          setStatusNote(
            input.propagate
              ? `Saved in ${res.data.updatedFiles} ${res.data.updatedFiles === 1 ? 'file' : 'files'}.`
              : 'Saved.',
          );
        } else if (res.code === 'RENAME_CONFIRMATION_REQUIRED' && res.renamePreview) {
          setSingleSaveState('idle');
          setRenameConfirmation({ draft, propagate, preview: res.renamePreview });
        } else if (res.code === 'RENAME_CONFLICT') {
          setSingleSaveState('error');
          setStatusNote([res.message, res.nextSteps].filter(Boolean).join('\n'));
        } else {
          setSingleSaveState('error');
          setStatusNote(null);
        }
      } else {
        await onSaveStackMetadata(selectedStack.shotKey, draft);
        settleBaselineAfterSave(selectedStack);
        setSingleSaveState('saved');
        setStatusNote('Saved.');
      }
    } catch (err) {
      setSingleSaveState('error');
      setStatusNote(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const confirmRenameSave = async () => {
    if (!renameConfirmation) return;
    const { draft, propagate } = renameConfirmation;
    setRenameConfirmation(null);
    await commitSingleSave(draft, propagate, 'apply');
  };

  const cancelRenameSave = () => {
    setRenameConfirmation(null);
  };

  const executeSaveSingle = async () => {
    if (!selectedStack) return;
    const draft = buildDraftMetadata();
    const existingInvNo =
      draft.assetType === 'artwork' ? (draft.artworks[0]?.invNo?.trim() ?? '') : '';
    if (existingInvNo && typeof window.teka.previewArtworkPropagation === 'function') {
      const preview = await window.teka.previewArtworkPropagation(existingInvNo);
      const currentFileIds = new Set(selectedStack.files.map((f) => f.fileId));
      // The question counts "other" files, so this shot's own are left out.
      const others = preview.referencingFiles.filter((r) => !currentFileIds.has(r.fileId));
      if (others.length > 0) {
        setPropagationPreview({ preview: { ...preview, referencingFiles: others }, draft });
        return;
      }
    }
    await commitSingleSave(draft, Boolean(existingInvNo));
  };

  const handleGenerateJpeg = async () => {
    if (!selectedStack) return;
    setGeneratingJpeg(true);
    setStatusNote(null);
    try {
      const res = await window.teka.generateMissingJpeg(selectedStack.shotKey, assignProfile);
      await onRefresh?.();
      setStatusNote(
        `Web JPEG made (${res.width}×${res.height} pixels).${
          res.outOfGamutPercent >= 1
            ? ` About ${Math.round(res.outOfGamutPercent)}% of the picture has colors too strong for the web, so they look slightly softer in the JPEG. The master is not changed.`
            : ''
        }`,
      );
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'The web JPEG could not be made.');
    } finally {
      setGeneratingJpeg(false);
    }
  };

  const handleRenameSubmit = async () => {
    if (!selectedStack || !renameBase.trim() || refuseRenameForDraft()) return;
    setSaving(true);
    setRenameStackSaveState('saving');
    setStatusNote(null);
    try {
      await window.teka.renameShotImages(selectedStack.shotKey, renameBase.trim());
      forgetTypedNames(selectedStack.shotKey);
      await onRefresh?.();
      setRenameStackSaveState('saved');
      setStatusNote('Shot renamed.');
    } catch (err) {
      setRenameStackSaveState('error');
      setStatusNote(err instanceof Error ? err.message : 'Rename failed');
    } finally {
      setSaving(false);
    }
  };

  /**
   * The artwork folder, not the shot: one action moves the folder, its `_master` child, every file named after it and the
   * embedded titles (D-101, D-102). The inventory number never moves — a rename is a label change.
   */
  const handleArtworkRenameSubmit = async (): Promise<void> => {
    if (!selectedStack || !artworkRenameValue.trim() || artworkRenameProblem) return;
    if (refuseRenameForDraft()) return;
    // The folder is part of the key of every shot in it, so their unsaved text is settled first too.
    const ownKey = shotDraftKey(prevArchiveHashRef.current, selectedStack.shotKey);
    const folderEnd = ownKey.lastIndexOf('::');
    const unsavedKeys = [...drafts.shots.unsavedKeys(), ...drafts.renames.unsavedKeys()];
    if (
      folderEnd >= 0 &&
      unsavedKeys.some((key) => key !== ownKey && key.startsWith(ownKey.slice(0, folderEnd + 2)))
    ) {
      setRenameBlockedNote(OTHER_SHOT_DRAFT_RENAME_MESSAGE);
      return;
    }
    setRenameBlockedNote(null);
    setSaving(true);
    setRenameArtworkSaveState('saving');
    setStatusNote(null);
    try {
      // P-1 / R-01: the rename is addressed to the work (invNo) and the folder that owns it, not to a path.
      const renameSubject = {
        artworkInvNo: selectedStack.metadata?.artworks[0]?.invNo ?? '',
        folderPath: selectedStack.logicalParentDirNfc,
      };
      await window.teka.renameArtwork(renameSubject, artworkRenameValue.trim());
      forgetTypedNames(selectedStack.shotKey);
      await onRefresh?.();
      setRenameArtworkSaveState('saved');
      setStatusNote('Renamed the artwork: folder, files and embedded titles.');
    } catch (err) {
      setRenameArtworkSaveState('error');
      setStatusNote(err instanceof Error ? err.message : 'Rename failed');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSingle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStack) return;
    if (!titleValidation.ok || hasInvalidDate) return;
    const conflicted: string[] = [];
    const pushUnique = (name: string) => {
      if (!conflicted.includes(name)) conflicted.push(name);
    };
    const localDrift = detectLoadedDraftExternalChange(
      baselineFileStatesRef.current,
      selectedStack,
    );
    for (const name of localDrift) pushUnique(name);
    if (
      conflicted.length === 0 &&
      baselineDraftJsonRef.current !== null &&
      JSON.stringify(buildInitialSingleDraft(selectedStack, baselinePrefillRef.current)) !==
        baselineDraftJsonRef.current
    ) {
      for (const file of selectedStack.files) {
        if (!file.isDataless && isWritableMetadataExt(file.extension)) {
          pushUnique(file.fileNameNfc);
        }
      }
    }
    if (typeof window.teka.checkStackExternalConflict === 'function') {
      const conflict = await window.teka.checkStackExternalConflict(
        selectedStack.shotKey,
        baselineFileStatesRef.current,
      );
      if (conflict.hasConflict) {
        for (const name of conflict.files) pushUnique(name);
      }
    }
    if (conflicted.length > 0) {
      setExternalConflictFiles(conflicted);
      return;
    }
    await executeSaveSingle();
  };

  const handleCopyCaption = async () => {
    const caption = await window.teka.formatTombstoneCaption(buildDraftMetadata());
    await navigator.clipboard.writeText(caption);
    setCopiedNote(true);
    setTimeout(() => setCopiedNote(false), 2000);
  };

  const toggleDestination = (dest: RoutingDestination) => {
    setDestinations((prev) =>
      prev.includes(dest) ? prev.filter((d) => d !== dest) : [...prev, dest],
    );
  };

  const handleBatchApply = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setBatchSaveState('saving');
    setStatusNote(null);
    try {
      const chosenWork = batchAssignArtworkId
        ? allArtworks.find((a) => a.artworkInvNo === batchAssignArtworkId)
        : null;
      const chosenCreators = resolveCreators(chosenWork);
      const patch: BatchMetadataPatch = {
        ...(batchEvent.trim() ? { eventTitle: batchEvent.trim() } : {}),
        ...(batchVenue.trim() ? { venue: batchVenue.trim() } : {}),
        ...(batchCurator.trim() ? { curator: batchCurator.trim() } : {}),
        ...(batchPhotographer.trim() ? { photographer: batchPhotographer.trim() } : {}),
        ...(chosenWork
          ? {
              assignArtwork: {
                invNo: chosenWork.artworkInvNo,
                title: chosenWork.title,
                creators: chosenCreators.length > 0 ? chosenCreators : undefined,
                creator: chosenCreators[0] ?? null,
                year: chosenWork.year,
                medium: chosenWork.medium,
                heightCm: chosenWork.heightCm,
                widthCm: chosenWork.widthCm,
                depthCm: chosenWork.depthCm,
                dimensionsRaw: chosenWork.dimensionsRaw,
                copyright: chosenWork.copyright,
              },
            }
          : {}),
      };
      const res = await executeBatchSaveSubmit(
        selectedStacks.map((s) => s.shotKey),
        patch,
        {
          historyBatchSave: historyCtx?.onBatchSaveStackMetadata,
          directBatchSave:
            typeof window !== 'undefined' && typeof window.teka?.batchSaveStackMetadata === 'function'
              ? (keys, p) => window.teka.batchSaveStackMetadata(keys, p)
              : undefined,
          fallbackBatchSave: onBatchSaveMetadata,
          onRefresh,
          resetForm: () => {
            // The panel may have gone away while the save ran, and left these in the store.
            drafts.batch.delete(prevArchiveHashRef.current ?? '');
            applyBatchDraft(EMPTY_BATCH_DRAFT);
          },
          setStatusNote,
        },
      );
      setBatchSaveState(res === null || res.ok ? 'saved' : 'error');
    } catch (err) {
      setBatchSaveState('error');
      setStatusNote(err instanceof Error ? err.message : 'Batch edit failed');
    } finally {
      setSaving(false);
    }
  };

  const mediumOptions = useMemo(
    () =>
      mediumPartSuggestionValues(archiveSuggestions.mediums ?? []).map((v) => ({
        value: v,
        label: v,
      })),
    [archiveSuggestions.mediums],
  );

  const artworkTypeOptions = useMemo(() => {
    const out: ComboboxOption[] = ARTWORK_TYPE_SEEDS.map((d) => ({
      key: d.slug,
      value: d.slug,
      label: d.label,
    }));
    const seen = new Set(out.map((o) => o.value));
    for (const extra of archiveSuggestions.artworkTypes ?? []) {
      const norm = normalizeArtworkTypeValue(extra);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      out.push({ key: norm, value: norm, label: formatArtworkTypeLabel(norm) });
    }
    return out;
  }, [archiveSuggestions.artworkTypes]);

  const viewKindOptions = useMemo(
    () =>
      deduplicateMultiValues([...VIEW_KIND_SEEDS, ...(archiveSuggestions.viewKinds ?? [])]).map(
        (v) => ({ value: v }),
      ),
    [archiveSuggestions.viewKinds],
  );

  const curatorOptions = useMemo(
    () =>
      deduplicateMultiValues([...(archiveSuggestions.curators ?? []), ...CURATOR_SEEDS]).map(
        (v) => ({ value: v }),
      ),
    [archiveSuggestions.curators],
  );

  const textAuthorOptions = useMemo(
    () =>
      deduplicateMultiValues([
        ...(archiveSuggestions.people ?? []),
        ...(archiveSuggestions.curators ?? []),
        ...PERSON_SEEDS,
      ]).map((v) => ({ value: v })),
    [archiveSuggestions.people, archiveSuggestions.curators],
  );

  const toComboboxOptions = (vals: readonly string[]): ComboboxOption[] =>
    vals.map((v) => ({ value: v }));

  const artistFallbackOptions = useMemo(
    () =>
      buildArtistSuggestionOptions({
        archivePeople: archiveSuggestions.people,
        artworks: allArtworks,
        selfNames,
      }),
    [archiveSuggestions.people, allArtworks, selfNames],
  );

  const loadArtistOptions = async (query: string): Promise<ComboboxOption[]> => {
    const unified = await loadUnifiedOptions('person', query, []);
    return mergeArtistSuggestionOptions(unified, artistFallbackOptions, query, 12);
  };

  const loadUnifiedOptions = async (
    field: SuggestField,
    query: string,
    fallback: readonly ComboboxOption[],
  ): Promise<ComboboxOption[]> => {
    if (typeof window.teka.suggestField !== 'function') {
      return [...fallback];
    }
    const hits = await window.teka.suggestField(field, query, 12);
    return hits.map((h) => ({
      key: `${h.source}-${h.value}`,
      value: h.value,
      label: h.label ?? h.value,
      badge:
        h.source === 'session'
          ? 'Recent'
          : h.source === 'vault' || h.source === 'archive'
            ? 'Vault'
            : undefined,
    }));
  };

  const recordSessionValue = (field: SuggestField, val: string) => {
    if (typeof window.teka.recordSessionSuggestion === 'function' && val.trim()) {
      void window.teka.recordSessionSuggestion(field, val);
    }
  };

  // A refused rename answers beside the rename box, not at the bottom of the form.
  const dirtyNoticeAtRename = activeDirtyNotice === DIRTY_DRAFT_RENAME_MESSAGE;

  const dismissDirtyNotice = () => {
    setLocalDirtyNotice(null);
    historyCtx?.onDismissDirtyNotice();
  };

  const renderDirtyNotice = () =>
    activeDirtyNotice !== null && (
      <DirtyDraftNotice
        message={activeDirtyNotice}
        onDiscard={handleDiscardDraft}
        onDismiss={dismissDirtyNotice}
      />
    );

  const renderHistoryControls = () =>
    summary !== null && (
      <HistoryControls
        isDirty={isDirty}
        saving={saving}
        onDiscard={handleDiscardDraft}
        onStatus={setStatusNote}
        dirtyNotice={dirtyNoticeAtRename ? null : activeDirtyNotice}
        onLocalDirtyNotice={setLocalDirtyNotice}
        onDismissNotice={dismissDirtyNotice}
      />
    );

  const inputClass =
    'w-full h-7 px-2 text-[12px] border outline-none bg-[var(--surface-app)] border-[var(--border-hairline)] text-[var(--text-primary)]';

  return (
    <aside
      data-testid={testId ?? 'details-panel'}
      className="w-84 shrink-0 border-l flex flex-col min-h-0 overflow-y-auto"
      style={{
        backgroundColor: 'var(--surface-panel)',
        borderColor: 'var(--border-hairline)',
      }}
    >
      {isMulti ? (
        <form onSubmit={(e) => void handleBatchApply(e)} className="p-5 flex flex-col gap-4">
          <div className="border-b pb-3" style={{ borderColor: 'var(--border-hairline)' }}>
            <div className="text-[10px] uppercase tracking-[0.08em]" style={{ color: 'var(--text-muted)' }}>
              Edit together
            </div>
            <h2 className="font-editorial text-[22px] font-normal m-0 mt-1 tabular-nums">
              {selectedStacks.length} shots selected
            </h2>
          </div>

          <label className="flex flex-col gap-1 text-[11px]">
            <span style={{ color: 'var(--text-muted)' }}>Gather Under Existing Artwork</span>
            <select
              value={batchAssignArtworkId}
              onChange={(e) => setBatchAssignArtworkId(e.target.value)}
              className={inputClass}
            >
              <option value="">— Leave Unchanged —</option>
              {allArtworks.map((a) => (
                <option key={a.artworkInvNo} value={a.artworkInvNo}>
                  {a.title} {a.year ? `(${a.year})` : ''}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-[11px]">
            <span style={{ color: 'var(--text-muted)' }}>Event</span>
            <input value={batchEvent} onChange={(e) => setBatchEvent(e.target.value)} className={inputClass} />
          </label>

          <label className="flex flex-col gap-1 text-[11px]">
            <span style={{ color: 'var(--text-muted)' }}>Venue / Gallery</span>
            <input
              data-testid="batch-venue-input"
              value={batchVenue}
              onChange={(e) => setBatchVenue(e.target.value)}
              className={inputClass}
            />
          </label>

          <label className="flex flex-col gap-1 text-[11px]">
            <span style={{ color: 'var(--text-muted)' }}>Curator</span>
            <input value={batchCurator} onChange={(e) => setBatchCurator(e.target.value)} className={inputClass} />
          </label>

          <label className="flex flex-col gap-1 text-[11px]">
            <span style={{ color: 'var(--text-muted)' }}>Photographer</span>
            <input
              value={batchPhotographer}
              onChange={(e) => setBatchPhotographer(e.target.value)}
              className={inputClass}
            />
          </label>

          <SaveButton
            type="submit"
            data-testid="batch-apply-btn"
            state={batchSaveState}
            label="Apply to selected shots"
            savingLabel="Saving…"
            title="Save (Ctrl+S)"
            disabled={saving}
            className="h-8 px-3 text-[12px] font-medium border cursor-pointer disabled:opacity-50"
          />

          {renderHistoryControls()}

          {statusNote && (
            <div data-testid="details-status-note" className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              {statusNote}
            </div>
          )}
        </form>
      ) : !selectedStack ? (
        <div className="p-5 flex flex-col gap-4">
          <div className="font-editorial text-[20px]">Vault Overview</div>
          {summary ? (
            <dl className="grid grid-cols-2 gap-y-3 gap-x-2 text-[12px] m-0">
              <div>
                <dt style={{ color: 'var(--text-muted)' }}>Shots</dt>
                <dd className="m-0 mt-0.5 text-[15px] tabular-nums font-medium">
                  {summary.totalStacks}
                </dd>
              </div>
              <div>
                <dt style={{ color: 'var(--text-muted)' }}>Files</dt>
                <dd className="m-0 mt-0.5 text-[15px] tabular-nums font-medium">
                  {summary.totalFiles}
                </dd>
              </div>
              <div>
                <dt style={{ color: 'var(--text-muted)' }}>Unclassified</dt>
                <dd className="m-0 mt-0.5 text-[15px] tabular-nums font-medium">
                  {summary.unclassifiedCount}
                </dd>
              </div>
              <div>
                <dt style={{ color: 'var(--text-muted)' }}>Missing web JPEG</dt>
                <dd className="m-0 mt-0.5 text-[15px] tabular-nums font-medium">
                  {summary.missingJpegCount}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="text-[12px] m-0" style={{ color: 'var(--text-muted)' }}>
              Select a shot to see and edit its details. Hold Ctrl/Cmd to select several.
            </p>
          )}
          {renderHistoryControls()}
        </div>
      ) : (
        <div className="p-5 flex flex-col gap-5">
          {onBackToEvent && (
            <button
              type="button"
              data-testid="details-back-to-event"
              onClick={onBackToEvent}
              className="self-start text-[11px] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              ← Event details
            </button>
          )}
          {/* Header */}
          <div className="border-b pb-3" style={{ borderColor: 'var(--border-hairline)' }}>
            <div className="flex items-center justify-between gap-2 mb-1">
              <div
                className="text-[10px] uppercase tracking-[0.08em] min-w-0"
                style={{ color: 'var(--text-muted)' }}
              >
                {formatAssetRoleLabel(selectedStack.assetRole, 'long')}
              </div>
              {onShowLargePhoto && (
                <button
                  type="button"
                  data-testid="details-show-large-photo"
                  onClick={() => onShowLargePhoto(selectedStack.shotKey)}
                  title="Show this photo filling the window (F or Space)"
                  className="flex items-center gap-1 shrink-0 text-[11px] bg-transparent border-0 p-0 cursor-pointer text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
                >
                  <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" aria-hidden="true">
                    <path d="M1 4.5V1h3.5M7.5 1H11v3.5M11 7.5V11H7.5M4.5 11H1V7.5" />
                  </svg>
                  Show large
                </button>
              )}
            </div>
            <h2 className="font-editorial text-[22px] font-normal leading-snug m-0 break-words">
              {selectedStack.displayTitle}
            </h2>
            <div className="flex items-center justify-between gap-2 mt-1">
              <div className="text-[11px] min-w-0" style={{ color: 'var(--text-secondary)' }}>
                <FileName name={selectedStack.baseName} />
              </div>
              <button
                type="button"
                data-testid="rename-stack-toggle"
                onClick={() => {
                  const next = !renaming;
                  setRenameBase(selectedStack.baseName);
                  setRenaming(next);
                  setRenameStackSaveState('idle');
                  if (next) loadRenameWarnings(selectedStack.shotKey);
                  else setRenameWarnings([]);
                }}
                className="h-6 px-2 text-[10px] border cursor-pointer shrink-0"
                style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
              >
                {renaming ? 'Cancel' : 'Rename'}
              </button>
            </div>
            {selectedStack.relativeFolderNfc && (
              <div className="mt-1.5 flex items-center gap-1.5 min-w-0">
                <span className="text-[10px] uppercase tracking-[0.06em] shrink-0" style={{ color: 'var(--text-muted)' }}>
                  Folder
                </span>
                <button
                  type="button"
                  data-testid="details-folder-link"
                  onClick={() => onRevealFolder?.(selectedStack.logicalParentDirNfc)}
                  title="Reveal folder in Folders tree"
                  className="text-[11px] font-mono truncate text-left underline cursor-pointer bg-transparent border-0 p-0"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {selectedStack.relativeFolderNfc}
                </button>
                {/* R-01 / D-107: "Rename artwork" exists only where an artwork exists. A show folder or an
                    exhibition view is not an artwork — the action must not even be offered, because firing it
                    would retitle every work the show contains. */}
                {selectedStack.assetRole === 'work_stack' && (
                <button
                  type="button"
                  data-testid="details-rename-artwork"
                  onClick={() => {
                    setRenamingArtwork(!renamingArtwork);
                    setArtworkRenameValue('');
                    setRenameBlockedNote(null);
                    setRenameArtworkSaveState('idle');
                  }}
                  className="text-[10px] ml-auto shrink-0 cursor-pointer bg-transparent border-0 p-0 underline"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {renamingArtwork ? 'Cancel' : 'Rename artwork'}
                </button>
                )}
              </div>
            )}
            {renamingArtwork && (
              <div className="mt-2 flex items-center gap-1.5" data-testid="rename-artwork-form">
                <input
                  type="text"
                  value={artworkRenameValue}
                  onChange={(e) => {
                    setArtworkRenameValue(e.target.value);
                    setRenameArtworkSaveState('idle');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleArtworkRenameSubmit();
                    }
                  }}
                  data-testid="rename-artwork-input"
                  aria-invalid={artworkRenameProblem ? 'true' : undefined}
                  placeholder="New title for the work"
                  className="h-7 px-2 text-[12px] border flex-1 min-w-0"
                  style={{ borderColor: 'var(--border-hairline)' }}
                />
                <SaveButton
                  type="button"
                  data-testid="rename-artwork-confirm"
                  state={renameArtworkSaveState}
                  label="Rename"
                  disabled={saving || !artworkRenameValue.trim() || artworkRenameProblem !== null}
                  onClick={() => void handleArtworkRenameSubmit()}
                  className="h-7 px-3 text-[12px] border cursor-pointer disabled:opacity-50 shrink-0"
                />
              </div>
            )}
            {renaming && (
              <div className="mt-2 flex flex-col gap-1.5" data-testid="rename-stack-form">
                {renameWarnings.map((w, idx) => (
                  <div
                    key={idx}
                    className="p-2 border text-[11px]"
                    style={{
                      borderColor: 'var(--alert-error)',
                      color: 'var(--alert-error)',
                      backgroundColor: 'var(--surface-app)',
                    }}
                  >
                    {w}
                  </div>
                ))}
                <div className="flex gap-1.5">
                  <input
                    data-testid="rename-stack-input"
                    value={renameBase}
                    onChange={(e) => {
                      setRenameBase(e.target.value);
                      setRenameStackSaveState('idle');
                    }}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter') return;
                      e.preventDefault();
                      if (saving || renameBase.trim() === selectedStack.baseName) return;
                      void handleRenameSubmit();
                    }}
                    aria-label="New file name for this shot"
                    className={inputClass}
                  />
                  <SaveButton
                    type="button"
                    data-testid="rename-stack-confirm"
                    state={renameStackSaveState}
                    label="Apply"
                    disabled={saving || !renameBase.trim() || renameBase.trim() === selectedStack.baseName}
                    onClick={() => void handleRenameSubmit()}
                    className="h-7 px-2.5 text-[11px] border cursor-pointer shrink-0 disabled:opacity-40"
                  />
                </div>
              </div>
            )}
            {(typedFileName !== null || typedArtworkTitle !== null) && (
              <div
                data-testid="rename-unsaved-note"
                role="status"
                className="mt-1.5 text-[11px]"
                style={{
                  color:
                    renameBlockedNote || artworkRenameProblem
                      ? 'var(--alert-error)'
                      : 'var(--text-secondary)',
                }}
              >
                {renameBlockedNote ??
                  artworkRenameProblem ??
                  "The new name isn't in use yet. Nothing is renamed until you confirm it."}
              </div>
            )}
            {dirtyNoticeAtRename && renderDirtyNotice()}
          </div>

          {/* Editable Dual-Layer Metadata Form */}
          <DisagreementsNotice
            disagreements={activeDisagreements}
            onEditEvent={onEditEvent}
            onCorrectEvent={onCorrectEvent}
          />
          {canEditSingle ? (
            <form onSubmit={(e) => void handleSaveSingle(e)} className="flex flex-col gap-3">
              {/* Type Toggle */}
              <div className="grid grid-cols-3 gap-1">
                {(['artwork', 'view', 'other'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    data-testid={`details-type-${t}`}
                    aria-pressed={assetType === t}
                    onClick={() => {
                      setAssetType(t);
                      if (t === 'artwork') {
                        const lower = shotVariant.trim().toLowerCase();
                        if (
                          ARTWORK_SHOT_VARIANT_VALUES.includes(
                            lower as (typeof ARTWORK_SHOT_VARIANT_VALUES)[number],
                          )
                        ) {
                          setShotVariant(lower);
                        } else {
                          setShotVariant('wall');
                        }
                      } else if (t === 'view' && !shotVariant.trim()) {
                        setShotVariant('install');
                      } else if (t === 'other') {
                        setShotVariant('');
                      }
                    }}
                    className="h-7 text-[11px] border cursor-pointer"
                    style={{
                      backgroundColor: assetType === t ? 'var(--accent-bg)' : 'var(--surface-app)',
                      color: assetType === t ? 'var(--accent-fg)' : 'var(--text-secondary)',
                      borderColor: assetType === t ? 'var(--accent-bg)' : 'var(--border-hairline)',
                    }}
                  >
                    {t === 'artwork' ? 'Artwork' : t === 'view' ? 'Event View' : 'Other'}
                  </button>
                ))}
              </div>

              {assetType === 'artwork' ? (
                <>
                  <label className="flex flex-col gap-1 text-[11px]">
                    <span style={{ color: 'var(--text-muted)' }}>Artwork Title</span>
                    <input
                      data-testid="details-title-input"
                      data-required-empty={isReq('title') && !title.trim() ? 'true' : undefined}
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      className={inputClass}
                      style={
                        (isReq('title') && !title.trim()) || !titleValidation.ok
                          ? { borderColor: 'var(--alert-error)' }
                          : undefined
                      }
                    />
                    {titleValidationMessage && (
                      <span
                        data-testid="title-validation-notice"
                        role="alert"
                        className="text-[10px]"
                        style={{ color: 'var(--alert-error)' }}
                      >
                        {titleValidationMessage}
                      </span>
                    )}
                  </label>

                  {secondLanguage && (
                    <label className="flex flex-col gap-1 text-[11px]">
                      <span style={{ color: 'var(--text-muted)' }}>
                        Title in {languageEnglishName(secondLanguage)}
                      </span>
                      <input
                        data-testid="details-secondary-title-input"
                        value={titleSecondary}
                        onChange={(e) => setTitleSecondary(e.target.value)}
                        className={inputClass}
                      />
                    </label>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <div className="col-span-2 flex flex-col gap-1 text-[11px]">
                      <span style={{ color: 'var(--text-muted)' }}>Artist</span>
                      <SmartCombobox
                        mode="chips"
                        wrapperTestId="details-creator-chips"
                        inputTestId="details-creator-input"
                        chipTestId="details-creator-chip"
                        requiredEmpty={isReq('creator') && creators.length === 0}
                        chips={creators.map((name) => ({ key: name, label: name, value: name }))}
                        options={artistFallbackOptions}
                        loadOptions={loadArtistOptions}
                        showOnEmptyQuery
                        placeholder="Add artist name…"
                        onAddChip={(val) => {
                          const [norm] = normalizeCreatorList([val]);
                          if (!norm) return;
                          recordSessionValue('person', norm);
                          setCreators((prev) => addCreatorToList(prev, norm));
                        }}
                        onRemoveChip={(idx) => setCreators((prev) => removeCreatorFromList(prev, idx))}
                      />
                      {creators.length > 1 && (
                        <div
                          data-testid="details-creator-order-controls"
                          className="flex flex-wrap items-center gap-1 pt-0.5 text-[10px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <span>Order:</span>
                          {creators.map((name, idx) => (
                            <span
                              key={name}
                              data-testid="details-creator-order-item"
                              className="inline-flex items-center gap-0.5 px-1 py-0.5 border"
                              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--surface-panel)', color: 'var(--text-secondary)' }}
                            >
                              <span className="truncate max-w-[110px]">{name}</span>
                              <button
                                type="button"
                                data-testid={`details-creator-move-earlier-${idx}`}
                                aria-label={`Move ${name} earlier`}
                                disabled={idx === 0}
                                onClick={() => setCreators((prev) => moveCreatorInList(prev, idx, idx - 1))}
                                className="px-0.5 border-0 bg-transparent cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                                style={{ color: 'var(--text-secondary)' }}
                              >
                                ←
                              </button>
                              <button
                                type="button"
                                data-testid={`details-creator-move-later-${idx}`}
                                aria-label={`Move ${name} later`}
                                disabled={idx === creators.length - 1}
                                onClick={() => setCreators((prev) => moveCreatorInList(prev, idx, idx + 1))}
                                className="px-0.5 border-0 bg-transparent cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                                style={{ color: 'var(--text-secondary)' }}
                              >
                                →
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <label className="col-span-2 flex flex-col gap-1 text-[11px]">
                      <span style={{ color: 'var(--text-muted)' }}>Year</span>
                      <input
                        data-testid="details-year-input"
                        data-required-empty={isReq('year') && !year.trim() ? 'true' : undefined}
                        value={year}
                        onChange={(e) => setYear(e.target.value)}
                        className={`${inputClass} tabular-nums`}
                        style={
                          isReq('year') && !year.trim()
                            ? { borderColor: 'var(--alert-error)' }
                            : undefined
                        }
                      />
                    </label>
                  </div>

                  {(() => {
                    const depthOptional = depthFieldIsOptionalHint(artworkTypesList);
                    const heightEmpty = isReq('dimensions') && !heightStr.trim();
                    const widthEmpty = isReq('dimensions') && !widthStr.trim();
                    const depthEmpty = isReq('depth') && !depthStr.trim();
                    return (
                      <div className="grid gap-1.5 grid-cols-3">
                        <label className="flex flex-col gap-1 text-[11px]">
                          <span style={{ color: 'var(--text-muted)' }}>H (cm)</span>
                          <input
                            data-testid="details-height-input"
                            data-required-empty={heightEmpty ? 'true' : undefined}
                            value={heightStr}
                            onChange={(e) => setHeightStr(e.target.value)}
                            className={`${inputClass} tabular-nums`}
                            style={heightEmpty ? { borderColor: 'var(--alert-error)' } : undefined}
                          />
                        </label>
                        <label className="flex flex-col gap-1 text-[11px]">
                          <span style={{ color: 'var(--text-muted)' }}>W (cm)</span>
                          <input
                            data-testid="details-width-input"
                            data-required-empty={widthEmpty ? 'true' : undefined}
                            value={widthStr}
                            onChange={(e) => setWidthStr(e.target.value)}
                            className={`${inputClass} tabular-nums`}
                            style={widthEmpty ? { borderColor: 'var(--alert-error)' } : undefined}
                          />
                        </label>
                        <label className="flex flex-col gap-1 text-[11px]">
                          <span style={{ color: 'var(--text-muted)' }}>D (cm)</span>
                          <input
                            data-testid="details-depth-input"
                            data-optional={depthOptional ? 'true' : undefined}
                            data-required-empty={depthEmpty ? 'true' : undefined}
                            value={depthStr}
                            placeholder={depthOptional ? 'optional' : undefined}
                            onChange={(e) => setDepthStr(e.target.value)}
                            className={`${inputClass} tabular-nums`}
                            style={depthEmpty ? { borderColor: 'var(--alert-error)' } : undefined}
                          />
                        </label>
                      </div>
                    );
                  })()}

                  <div className="flex flex-col gap-2">
                    <div className="flex flex-col gap-1 text-[11px]">
                      <span style={{ color: 'var(--text-muted)' }}>Medium</span>
                      <SmartCombobox
                        mode="chips"
                        wrapperTestId="details-medium-chips"
                        inputTestId="details-medium-input"
                        chipTestId="details-medium-chip"
                        requiredEmpty={isReq('medium') && mediumParts.length === 0}
                        chips={mediumParts.map((part) => ({
                          label: mediumPartLabel(part),
                          value: mediumPartLabel(part),
                          isExtension: !isKnownMediumPart(part.text),
                          autofilled: autofilledMediaChips.includes(mediumPartLabel(part)),
                        }))}
                        options={mediumOptions}
                        loadOptions={(q) => loadUnifiedOptions('medium', q, mediumOptions)}
                        showOnEmptyQuery
                        placeholder="oil, charcoal, on canvas…"
                        onAddChip={(val, opt) => {
                          recordSessionValue('medium', val);
                          const added = parseMediumInput(val);
                          const addedLabels = added.map((p) => mediumPartLabel(p));
                          setAutofilledMediaChips((prev) =>
                            opt
                              ? deduplicateMultiValues([...prev, ...addedLabels])
                              : prev.filter((x) => !addedLabels.includes(x)),
                          );
                          setMediumParts((prev) => mergeMediumParts([...prev, ...added]));
                        }}
                        onRemoveChip={(idx) => {
                          const removed = mediumParts[idx];
                          if (removed) {
                            const label = mediumPartLabel(removed);
                            setAutofilledMediaChips((prev) => prev.filter((x) => x !== label));
                          }
                          setMediumParts((prev) => prev.filter((_, i) => i !== idx));
                        }}
                      />
                    </div>
                    <div className="flex flex-col gap-1 text-[11px]">
                      <span style={{ color: 'var(--text-muted)' }}>Artwork Type</span>
                      <SmartCombobox
                        mode="chips"
                        wrapperTestId="details-type-chips"
                        inputTestId="details-type-input"
                        chipTestId="details-type-chip"
                        requiredEmpty={isReq('artwork_type') && artworkTypesList.length === 0}
                        chips={artworkTypesList.map((t) => ({
                          label: formatArtworkTypeLabel(t),
                          value: t,
                          isExtension: !isKnownArtworkType(t),
                          autofilled: autofilledTypeChips.includes(t),
                        }))}
                        options={artworkTypeOptions}
                        loadOptions={(q) => loadUnifiedOptions('artwork_type', q, artworkTypeOptions)}
                        showOnEmptyQuery
                        placeholder="Painting, Sculpture…"
                        onAddChip={(val, opt) => {
                          const norm = normalizeArtworkTypeValue(val);
                          if (!norm) return;
                          recordSessionValue('artwork_type', norm);
                          setAutofilledTypeChips((prev) =>
                            opt
                              ? deduplicateMultiValues([...prev, norm])
                              : prev.filter((x) => x !== norm),
                          );
                          setArtworkTypesList((prev) => deduplicateMultiValues([...prev, norm]));
                        }}
                        onRemoveChip={(idx) => {
                          const removed = artworkTypesList[idx];
                          if (removed) {
                            setAutofilledTypeChips((prev) => prev.filter((x) => x !== removed));
                          }
                          setArtworkTypesList((prev) => prev.filter((_, i) => i !== idx));
                        }}
                      />
                    </div>
                  </div>

                  <div className="flex flex-col gap-1 text-[11px]">
                    <span style={{ color: 'var(--text-muted)' }}>Shot Variant</span>
                    <ShotVariantCombobox
                      testId="details-variant-select"
                      aria-label="Shot Variant"
                      value={shotVariant}
                      options={ARTWORK_SHOT_VARIANTS}
                      onChange={setShotVariant}
                      className={inputClass}
                    />
                  </div>

                  <label className="flex flex-col gap-1 text-[11px]">
                    <span style={{ color: 'var(--text-muted)' }}>Image variant</span>
                    <input
                      data-testid="details-image-variant-input"
                      aria-label="Image variant"
                      value={imageVariant}
                      placeholder="e.g. no background, cutout"
                      onChange={(e) => setImageVariant(e.target.value)}
                      className={inputClass}
                    />
                    <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      Optional — added to the file name after Shot Variant; saving renames the shot.
                    </span>
                  </label>
                </>
              ) : assetType === 'view' ? (
                <>
                  <div className="flex flex-col gap-1 text-[11px]">
                    <span style={{ color: 'var(--text-muted)' }}>View Kind</span>
                    <SmartCombobox
                      mode="single"
                      inputTestId="details-view-kind-input"
                      value={shotVariant}
                      autofilled={Boolean(autofilledFields.viewKind)}
                      options={viewKindOptions}
                      loadOptions={(q) => loadUnifiedOptions('view_kind', q, viewKindOptions)}
                      showOnEmptyQuery
                      onSelectOption={(opt) => recordSessionValue('view_kind', opt.value)}
                      onChange={(val, meta) => {
                        setShotVariant(val);
                        setAutofilledFields((prev) =>
                          meta?.fromSuggestion
                            ? markAutofilled(prev, 'viewKind')
                            : clearAutofilled(prev, 'viewKind'),
                        );
                      }}
                      className={inputClass}
                    />
                  </div>

                  {/* Works Visible Chip Input */}
                  <div className="flex flex-col gap-1.5">
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      Works Visible ({visibleWorks.length})
                    </span>
                    {(() => {
                      const visibleOptions: ComboboxOption[] = allArtworks.map((w) => {
                        const metaParts = [w.year, w.dimensionsRaw, w.medium].filter(Boolean);
                        return {
                          key: w.artworkInvNo,
                          value: w.title,
                          label: w.title,
                          detail: metaParts.length > 0 ? metaParts.join(' · ') : undefined,
                          badge: 'Vault',
                          payload: w,
                        };
                      });
                      const addVisibleFromTitle = (rawTitle: string, opt?: ComboboxOption) => {
                        const clean = rawTitle.normalize('NFC').replace(/\s+/g, ' ').trim();
                        if (!clean) return;
                        recordSessionValue('work_title', clean);
                        const normClean = normalizeTitleQuery(clean);
                        const matched =
                          (opt?.payload as ArtworkSummary | undefined) ??
                          allArtworks.find((a) => normalizeTitleQuery(a.title) === normClean);
                        if (matched) {
                          if (opt) {
                            setAutofilledVisibleWorkKeys((prev) =>
                              deduplicateMultiValues([...prev, matched.title]),
                            );
                          }
                          const matchedCreators = resolveCreators(matched);
                          setVisibleWorks((prev) => {
                            if (
                              prev.some(
                                (v) =>
                                  (v.invNo && v.invNo === matched.artworkInvNo) ||
                                  normalizeTitleQuery(v.title) === normClean,
                              )
                            ) {
                              return prev;
                            }
                            return [
                              ...prev,
                              {
                                invNo: matched.artworkInvNo,
                                title: matched.title,
                                creators: matchedCreators.length > 0 ? matchedCreators : undefined,
                                creator: matchedCreators[0] ?? null,
                                year: matched.year,
                                medium: matched.medium,
                                media: matched.media,
                                artworkType: matched.artworkType ?? null,
                                artworkTypes: matched.artworkTypes,
                                heightCm: matched.heightCm,
                                widthCm: matched.widthCm,
                                depthCm: matched.depthCm,
                                dimensionsRaw: matched.dimensionsRaw,
                                copyright: matched.copyright,
                              },
                            ];
                          });
                          return;
                        }
                        setVisibleWorks((prev) => {
                          if (prev.some((v) => normalizeTitleQuery(v.title) === normClean)) {
                            return prev;
                          }
                          return [
                            ...prev,
                            {
                              invNo: '',
                              title: clean,
                              creator: null,
                              creators: [],
                              year: null,
                              medium: null,
                              media: [],
                              artworkType: null,
                              artworkTypes: [],
                              heightCm: null,
                              widthCm: null,
                              depthCm: null,
                              dimensionsRaw: null,
                              copyright: null,
                            },
                          ];
                        });
                      };
                      return (
                        <SmartCombobox
                          mode="chips"
                          wrapperTestId="details-works-visible-chips"
                          inputTestId="details-works-visible-input"
                          listTestId="details-works-visible-suggestions"
                          itemTestId="details-works-visible-item"
                          chipTestId="details-works-visible-chip"
                          chips={visibleWorks.map((w, i) => ({
                            key: `${w.invNo || 'new'}-${i}`,
                            label: w.title,
                            value: w.title,
                            isExtension: false,
                            autofilled: autofilledVisibleWorkKeys.includes(w.title),
                          }))}
                          options={visibleOptions}
                          showOnEmptyQuery
                          placeholder="Type work title — Tab/Enter to add or create…"
                          onAddChip={addVisibleFromTitle}
                          onRemoveChip={(idx) => {
                            const removed = visibleWorks[idx];
                            if (removed) {
                              setAutofilledVisibleWorkKeys((prev) =>
                                prev.filter((t) => t !== removed.title),
                              );
                            }
                            setVisibleWorks((prev) => prev.filter((_, i) => i !== idx));
                          }}
                        />
                      );
                    })()}
                  </div>
                </>
              ) : (
                <div data-testid="details-other-fields" className="flex flex-col gap-3">
                  <label className="flex flex-col gap-1 text-[11px]">
                    <span style={{ color: 'var(--text-muted)' }}>Note (optional)</span>
                    <input
                      data-testid="details-shot-note-input"
                      aria-label="Note"
                      value={shotNote}
                      placeholder="Optional note about this shot"
                      onChange={(e) => setShotNote(e.target.value)}
                      className={inputClass}
                    />
                    <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      Optional note about this shot — editing never renames the file.
                    </span>
                  </label>

                  <div className="flex flex-col gap-1 text-[11px]">
                    <span style={{ color: 'var(--text-muted)' }}>Event (optional)</span>
                    <SmartCombobox
                      mode="single"
                      inputTestId="details-other-event-input"
                      value={eventTitle}
                      autofilled={Boolean(autofilledFields.eventTitle)}
                      requiredEmpty={false}
                      options={toComboboxOptions(archiveSuggestions.eventNames)}
                      onChange={(val, meta) => {
                        setEventTitle(val);
                        setAutofilledFields((prev) =>
                          meta?.fromSuggestion
                            ? markAutofilled(prev, 'eventTitle')
                            : clearAutofilled(prev, 'eventTitle'),
                        );
                      }}
                      className={inputClass}
                    />
                  </div>

                  {selectedStack?.metadata?.preservedFileName && (
                    <div
                      data-testid="details-original-filename"
                      className="text-[11px] flex flex-col gap-0.5"
                    >
                      <span style={{ color: 'var(--text-muted)' }}>Original file</span>
                      <span
                        className="font-mono text-[11px] truncate"
                        title={selectedStack.metadata.preservedFileName}
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {selectedStack.metadata.preservedFileName}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Shared Event / Credits */}
              {assetType !== 'other' && (
              <>
              <div className="flex flex-col gap-1 text-[11px]">
                <span style={{ color: 'var(--text-muted)' }}>Event</span>
                <SmartCombobox
                  mode="single"
                  value={eventTitle}
                  autofilled={Boolean(autofilledFields.eventTitle)}
                  requiredEmpty={assetType === 'view' && isReq('title') && !eventTitle.trim()}
                  options={toComboboxOptions(archiveSuggestions.eventNames)}
                  onChange={(val, meta) => {
                    setEventTitle(val);
                    setAutofilledFields((prev) =>
                      meta?.fromSuggestion
                        ? markAutofilled(prev, 'eventTitle')
                        : clearAutofilled(prev, 'eventTitle'),
                    );
                  }}
                  className={inputClass}
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-1 text-[11px]">
                  <span style={{ color: 'var(--text-muted)' }}>Opening date</span>
                  <DateField
                    data-testid="details-opening-date"
                    dateFormat={dateFormat}
                    value={openingDate}
                    onChange={setOpeningDate}
                    invalidText={invalidOpeningDate}
                    onInvalidTextChange={setInvalidOpeningDate}
                    className={`${inputClass} tabular-nums`}
                  />
                </label>
                <label className="flex flex-col gap-1 text-[11px]">
                  <span style={{ color: 'var(--text-muted)' }}>Closing date</span>
                  <DateField
                    data-testid="details-closing-date"
                    dateFormat={dateFormat}
                    value={closingDate}
                    onChange={setClosingDate}
                    invalidText={invalidClosingDate}
                    onInvalidTextChange={setInvalidClosingDate}
                    className={`${inputClass} tabular-nums`}
                  />
                </label>
              </div>

              <div className="flex flex-col gap-1 text-[11px]">
                <span style={{ color: 'var(--text-muted)' }}>Event Kind</span>
                <div className="grid grid-cols-3 gap-1" role="group" aria-label="Event Kind">
                  {(
                    [
                      ['gallery', 'Gallery'],
                      ['museum', 'Museum'],
                      ['fair', 'Fair'],
                      ['biennial', 'Biennial'],
                      ['auction', 'Auction'],
                      ['other', 'Other'],
                    ] as Array<[EventKind, string]>
                  ).map(([val, label]) => {
                    const active = eventKind === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setEventKind(active ? null : val)}
                        className="h-6 text-[11px] border cursor-pointer"
                        style={{
                          backgroundColor: active ? 'var(--accent-bg)' : 'var(--surface-app)',
                          color: active ? 'var(--accent-fg)' : 'var(--text-secondary)',
                          borderColor: active ? 'var(--accent-bg)' : 'var(--border-hairline)',
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-col gap-1 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: 'var(--text-muted)' }}>With artists</span>
                  <span className="text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                    {(() => {
                      const comp =
                        eventParticipants.length > 0 || participantsEdited
                          ? deriveEventComposition(eventParticipants)
                          : (showKind ?? 'solo');
                      return comp.charAt(0).toUpperCase() + comp.slice(1);
                    })()}
                  </span>
                </div>
                <SmartCombobox
                  mode="chips"
                  chips={eventParticipants.map((p) => ({ label: p.name }))}
                  onAddChip={(rawName) => {
                    const clean = rawName.normalize('NFC').replace(/\s+/g, ' ').trim();
                    if (!clean) return;
                    if (eventParticipants.some((p) => p.name.toLowerCase() === clean.toLowerCase())) {
                      return;
                    }
                    const next: EventParticipant[] = [
                      ...eventParticipants,
                      {
                        name: clean,
                        isSelf: isSelfPersonName(clean, [...creators, ...selfNames]),
                      },
                    ];
                    setEventParticipants(next);
                    setParticipantsEdited(true);
                    setShowKind(deriveEventComposition(next));
                  }}
                  onRemoveChip={(idx) => {
                    const next = eventParticipants.filter((_, i) => i !== idx);
                    setEventParticipants(next);
                    setParticipantsEdited(true);
                    setShowKind(deriveEventComposition(next));
                  }}
                  loadOptions={async (query): Promise<ComboboxOption[]> => {
                    if (typeof window.teka.searchPeople !== 'function') return [];
                    const names = await window.teka.searchPeople(query, 8);
                    return names.map((n) => ({ value: n }));
                  }}
                  showOnEmptyQuery
                  placeholder="Add artist…"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="flex flex-col gap-1 text-[11px]">
                  <span style={{ color: 'var(--text-muted)' }}>Venue</span>
                  <SmartCombobox
                    mode="single"
                    value={venue}
                    autofilled={Boolean(autofilledFields.venue)}
                    requiredEmpty={isReq('venue') && !venue.trim()}
                    options={toComboboxOptions(archiveSuggestions.venues)}
                    onChange={(val, meta) => {
                      setVenue(val);
                      if (!creditTouched) {
                        setCredit(
                          resolveCreditLineForDetails({
                            defaultCreditLine: creditTemplate,
                            artistName: resolveCreditArtistName({
                              artistName,
                              displayName: userDisplayName,
                              fallback: creators[0],
                            }),
                            photographer,
                            venue: val,
                            year,
                          }),
                        );
                      }
                      setAutofilledFields((prev) =>
                        meta?.fromSuggestion
                          ? markAutofilled(prev, 'venue')
                          : clearAutofilled(prev, 'venue'),
                      );
                    }}
                    className={inputClass}
                  />
                </div>
                <div className="flex flex-col gap-1 text-[11px]">
                  <FieldLabel label="Curator" />
                  <SmartCombobox
                    mode="chips"
                    chipCommitPolicy="exact-only"
                    wrapperTestId="details-curator-chips"
                    inputTestId="details-curator-input"
                    chipTestId="details-curator-chip"
                    chips={curator.map((name) => ({
                      key: name,
                      label: name,
                      value: name,
                      autofilled: Boolean(autofilledFields.curator),
                    }))}
                    options={curatorOptions}
                    loadOptions={(q) => loadUnifiedOptions('curator', q, curatorOptions)}
                    showOnEmptyQuery
                    placeholder="Add curator…"
                    onAddChip={(val) => {
                      recordSessionValue('curator', val);
                      recordSessionValue('person', val);
                      setCurator((prev) => personNames([...prev, val]));
                      setAutofilledFields((prev) => clearAutofilled(prev, 'curator'));
                    }}
                    onRemoveChip={(idx) => {
                      setCurator((prev) => prev.filter((_, i) => i !== idx));
                      setAutofilledFields((prev) => clearAutofilled(prev, 'curator'));
                    }}
                  />
                </div>
                <div className="flex flex-col gap-1 text-[11px] col-span-2">
                  <FieldLabel label="Text by" />
                  <SmartCombobox
                    mode="chips"
                    chipCommitPolicy="exact-only"
                    wrapperTestId="details-text-by-chips"
                    inputTestId="details-text-by-input"
                    chipTestId="details-text-by-chip"
                    chips={exhibitionTextAuthor.map((name) => ({
                      key: name,
                      label: name,
                      value: name,
                    }))}
                    options={textAuthorOptions}
                    loadOptions={async (q) =>
                      mergeArtistSuggestionOptions(
                        await loadUnifiedOptions('person', q, []),
                        textAuthorOptions,
                        q,
                        12,
                      )
                    }
                    showOnEmptyQuery
                    placeholder="Add author…"
                    onAddChip={(val) => {
                      recordSessionValue('person', val);
                      setExhibitionTextAuthor((prev) => personNames([...prev, val]));
                    }}
                    onRemoveChip={(idx) => {
                      setExhibitionTextAuthor((prev) => prev.filter((_, i) => i !== idx));
                    }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="flex flex-col gap-1 text-[11px]">
                  <span style={{ color: 'var(--text-muted)' }}>City</span>
                  <SmartCombobox
                    mode="single"
                    value={city}
                    autofilled={Boolean(autofilledFields.city)}
                    showOnEmptyQuery
                    emptyMessage="No matching city — press Enter to keep"
                    loadOptions={async (query): Promise<ComboboxOption[]> => {
                      if (typeof window.teka.searchCities !== 'function') return [];
                      const hits = await window.teka.searchCities(query, 8);
                      return hits.map((h) => ({
                        key: `${h.city}-${h.countryCode}-${h.source}`,
                        value: h.city,
                        label: h.city,
                        detail: h.countryName || h.countryCode || undefined,
                        badge: h.source === 'archive' ? 'Vault' : undefined,
                        payload: h,
                      }));
                    }}
                    onChange={(nextCity, meta) => {
                      if (meta?.fromSuggestion) return;
                      setCity(nextCity);
                      setAutofilledFields((prev) =>
                        clearAutofilled(clearAutofilled(prev, 'city'), 'country'),
                      );
                      const trimmed = nextCity.trim();
                      if (!trimmed) {
                        setCountry('');
                        setCountryCode(null);
                        setCountryAmbiguous(false);
                        return;
                      }
                      if (typeof window.teka.deriveCountryForCity === 'function') {
                        void window.teka.deriveCountryForCity(trimmed).then((derived) => {
                          setCountry(derived.countryName ?? '');
                          setCountryCode(derived.countryCode ?? null);
                          setCountryAmbiguous(derived.ambiguous);
                        });
                      }
                    }}
                    onSelectOption={(opt) => {
                      const c = opt.payload as { city: string; countryCode: string; countryName: string } | undefined;
                      if (!c) return;
                      setCity(c.city);
                      setAutofilledFields((prev) => ({ ...prev, city: true, country: true }));
                      if (typeof window.teka.deriveCountryForCity === 'function') {
                        void window.teka.deriveCountryForCity(c.city).then((derived) => {
                          setCountry(c.countryName || derived.countryName || '');
                          setCountryCode(c.countryCode || derived.countryCode || null);
                          setCountryAmbiguous(derived.ambiguous);
                        });
                      } else {
                        setCountry(c.countryName);
                        setCountryCode(c.countryCode || null);
                      }
                    }}
                    className={inputClass}
                  />
                </div>
                {(() => {
                  const hasCityText = Boolean(city.trim());
                  const hasDerivedCountry = Boolean(hasCityText && (countryCode || country.trim()));
                  return (
                    <div className="flex flex-col gap-1 text-[11px]">
                      <div className="flex items-center justify-between gap-1">
                        <span style={{ color: 'var(--text-muted)' }}>Country</span>
                        {hasDerivedCountry ? (
                          <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {countryAmbiguous ? 'from the city · please check' : 'from the city'}
                          </span>
                        ) : hasCityText ? (
                          <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            city not known — type the country
                          </span>
                        ) : null}
                      </div>
                      <SmartCombobox
                        mode="single"
                        readOnly={hasDerivedCountry}
                        value={country}
                        autofilled={Boolean(autofilledFields.country)}
                        options={toComboboxOptions(archiveSuggestions.countries)}
                        onChange={(val, meta) => {
                          if (hasDerivedCountry) return;
                          setCountry(val);
                          setCountryCode(null);
                          setAutofilledFields((prev) =>
                            meta?.fromSuggestion
                              ? markAutofilled(prev, 'country')
                              : clearAutofilled(prev, 'country'),
                          );
                        }}
                        className={inputClass}
                      />
                    </div>
                  );
                })()}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="flex flex-col gap-1 text-[11px]">
                  <span style={{ color: 'var(--text-muted)' }}>Photographer</span>
                  <SmartCombobox
                    mode="single"
                    value={photographer}
                    autofilled={Boolean(autofilledFields.photographer)}
                    requiredEmpty={isReq('photographer') && !photographer.trim()}
                    options={toComboboxOptions(archiveSuggestions.photographers)}
                    onChange={(val, meta) => {
                      setPhotographer(val);
                      const derived = creditTouched
                        ? credit
                        : resolveCreditLineForDetails({
                            defaultCreditLine: creditTemplate,
                            artistName: resolveCreditArtistName({
                              artistName,
                              displayName: userDisplayName,
                              fallback: creators[0],
                            }),
                            photographer: val,
                            venue,
                            year,
                          });
                      if (!creditTouched) {
                        setCredit(derived);
                      }
                      setAutofilledFields((prev) => {
                        let next = meta?.fromSuggestion
                          ? markAutofilled(prev, 'photographer')
                          : clearAutofilled(prev, 'photographer');
                        if (!creditTouched) {
                          next = derived.trim()
                            ? markAutofilled(next, 'credit')
                            : clearAutofilled(next, 'credit');
                        }
                        return next;
                      });
                    }}
                    className={inputClass}
                  />
                </div>
                <div className="flex flex-col gap-1 text-[11px]">
                  <div className="flex items-center justify-between gap-1">
                    <span style={{ color: 'var(--text-muted)' }}>Photo credit (as published)</span>
                    <span
                      title={PHOTO_CREDIT_HELP_TEXT}
                      aria-label={PHOTO_CREDIT_HELP_TEXT}
                      className="inline-flex items-center justify-center w-3.5 h-3.5 text-[9px] border cursor-help shrink-0"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      ?
                    </span>
                  </div>
                  <SmartCombobox
                    mode="single"
                    value={credit}
                    autofilled={Boolean(autofilledFields.credit)}
                    requiredEmpty={isReq('credit') && !credit.trim()}
                    options={toComboboxOptions(archiveSuggestions.credits)}
                    onChange={(val, meta) => {
                      setCreditTouched(true);
                      setCredit(val);
                      setAutofilledFields((prev) =>
                        meta?.fromSuggestion
                          ? markAutofilled(prev, 'credit')
                          : clearAutofilled(prev, 'credit'),
                      );
                    }}
                    className={inputClass}
                  />
                </div>
              </div>

              <label className="flex flex-col gap-1 text-[11px]">
                <span style={{ color: 'var(--text-muted)' }}>Copyright</span>
                <input
                  value={copyright}
                  onChange={(e) => setCopyright(e.target.value)}
                  className={inputClass}
                />
              </label>

              <label className="flex flex-col gap-1 text-[11px]">
                <span style={{ color: 'var(--text-muted)' }}>Note</span>
                <input
                  data-testid="details-shot-note-input"
                  aria-label="Note"
                  value={shotNote}
                  placeholder="Optional note about this shot"
                  onChange={(e) => setShotNote(e.target.value)}
                  className={inputClass}
                />
                <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  Optional note about this shot — editing never renames the file.
                </span>
              </label>

              {selectedStack?.metadata?.preservedFileName && (
                <div
                  data-testid="details-original-filename"
                  className="text-[11px] flex flex-col gap-0.5"
                >
                  <span style={{ color: 'var(--text-muted)' }}>Original file</span>
                  <span
                    className="font-mono text-[11px] truncate"
                    title={selectedStack.metadata.preservedFileName}
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {selectedStack.metadata.preservedFileName}
                  </span>
                </div>
              )}

              <label className="flex flex-col gap-1 text-[11px]">
                <span style={{ color: 'var(--text-muted)' }}>Caption Note (optional)</span>
                <input
                  value={captionExtra}
                  onChange={(e) => setCaptionExtra(e.target.value)}
                  className={inputClass}
                />
              </label>

              {/* Routing Flags (Instagram is flag-only in v1) */}
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {(['website', 'instagram', 'press', 'portfolio'] as const).map((d) => {
                  const active = destinations.includes(d);
                  return (
                    <button
                      key={d}
                      type="button"
                      onClick={() => toggleDestination(d)}
                      className="h-6 px-2 border capitalize cursor-pointer"
                      style={{
                        backgroundColor: active ? 'var(--accent-bg)' : 'var(--surface-app)',
                        color: active ? 'var(--accent-fg)' : 'var(--text-secondary)',
                        borderColor: active ? 'var(--accent-bg)' : 'var(--border-hairline)',
                      }}
                    >
                      {d}
                    </button>
                  );
                })}
              </div>
              </>
              )}

              {hasInvalidDate && (
                <div
                  data-testid="details-invalid-date-notice"
                  role="status"
                  className="text-[11px]"
                  style={{ color: 'var(--alert-error)' }}
                >
                  {INCOMPLETE_DATE_SAVE_MESSAGE}
                </div>
              )}

              <div className="flex items-center gap-2 pt-1">
                <SaveButton
                  type="submit"
                  data-testid="details-save-btn"
                  state={singleSaveState}
                  label="Save"
                  savingLabel="Saving…"
                  title="Save (Ctrl+S)"
                  disabled={saving || !titleValidation.ok || hasInvalidDate}
                  className="flex-1 h-8 text-[12px] font-medium border cursor-pointer disabled:opacity-50"
                />
                <button
                  type="button"
                  onClick={() => void handleCopyCaption()}
                  className="h-8 px-2.5 text-[12px] border cursor-pointer whitespace-nowrap"
                  style={{
                    backgroundColor: 'var(--surface-panel)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {copiedNote ? 'Copied' : 'Copy Caption'}
                </button>
              </div>

              {isDirty && (
                <div
                  data-testid="details-unsaved"
                  role="status"
                  className="flex items-center justify-between gap-2 text-[11px]"
                >
                  <span style={{ color: 'var(--text-secondary)' }}>Not saved yet</span>
                  <button
                    type="button"
                    data-testid="details-unsaved-discard-btn"
                    disabled={saving}
                    onClick={handleDiscardDraft}
                    className="underline cursor-pointer disabled:opacity-40"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    Discard changes
                  </button>
                </div>
              )}

              {renderHistoryControls()}

              {propagationPreview && (
                <div
                  data-testid="propagation-preview-prompt"
                  className="p-2.5 border flex flex-col gap-2 text-[11px]"
                  style={{
                    borderColor: 'var(--border-strong)',
                    backgroundColor: 'var(--surface-app)',
                  }}
                >
                  <div className="font-medium">
                    This work also appears in {propagationPreview.preview.referencingFiles.length} other{' '}
                    {propagationPreview.preview.referencingFiles.length === 1
                      ? 'file. Update it too?'
                      : 'files. Update them too?'}
                  </div>
                  <div className="max-h-24 overflow-y-auto flex flex-col gap-0.5 text-[10px]">
                    {propagationPreview.preview.referencingFiles.map((ref) => (
                      <div key={ref.fileId} className="flex items-center justify-between gap-2">
                        <span className="truncate">{ref.relativeNfcPath}</span>
                        <span
                          className="shrink-0"
                          style={{
                            color: ref.isDataless ? 'var(--alert-error)' : 'var(--text-muted)',
                          }}
                        >
                          {ref.isDataless
                            ? 'Only in Google Drive'
                            : ref.refRole === 'primary'
                              ? 'Photo of the work'
                              : 'Shows the work'}
                        </span>
                      </div>
                    ))}
                  </div>
                  {propagationPreview.preview.hasDatalessReferences && (
                    <div style={{ color: 'var(--alert-error)' }}>
                      Some of these files are only in Google Drive. To update them too, make them
                      available offline, then save again.
                    </div>
                  )}
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      data-testid="propagation-confirm-all-btn"
                      disabled={saving || propagationPreview.preview.hasDatalessReferences}
                      onClick={() => void commitSingleSave(propagationPreview.draft, true)}
                      className="flex-1 h-7 px-2 border cursor-pointer font-medium disabled:opacity-40"
                      style={{
                        backgroundColor: 'var(--accent-bg)',
                        color: 'var(--accent-fg)',
                        borderColor: 'var(--accent-bg)',
                      }}
                    >
                      Update all
                    </button>
                    <button
                      type="button"
                      data-testid="propagation-this-stack-btn"
                      disabled={saving}
                      onClick={() => void commitSingleSave(propagationPreview.draft, false)}
                      className="h-7 px-2 border cursor-pointer"
                      style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-primary)' }}
                    >
                      Only this shot
                    </button>
                    <button
                      type="button"
                      onClick={() => setPropagationPreview(null)}
                      className="h-7 px-2 border cursor-pointer"
                      style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {renameConfirmation && (
                <div
                  data-testid="save-rename-confirm-sheet"
                  className="p-2.5 border flex flex-col gap-2 text-[11px]"
                  style={{
                    borderColor: 'var(--border-strong)',
                    backgroundColor: 'var(--surface-app)',
                  }}
                >
                  <div className="font-medium">Rename this artwork's files?</div>
                  <div>
                    Saving this will rename {renameConfirmation.preview.folderCount}{' '}
                    {renameConfirmation.preview.folderCount === 1 ? 'folder' : 'folders'} and{' '}
                    {renameConfirmation.preview.fileCount}{' '}
                    {renameConfirmation.preview.fileCount === 1 ? 'file' : 'files'} to{' '}
                    <code>{renameConfirmation.preview.folderName}</code>.
                  </div>
                  <div style={{ color: 'var(--text-secondary)' }}>
                    Anything that points at these files — an image placed in InDesign, or a file
                    opened from Photoshop — will need to be re-linked afterwards.
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      data-testid="save-rename-confirm"
                      disabled={saving}
                      onClick={() => void confirmRenameSave()}
                      className="flex-1 h-7 px-2 border cursor-pointer font-medium disabled:opacity-40"
                      style={{
                        backgroundColor: 'var(--accent-bg)',
                        color: 'var(--accent-fg)',
                        borderColor: 'var(--accent-bg)',
                      }}
                    >
                      Rename and save
                    </button>
                    <button
                      type="button"
                      data-testid="save-rename-cancel"
                      disabled={saving}
                      onClick={cancelRenameSave}
                      className="h-7 px-2 border cursor-pointer"
                      style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {externalModifiedWhileDirty && !externalConflictFiles && (
                <div
                  data-testid="external-dirty-notice"
                  role="status"
                  className="p-2.5 border flex flex-col gap-2 text-[11px]"
                  style={{
                    borderColor: 'var(--border-strong)',
                    backgroundColor: 'var(--surface-app)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <div>
                    This photo was changed outside TEKA while you were editing. Your edits are still
                    here and not saved yet. Save to keep them, or use the file’s version instead.
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      data-testid="external-dirty-reload"
                      onClick={() => {
                        setExternalModifiedWhileDirty(false);
                        setExternalConflictFiles(null);
                        handleDiscardDraft();
                        void onRescan?.();
                      }}
                      className="flex-1 h-7 px-2 border cursor-pointer"
                      style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
                    >
                      Use the file’s version
                    </button>
                  </div>
                </div>
              )}

              {externalConflictFiles && (
                <div
                  data-testid="external-conflict-prompt"
                  className="p-2.5 border flex flex-col gap-2 text-[11px]"
                  style={{
                    borderColor: 'var(--alert-error)',
                    backgroundColor: 'var(--surface-app)',
                  }}
                >
                  <div style={{ color: 'var(--alert-error)' }}>
                    Changed outside TEKA while you were editing: {externalConflictFiles.join(', ')}.
                    Which version do you want to keep?
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setExternalConflictFiles(null);
                        isDirtyRef.current = false;
                        handleDiscardDraft();
                        void onRescan?.();
                      }}
                      className="flex-1 h-7 px-2 border cursor-pointer"
                      style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
                    >
                      Use the file’s version
                    </button>
                    <button
                      type="button"
                      onClick={() => void executeSaveSingle()}
                      className="flex-1 h-7 px-2 border cursor-pointer font-medium"
                      style={{
                        backgroundColor: 'var(--accent-bg)',
                        color: 'var(--accent-fg)',
                        borderColor: 'var(--accent-bg)',
                      }}
                    >
                      Keep my edits
                    </button>
                  </div>
                </div>
              )}

              {statusNote && (
                <div data-testid="details-status-note" className="text-[11px] whitespace-pre-line" style={{ color: 'var(--text-secondary)' }}>
                  {statusNote}
                </div>
              )}
            </form>
          ) : (
            <section className="flex flex-col gap-2 text-[12px]">
              <div className="grid grid-cols-[96px_1fr] gap-y-2 gap-x-2">
                <span style={{ color: 'var(--text-muted)' }}>Folder</span>
                <span className="break-all">{selectedStack.relativeFolderNfc || '/'}</span>
                <span style={{ color: 'var(--text-muted)' }}>Total Size</span>
                <span className="tabular-nums">{formatBytes(selectedStack.totalSizeBytes)}</span>
              </div>
              {renderHistoryControls()}
              {statusNote && (
                <div data-testid="details-status-note" className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                  {statusNote}
                </div>
              )}
            </section>
          )}

          {/* Text Snippet for Accompanying Texts */}
          {textSnippet && (
            <section
              className="border-t pt-4 flex flex-col gap-2"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div
                className="text-[10px] uppercase tracking-[0.08em]"
                style={{ color: 'var(--text-muted)' }}
              >
                Document Preview
              </div>
              {textSnippet.content ? (
                <pre
                  className="text-[12px] whitespace-pre-wrap font-sans p-3 border m-0 max-h-48 overflow-y-auto"
                  style={{
                    backgroundColor: 'var(--surface-app)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {textSnippet.content}
                  {textSnippet.truncated ? '\n…' : ''}
                </pre>
              ) : (
                <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                  TEKA cannot show this document ({selectedStack.files[0]?.extension}). Open it in
                  another program.
                </div>
              )}
            </section>
          )}

          {/* Color Profile Warnings & Missing JPEG Generation */}
          {((colorInfo && colorInfo.warnings.length > 0) ||
            (selectedStack.hasMaster && !selectedStack.hasJpeg)) && (
            <section
              data-testid="color-profile-section"
              className="border-t pt-4 flex flex-col gap-2 text-[11px]"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div
                className="text-[10px] uppercase tracking-[0.08em]"
                style={{ color: 'var(--text-muted)' }}
              >
                Color & web JPEG
              </div>
              {colorInfo && colorInfo.warnings.length > 0 && (
                <div
                  data-testid="color-profile-notice"
                  className="p-2 border"
                  style={{
                    borderColor: 'var(--border-strong)',
                    backgroundColor: 'var(--surface-app)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {colorInfo.isUntagged
                    ? 'This image has no color profile, so its colors may look different on another screen.'
                    : 'Check the colors of the web JPEG against the master.'}
                </div>
              )}
              {colorInfo && (
                <details data-testid="color-profile-details" style={{ color: 'var(--text-secondary)' }}>
                  <summary className="cursor-pointer">Details</summary>
                  <div className="tabular-nums mt-1">
                    {colorInfo.profileDescription ?? 'No color profile'} · {colorInfo.space} ·{' '}
                    {colorInfo.depth}
                    {colorInfo.width > 0 ? ` · ${colorInfo.width}×${colorInfo.height}` : ''}
                  </div>
                  {colorInfo.warnings.map((w, idx) => (
                    <div key={idx} className="mt-1">
                      {w}
                    </div>
                  ))}
                </details>
              )}
              {selectedStack.hasMaster && !selectedStack.hasJpeg && (
                <div className="flex flex-col gap-2 pt-1">
                  {colorInfo?.isUntagged && (
                    <label className="flex flex-col gap-1 text-[11px]">
                      <span style={{ color: 'var(--text-muted)' }}>
                        Color profile the image was edited in
                      </span>
                      <select
                        value={assignProfile}
                        onChange={(e) => setAssignProfile(e.target.value as SourceProfileChoice)}
                        className={inputClass}
                      >
                        <option value="srgb">sRGB (choose this if you are not sure)</option>
                        <option value="adobe-rgb">Adobe RGB (1998)</option>
                        <option value="prophoto">ProPhoto RGB</option>
                      </select>
                    </label>
                  )}
                  <button
                    type="button"
                    data-testid="generate-jpeg-btn"
                    disabled={generatingJpeg || selectedStack.hasCloudOnlyFiles}
                    onClick={() => void handleGenerateJpeg()}
                    className="h-8 px-3 text-[12px] font-medium border cursor-pointer disabled:opacity-40"
                    style={{
                      backgroundColor: 'var(--accent-bg)',
                      color: 'var(--accent-fg)',
                      borderColor: 'var(--accent-bg)',
                    }}
                  >
                    {generatingJpeg ? 'Making web JPEG…' : 'Make web JPEG'}
                  </button>
                </div>
              )}
            </section>
          )}

          {/* Constituent Stack Files */}
          <section
            className="border-t pt-4 flex flex-col gap-2"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex items-center justify-between">
              <span
                className="text-[10px] uppercase tracking-[0.08em]"
                style={{ color: 'var(--text-muted)' }}
              >
                Files of this shot
              </span>
              <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                {selectedStack.files.length}
              </span>
            </div>

            {selectedStack.ambiguous && selectedStack.ambiguousReason && (
              <div
                data-testid="details-ambiguous-warning"
                className="p-2 border text-[11px]"
                style={{
                  borderColor: 'var(--border-strong)',
                  backgroundColor: 'var(--surface-app)',
                  color: 'var(--text-primary)',
                }}
              >
                <div>Two files of this shot look alike. Check that the right one is the master.</div>
                <details className="mt-1 text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                  <summary className="cursor-pointer">Details</summary>
                  {selectedStack.ambiguousReason}
                </details>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              {selectedStack.files.map((file) => {
                const dimsLabel = formatPixelDimensions(file.pixelWidth, file.pixelHeight);
                const sizeLabel = file.isDataless ? ONLY_IN_DRIVE_LABEL : formatBytes(file.stSize);
                return (
                  <div
                    key={file.fileId}
                    data-testid="details-stack-file"
                    className="p-2 border flex flex-col gap-0.5"
                    style={{
                      backgroundColor: 'var(--surface-app)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium tabular-nums">
                        {formatMeasuredRoleLabel(file)}
                        {file.assetRole === 'sync_conflict' &&
                          ` · ${formatAssetRoleLabel(file.assetRole)}`}
                      </span>
                      <span
                        title={file.isDataless ? ONLY_IN_DRIVE_HELP : undefined}
                        className="text-[11px] tabular-nums text-right"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {dimsLabel ? `${dimsLabel} · ${sizeLabel}` : sizeLabel}
                      </span>
                    </div>
                    <div
                      className="text-[11px]"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      <FileName name={file.fileNameNfc} />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}
    </aside>
  );
};
