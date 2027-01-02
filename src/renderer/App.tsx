import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AddVaultInput,
  AppSettings,
  AppStage,
  ArchiveSummary,
  ArtworkDetail,
  ArtworkFilter,
  ArtworkSummary,
  BatchMetadataPatch,
  DualLayerMetadata,
  EventDetail,
  EventFilter,
  EventSummary,
  PendingTransactionInfo,
  PersonFilter,
  PersonSummary,
  RecordDisagreement,
  ImageStack,
  UserProfile,
  VaultEntry,
  VaultFolderCheck,
  VaultMutationResult,
  VaultState,
  VenueFilter,
  VenueSummary,
} from '../shared/types';
import { LARGE_UNDO_FILE_OPS } from '../shared/history';
import type {
  MetadataHistoryRefusal,
  MetadataHistoryResult,
  MetadataHistoryStatus,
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
  SaveVaultNameInput,
  SaveVaultNameResult,
} from '../shared/ipc';
import { clampGridColumns, GRID_COLUMNS_DEFAULT, gridColumnsForZoom } from '../shared/grid-density';
import { normalizeTheme, saveTheme, THEME_DEFAULT, type Theme } from '../shared/theme';
import { applyAccent } from '../shared/accent';
import {
  getActiveDateFormat,
  setActiveDateFormat,
  setActiveSystemLocale,
} from '../shared/date-format';
import { isImportRefusal, type ResumableSummary } from '../shared/import-session';
import { ResumeBanner } from './components/import/ResumeBanner';
import { awaitingEditsStageFilter } from '../shared/import-resume-filter';
import { ArtworksView } from './components/ArtworksView';
import { CrashRecoveryModal } from './components/CrashRecoveryModal';
import {
  DIRTY_DRAFT_UNDO_MESSAGE,
  DetailsPanel,
  EMPTY_METADATA_HISTORY_STATUS,
  MetadataHistoryContext,
  createDetailsDrafts,
  isRetirableRefusal,
  unsavedShotKeys,
  type MetadataHistoryUiContext,
} from './components/DetailsPanel';
import { SKIP_CHANGE_LABEL } from '../shared/plain-words';
import { EmptyState } from './components/EmptyState';
import { FirstRunIdentityGate } from './components/FirstRunIdentityGate';
import { LocateVault } from './components/LocateVault';
import { Onboarding } from './components/Onboarding';
import { NewVaultDialog } from './components/NewVaultDialog';
import { VaultCopyDialog } from './components/VaultCopyDialog';
import { VaultLinkBanner } from './components/VaultLinkBanner';
import { LINKED_VAULT_STATUS, type VaultLinkStatus } from '../shared/vault-link';
import { DEFAULT_USER_DISPLAY_NAME, type VaultIdentityStatus } from '../shared/profile';
import type { CorrectEventReply, EventCorrection } from '../shared/event-fields';
import { EventPanel, type EventDraft } from './components/EventPanel';
import { EventsView } from './components/EventsView';
import {
  CATEGORY_TABPANEL_ID,
  CategoryFolderTabs,
  PRIMARY_TABS,
  categoryTabShortcutTarget,
  getCategoryTabDomId,
  isPrimaryCategoryTab,
  resolveCategoryTabShortcut,
  type CategoryTabShortcutModifiers,
  type PrimaryCategoryTab,
} from './components/CategoryFolderTabs';
import { SelectionDock } from './components/SelectionDock';
import { ShortcutsDialog } from './components/ShortcutsDialog';
import { ExportModal } from './components/ExportModal';
import { CopyToVaultModal } from './components/CopyToVaultModal';
import { DocumentsDialog } from './components/documents/DocumentsDialog';
import type { CopyToVaultSelection } from '../shared/transfer';
import { GalleryGrid } from './components/GalleryGrid';
import { clearTextSnippetCache } from './components/ImageStack';
import { IngestWizard } from './components/IngestWizard';
import { LeftSidebar } from './components/LeftSidebar';
import { LoupeOverlay } from './components/LoupeOverlay';
import { OtherFilesView } from './components/OtherFilesView';
import { PeopleView } from './components/PeopleView';
import { PersonRecords, isPersonDraftUnsaved, type PersonDraft } from './components/PersonRecords';
import {
  restoreFocusToElement,
  SettingsDrawer,
  type FocusableElement,
  type SettingsDraft,
  type SettingsDrawerInitialData,
} from './components/SettingsDrawer';
import { DraftStore } from './lib/draft-store';
import { isIntroDraftUnsaved, type IntroDraft } from './portfolio/master/intro-draft';
import { isVersionNameUnsaved, type VersionNameDraft } from './portfolio/version/name-draft';
import { isProfileDraftUnsaved, type ProfileDraft } from './lib/profile-draft';
import {
  attachEscapeBlurListener,
  commitFocusedField,
  isRichTextEditorTarget,
  resolveActiveEditableElement,
  type EscapeDocumentLike,
} from './lib/keyboard-focus';
import { TopBar, hasOpenDialog } from './components/TopBar';
import { VenuesView } from './components/VenuesView';
import { VenueRecords, isVenueDraftUnsaved, type VenueDraft } from './components/VenueRecords';
import { GalleryView } from './gallery/GalleryView';
import {
  ExhibitionsView,
  openExhibitionDraft,
  type ExhibitionDraft,
} from './exhibitions/ExhibitionsView';
import { CURATOR_START_MODE_ID, CuratorStartView } from './components/CuratorStartView';
import type { ExhibitionView } from '../shared/exhibitions';
import { isKeeperRole } from '../shared/profile';
import { UpdateNotice } from './components/UpdateNotice';
import {
  EXHIBITIONS_MODE,
  GALLERY_MODE,
  ModeContext,
  modeRegistry,
  resolveModeShortcutAction,
  type ModeContextValue,
  type ModeDefinition,
  type ModeId,
  type ViewState,
} from './modes';

const VAULT_SWITCH_HISTORY_NOTICE = 'History cleared for this vault switch.';

export function resetVaultRenderCaches(
  clearSnippetCache: () => void = clearTextSnippetCache,
): void {
  clearSnippetCache();
}

export async function performArchiveRescan(
  rescanArchive: () => Promise<ArchiveSummary | null>,
  onSummary: (nextSummary: ArchiveSummary) => Promise<void>,
  clearSnippetCache: () => void = clearTextSnippetCache,
): Promise<ArchiveSummary | null> {
  const nextSummary = await rescanArchive();
  if (!nextSummary) return null;
  clearSnippetCache();
  await onSummary(nextSummary);
  return nextSummary;
}

export interface ExternalChangeQueue {
  notify: () => void;
  setStage: (nextStage: AppStage) => void;
  clear: () => void;
  hasPending: () => boolean;
}

export function createExternalChangeQueue(
  initialStage: AppStage,
  onRescan: () => void | Promise<void>,
): ExternalChangeQueue {
  let currentStage: AppStage = initialStage;
  let pending = false;
  const isRescanEligible = (s: AppStage): boolean => s === 'browse';

  return {
    notify() {
      if (isRescanEligible(currentStage)) {
        void onRescan();
      } else {
        pending = true;
      }
    },
    setStage(nextStage: AppStage) {
      currentStage = nextStage;
      if (pending && isRescanEligible(currentStage)) {
        pending = false;
        void onRescan();
      }
    },
    clear() {
      pending = false;
    },
    hasPending() {
      return pending;
    },
  };
}

export type CategorySearchMap = Record<NavigationViewMode, string>;

export function createEmptyCategorySearchMap(): CategorySearchMap {
  return {
    artworks: '',
    events: '',
    venues: '',
    people: '',
    details_missing: '',
    other_files: '',
  };
}

export function reconcileCategorySearch(
  prev: NavigationLocation,
  next: NavigationLocation,
  searchByCategory: CategorySearchMap,
): { next: NavigationLocation; searchByCategory: CategorySearchMap } {
  if (next.viewMode === prev.viewMode) {
    if (searchByCategory[next.viewMode] === next.filters.search) {
      return { next, searchByCategory };
    }
    return {
      next,
      searchByCategory: {
        ...searchByCategory,
        [next.viewMode]: next.filters.search,
      },
    };
  }

  const updatedMap: CategorySearchMap = {
    ...searchByCategory,
    [prev.viewMode]: prev.filters.search,
  };

  if (next.filters.needsDetailsOnly || next.filters.search !== prev.filters.search) {
    return {
      next,
      searchByCategory: {
        ...updatedMap,
        [next.viewMode]: next.filters.search,
      },
    };
  }

  return {
    next: {
      ...next,
      filters: {
        ...next.filters,
        search: updatedMap[next.viewMode] ?? '',
      },
    },
    searchByCategory: updatedMap,
  };
}

function createDefaultNavigationLocation(): NavigationLocation {
  return {
    stage: 'browse',
    viewMode: 'artworks',
    selection: {
      folderPathNfc: null,
      artworkInvNo: null,
      eventId: null,
      venueKey: null,
      personKey: null,
      shotKeys: [],
      loupeShotKey: null,
    },
    filters: {
      search: '',
      year: null,
      assetRole: 'all',
      missingJpegOnly: false,
      cloudOnly: false,
      artwork: {},
      event: {},
      venue: {},
      person: {},
    },
  };
}

function cleanFilter<T extends object>(filter: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(filter as Record<string, unknown>)) {
    if (value !== undefined && value !== null && value !== '' && value !== false) {
      out[key] = value;
    }
  }
  return out as T;
}

export interface ShotSelectionState {
  focusedShotKey: string | null;
  selectedShotKeys: string[];
}

export function getFocusedShotKeyFromLocation(location: NavigationLocation): string | null {
  return location.selection.shotKeys[0] ?? null;
}

export function applyFocusShot(
  prev: NavigationLocation,
  shotKey: string | null,
): NavigationLocation {
  return normalizeNavigationLocation({
    ...prev,
    selection: {
      ...prev.selection,
      shotKeys: shotKey ? [shotKey] : [],
    },
  });
}

export function toggleShotSelectionKey(
  selectedShotKeys: readonly string[],
  shotKey: string,
): string[] {
  const exists = selectedShotKeys.includes(shotKey);
  return exists
    ? selectedShotKeys.filter((k) => k !== shotKey)
    : [...selectedShotKeys, shotKey];
}

export function applyShotClick(
  state: ShotSelectionState,
  shotKey: string,
): { state: ShotSelectionState; mode: 'focus' | 'toggle-selection' } {
  if (state.selectedShotKeys.length > 0) {
    return {
      mode: 'toggle-selection',
      state: {
        focusedShotKey: state.focusedShotKey,
        selectedShotKeys: toggleShotSelectionKey(state.selectedShotKeys, shotKey),
      },
    };
  }
  return {
    mode: 'focus',
    state: {
      focusedShotKey: shotKey,
      selectedShotKeys: [],
    },
  };
}

export function applyShotCheckboxToggle(
  state: ShotSelectionState,
  shotKey: string,
): ShotSelectionState {
  return {
    focusedShotKey: state.focusedShotKey,
    selectedShotKeys: toggleShotSelectionKey(state.selectedShotKeys, shotKey),
  };
}

export function applyClearShotSelection(state: ShotSelectionState): ShotSelectionState {
  return {
    focusedShotKey: state.focusedShotKey,
    selectedShotKeys: [],
  };
}

export function resolveInspectorShotKeys(
  focusedShotKey: string | null,
  selectedShotKeys: readonly string[],
): string[] {
  if (selectedShotKeys.length > 0) return [...selectedShotKeys];
  return focusedShotKey ? [focusedShotKey] : [];
}

export function normalizeNavigationLocation(location: NavigationLocation): NavigationLocation {
  const isLegacyFolders = (location.viewMode as string) === 'folders';
  const viewMode: NavigationViewMode = isLegacyFolders ? 'artworks' : location.viewMode;
  const inPeopleView = location.stage === 'browse' && viewMode === 'people';
  const onStandaloneList = viewMode === 'details_missing' || viewMode === 'other_files';
  const focusedKey = getFocusedShotKeyFromLocation(location);
  const { needsDetailsOnly, ...filters } = location.filters;
  // The missing-details list is its own Browse view; opening anything else leaves it.
  const onDetailsMissing =
    viewMode === 'details_missing' &&
    !location.selection.folderPathNfc &&
    !location.selection.artworkInvNo &&
    !location.selection.eventId;
  return {
    stage: location.stage,
    viewMode,
    selection: {
      ...location.selection,
      folderPathNfc: isLegacyFolders || onStandaloneList ? null : location.selection.folderPathNfc,
      artworkInvNo: onStandaloneList ? null : location.selection.artworkInvNo,
      eventId: onStandaloneList ? null : location.selection.eventId,
      venueKey: onStandaloneList ? null : location.selection.venueKey,
      personKey: inPeopleView ? location.selection.personKey : null,
      shotKeys: focusedKey ? [focusedKey] : [],
    },
    filters: {
      ...filters,
      ...(needsDetailsOnly && onDetailsMissing ? { needsDetailsOnly: true } : {}),
      artwork: cleanFilter(location.filters.artwork),
      event: cleanFilter(location.filters.event),
      venue: cleanFilter(location.filters.venue),
      person: inPeopleView ? cleanFilter(location.filters.person) : {},
    },
  };
}

/**
 * Shows the photos that miss required details, with every other filter cleared so the list matches the number on
 * the button. Used a second time, it returns to Artworks.
 */
export function toggleNeedsDetailsFilter(prev: NavigationLocation): NavigationLocation {
  if (prev.viewMode === 'details_missing' || prev.filters.needsDetailsOnly) {
    return normalizeNavigationLocation({
      ...prev,
      viewMode: 'artworks',
      filters: { ...prev.filters, needsDetailsOnly: false },
    });
  }
  const cleared = createDefaultNavigationLocation();
  return normalizeNavigationLocation({
    ...cleared,
    viewMode: 'details_missing',
    filters: { ...cleared.filters, needsDetailsOnly: true },
  });
}

/** The photo to open once a saved one has left the list: the next still listed, else the one before. */
export function nextShotAfterRemoval(
  before: readonly string[],
  after: readonly string[],
  savedKey: string,
): string | null {
  const at = before.indexOf(savedKey);
  if (at < 0 || after.includes(savedKey)) return null;
  const listed = new Set(after);
  const next =
    before.slice(at + 1).find((key) => listed.has(key)) ??
    before.slice(0, at).reverse().find((key) => listed.has(key));
  return next ?? after[0] ?? null;
}

export function applyPersonFilterChange(
  prev: NavigationLocation,
  patch: Partial<PersonFilter>,
): NavigationLocation {
  return normalizeNavigationLocation({
    ...prev,
    stage: 'browse',
    viewMode: 'people',
    selection: {
      ...prev.selection,
      personKey: null,
    },
    filters: {
      ...prev.filters,
      person: cleanFilter({ ...prev.filters.person, ...patch }),
    },
  });
}

export function applyArtworkFilterChange(
  prev: NavigationLocation,
  patch: Partial<ArtworkFilter>,
): NavigationLocation {
  return normalizeNavigationLocation({
    ...prev,
    filters: {
      ...prev.filters,
      artwork: cleanFilter({ ...prev.filters.artwork, ...patch }),
    },
  });
}

export function toggleJointEffortFilter(prev: NavigationLocation): NavigationLocation {
  const nextActive = !prev.filters.artwork.jointEffortOnly;
  return normalizeNavigationLocation({
    ...prev,
    stage: 'browse',
    viewMode: 'artworks',
    selection: {
      ...prev.selection,
      artworkInvNo: nextActive ? null : prev.selection.artworkInvNo,
      loupeShotKey: null,
    },
    filters: {
      ...prev.filters,
      artwork: cleanFilter({
        ...prev.filters.artwork,
        jointEffortOnly: nextActive ? true : undefined,
      }),
    },
  });
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable ||
    Boolean(target.closest('[contenteditable="true"], [contenteditable=""]'))
  );
}

/**
 * Opening (or going back to the list of) an artwork or event forgets the photo focused before it, so the panel
 * never shows a photo from somewhere else. Revealing a photo's folder changes the view instead and keeps it.
 */
export function clearFocusOnRecordChange(
  prev: NavigationLocation,
  next: NavigationLocation,
): NavigationLocation {
  const changed = (key: 'artworkInvNo' | 'eventId', listView: NavigationViewMode) =>
    next.selection[key] !== prev.selection[key] &&
    (next.selection[key] !== null ||
      (next.stage === 'browse' &&
        (next.viewMode === listView ||
          next.viewMode === 'details_missing' ||
          next.viewMode === 'other_files')));
  if (!changed('artworkInvNo', 'artworks') && !changed('eventId', 'events')) return next;
  return { ...next, selection: { ...next.selection, shotKeys: [] } };
}

/** Every photo an open artwork shows, once each, in the order of the page. */
function listArtworkViewShots(detail: ArtworkDetail): ImageStack[] {
  const seen = new Set<string>();
  return [
    ...detail.artworkShots,
    ...detail.eventImages,
    ...detail.shotsByVariant.crop,
    ...detail.shotsByVariant.wall,
    ...detail.shotsByVariant.view,
    ...detail.shotsByVariant.detail,
    ...detail.shotsByVariant.angle,
    ...detail.shotsByVariant.verso,
    ...detail.shotsByVariant.other,
  ].filter((s) => {
    if (seen.has(s.shotKey)) return false;
    seen.add(s.shotKey);
    return true;
  });
}

/**
 * The photo the details panel shows and the page highlights. An open artwork starts on its first photo; this is
 * worked out here rather than stored, so it adds no Back step.
 */
export function resolvePanelShotKey(input: {
  stage: NavigationStage;
  viewMode: NavigationViewMode;
  artworkInvNo: string | null;
  artworkDetail: ArtworkDetail | null;
  focusedShotKey: string | null;
}): string | null {
  const { stage, viewMode, artworkInvNo, artworkDetail, focusedShotKey } = input;
  if (stage !== 'browse' || viewMode !== 'artworks' || !artworkInvNo) return focusedShotKey;
  // Until the opened artwork has loaded, the one still in memory is another.
  if (artworkDetail?.artwork.artworkInvNo !== artworkInvNo) return focusedShotKey;
  if (listArtworkViewShots(artworkDetail).some((s) => s.shotKey === focusedShotKey)) {
    return focusedShotKey;
  }
  return artworkDetail.artworkShots[0]?.shotKey ?? null;
}

export const DIRTY_DRAFT_NAV_MESSAGE = 'Save or discard your changes before going back.';
export const DIRTY_DRAFT_EVENT_MESSAGE = 'Save or discard your changes before saving the event.';

/** Names the photos of this event that have typed changes not saved yet; null when none has. */
export function describeDraftsBlockingEvent(
  detail: EventDetail | null,
  eventId: string,
  unsavedKeys: readonly string[],
): string | null {
  if (!detail || unsavedKeys.length === 0) return null;
  const unsaved = new Set(unsavedKeys);
  const shots = [...detail.views, ...detail.artworks.flatMap((a) => a.shots), ...detail.texts];
  const named = new Set(
    shots
      .filter((s) => unsaved.has(s.shotKey))
      .filter((s) => !s.metadata?.eventId || s.metadata.eventId === eventId)
      .map((s) => `“${s.displayTitle}”`),
  );
  return named.size > 0
    ? `Save or discard your changes to ${[...named].join(', ')} before saving the event.`
    : null;
}

export type RightPanelMode = 'photo' | 'event' | 'none';

/**
 * Which panel stands on the right:
 * - Default Browse lists (Artworks grid, Events list, Venues, People, resting Other files) show none.
 * - Open artwork, checked photos, Details missing (always reserves space), or a focused Other file show photo details.
 * - Open event shows event details until a photo on its page is focused or checked.
 */
export function resolveRightPanel(input: {
  stage: NavigationStage;
  viewMode: NavigationViewMode;
  artworkInvNo?: string | null;
  eventId: string | null;
  checkedCount: number;
  focusedShotKey: string | null;
  visibleShotKeys: readonly string[];
}): RightPanelMode {
  const {
    stage,
    viewMode,
    artworkInvNo = null,
    eventId,
    checkedCount,
    focusedShotKey,
    visibleShotKeys,
  } = input;
  if (stage !== 'browse') return 'none';
  if (checkedCount > 0) return 'photo';
  if (viewMode === 'details_missing') return 'photo';
  if (viewMode === 'artworks') return artworkInvNo ? 'photo' : 'none';
  if (viewMode === 'events') {
    if (!eventId) return 'none';
    return focusedShotKey && visibleShotKeys.includes(focusedShotKey) ? 'photo' : 'event';
  }
  if (viewMode === 'other_files') {
    return focusedShotKey && visibleShotKeys.includes(focusedShotKey) ? 'photo' : 'none';
  }
  return 'none';
}

export interface MetadataShortcutInput {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  hasOpenArchive: boolean;
  stage: NavigationStage;
  isEditableTarget: boolean;
  modalOpen: boolean;
  busy: boolean;
  isDirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  blockedReason: MetadataHistoryStatus['blockedReason'];
}

export type MetadataShortcutDecision =
  | { action: 'ignore' }
  | { action: 'refuse_dirty'; message: string }
  | { action: 'undo' }
  | { action: 'redo' };

export function resolveMetadataHistoryShortcut(
  input: MetadataShortcutInput,
): MetadataShortcutDecision {
  if (!(input.metaKey || input.ctrlKey) || input.altKey || input.key.toLowerCase() !== 'z') {
    return { action: 'ignore' };
  }
  if (
    !input.hasOpenArchive ||
    input.stage === 'ingest' ||
    input.isEditableTarget ||
    input.modalOpen ||
    input.busy ||
    input.blockedReason !== null
  ) {
    return { action: 'ignore' };
  }
  const direction = input.shiftKey ? 'redo' : 'undo';
  const available = direction === 'undo' ? input.canUndo : input.canRedo;
  if (!available) return { action: 'ignore' };
  if (input.isDirty) {
    return { action: 'refuse_dirty', message: DIRTY_DRAFT_UNDO_MESSAGE };
  }
  return { action: direction };
}

export function shouldRefuseNavigationForDirtyDraft(isDirty: boolean): string | null {
  return isDirty ? DIRTY_DRAFT_NAV_MESSAGE : null;
}

/** Says where the unsaved work is, because its screen may not be the open one; null when there is none. */
export function describeUnsavedWork(input: {
  shotTitles: readonly string[];
  /** Titles of the photos that have a new name typed but not applied. */
  renamedTitles: readonly string[];
  batch: boolean;
  /** Titles of the events that have typed changes not saved yet. */
  eventTitles: readonly string[];
  settings: boolean;
  /** Names in the venue and person records that have typed changes not saved yet. */
  venueNames: readonly string[];
  personNames: readonly string[];
  /** A position typed in Gallery and not saved yet. */
  galleryPosition: boolean;
  /** Titles of the exhibitions that have typed changes not saved yet. */
  exhibitionTitles?: readonly string[];
  /** Typed changes to the owner's own profile in Me. */
  profile?: boolean;
  /** Introduction text typed in Portfolio and not saved yet. */
  portfolioIntro?: boolean;
  /** Saved names of the Portfolio versions that have a new name typed and not saved yet. */
  versionNames?: readonly string[];
}): string | null {
  const nameOf = (title: string) => (title.trim() ? `“${title.trim()}”` : 'an untitled photo');
  const places = [
    ...input.shotTitles.map(nameOf),
    ...input.renamedTitles.map((title) => `a new name for ${nameOf(title)}`),
    ...(input.batch ? ['the edit for several photos'] : []),
    ...input.eventTitles.map((title) =>
      title.trim() ? `the event “${title.trim()}”` : 'an event',
    ),
    ...(input.exhibitionTitles ?? []).map((title) =>
      title.trim() ? `the exhibition “${title.trim()}”` : 'an exhibition',
    ),
    ...input.venueNames.map((name) => (name.trim() ? `the venue “${name.trim()}”` : 'a venue')),
    ...input.personNames.map((name) =>
      name.trim() ? `the person “${name.trim()}”` : 'a person',
    ),
    ...(input.galleryPosition ? ['your position in Gallery'] : []),
    ...(input.profile ? ['your profile in Me'] : []),
    ...(input.portfolioIntro ? ['your Portfolio introduction'] : []),
    ...(input.versionNames ?? []).map((name) => `a new name for the version “${name}”`),
    ...(input.settings ? ['Settings'] : []),
  ];
  return places.length > 0 ? `Unsaved changes: ${places.join(', ')}.` : null;
}

export function resolveSettingsTriggerElement(
  doc:
    | Pick<Document, 'activeElement' | 'body' | 'documentElement' | 'querySelector'>
    | null
    | undefined,
): FocusableElement | null {
  if (!doc) return null;
  const topbarBtn = doc.querySelector('[data-testid="topbar-settings-btn"]');
  if (topbarBtn && typeof (topbarBtn as unknown as FocusableElement).focus === 'function') {
    return topbarBtn as unknown as FocusableElement;
  }
  const active = doc.activeElement;
  if (
    active &&
    active !== doc.body &&
    active !== doc.documentElement &&
    typeof (active as unknown as FocusableElement).focus === 'function'
  ) {
    return active as unknown as FocusableElement;
  }
  return null;
}

export function isFirstRunGateActive(
  vaultIdentityStatus: VaultIdentityStatus | null | undefined,
): boolean {
  return Boolean(vaultIdentityStatus?.needsFirstRunIdentity);
}

export function canSwitchStage(needsFirstRunIdentity: boolean): boolean {
  return !needsFirstRunIdentity;
}

export function canOpenSettings(needsFirstRunIdentity: boolean): boolean {
  return !needsFirstRunIdentity;
}

export function resolveSettingsIdentityLocked(
  vaultIdentityStatus: VaultIdentityStatus | null | undefined,
): boolean | undefined {
  if (!vaultIdentityStatus) return undefined;
  return !vaultIdentityStatus.needsFirstRunIdentity;
}

export async function submitFirstRunIdentity(
  profile: CompleteFirstRunIdentityInput,
  completeFirstRunIdentity: (
    input: CompleteFirstRunIdentityInput,
  ) => Promise<CompleteFirstRunIdentityResult>,
): Promise<VaultIdentityStatus> {
  const res = await completeFirstRunIdentity(profile);
  if (!res.ok) {
    throw new Error(res.error);
  }
  return res.status;
}

export async function runBatchMetadataSaveCommand(
  shotKeys: string[],
  patch: BatchMetadataPatch,
  deps: {
    batchSaveStackMetadata: (
      shotKeys: string[],
      patch: BatchMetadataPatch,
    ) => Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number; updatedStacks: number }>>;
    setHistoryRefusal: (refusal: MetadataHistoryRefusal | null) => void;
    clearDirtyDraft: () => void;
    refreshArchiveViews: () => Promise<void>;
    refreshStacks: () => Promise<unknown>;
    refreshMetadataHistoryStatus: () => Promise<void>;
    bumpRehydrateSeq: () => void;
  },
): Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number; updatedStacks: number }>> {
  const res = await deps.batchSaveStackMetadata(shotKeys, patch);
  if (res.ok) {
    deps.setHistoryRefusal(null);
    deps.clearDirtyDraft();
    await deps.refreshArchiveViews();
    await deps.refreshStacks();
    await deps.refreshMetadataHistoryStatus();
    deps.bumpRehydrateSeq();
  } else {
    deps.setHistoryRefusal(res);
    await deps.refreshMetadataHistoryStatus();
  }
  return res;
}

export interface StageShortcutInput {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  needsFirstRunIdentity: boolean;
  modalOpen: boolean;
  richTextFocus?: boolean;
}

export function resolveStageShortcutAction(
  input: StageShortcutInput,
  modes: readonly ModeDefinition[] = modeRegistry.list(),
): ModeId | null {
  return resolveModeShortcutAction(input, modes);
}

export interface StageShortcutKeyboardEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target?: unknown;
  preventDefault: () => void;
}

export interface StageShortcutWindowLike {
  addEventListener: (
    type: 'keydown',
    listener: (e: StageShortcutKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
  removeEventListener: (
    type: 'keydown',
    listener: (e: StageShortcutKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
}

export interface StageShortcutListenerOptions {
  getNeedsFirstRunIdentity: () => boolean;
  getModalOpen: () => boolean;
  onSelectStage: (stage: ModeId) => void;
  getModes?: () => readonly ModeDefinition[];
  doc?: (Pick<Document, 'querySelector'> & Partial<EscapeDocumentLike>) | null;
}

export function attachStageShortcutListener(
  win: StageShortcutWindowLike | null | undefined,
  options: StageShortcutListenerOptions,
): () => void {
  if (!win) return () => {};
  const handleStageShortcut = (e: StageShortcutKeyboardEventLike) => {
    const activeDoc =
      options.doc !== undefined
        ? options.doc
        : typeof document !== 'undefined'
          ? document
          : null;
    const targetMode = resolveStageShortcutAction(
      {
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        needsFirstRunIdentity: options.getNeedsFirstRunIdentity(),
        modalOpen: options.getModalOpen() || hasOpenDialog(activeDoc),
        richTextFocus: isRichTextEditorTarget(e.target, activeDoc),
      },
      options.getModes ? options.getModes() : modeRegistry.list(),
    );
    if (!targetMode) return;
    e.preventDefault();
    options.onSelectStage(targetMode);
  };
  win.addEventListener('keydown', handleStageShortcut, true);
  return () => win.removeEventListener('keydown', handleStageShortcut, true);
}

/**
 * Resolves browser-style category tab shortcuts across modes:
 * - In Browse: `Ctrl/Cmd+Shift+Tab` cycles categories forward (looping), and `Ctrl/Cmd+1..4` select categories.
 *   `Ctrl/Cmd+Tab` stays free for future application tabs.
 * - In Import: only `Ctrl/Cmd+1..4` switch to Browse and open that category (`Ctrl+Tab` stays shot cycling).
 * - In other modes (e.g. Portfolio in U1): returns null so each mode owns its own tab shortcuts.
 * - `Alt+1..9` is reserved and always ignored here.
 */
export function resolveGlobalCategoryTabShortcut(input: {
  activeMode: ModeId;
  viewMode: NavigationViewMode;
  key: string;
  modifiers: CategoryTabShortcutModifiers;
  modalOpen: boolean;
}): { mode: 'browse'; viewMode: PrimaryCategoryTab } | null {
  if (input.modalOpen) return null;
  if (input.activeMode === 'browse') {
    const target = categoryTabShortcutTarget(input.viewMode, input.key, input.modifiers);
    return target ? { mode: 'browse', viewMode: target } : null;
  }
  if (input.activeMode === 'ingest') {
    const action = resolveCategoryTabShortcut(input.key, input.modifiers);
    if (action?.kind !== 'select') return null;
    const target = PRIMARY_TABS[action.index]?.id;
    return target ? { mode: 'browse', viewMode: target } : null;
  }
  return null;
}

/** Resets scroll position on the Browse container and any scrolled descendant panes. */
export function scrollBrowseContentToTop(root: Element | null): void {
  if (!root) return;
  if (typeof (root as { scrollTop?: number }).scrollTop === 'number') {
    (root as { scrollTop: number }).scrollTop = 0;
  }
  const candidates = root.querySelectorAll('div');
  for (const el of Array.from(candidates)) {
    const scrollable = el as unknown as { scrollTop?: number };
    if (typeof scrollable.scrollTop === 'number' && scrollable.scrollTop !== 0) {
      scrollable.scrollTop = 0;
    }
  }
}

export interface GridZoomShortcutInput {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  modalOpen: boolean;
  editableFocus: boolean;
}

export type GridZoomShortcutAction = 'in' | 'out' | 'reset';

/**
 * Cmd/Ctrl + `=` zooms in (fewer columns), Cmd/Ctrl + `−` zooms out, Cmd/Ctrl + `0`
 * returns to the default density. Text fields keep their own `=` key.
 */
export function resolveGridZoomShortcutAction(
  input: GridZoomShortcutInput,
): GridZoomShortcutAction | null {
  if (!(input.metaKey || input.ctrlKey) || input.altKey) return null;
  if (input.modalOpen || input.editableFocus) return null;
  if (input.key === '=' || input.key === '+') return 'in';
  if (input.key === '-' || input.key === '−' || input.key === '_') return 'out';
  if (input.key === '0' && !input.shiftKey) return 'reset';
  return null;
}

export interface GridZoomShortcutKeyboardEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target?: unknown;
  preventDefault: () => void;
}

export interface GridZoomShortcutWindowLike {
  addEventListener: (
    type: 'keydown',
    listener: (e: GridZoomShortcutKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
  removeEventListener: (
    type: 'keydown',
    listener: (e: GridZoomShortcutKeyboardEventLike) => void,
    options?: boolean,
  ) => void;
}

export interface GridZoomShortcutListenerOptions {
  getModalOpen: () => boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
  doc?: EscapeDocumentLike | null;
}

export function attachGridZoomShortcutListener(
  win: GridZoomShortcutWindowLike | null | undefined,
  options: GridZoomShortcutListenerOptions,
): () => void {
  if (!win) return () => {};
  const handleKey = (e: GridZoomShortcutKeyboardEventLike) => {
    const activeDoc =
      options.doc !== undefined
        ? options.doc
        : typeof document !== 'undefined'
          ? document
          : null;
    const action = resolveGridZoomShortcutAction({
      key: e.key,
      metaKey: e.metaKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      modalOpen: options.getModalOpen(),
      editableFocus: Boolean(resolveActiveEditableElement(e.target, activeDoc)),
    });
    if (!action) return;
    e.preventDefault();
    if (action === 'in') options.onZoomIn();
    else if (action === 'out') options.onZoomOut();
    else options.onReset();
  };
  win.addEventListener('keydown', handleKey, true);
  return () => win.removeEventListener('keydown', handleKey, true);
}

export function resolveActiveVaultRawPath(
  summary: Pick<ArchiveSummary, 'archiveRootNfc'> | null,
  vaultState: VaultState,
): string | null {
  if (!summary) return null;
  const activeVault = vaultState.activeVaultId
    ? vaultState.vaults.find((v) => v.id === vaultState.activeVaultId) ?? null
    : null;
  if (activeVault && activeVault.path.normalize('NFC') === summary.archiveRootNfc) {
    return activeVault.path;
  }
  const matched = vaultState.vaults.find(
    (v) => v.path.normalize('NFC') === summary.archiveRootNfc,
  );
  return matched ? matched.path : summary.archiveRootNfc;
}

/**
 * `checking` paints a blank page until TEKA knows whether there is a vault, so a new person never sees
 * the app flash by before the questions.
 */
export type StartupPhase = 'checking' | 'onboarding' | 'locate' | 'app';

/** Only somebody without a single vault is new; a listed vault that is not at its folder is asked about. */
export function resolveStartupPhase(
  lastArchivePath: string | null,
  vaultState: VaultState,
): StartupPhase {
  if (lastArchivePath) return 'app';
  if (vaultState.vaults.length === 0) return 'onboarding';
  const active = vaultState.vaults.find((v) => v.id === vaultState.activeVaultId);
  return active?.missing ? 'locate' : 'app';
}

/** What the user is told when a vault opened in another folder than before; null when it did not. */
export function relocationNotice(res: Pick<VaultMutationResult, 'vault' | 'relocated'>): string | null {
  if (!res.relocated) return null;
  const place = `The vault “${res.vault.label}” is now at ${res.vault.path}.`;
  return res.relocated.historyCleared
    ? `${place} Undo history was cleared, because it named files outside the vault. No files were changed.`
    : place;
}

export interface AppInitialState {
  startup?: StartupPhase;
  summary?: ArchiveSummary | null;
  vaultState?: VaultState;
  userProfile?: UserProfile;
  vaultIdentityStatus?: VaultIdentityStatus | null;
  stage?: AppStage;
  viewMode?: NavigationViewMode;
  stacks?: ImageStack[];
  artworkInvNo?: string | null;
  artworkDetail?: ArtworkDetail | null;
  focusedShotKey?: string | null;
  selectedShotKeys?: string[];
  showSettings?: boolean;
  settingsInitialData?: SettingsDrawerInitialData;
  vaultLink?: VaultLinkStatus;
}

export interface AppProps {
  initialState?: AppInitialState;
  /** The theme chosen last time, read before the first paint. */
  initialTheme?: Theme;
}

export const App: React.FC<AppProps> = ({ initialState, initialTheme = THEME_DEFAULT } = {}) => {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [startup, setStartup] = useState<StartupPhase>(
    initialState ? (initialState.startup ?? 'app') : 'checking',
  );
  const [summary, setSummary] = useState<ArchiveSummary | null>(initialState?.summary ?? null);
  /** Counts vaults opened afresh, so a start view is chosen once for each. */
  const [vaultOpenSeq, setVaultOpenSeq] = useState(0);
  const [stacks, setStacks] = useState<ImageStack[]>(() => initialState?.stacks ?? []);
  const [stacksLoading, setStacksLoading] = useState(false);
  const [stacksError, setStacksError] = useState<string | null>(null);
  const stacksReqSeqRef = useRef(0);
  const [artworks, setArtworks] = useState<ArtworkSummary[]>([]);
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [venues, setVenues] = useState<VenueSummary[]>([]);
  const [people, setPeople] = useState<PersonSummary[]>([]);
  const [artworkDetail, setArtworkDetail] = useState<ArtworkDetail | null>(
    initialState?.artworkDetail ?? null,
  );
  const [eventDetail, setEventDetail] = useState<EventDetail | null>(null);
  const [disagreements, setDisagreements] = useState<RecordDisagreement[]>([]);

  const [navLocation, setNavLocation] = useState<NavigationLocation>(() => {
    const base = createDefaultNavigationLocation();
    return normalizeNavigationLocation({
      ...base,
      ...(initialState?.stage ? { stage: initialState.stage } : {}),
      ...(initialState?.viewMode ? { viewMode: initialState.viewMode } : {}),
      selection: {
        ...base.selection,
        artworkInvNo: initialState?.artworkInvNo ?? null,
        shotKeys: initialState?.focusedShotKey ? [initialState.focusedShotKey] : [],
      },
    });
  });
  const navLocationRef = useRef<NavigationLocation>(navLocation);
  const [navStatus, setNavStatus] = useState<{ canBack: boolean; canForward: boolean }>({
    canBack: false,
    canForward: false,
  });
  const [historyNotice, setHistoryNotice] = useState<string | null>(null);
  // Not linked: the last view stays, and nothing is written. The engine refuses by itself; this only shows it.
  const [vaultLink, setVaultLink] = useState<VaultLinkStatus>(
    initialState?.vaultLink ?? LINKED_VAULT_STATUS,
  );
  const vaultLinked = vaultLink.state === 'ok';
  const vaultLinkedRef = useRef(vaultLinked);
  vaultLinkedRef.current = vaultLinked;
  const summaryRef = useRef<ArchiveSummary | null>(initialState?.summary ?? null);
  const navQueueRef = useRef<Promise<void>>(Promise.resolve());
  const navEpochRef = useRef<number>(0);

  const { stage, viewMode } = navLocation;
  const {
    artworkInvNo: selectedArtworkInvNo,
    eventId: selectedEventId,
    venueKey: selectedVenueKey,
    personKey: selectedPersonKey,
    loupeShotKey,
  } = navLocation.selection;
  const focusedShotKey = getFocusedShotKeyFromLocation(navLocation);
  const [selectedShotKeys, setSelectedShotKeys] = useState<string[]>(() => [
    ...(initialState?.selectedShotKeys ?? []),
  ]);
  const selectedShotKeysRef = useRef<string[]>(selectedShotKeys);
  selectedShotKeysRef.current = selectedShotKeys;

  const updateSelectedShotKeys = useCallback((nextKeys: string[]) => {
    selectedShotKeysRef.current = nextKeys;
    setSelectedShotKeys(nextKeys);
    if (nextKeys.length === 0) {
      setSelectionDockOpen(false);
    }
  }, []);
  const {
    search,
    year,
    assetRole,
    missingJpegOnly,
    needsDetailsOnly = false,
    cloudOnly,
    artwork: artworkFilter,
    event: eventFilter,
    venue: venueFilter,
    person: personFilter,
  } = navLocation.filters;

  const [resumableImports, setResumableImports] = useState<ResumableSummary[]>([]);
  const [pendingImportResumeId, setPendingImportResumeId] = useState<string | null>(null);
  const [selectionDockOpen, setSelectionDockOpen] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [copyToVaultRequest, setCopyToVaultRequest] = useState<{
    selection: CopyToVaultSelection;
    label: string;
  } | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [documentsArchiveId, setDocumentsArchiveId] = useState<string | null>(null);
  const [focusEventTitle, setFocusEventTitle] = useState(false);
  const [showSettings, setShowSettings] = useState(initialState?.showSettings ?? false);
  const [vaultIdentityStatus, setVaultIdentityStatus] = useState<VaultIdentityStatus | null>(
    initialState?.vaultIdentityStatus ?? null,
  );
  const needsFirstRunIdentity = isFirstRunGateActive(vaultIdentityStatus);
  const needsFirstRunIdentityRef = useRef<boolean>(needsFirstRunIdentity);
  needsFirstRunIdentityRef.current = needsFirstRunIdentity;
  const settingsTriggerRef = useRef<FocusableElement | null>(null);
  const prevShowSettingsRef = useRef<boolean>(false);

  const handleOpenSettings = useCallback(() => {
    if (!canOpenSettings(needsFirstRunIdentityRef.current)) return;
    settingsTriggerRef.current = resolveSettingsTriggerElement(
      typeof document !== 'undefined' ? document : null,
    );
    setShowSettings(true);
  }, []);

  const handleCloseSettings = useCallback(() => {
    setShowSettings(false);
  }, []);

  useEffect(() => {
    if (prevShowSettingsRef.current && !showSettings) {
      const trigger = settingsTriggerRef.current;
      settingsTriggerRef.current = null;
      if (
        trigger &&
        (typeof document === 'undefined' ||
          (document.activeElement as unknown) !== trigger)
      ) {
        restoreFocusToElement(trigger);
      }
    }
    prevShowSettingsRef.current = showSettings;
  }, [showSettings]);
  const [pendingRecovery, setPendingRecovery] = useState<PendingTransactionInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile>(
    initialState?.userProfile ?? { displayName: DEFAULT_USER_DISPLAY_NAME, role: 'artist' },
  );
  const [vaultState, setVaultState] = useState<VaultState>(
    initialState?.vaultState ?? { vaults: [], activeVaultId: null },
  );
  const openedPathRef = useRef<string | null>(null);
  const [pendingVaultCopy, setPendingVaultCopy] = useState<{
    original: VaultEntry;
    copyPath: string;
  } | null>(null);
  /** An ordinary folder the user pointed at; it becomes a vault only when they say so. */
  const [pendingNewVaultPath, setPendingNewVaultPath] = useState<string | null>(null);
  const [foundVaultPaths, setFoundVaultPaths] = useState<string[]>([]);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [gridColumns, setGridColumns] = useState<number>(GRID_COLUMNS_DEFAULT);
  const gridColumnsRef = useRef<number>(GRID_COLUMNS_DEFAULT);
  const densitySaveQueueRef = useRef<Promise<void>>(Promise.resolve());

  const [metadataHistoryStatus, setMetadataHistoryStatus] = useState<MetadataHistoryStatus>(
    EMPTY_METADATA_HISTORY_STATUS,
  );
  const metadataHistoryStatusRef = useRef<MetadataHistoryStatus>(EMPTY_METADATA_HISTORY_STATUS);
  const [historyBusy, setHistoryBusy] = useState(false);
  const historyBusyRef = useRef(false);
  const [historyRefusal, setHistoryRefusal] = useState<MetadataHistoryRefusal | null>(null);
  const [dirtyDraftNotice, setDirtyDraftNotice] = useState<string | null>(null);
  const [largeUndo, setLargeUndo] = useState<MetadataHistoryUiContext['largeUndo']>(null);
  const [rehydrateSeq, setRehydrateSeq] = useState(0);
  const detailsDirtyRef = useRef(false);
  // Typed text outlives the screen it was typed on.
  const [detailsDrafts] = useState(createDetailsDrafts);
  const [settingsDrafts] = useState(() => new DraftStore<SettingsDraft>());
  const [eventDrafts] = useState(() => new DraftStore<EventDraft>());
  const [venueDrafts] = useState(() => new DraftStore<VenueDraft>());
  const [personDrafts] = useState(() => new DraftStore<PersonDraft>());
  const [profileDrafts] = useState(() => new DraftStore<ProfileDraft>());
  const [introDrafts] = useState(() => new DraftStore<IntroDraft>());
  const [versionNameDrafts] = useState(() => new DraftStore<VersionNameDraft>());
  const [positionDrafts] = useState(() => new DraftStore<string>());
  const [exhibitionDrafts] = useState(() => new DraftStore<ExhibitionDraft>());
  /** Permanent id → the guessed id it replaced at its first save, so undo and redo find the event. */
  const confirmedEventIdsRef = useRef(new Map<string, string>());
  const photoPanelShownRef = useRef(false);
  const rightPanelRef = useRef<RightPanelMode>('none');
  const historyEpochRef = useRef(0);
  const [registeredModes, setRegisteredModes] = useState<readonly ModeDefinition[]>(() =>
    modeRegistry.list(),
  );
  useEffect(() => {
    setRegisteredModes(modeRegistry.list());
    return modeRegistry.subscribe(() => {
      setRegisteredModes(modeRegistry.list());
    });
  }, []);

  const [activeMode, setActiveMode] = useState<ModeId>(() => initialState?.stage ?? 'browse');
  const activeModeRef = useRef<ModeId>(activeMode);
  activeModeRef.current = activeMode;
  const [ingestMounted, setIngestMounted] = useState<boolean>(
    () => (initialState?.stage ?? 'browse') === 'ingest',
  );
  const [modeStateById, setModeStateById] = useState<Record<ModeId, Record<string, unknown>>>({});
  const browseLocationRef = useRef<NavigationLocation>({
    ...navLocation,
    stage: 'browse',
  });
  const pendingSaveFlusherRef = useRef<(() => Promise<boolean>) | null>(null);
  const registerPendingSaveFlusher = useCallback(
    (flusher: (() => Promise<boolean>) | null) => {
      pendingSaveFlusherRef.current = flusher;
    },
    [],
  );
  const homeInFlightRef = useRef(false);
  const browseContentRef = useRef<HTMLDivElement | null>(null);
  const [scrollToTopSeq, setScrollToTopSeq] = useState(0);
  useEffect(() => {
    if (scrollToTopSeq > 0) {
      scrollBrowseContentToTop(browseContentRef.current);
    }
  }, [scrollToTopSeq]);

  const stageRef = useRef<NavigationStage>(stage);
  stageRef.current = stage;
  const viewModeRef = useRef<NavigationViewMode>(viewMode);
  viewModeRef.current = viewMode;
  const handleViewModeChangeRef = useRef<(mode: NavigationViewMode) => void>(() => {});

  const resetMetadataHistoryState = useCallback(() => {
    historyEpochRef.current += 1;
    detailsDirtyRef.current = false;
    metadataHistoryStatusRef.current = EMPTY_METADATA_HISTORY_STATUS;
    setMetadataHistoryStatus(EMPTY_METADATA_HISTORY_STATUS);
    setHistoryRefusal(null);
    setDirtyDraftNotice(null);
    setLargeUndo(null);
  }, []);

  const refreshMetadataHistoryStatus = useCallback(async () => {
    if (!summaryRef.current || typeof window.teka.getMetadataHistoryStatus !== 'function') {
      return;
    }
    const epoch = historyEpochRef.current;
    try {
      const status = await window.teka.getMetadataHistoryStatus();
      if (epoch !== historyEpochRef.current) return;
      metadataHistoryStatusRef.current = status;
      setMetadataHistoryStatus(status);
    } catch {
      // Keep current status on transient error
    }
  }, []);

  useEffect(() => {
    if (summary) void refreshMetadataHistoryStatus();
  }, [summary, refreshMetadataHistoryStatus]);

  const handleDirtyChange = useCallback((dirty: boolean) => {
    detailsDirtyRef.current = dirty;
    if (!dirty) setDirtyDraftNotice(null);
  }, []);

  const enqueueNav = useCallback((fn: () => Promise<void>) => {
    navQueueRef.current = navQueueRef.current.then(fn, fn).catch(() => undefined);
    return navQueueRef.current;
  }, []);

  const searchByCategoryRef = useRef<CategorySearchMap>(createEmptyCategorySearchMap());
  const resetCategorySearches = useCallback(() => {
    searchByCategoryRef.current = createEmptyCategorySearchMap();
  }, []);

  const commitNavigation = useCallback(
    (
      updater: (prev: NavigationLocation) => NavigationLocation,
      options?: NavigationCommitOptions,
      keepFocus = false,
      resetSearches = false,
    ) => {
      const prev = navLocationRef.current;
      const rawNext = updater(prev);
      let reconciledNext: NavigationLocation;
      if (resetSearches) {
        const fresh = createEmptyCategorySearchMap();
        fresh[rawNext.viewMode] = rawNext.filters.search;
        searchByCategoryRef.current = fresh;
        reconciledNext = rawNext;
      } else {
        const reconciled = reconcileCategorySearch(prev, rawNext, searchByCategoryRef.current);
        searchByCategoryRef.current = reconciled.searchByCategory;
        reconciledNext = reconciled.next;
      }
      const updated = normalizeNavigationLocation(reconciledNext);
      const next = keepFocus ? updated : clearFocusOnRecordChange(prev, updated);
      navLocationRef.current = next;
      if (next.stage === 'browse' && activeModeRef.current === 'browse') {
        browseLocationRef.current = {
          ...next,
          stage: 'browse',
        };
      }
      setNavLocation(next);
      if (!summaryRef.current || typeof window.teka.navigationCommit !== 'function') return;
      const epoch = ++navEpochRef.current;
      const isCoalesced = options?.coalesceKey !== undefined;
      void enqueueNav(async () => {
        const status = await window.teka.navigationCommit(next, options);
        if (epoch !== navEpochRef.current) return;
        setNavStatus({ canBack: status.canBack, canForward: status.canForward });
        if (!isCoalesced && status.present) {
          const normalized = normalizeNavigationLocation(status.present);
          navLocationRef.current = normalized;
          setNavLocation(normalized);
        }
      });
    },
    [enqueueNav],
  );

  const flushNavigation = useCallback(() => {
    if (!summaryRef.current || typeof window.teka.navigationFlush !== 'function') return;
    const epoch = ++navEpochRef.current;
    void enqueueNav(async () => {
      const status = await window.teka.navigationFlush();
      if (epoch !== navEpochRef.current) return;
      setNavStatus({ canBack: status.canBack, canForward: status.canForward });
    });
  }, [enqueueNav]);

  const stepNavigation = useCallback(
    (direction: 'back' | 'forward') => {
      const fn =
        direction === 'back' ? window.teka.navigationBack : window.teka.navigationForward;
      if (!summaryRef.current || typeof fn !== 'function') return;
      const navRefusal = shouldRefuseNavigationForDirtyDraft(detailsDirtyRef.current);
      if (navRefusal) {
        setDirtyDraftNotice(navRefusal);
        return;
      }
      const epoch = ++navEpochRef.current;
      void enqueueNav(async () => {
        const status = await fn();
        if (epoch !== navEpochRef.current) return;
        setNavStatus({ canBack: status.canBack, canForward: status.canForward });
        if (status.present) {
          const normalized = normalizeNavigationLocation(status.present);
          searchByCategoryRef.current = {
            ...searchByCategoryRef.current,
            [normalized.viewMode]: normalized.filters.search,
          };
          navLocationRef.current = normalized;
          setNavLocation(normalized);
          if (normalized.stage === 'browse' || normalized.stage === 'ingest') {
            if (normalized.stage === 'ingest') setIngestMounted(true);
            activeModeRef.current = normalized.stage;
            setActiveMode(normalized.stage);
          }
        }
      });
    },
    [enqueueNav],
  );

  const handleNavigateBack = useCallback(() => stepNavigation('back'), [stepNavigation]);
  const handleNavigateForward = useCallback(() => stepNavigation('forward'), [stepNavigation]);

  const handleModeChange = useCallback(
    (nextMode: ModeId) => {
      if (!canSwitchStage(needsFirstRunIdentityRef.current)) return;
      const modeDef = modeRegistry.get(nextMode);
      if (!modeDef) return;
      if (modeDef.requiresLinkedVault && !vaultLinkedRef.current) {
        setHistoryNotice(
          modeDef.unlinkedMessage ?? 'This view is available again when the vault folder is back.',
        );
        return;
      }
      if (nextMode === activeModeRef.current) return;
      commitFocusedField();
      if (activeModeRef.current === 'browse') {
        browseLocationRef.current = {
          ...navLocationRef.current,
          stage: 'browse',
          selection: {
            ...navLocationRef.current.selection,
            loupeShotKey: null,
          },
        };
      }
      if (nextMode === 'ingest') {
        setIngestMounted(true);
        activeModeRef.current = 'ingest';
        setActiveMode('ingest');
        commitNavigation((prev) => ({
          ...prev,
          stage: 'ingest',
          selection: {
            ...prev.selection,
            loupeShotKey: null,
          },
        }));
        return;
      }
      if (nextMode === 'browse') {
        const restored: NavigationLocation = {
          ...browseLocationRef.current,
          stage: 'browse',
        };
        activeModeRef.current = 'browse';
        setActiveMode('browse');
        commitNavigation(() => restored, undefined, true);
        return;
      }
      activeModeRef.current = nextMode;
      setActiveMode(nextMode);
    },
    [commitNavigation],
  );

  // Exhibitions are a curator's or gallerist's own record, so the view exists only for one, in their
  // own vault.
  const showExhibitions = isKeeperRole(userProfile.role) && !vaultState.viewingArchiveId;
  const isGallerist = userProfile.role === 'gallerist';
  useEffect(() => {
    if (!showExhibitions) return;
    const unregister = modeRegistry.register({
      ...EXHIBITIONS_MODE,
      ...(isGallerist ? { label: 'My exhibitions' } : {}),
      component: (context) => (
        <ExhibitionsView
          // Nothing read or typed is carried into another vault.
          key={context.activeVaultId}
          {...context}
          drafts={exhibitionDrafts}
        />
      ),
    });
    return () => {
      unregister();
      if (activeModeRef.current === EXHIBITIONS_MODE.id) handleModeChange('browse');
    };
  }, [showExhibitions, isGallerist, exhibitionDrafts, handleModeChange]);

  const showGallery = isGallerist && !vaultState.viewingArchiveId;
  useEffect(() => {
    if (!showGallery) return;
    const unregister = modeRegistry.register({
      ...GALLERY_MODE,
      component: (context) => (
        <GalleryView
          // Nothing read or typed is carried into another vault.
          key={context.activeVaultId}
          {...context}
          drafts={venueDrafts}
          positionDrafts={positionDrafts}
        />
      ),
    });
    return () => {
      unregister();
      if (activeModeRef.current === GALLERY_MODE.id) handleModeChange('browse');
    };
  }, [showGallery, venueDrafts, positionDrafts, handleModeChange]);

  // The curator's start view lists their own exhibitions and the archives they look into.
  const showCuratorStart = userProfile.role === 'curator' && !vaultState.viewingArchiveId;
  useEffect(() => {
    if (!showCuratorStart && activeModeRef.current === CURATOR_START_MODE_ID) {
      handleModeChange('browse');
    }
  }, [showCuratorStart, handleModeChange]);

  // A gallerist starts on Gallery and a curator on their start view, each time a vault of their
  // own is opened.
  const startedOpenSeqRef = useRef(0);
  useEffect(() => {
    if (startedOpenSeqRef.current === vaultOpenSeq || needsFirstRunIdentity) return;
    startedOpenSeqRef.current = vaultOpenSeq;
    if (showGallery) handleModeChange(GALLERY_MODE.id);
    else if (showCuratorStart) {
      // Not a registered mode, so the top bar gets no button for it.
      activeModeRef.current = CURATOR_START_MODE_ID;
      setActiveMode(CURATOR_START_MODE_ID);
    }
  }, [vaultOpenSeq, needsFirstRunIdentity, showGallery, showCuratorStart, handleModeChange]);

  const openExhibitionFromStart = (target: ExhibitionView | null) => {
    openExhibitionDraft(exhibitionDrafts, vaultState.activeVaultId ?? '', target);
    handleModeChange(EXHIBITIONS_MODE.id);
  };

  const handleStageChange = useCallback(
    (nextStage: AppStage) => {
      handleModeChange(nextStage);
    },
    [handleModeChange],
  );

  const handleHome = useCallback(async (): Promise<boolean> => {
    if (needsFirstRunIdentityRef.current || homeInFlightRef.current) return false;
    homeInFlightRef.current = true;
    try {
      commitFocusedField();
      if (activeModeRef.current === 'browse' && pendingSaveFlusherRef.current) {
        const savedOk = await pendingSaveFlusherRef.current();
        if (!savedOk) return false;
      }
      const homeLocation = createDefaultNavigationLocation();
      browseLocationRef.current = homeLocation;
      updateSelectedShotKeys([]);
      const homeMode = showCuratorStart ? CURATOR_START_MODE_ID : 'browse';
      activeModeRef.current = homeMode;
      setActiveMode(homeMode);
      commitNavigation(() => homeLocation, undefined, false, true);
      setScrollToTopSeq((n) => n + 1);
      return true;
    } finally {
      homeInFlightRef.current = false;
    }
  }, [commitNavigation, showCuratorStart, updateSelectedShotKeys]);

  const handleOpenLoupe = useCallback(
    (shotKey: string) => {
      commitNavigation((prev) => ({
        ...prev,
        selection: {
          ...prev.selection,
          loupeShotKey: shotKey,
        },
      }));
    },
    [commitNavigation],
  );

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (summaryRef.current && typeof window.teka.navigationFlush === 'function') {
        void window.teka.navigationFlush();
      }
      commitFocusedField();
      const unsaved = describeUnsavedWork({
        shotTitles: detailsDrafts.shots.unsaved().map((entry) => entry.draft.title),
        renamedTitles: detailsDrafts.renames.unsaved().map((entry) => entry.shownTitle),
        batch: detailsDrafts.batch.unsaved().length > 0,
        eventTitles: eventDrafts.unsaved().map((entry) => entry.eventTitle),
        settings: settingsDrafts.unsaved().length > 0,
        venueNames: venueDrafts
          .unsaved()
          .filter(isVenueDraftUnsaved)
          .map((draft) => draft.details.public.name),
        personNames: personDrafts
          .unsaved()
          .filter(isPersonDraftUnsaved)
          .map((draft) => draft.details.public.name),
        galleryPosition: positionDrafts.unsaved().length > 0,
        profile: profileDrafts.unsaved().some(isProfileDraftUnsaved),
        portfolioIntro: introDrafts.unsaved().some(isIntroDraftUnsaved),
        versionNames: versionNameDrafts
          .unsaved()
          .filter(isVersionNameUnsaved)
          .map((draft) => draft.saved),
        exhibitionTitles: exhibitionDrafts
          .unsaved()
          .filter((draft) => draft.dirty)
          .map((draft) => draft.details.title),
      });
      if (!unsaved) return;
      // The window stays for now; the main process asks "Keep editing / Discard" (main.ts).
      e.preventDefault();
      setHistoryNotice(unsaved);
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [
    detailsDrafts,
    eventDrafts,
    settingsDrafts,
    venueDrafts,
    personDrafts,
    profileDrafts,
    introDrafts,
    versionNameDrafts,
    positionDrafts,
    exhibitionDrafts,
  ]);

  // Finishing an interrupted write needs the vault folder, so finding the folder comes first.
  const offeredRecovery = vaultLinked ? pendingRecovery : [];
  const isModalOrGateOpen =
    startup !== 'app' ||
    showExportModal ||
    copyToVaultRequest !== null ||
    documentsArchiveId !== null ||
    showSettings ||
    showShortcuts ||
    needsFirstRunIdentity ||
    pendingVaultCopy !== null ||
    pendingNewVaultPath !== null ||
    offeredRecovery.length > 0;
  const modalOpenRef = useRef<boolean>(false);
  modalOpenRef.current = isModalOrGateOpen;
  const handleNavigateBackRef = useRef(handleNavigateBack);
  handleNavigateBackRef.current = handleNavigateBack;
  const handleNavigateForwardRef = useRef(handleNavigateForward);
  handleNavigateForwardRef.current = handleNavigateForward;

  useEffect(() => {
    const handleNavShortcut = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (isEditableEventTarget(e.target)) return;
      if (modalOpenRef.current || hasOpenDialog()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'ArrowLeft') handleNavigateBackRef.current();
      else handleNavigateForwardRef.current();
    };
    window.addEventListener('keydown', handleNavShortcut, true);
    return () => window.removeEventListener('keydown', handleNavShortcut, true);
  }, []);

  useEffect(() => attachEscapeBlurListener(window), []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const activeVault = useMemo(
    () =>
      vaultState.activeVaultId
        ? vaultState.vaults.find((v) => v.id === vaultState.activeVaultId) ?? null
        : null,
    [vaultState],
  );

  const activeVaultRawPath = useMemo(
    () => resolveActiveVaultRawPath(summary, vaultState),
    [summary, vaultState],
  );

  // The accent colour belongs to the vault, so it is read again whenever another one is open, and
  // when Settings opens, in case it was changed on another computer.
  const [accent, setAccent] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve(window.teka.getVaultAccent?.())
      .catch(() => null)
      .then((stored) => {
        if (!cancelled) setAccent(stored ?? null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeVaultRawPath, vaultState.activeVaultId, vaultIdentityStatus, showSettings]);

  useEffect(() => applyAccent(document.documentElement, accent, theme), [accent, theme]);

  const handleAccentChange = useCallback(
    async (next: string | null) => {
      setAccent(await window.teka.saveVaultAccent(next, vaultState.activeVaultId));
    },
    [vaultState.activeVaultId],
  );

  // D-133 Q-5: the Browse top bar carries only the stop state — the artist who exported weeks later
  // must see that TEKA is waiting without opening Import. Every other stage stays inside Import.
  useEffect(() => {
    const archiveRoot = activeVaultRawPath;
    if (!archiveRoot) {
      setResumableImports([]);
      return;
    }
    const importsRoot = `${archiveRoot.replace(/[\\/]+$/, '')}/imports`;
    let cancelled = false;
    void window.teka
      .listResumableImports(importsRoot, 'awaiting-edits')
      .then((reply) => {
        if (cancelled || isImportRefusal(reply)) return;
        setResumableImports(reply.data);
      })
      .catch(() => {
        // Offering a resume is optional; never block Browse on the read.
      });
    return () => {
      cancelled = true;
    };
  }, [activeVaultRawPath, stage]);

  useEffect(() => {
    void window.teka.getUserProfile().then((profile) => {
      setUserProfile(profile);
    });
    void window.teka.getVaultState().then((vs) => {
      setVaultState(vs);
    });
    void window.teka.getAppSettings().then((settings) => {
      if (settings.systemLocale || settings.systemDate) {
        setActiveSystemLocale(settings.systemLocale, settings.systemDate?.customFormat);
      }
      if (getActiveDateFormat() === 'system' && settings.dateFormat) {
        setActiveDateFormat(settings.dateFormat);
      }
      const clamped = clampGridColumns(settings.gridColumns);
      setAppSettings(settings);
      gridColumnsRef.current = clamped;
      setGridColumns(clamped);
    });
  }, []);

  const applyGridColumns = useCallback((next: number) => {
    const clamped = clampGridColumns(next);
    if (clamped === gridColumnsRef.current) return;
    gridColumnsRef.current = clamped;
    setGridColumns(clamped);
    densitySaveQueueRef.current = densitySaveQueueRef.current.then(async () => {
      const latest = await window.teka.getAppSettings();
      const saved = await window.teka.saveAppSettings({ ...latest, gridColumns: clamped });
      setAppSettings(saved);
    });
  }, []);

  const persistTheme = useCallback((next: Theme) => {
    // The same queue as grid zoom: both rewrite the whole settings, so they take turns.
    densitySaveQueueRef.current = densitySaveQueueRef.current
      .then(async () => setAppSettings(await saveTheme(next, window.teka)))
      .catch(() => {
        // The window already shows the new theme; only remembering it failed.
      });
  }, []);

  const handleToggleTheme = useCallback(() => {
    const next: Theme = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    persistTheme(next);
  }, [theme, persistTheme]);

  const handleAdjustGridColumns = useCallback(
    (delta: number) => {
      applyGridColumns(
        gridColumnsForZoom(gridColumnsRef.current, delta < 0 ? 'in' : 'out'),
      );
    },
    [applyGridColumns],
  );

  const handleResetGridColumns = useCallback(() => {
    applyGridColumns(GRID_COLUMNS_DEFAULT);
  }, [applyGridColumns]);

  const effectiveArtworkFilter = useMemo<ArtworkFilter>(
    () => ({
      ...artworkFilter,
      search: viewMode === 'artworks' ? search.trim() || undefined : undefined,
    }),
    [artworkFilter, viewMode, search],
  );

  const effectiveEventFilter = useMemo<EventFilter>(
    () => ({
      ...eventFilter,
      search: viewMode === 'events' ? search.trim() || undefined : undefined,
    }),
    [eventFilter, viewMode, search],
  );

  const effectiveVenueFilter = useMemo<VenueFilter>(
    () => ({
      ...venueFilter,
      search: viewMode === 'venues' ? search.trim() || undefined : undefined,
    }),
    [venueFilter, viewMode, search],
  );

  const effectivePersonFilter = useMemo<PersonFilter>(
    () => ({
      ...personFilter,
      search: viewMode === 'people' ? search.trim() || undefined : undefined,
    }),
    [personFilter, viewMode, search],
  );

  const effectiveSelectedPersonKey = useMemo(
    () =>
      selectedPersonKey && people.some((p) => p.personKey === selectedPersonKey)
        ? selectedPersonKey
        : null,
    [selectedPersonKey, people],
  );

  const refreshArchiveViews = useCallback(async () => {
    const activeArtworkInvNo = navLocationRef.current.selection.artworkInvNo;
    const activeEventId = navLocationRef.current.selection.eventId;
    const [nextSummary, works, evs, vens, ppl, nextArtDetail, nextEventDetail, nextDisagreements] =
      await Promise.all([
        window.teka.getSummary(),
        window.teka.listArtworks(effectiveArtworkFilter),
        window.teka.listEvents(effectiveEventFilter),
        window.teka.listVenues(effectiveVenueFilter),
        window.teka.listPeople(effectivePersonFilter),
        activeArtworkInvNo
          ? window.teka.listArtworkDetail(activeArtworkInvNo)
          : Promise.resolve(null),
        activeEventId ? window.teka.listEventDetail(activeEventId) : Promise.resolve(null),
        typeof window.teka?.listDisagreements === 'function'
          ? window.teka.listDisagreements()
          : Promise.resolve([]),
      ]);
    if (nextSummary) {
      summaryRef.current = nextSummary;
      setSummary(nextSummary);
    }
    setArtworks(works);
    setEvents(evs);
    setVenues(vens);
    setPeople(ppl);
    setDisagreements(nextDisagreements);
    if (activeArtworkInvNo && navLocationRef.current.selection.artworkInvNo === activeArtworkInvNo) {
      setArtworkDetail(nextArtDetail);
    }
    if (activeEventId && navLocationRef.current.selection.eventId === activeEventId) {
      setEventDetail(nextEventDetail);
    }
  }, [effectiveArtworkFilter, effectiveEventFilter, effectiveVenueFilter, effectivePersonFilter]);

  useEffect(() => {
    if (!summary) return;
    void window.teka.listArtworks(effectiveArtworkFilter).then(setArtworks);
  }, [summary, effectiveArtworkFilter]);

  useEffect(() => {
    if (!summary) return;
    void window.teka.listEvents(effectiveEventFilter).then(setEvents);
  }, [summary, effectiveEventFilter]);

  useEffect(() => {
    if (!summary) return;
    void window.teka.listVenues(effectiveVenueFilter).then(setVenues);
  }, [summary, effectiveVenueFilter]);

  useEffect(() => {
    if (!summary) return;
    void window.teka.listPeople(effectivePersonFilter).then(setPeople);
  }, [summary, effectivePersonFilter]);

  useEffect(() => {
    if (!summary) {
      setDisagreements([]);
      return;
    }
    if (typeof window.teka?.listDisagreements !== 'function') {
      setDisagreements([]);
      return;
    }
    let active = true;
    void window.teka.listDisagreements().then((list) => {
      if (active) setDisagreements(list);
    });
    return () => {
      active = false;
    };
  }, [summary]);

  useEffect(() => {
    if (!summary || !selectedArtworkInvNo) {
      setArtworkDetail(null);
      return;
    }
    let active = true;
    void window.teka.listArtworkDetail(selectedArtworkInvNo).then((det) => {
      if (active) setArtworkDetail(det);
    });
    return () => {
      active = false;
    };
  }, [summary, selectedArtworkInvNo, artworks]);

  useEffect(() => {
    if (!summary || !selectedEventId) {
      setEventDetail(null);
      return;
    }
    let active = true;
    void window.teka.listEventDetail(selectedEventId).then((det) => {
      if (active) setEventDetail(det);
    });
    return () => {
      active = false;
    };
  }, [summary, selectedEventId, events]);

  const refreshStacks = useCallback(async () => {
    if (!summary) return;
    const seq = ++stacksReqSeqRef.current;
    const wantsStandaloneList = viewMode === 'details_missing' || viewMode === 'other_files';
    if (wantsStandaloneList) {
      setStacksLoading(true);
      setStacksError(null);
    }
    try {
      const list = await window.teka.listStacks({
        viewMode,
        folderPathNfc: null,
        artworkInvNo: selectedArtworkInvNo,
        eventId: selectedEventId,
        search: wantsStandaloneList ? search : '',
        year,
        assetRole,
        missingJpegOnly,
        needsDetailsOnly: viewMode === 'details_missing' || needsDetailsOnly,
        cloudOnly: viewMode === 'other_files' ? cloudOnly : false,
      });
      if (seq !== stacksReqSeqRef.current) return;
      setStacks(list);
      setStacksError(null);
      return list;
    } catch (err) {
      if (seq !== stacksReqSeqRef.current) return;
      setStacksError(
        err instanceof Error
          ? err.message
          : 'Could not read files in this view. Try again.',
      );
      return undefined;
    } finally {
      if (seq === stacksReqSeqRef.current && wantsStandaloneList) {
        setStacksLoading(false);
      }
    }
  }, [
    summary,
    viewMode,
    selectedArtworkInvNo,
    selectedEventId,
    search,
    year,
    assetRole,
    missingJpegOnly,
    needsDetailsOnly,
    cloudOnly,
  ]);
  const stacksRef = useRef(stacks);
  stacksRef.current = stacks;

  const applyOpenedVault = useCallback(
    async (
      nextSummary: ArchiveSummary,
      nextVaultState: VaultState,
      options?: {
        showHistoryClearedNotice?: boolean;
        notice?: string;
        identityStatus?: VaultIdentityStatus;
        /** The same vault at another folder: the view and unsaved changes stay as they are. */
        keepPlace?: boolean;
      },
    ) => {
      setStartup('app');
      const epoch = ++navEpochRef.current;
      const unsavedChanges = detailsDirtyRef.current;
      resetMetadataHistoryState();
      if (options?.keepPlace) detailsDirtyRef.current = unsavedChanges;
      setVaultLink(LINKED_VAULT_STATUS);
      // It may have opened with the last complete view, because a folder in it could not be read.
      void window.teka.getVaultLinkStatus?.().then(setVaultLink, () => undefined);
      resetVaultRenderCaches();
      externalChangeQueueRef.current?.clear();
      // Track the actually-open vault so the reopen effect never re-fires for it.
      summaryRef.current = nextSummary;
      openedPathRef.current = nextSummary.archiveRootNfc;
      setSummary(nextSummary);
      setVaultState(nextVaultState);
      if (options?.identityStatus) {
        setVaultIdentityStatus(options.identityStatus);
        setUserProfile(options.identityStatus.profile);
        if (options.identityStatus.needsFirstRunIdentity) {
          setShowSettings(false);
          setShowExportModal(false);
          setCopyToVaultRequest(null);
        }
      } else {
        setVaultIdentityStatus(null);
        void window.teka.getUserProfile().then(setUserProfile);
      }
      const initial = options?.keepPlace
        ? navLocationRef.current
        : createDefaultNavigationLocation();
      if (!options?.keepPlace) {
        resetCategorySearches();
        setArtworkDetail(null);
        setEventDetail(null);
        updateSelectedShotKeys([]);
        setIngestMounted(false);
        setModeStateById({});
        activeModeRef.current = 'browse';
        setActiveMode('browse');
        browseLocationRef.current = initial;
        setVaultOpenSeq((n) => n + 1);
      }
      navLocationRef.current = initial;
      setNavLocation(initial);
      setNavStatus({ canBack: false, canForward: false });
      setHistoryNotice(
        options?.notice ??
          (options?.showHistoryClearedNotice ? VAULT_SWITCH_HISTORY_NOTICE : null),
      );

      const [works, evs, vens, ppl] = await Promise.all([
        window.teka.listArtworks({}),
        window.teka.listEvents({}),
        window.teka.listVenues({}),
        window.teka.listPeople({}),
      ]);
      setArtworks(works);
      setEvents(evs);
      setVenues(vens);
      setPeople(ppl);

      if (typeof window.teka.navigationCommit === 'function') {
        void enqueueNav(async () => {
          const status = await window.teka.navigationCommit(initial);
          if (epoch !== navEpochRef.current) return;
          setNavStatus({ canBack: status.canBack, canForward: status.canForward });
          if (status.present) {
            navLocationRef.current = status.present;
            setNavLocation(status.present);
          }
        });
      }

      const pending = await window.teka.listPendingRecoveryTransactions();
      setPendingRecovery(pending);
      await refreshMetadataHistoryStatus();
    },
    [enqueueNav, refreshMetadataHistoryStatus, resetCategorySearches, resetMetadataHistoryState, updateSelectedShotKeys],
  );

  const openVaultAtPath = useCallback(
    async (
      folderPath: string,
      replaceExisting = false,
      options?: {
        announceHistoryCleared?: boolean;
        requireVault?: boolean;
        copy?: AddVaultInput['copy'];
        keepPlace?: boolean;
      },
    ) => {
      setLoading(true);
      setErrorMessage(null);
      try {
        const res = await window.teka.addVault({
          path: folderPath,
          replaceExisting,
          ...(options?.requireVault ? { requireVault: true } : {}),
          ...(options?.copy ? { copy: options.copy } : {}),
        });
        await applyOpenedVault(res.summary, res.state, {
          showHistoryClearedNotice: options?.announceHistoryCleared,
          notice: relocationNotice(res) ?? undefined,
          identityStatus: res.identityStatus,
          keepPlace: options?.keepPlace,
        });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to open vault');
      } finally {
        setLoading(false);
      }
    },
    [applyOpenedVault],
  );

  /** A refusal goes back to the questions; once the vault exists, any trouble belongs to the app. */
  const handleCreateVault = useCallback(
    async (input: CreateVaultInput): Promise<CreateVaultResult> => {
      setErrorMessage(null);
      const res = await window.teka.createVault(input);
      if (res.ok) {
        try {
          await applyOpenedVault(res.summary, res.state, { identityStatus: res.identityStatus });
        } catch (err) {
          setErrorMessage(err instanceof Error ? err.message : 'Failed to open vault');
        }
      }
      return res;
    },
    [applyOpenedVault],
  );

  const handleSaveVaultName = useCallback(
    async (input: SaveVaultNameInput): Promise<SaveVaultNameResult> => {
      const res = await window.teka.saveVaultName(input);
      if (!res.ok) return res;
      if (res.folder !== 'renamed') {
        setVaultState(res.state);
        if (res.identityStatus) {
          setVaultIdentityStatus(res.identityStatus);
          setUserProfile(res.identityStatus.profile);
        }
        return res;
      }
      // Every open view was read from the old path.
      setShowSettings(false);
      try {
        await applyOpenedVault(res.summary, res.state, {
          identityStatus: res.identityStatus,
          notice: relocationNotice(res) ?? undefined,
        });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to open vault');
      }
      return res;
    },
    [applyOpenedVault],
  );

  /** A vault can go missing at any time, so the list is read again whenever it is about to be shown. */
  const refreshVaultState = useCallback(async () => {
    try {
      setVaultState(await window.teka.getVaultState());
    } catch {
      // The list as last read stays.
    }
  }, []);
  useEffect(() => {
    if (showSettings) void refreshVaultState();
  }, [showSettings, refreshVaultState]);
  useEffect(() => {
    if (activeMode === CURATOR_START_MODE_ID) void refreshVaultState();
  }, [activeMode, refreshVaultState]);

  const handleSwitchVault = useCallback(
    async (vaultId: string) => {
      setLoading(true);
      setErrorMessage(null);
      try {
        const res = await window.teka.switchVault(vaultId);
        await applyOpenedVault(res.summary, res.state, {
          showHistoryClearedNotice: true,
          identityStatus: res.identityStatus,
        });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to switch vault');
        await refreshVaultState();
      } finally {
        setLoading(false);
      }
    },
    [applyOpenedVault, refreshVaultState],
  );

  const handleOpenArchive = useCallback(
    async (archiveId: string) => {
      setLoading(true);
      setErrorMessage(null);
      try {
        const res = await window.teka.openLinkedArchive(archiveId);
        await applyOpenedVault(res.summary, res.state, { identityStatus: res.identityStatus });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'TEKA could not open that archive.');
        await refreshVaultState();
      } finally {
        setLoading(false);
      }
    },
    [applyOpenedVault, refreshVaultState],
  );

  const handleLinkArchive = useCallback(async () => {
    setErrorMessage(null);
    try {
      const folder = await window.teka.pickArchiveFolder();
      if (folder) setVaultState(await window.teka.linkArtistVault({ path: folder }));
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'TEKA could not link that folder.');
    }
  }, []);

  const handleUnlinkArchive = useCallback(async (archiveId: string) => {
    setErrorMessage(null);
    try {
      setVaultState(await window.teka.unlinkArchive(archiveId));
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'TEKA could not remove that link.');
    }
  }, []);

  const handleUpdateVault = useCallback(
    async (vaultId: string, patch: { label?: string; artistName?: string | null }) => {
      const nextState = await window.teka.updateVault(vaultId, patch);
      setVaultState(nextState);
    },
    [],
  );

  const handleRemoveVault = useCallback(
    async (vaultId: string) => {
      setLoading(true);
      setErrorMessage(null);
      try {
        const res = await window.teka.removeVault(vaultId);
        setVaultState(res.state);
        if (res.summary) {
          await applyOpenedVault(res.summary, res.state, {
            showHistoryClearedNotice: true,
            identityStatus: res.identityStatus,
          });
        } else {
          navEpochRef.current += 1;
          resetMetadataHistoryState();
          resetVaultRenderCaches();
          externalChangeQueueRef.current?.clear();
          summaryRef.current = null;
          openedPathRef.current = null;
          setSummary(null);
          setVaultIdentityStatus(null);
          setStacks([]);
          setArtworks([]);
          setEvents([]);
          setVenues([]);
          setPeople([]);
          setArtworkDetail(null);
          setEventDetail(null);
          updateSelectedShotKeys([]);
          resetCategorySearches();
          const initial = createDefaultNavigationLocation();
          navLocationRef.current = initial;
          setNavLocation(initial);
          browseLocationRef.current = initial;
          setIngestMounted(false);
          setModeStateById({});
          activeModeRef.current = 'browse';
          setActiveMode('browse');
          setNavStatus({ canBack: false, canForward: false });
          setHistoryNotice(null);
        }
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to remove vault');
      } finally {
        setLoading(false);
      }
    },
    [applyOpenedVault, resetCategorySearches, resetMetadataHistoryState, updateSelectedShotKeys],
  );

  const lookForVault = useCallback(async (vaultId: string) => {
    setFoundVaultPaths(await window.teka.findVault(vaultId).catch(() => []));
  }, []);

  useEffect(() => {
    const settleStartup = (phase: StartupPhase) =>
      setStartup((prev) => (prev === 'checking' ? phase : prev));
    void (async () => {
      const lastPath = await window.teka.getLastArchivePath();
      if (!lastPath) {
        const state = await window.teka.getVaultState();
        const phase = resolveStartupPhase(lastPath, state);
        if (phase === 'locate' && state.activeVaultId) {
          setVaultState(state);
          await lookForVault(state.activeVaultId);
        }
        settleStartup(phase);
        return;
      }
      settleStartup('app');
      // getLastArchivePath returns the RAW picked path; the summary carries the NFC form.
      const lastPathNfc = lastPath.normalize('NFC');
      if (openedPathRef.current === lastPathNfc) return;
      openedPathRef.current = lastPathNfc;
      void openVaultAtPath(lastPath, false, { announceHistoryCleared: false });
    })().catch(() => settleStartup('app'));
  }, [openVaultAtPath, lookForVault]);

  /** From the questions for a new vault. The folder may be back by now, so it is looked for again. */
  const handleBackToLocate = async (vaultId: string) => {
    setErrorMessage(null);
    setStartup('locate');
    await lookForVault(vaultId);
  };

  useEffect(() => {
    void refreshStacks();
  }, [refreshStacks]);

  /** Opens a folder the user pointed at. The id inside it says whether TEKA knows the vault, not its path. */
  const openChosenFolder = async (
    folderPath: string,
    options?: { requireVault?: boolean; createHere?: boolean },
  ) => {
    setErrorMessage(null);
    let check: VaultFolderCheck;
    try {
      check = await window.teka.checkVaultFolder(folderPath);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to open vault');
      return;
    }
    if (check.status === 'copy' && check.vault) {
      setPendingVaultCopy({ original: check.vault, copyPath: folderPath });
      return;
    }
    if (check.status === 'not-a-vault' && options?.requireVault) {
      setErrorMessage(`This folder is not a TEKA vault. Nothing was changed: ${folderPath}`);
      return;
    }
    if (check.status === 'not-a-vault' && !options?.createHere) {
      setPendingNewVaultPath(folderPath);
      return;
    }
    await openVaultAtPath(folderPath, false, {
      announceHistoryCleared: openedPathRef.current !== null,
      requireVault: options?.requireVault,
    });
  };

  const handlePickAndAddVault = async () => {
    const picked = await window.teka.pickArchiveFolder();
    if (picked) await openChosenFolder(picked);
  };

  /** The questions for a new vault, asked over the open one; that one stays open until they are answered. */
  const handleStartNewVault = () => {
    commitFocusedField();
    setErrorMessage(null);
    setShowSettings(false);
    setStartup('onboarding');
  };

  const handleLocateVault = async () => {
    const picked = await window.teka.pickArchiveFolder();
    if (picked) await openChosenFolder(picked, { requireVault: true });
  };

  /** The open vault, found at another folder. The user pointed at it, so it is not asked about again. */
  const relocateOpenVault = (folderPath: string) =>
    openVaultAtPath(folderPath, false, { requireVault: true, copy: 'use-this', keepPlace: true });

  /** From the banner only this vault is looked for; another one is opened from the vault list. */
  const handleLocateOpenVault = async () => {
    const picked = await window.teka.pickArchiveFolder();
    if (!picked) return;
    try {
      const check = await window.teka.checkVaultFolder(picked);
      if (!check.vault || check.vault.id !== vaultState.activeVaultId) {
        const name = activeVault ? `“${activeVault.label}”` : 'that is open';
        setErrorMessage(`This folder is not the vault ${name}. Nothing was changed: ${picked}`);
        return;
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to open vault');
      return;
    }
    await relocateOpenVault(picked);
  };

  const answerVaultLink = async (answer: () => Promise<VaultLinkStatus>) => {
    setErrorMessage(null);
    try {
      setVaultLink(await answer());
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'The vault folder could not be used');
    }
  };

  const handleRescan = useCallback(async () => {
    if (!vaultLinkedRef.current) {
      // Nothing to read; looking again is what helps, and a folder that is back continues by itself.
      await window.teka.checkVaultLink().catch(() => undefined);
      return;
    }
    setLoading(true);
    try {
      await performArchiveRescan(
        () => window.teka.rescanArchive(),
        async (nextSummary) => {
          summaryRef.current = nextSummary;
          setSummary(nextSummary);
          await refreshArchiveViews();
          await refreshStacks();
          await refreshMetadataHistoryStatus();
          if (typeof window.teka.navigationStatus === 'function') {
            const epoch = navEpochRef.current;
            void enqueueNav(async () => {
              const status = await window.teka.navigationStatus();
              if (epoch === navEpochRef.current && status.present && !status.pendingCoalesced) {
                navLocationRef.current = status.present;
                setNavLocation(status.present);
                setNavStatus({ canBack: status.canBack, canForward: status.canForward });
              }
            });
          }
        },
      );
    } catch (err) {
      // When the vault folder is the reason, the banner says so.
      const link = await window.teka.getVaultLinkStatus?.().catch(() => null);
      if (!link || (link.state === 'ok' && link.scanProblem === null)) {
        setErrorMessage(err instanceof Error ? err.message : 'The vault could not be read.');
      }
    } finally {
      setLoading(false);
    }
  }, [refreshArchiveViews, refreshStacks, refreshMetadataHistoryStatus, enqueueNav]);

  useEffect(() => {
    if (typeof window.teka.onVaultLinkStatus !== 'function') return;
    return window.teka.onVaultLinkStatus((status) => {
      const isBack = status.state === 'ok' && !vaultLinkedRef.current;
      setVaultLink(status);
      if (!isBack) return;
      // A write that the missing folder interrupted can be finished or undone now.
      void window.teka.listPendingRecoveryTransactions().then(setPendingRecovery);
      void refreshMetadataHistoryStatus();
    });
  }, [refreshMetadataHistoryStatus]);

  useEffect(() => {
    const handleCategoryTabShortcut = (e: KeyboardEvent) => {
      const target = resolveGlobalCategoryTabShortcut({
        activeMode: activeModeRef.current,
        viewMode: viewModeRef.current,
        key: e.key,
        modifiers: {
          altKey: e.altKey,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
        },
        modalOpen: modalOpenRef.current || hasOpenDialog(),
      });
      if (!target) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (activeModeRef.current === 'ingest') {
        if (!canSwitchStage(needsFirstRunIdentityRef.current)) return;
        commitFocusedField();
        activeModeRef.current = 'browse';
        setActiveMode('browse');
        commitNavigation((prev) => ({
          ...prev,
          stage: 'browse',
          viewMode: target.viewMode,
          selection: {
            ...prev.selection,
            folderPathNfc: null,
            artworkInvNo: null,
            eventId: null,
            venueKey: null,
            personKey: null,
            loupeShotKey: null,
          },
          filters: {
            ...prev.filters,
            needsDetailsOnly: false,
            person: {},
          },
        }));
        return;
      }
      handleViewModeChangeRef.current(target.viewMode);
    };
    window.addEventListener('keydown', handleCategoryTabShortcut, true);
    return () => window.removeEventListener('keydown', handleCategoryTabShortcut, true);
  }, [commitNavigation]);

  useEffect(() => {
    return attachStageShortcutListener(window, {
      getNeedsFirstRunIdentity: () => needsFirstRunIdentityRef.current,
      getModalOpen: () => modalOpenRef.current,
      onSelectStage: handleModeChange,
      getModes: () => modeRegistry.list(),
    });
  }, [handleModeChange]);

  useEffect(() => {
    return attachGridZoomShortcutListener(window, {
      getModalOpen: () => modalOpenRef.current,
      onZoomIn: () => handleAdjustGridColumns(-1),
      onZoomOut: () => handleAdjustGridColumns(1),
      onReset: handleResetGridColumns,
    });
  }, [handleAdjustGridColumns, handleResetGridColumns]);

  const handleRescanRef = useRef(handleRescan);
  handleRescanRef.current = handleRescan;

  const externalChangeQueueRef = useRef<ExternalChangeQueue | null>(null);
  if (!externalChangeQueueRef.current) {
    externalChangeQueueRef.current = createExternalChangeQueue(stage, () => {
      void handleRescanRef.current();
    });
  }

  useEffect(() => {
    externalChangeQueueRef.current?.setStage(activeMode === 'browse' ? 'browse' : 'ingest');
  }, [activeMode]);

  useEffect(() => {
    if (typeof window.teka.onArchiveExternalChange !== 'function') return;
    return window.teka.onArchiveExternalChange(() => {
      externalChangeQueueRef.current?.notify();
    });
  }, []);

  const handleFocusShot = useCallback(
    (shotKey: string) => {
      commitNavigation((prev) => applyFocusShot(prev, shotKey));
    },
    [commitNavigation],
  );

  const handleToggleShotSelection = useCallback(
    (shotKey: string) => {
      const next = applyShotCheckboxToggle(
        {
          focusedShotKey: getFocusedShotKeyFromLocation(navLocationRef.current),
          selectedShotKeys: selectedShotKeysRef.current,
        },
        shotKey,
      );
      updateSelectedShotKeys(next.selectedShotKeys);
    },
    [updateSelectedShotKeys],
  );

  const handleClickShot = useCallback(
    (shotKey: string) => {
      const outcome = applyShotClick(
        {
          focusedShotKey: getFocusedShotKeyFromLocation(navLocationRef.current),
          selectedShotKeys: selectedShotKeysRef.current,
        },
        shotKey,
      );
      if (outcome.mode === 'toggle-selection') {
        updateSelectedShotKeys(outcome.state.selectedShotKeys);
        return;
      }
      commitNavigation((prev) => applyFocusShot(prev, outcome.state.focusedShotKey));
    },
    [commitNavigation, updateSelectedShotKeys],
  );

  const handleSaveMetadataCommand = useCallback(
    async (
      input: MetadataSaveCommandInput,
    ): Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number }>> => {
      historyBusyRef.current = true;
      setHistoryBusy(true);
      // Only the missing-details list loses a photo by saving it.
      const listedBefore = navLocationRef.current.filters.needsDetailsOnly
        ? stacksRef.current.map((s) => s.shotKey)
        : null;
      try {
        const res = await window.teka.saveMetadataCommand(input);
        if (res.ok) {
          setHistoryRefusal(null);
          setDirtyDraftNotice(null);
          detailsDirtyRef.current = false;
          await refreshArchiveViews();
          const listed = await refreshStacks();
          await refreshMetadataHistoryStatus();
          setRehydrateSeq((s) => s + 1);
          const focused = getFocusedShotKeyFromLocation(navLocationRef.current);
          if (listedBefore && listed && focused && input.items.some((i) => i.shotKey === focused)) {
            const after = listed.map((s) => s.shotKey);
            const next = nextShotAfterRemoval(listedBefore, after, focused);
            if (next) commitNavigation((prev) => applyFocusShot(prev, next));
          }
        } else {
          setHistoryRefusal(res);
          await refreshMetadataHistoryStatus();
        }
        return res;
      } finally {
        historyBusyRef.current = false;
        setHistoryBusy(false);
      }
    },
    [commitNavigation, refreshArchiveViews, refreshStacks, refreshMetadataHistoryStatus],
  );

  /**
   * Why the event cannot be saved yet: typed changes to one of its photos would later write old event
   * details back, and the photo on screen is read again after a save. Null when nothing is in the way.
   */
  const findDraftBlockingEvent = useCallback(
    async (eventId: string): Promise<string | null> => {
      const unsaved = unsavedShotKeys(detailsDrafts, summaryRef.current?.archiveHash ?? null);
      if (unsaved.length > 0) {
        const detail = await window.teka.listEventDetail(eventId).catch(() => null);
        const named = describeDraftsBlockingEvent(detail, eventId, unsaved);
        if (named) return named;
      }
      return photoPanelShownRef.current && detailsDirtyRef.current ? DIRTY_DRAFT_EVENT_MESSAGE : null;
    },
    [detailsDrafts],
  );

  const handleCorrectEvent = useCallback(
    async (eventId: string, correction: EventCorrection): Promise<CorrectEventReply> => {
      if (historyBusyRef.current) {
        return { ok: false, message: 'TEKA is still saving. Try again in a moment.', files: [] };
      }
      historyBusyRef.current = true;
      setHistoryBusy(true);
      try {
        const blocked = await findDraftBlockingEvent(eventId);
        if (blocked) return { ok: false, message: blocked, files: [] };
        const reply = await window.teka.correctEvent(eventId, correction).catch(
          (): CorrectEventReply => ({
            ok: false,
            message: 'The event could not be saved. Check that the vault folder is available and try again.',
            files: [],
          }),
        );
        if (!reply.ok) return reply;
        setHistoryRefusal(null);
        // A guessed event gets its permanent id now; the page open on it follows.
        if (reply.eventId !== eventId) confirmedEventIdsRef.current.set(reply.eventId, eventId);
        const moved =
          reply.eventId !== eventId && navLocationRef.current.selection.eventId === eventId;
        if (moved) {
          commitNavigation((prev) => ({
            ...prev,
            selection: { ...prev.selection, eventId: reply.eventId },
          }), undefined, true);
        }
        try {
          await refreshArchiveViews();
          // After a move this closure still asks for the old event; the new location loads its own photos.
          if (!moved) await refreshStacks();
        } catch {
          setErrorMessage('The event is saved, but the view could not be refreshed. Rescan the vault to see it.');
        }
        await refreshMetadataHistoryStatus();
        setRehydrateSeq((s) => s + 1);
        return reply;
      } finally {
        historyBusyRef.current = false;
        setHistoryBusy(false);
      }
    },
    [
      commitNavigation,
      findDraftBlockingEvent,
      refreshArchiveViews,
      refreshStacks,
      refreshMetadataHistoryStatus,
    ],
  );

  /** Opens the event's page with its details in the panel, ready to type in. */
  const handleEditEvent = useCallback(
    (eventId: string) => {
      updateSelectedShotKeys([]);
      commitNavigation((prev) => ({
        ...prev,
        viewMode: 'events',
        selection: {
          ...prev.selection,
          eventId,
          artworkInvNo: null,
          folderPathNfc: null,
          loupeShotKey: null,
          shotKeys: [],
        },
      }));
      setFocusEventTitle(true);
    },
    [commitNavigation, updateSelectedShotKeys],
  );
  const handleEventTitleFocused = useCallback(() => setFocusEventTitle(false), []);

  const handleCorrectEventFromNotice = useCallback(
    (eventId: string, correction: EventCorrection) => {
      setErrorMessage(null);
      void handleCorrectEvent(eventId, correction).then((reply) => {
        if (!reply.ok) setErrorMessage([reply.message, reply.files.join(', ')].filter(Boolean).join(' '));
      });
    },
    [handleCorrectEvent],
  );

  const handleSaveStackMetadata = useCallback(
    async (shotKey: string, metadata: DualLayerMetadata) => {
      const res = await handleSaveMetadataCommand({ items: [{ shotKey, metadata }] });
      if (!res.ok) throw new Error(res.message);
    },
    [handleSaveMetadataCommand],
  );

  const handleBatchSaveMetadataCommand = useCallback(
    async (
      shotKeys: string[],
      patch: BatchMetadataPatch,
    ): Promise<MetadataHistoryResult<{ txId: string; updatedFiles: number; updatedStacks: number }>> => {
      historyBusyRef.current = true;
      setHistoryBusy(true);
      try {
        return await runBatchMetadataSaveCommand(shotKeys, patch, {
          batchSaveStackMetadata: (keys, p) => window.teka.batchSaveStackMetadata(keys, p),
          setHistoryRefusal,
          clearDirtyDraft: () => {
            setDirtyDraftNotice(null);
            detailsDirtyRef.current = false;
          },
          refreshArchiveViews,
          refreshStacks,
          refreshMetadataHistoryStatus,
          bumpRehydrateSeq: () => setRehydrateSeq((s) => s + 1),
        });
      } finally {
        historyBusyRef.current = false;
        setHistoryBusy(false);
      }
    },
    [refreshArchiveViews, refreshStacks, refreshMetadataHistoryStatus],
  );

  const handleBatchSaveMetadata = useCallback(
    async (shotKeys: string[], patch: BatchMetadataPatch) => {
      const res = await handleBatchSaveMetadataCommand(shotKeys, patch);
      if (!res.ok) throw new Error(res.message);
    },
    [handleBatchSaveMetadataCommand],
  );

  const handleReorderArtworkShots = useCallback(
    async (orderedShotKeys: string[]) => {
      await window.teka.reorderStacks(orderedShotKeys);
      await refreshArchiveViews();
      await refreshStacks();
      await refreshMetadataHistoryStatus();
    },
    [refreshArchiveViews, refreshStacks, refreshMetadataHistoryStatus],
  );

  const runMetadataHistoryStep = useCallback(
    async (
      direction: 'undo' | 'redo',
    ): Promise<MetadataHistoryResult<{ txId: string }> | null> => {
      if (historyBusyRef.current || !summaryRef.current) return null;
      if (detailsDirtyRef.current) {
        setDirtyDraftNotice(DIRTY_DRAFT_UNDO_MESSAGE);
        return null;
      }
      historyBusyRef.current = true;
      setHistoryBusy(true);
      const undoneTxId = metadataHistoryStatusRef.current.undoCommand?.txId;
      try {
        const res =
          direction === 'undo'
            ? await window.teka.undoMetadataSave()
            : await window.teka.redoMetadataSave();
        if (res.ok) {
          setHistoryRefusal(null);
          setDirtyDraftNotice(null);
          if (rightPanelRef.current === 'none') {
            setHistoryNotice(direction === 'undo' ? 'Undid last save.' : 'Redid save.');
          }
          // Undoing many files at once says so and offers Redo; it does not ask first (D-170).
          setLargeUndo(
            direction === 'undo' && res.data.fileOpsReversed > LARGE_UNDO_FILE_OPS
              ? { fileCount: res.data.fileOpsReversed, redoTxId: undoneTxId ?? res.data.txId }
              : null,
          );
          await refreshArchiveViews();
          await refreshStacks();
          const openId = navLocationRef.current.selection.eventId;
          if (openId && !(await window.teka.listEventDetail(openId))) {
            // Undoing the first save of a guessed event takes its permanent id away; Redo gives it back.
            const confirmed = confirmedEventIdsRef.current;
            // A guessed event can have had several ids; the newest is the one Redo gives back.
            const other =
              confirmed.get(openId) ??
              [...confirmed].reverse().find(([, guessed]) => guessed === openId)?.[0];
            const next = other && (await window.teka.listEventDetail(other)) ? other : null;
            commitNavigation(
              (prev) => ({ ...prev, selection: { ...prev.selection, eventId: next } }),
              undefined,
              next !== null,
            );
          }
          await refreshMetadataHistoryStatus();
          setRehydrateSeq((s) => s + 1);
        } else {
          setHistoryRefusal(res);
          await refreshMetadataHistoryStatus();
        }
        return res;
      } finally {
        historyBusyRef.current = false;
        setHistoryBusy(false);
      }
    },
    [commitNavigation, refreshArchiveViews, refreshStacks, refreshMetadataHistoryStatus],
  );

  const handleUndoMetadataSave = useCallback(
    () => runMetadataHistoryStep('undo'),
    [runMetadataHistoryStep],
  );

  const handleRedoMetadataSave = useCallback(
    () => runMetadataHistoryStep('redo'),
    [runMetadataHistoryStep],
  );

  const handleRetireMetadataHistoryCommand = useCallback(
    async (
      targetTxId: string,
      reason: MetadataRetirementReason,
    ): Promise<MetadataHistoryResult<{ retirementId: string; targetTxId: string }> | null> => {
      if (historyBusyRef.current || !summaryRef.current) return null;
      historyBusyRef.current = true;
      setHistoryBusy(true);
      try {
        const res = await window.teka.retireMetadataHistoryCommand(targetTxId, reason);
        if (res.ok) {
          setHistoryRefusal(null);
          await refreshMetadataHistoryStatus();
        } else {
          setHistoryRefusal(res);
          await refreshMetadataHistoryStatus();
        }
        return res;
      } finally {
        historyBusyRef.current = false;
        setHistoryBusy(false);
      }
    },
    [refreshMetadataHistoryStatus],
  );

  const handleUndoRef = useRef(handleUndoMetadataSave);
  handleUndoRef.current = handleUndoMetadataSave;
  const handleRedoRef = useRef(handleRedoMetadataSave);
  handleRedoRef.current = handleRedoMetadataSave;

  useEffect(() => {
    const handleHistoryShortcut = (e: KeyboardEvent) => {
      const decision = resolveMetadataHistoryShortcut({
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        hasOpenArchive: summaryRef.current !== null,
        stage: stageRef.current,
        isEditableTarget: isEditableEventTarget(e.target),
        modalOpen: modalOpenRef.current || hasOpenDialog(),
        busy: historyBusyRef.current || !vaultLinkedRef.current,
        isDirty: detailsDirtyRef.current,
        canUndo: metadataHistoryStatusRef.current.canUndo,
        canRedo: metadataHistoryStatusRef.current.canRedo,
        blockedReason: metadataHistoryStatusRef.current.blockedReason,
      });
      if (decision.action === 'ignore') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (decision.action === 'refuse_dirty') {
        setDirtyDraftNotice(decision.message);
        return;
      }
      if (decision.action === 'undo') {
        void handleUndoRef.current();
      } else {
        void handleRedoRef.current();
      }
    };
    window.addEventListener('keydown', handleHistoryShortcut, true);
    return () => window.removeEventListener('keydown', handleHistoryShortcut, true);
  }, []);

  const onDismissRefusal = useCallback(() => setHistoryRefusal(null), []);
  const onDismissDirtyNotice = useCallback(() => setDirtyDraftNotice(null), []);

  const metadataHistoryContextValue = useMemo<MetadataHistoryUiContext>(
    () => ({
      status: vaultLinked
        ? metadataHistoryStatus
        : { ...metadataHistoryStatus, canUndo: false, canRedo: false },
      busy: historyBusy,
      refusal: historyRefusal,
      dirtyDraftNotice,
      largeUndo,
      rehydrateSeq,
      onDismissRefusal,
      onDismissDirtyNotice,
      onDirtyChange: handleDirtyChange,
      drafts: detailsDrafts,
      onSaveMetadataCommand: handleSaveMetadataCommand,
      onBatchSaveStackMetadata: handleBatchSaveMetadataCommand,
      onUndoMetadataSave: handleUndoMetadataSave,
      onRedoMetadataSave: handleRedoMetadataSave,
      onRetireMetadataHistoryCommand: handleRetireMetadataHistoryCommand,
      registerPendingSaveFlusher,
    }),
    [
      vaultLinked,
      metadataHistoryStatus,
      historyBusy,
      historyRefusal,
      dirtyDraftNotice,
      largeUndo,
      rehydrateSeq,
      onDismissRefusal,
      onDismissDirtyNotice,
      handleDirtyChange,
      detailsDrafts,
      handleSaveMetadataCommand,
      handleBatchSaveMetadataCommand,
      handleUndoMetadataSave,
      handleRedoMetadataSave,
      handleRetireMetadataHistoryCommand,
      registerPendingSaveFlusher,
    ],
  );

  const knownStacks = useMemo(() => {
    const map = new Map<string, ImageStack>();
    for (const s of stacks) map.set(s.shotKey, s);
    if (artworkDetail) {
      for (const s of artworkDetail.artworkShots) map.set(s.shotKey, s);
      for (const s of artworkDetail.eventImages) map.set(s.shotKey, s);
      for (const s of artworkDetail.shotsByVariant.crop) map.set(s.shotKey, s);
      for (const s of artworkDetail.shotsByVariant.wall) map.set(s.shotKey, s);
      for (const s of artworkDetail.shotsByVariant.view) map.set(s.shotKey, s);
      for (const s of artworkDetail.shotsByVariant.detail) map.set(s.shotKey, s);
      for (const s of artworkDetail.shotsByVariant.angle) map.set(s.shotKey, s);
      for (const s of artworkDetail.shotsByVariant.verso) map.set(s.shotKey, s);
      for (const s of artworkDetail.shotsByVariant.other) map.set(s.shotKey, s);
    }
    if (eventDetail) {
      for (const s of eventDetail.views) map.set(s.shotKey, s);
      for (const item of eventDetail.artworks) {
        for (const s of item.shots) map.set(s.shotKey, s);
      }
      for (const s of eventDetail.texts) map.set(s.shotKey, s);
    }
    return Array.from(map.values());
  }, [stacks, artworkDetail, eventDetail]);

  const checkedStacks = useMemo(() => {
    if (selectedShotKeys.length === 0) return [];
    const byKey = new Map(knownStacks.map((s) => [s.shotKey, s]));
    return selectedShotKeys
      .map((key) => byKey.get(key))
      .filter((s): s is ImageStack => Boolean(s));
  }, [knownStacks, selectedShotKeys]);

  const panelShotKey = resolvePanelShotKey({
    stage,
    viewMode,
    artworkInvNo: selectedArtworkInvNo,
    artworkDetail,
    focusedShotKey,
  });

  const inspectorStacks = useMemo(() => {
    const keys = resolveInspectorShotKeys(panelShotKey, selectedShotKeys);
    if (keys.length === 0) return [];
    const set = new Set(keys);
    return knownStacks.filter((s) => set.has(s.shotKey));
  }, [knownStacks, panelShotKey, selectedShotKeys]);

  const activeSelectedShotKeys = useMemo(
    () => checkedStacks.map((s) => s.shotKey),
    [checkedStacks],
  );

  const visibleShotKeys = useMemo(() => {
    if (viewMode === 'artworks' && artworkDetail) {
      return listArtworkViewShots(artworkDetail).map((s) => s.shotKey);
    }
    if (viewMode === 'events' && eventDetail) {
      const keys = new Set<string>();
      for (const s of eventDetail.views) keys.add(s.shotKey);
      for (const item of eventDetail.artworks) {
        for (const s of item.shots) keys.add(s.shotKey);
      }
      for (const s of eventDetail.texts) keys.add(s.shotKey);
      return Array.from(keys);
    }
    return stacks.map((s) => s.shotKey);
  }, [viewMode, artworkDetail, eventDetail, stacks]);

  const rightPanel = resolveRightPanel({
    stage,
    viewMode,
    artworkInvNo: selectedArtworkInvNo,
    eventId: selectedEventId,
    checkedCount: checkedStacks.length,
    focusedShotKey,
    visibleShotKeys,
  });
  rightPanelRef.current = rightPanel;
  photoPanelShownRef.current = rightPanel === 'photo';
  // The same panel stays while a guessed event receives its permanent id, typed text included.
  const eventPanelKey = `${summary?.archiveHash ?? ''}:${
    selectedEventId ? (confirmedEventIdsRef.current.get(selectedEventId) ?? selectedEventId) : ''
  }`;

  const heading = useMemo(() => {
    if (!summary) return { title: 'Vault', subtitle: '' };
    const labels: Record<string, string> = {
      artworks: 'Artworks',
      events: 'Events',
      venues: 'Venues',
      people: 'People',
      details_missing: 'Details missing',
      other_files: 'Other files',
    };
    return {
      title: needsDetailsOnly ? 'Details missing' : (labels[viewMode] ?? 'Artworks'),
      subtitle: '',
    };
  }, [summary, viewMode, needsDetailsOnly]);

  const handleShowFolderInFileManager = useCallback(async (folderPathNfc: string) => {
    if (typeof window.teka.showFolderInFileManager !== 'function') return;
    try {
      const res = await window.teka.showFolderInFileManager(folderPathNfc);
      if (!res.ok) setErrorMessage(res.message);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'The file manager could not open this folder.',
      );
    }
  }, []);

  const openArtworkFromAnywhere = (invNo: string) => {
    activeModeRef.current = 'browse';
    setActiveMode('browse');
    commitNavigation((prev) => ({
      ...prev,
      stage: 'browse',
      viewMode: 'artworks',
      selection: {
        ...prev.selection,
        artworkInvNo: invNo,
        eventId: null,
        folderPathNfc: null,
      },
    }));
  };

  const openEventFromAnywhere = (eventId: string) => {
    commitNavigation((prev) => ({
      ...prev,
      viewMode: 'events',
      selection: {
        ...prev.selection,
        eventId,
        artworkInvNo: null,
        folderPathNfc: null,
      },
    }));
  };

  if (startup === 'checking') return <div className="h-screen w-screen bg-white" />;
  const vaultCopyDialog = pendingVaultCopy && (
    <VaultCopyDialog
      original={pendingVaultCopy.original}
      copyPath={pendingVaultCopy.copyPath}
      onCancel={() => setPendingVaultCopy(null)}
      onChoose={(copy) => {
        setPendingVaultCopy(null);
        void openVaultAtPath(pendingVaultCopy.copyPath, false, {
          announceHistoryCleared: openedPathRef.current !== null,
          copy,
        });
      }}
    />
  );
  const newVaultDialog = pendingNewVaultPath && (
    <NewVaultDialog
      folderPath={pendingNewVaultPath}
      onCancel={() => setPendingNewVaultPath(null)}
      onChooseAnother={() => {
        setPendingNewVaultPath(null);
        void handlePickAndAddVault();
      }}
      onCreate={() => {
        setPendingNewVaultPath(null);
        void openChosenFolder(pendingNewVaultPath, { createHere: true });
      }}
    />
  );
  if (startup === 'onboarding') {
    // Asked for from the open app, not on a first run or from the locate screen.
    const fromApp = summary !== null;
    return (
      <>
        <Onboarding
          firstStep={fromApp ? 'name' : 'greeting'}
          onOpenExisting={handlePickAndAddVault}
          onOpenPath={(vaultPath) => openChosenFolder(vaultPath)}
          onPickParentFolder={() => window.teka.pickVaultParentFolder()}
          onCreate={handleCreateVault}
          // A first run has no vault at all, so a missing one means the locate screen led here.
          onBack={
            fromApp
              ? () => setStartup('app')
              : activeVault?.missing
                ? () => void handleBackToLocate(activeVault.id)
                : undefined
          }
          backLabel={fromApp ? 'Back to your vault' : 'Back to the missing vault'}
          busy={loading}
          openError={errorMessage}
        />
        {vaultCopyDialog}
        {newVaultDialog}
      </>
    );
  }
  if (startup === 'locate' && activeVault) {
    return (
      <>
        <LocateVault
          vault={activeVault}
          found={foundVaultPaths}
          others={vaultState.vaults.filter((v) => v.id !== activeVault.id && !v.missing)}
          onOpenFound={(folderPath) => void openChosenFolder(folderPath, { requireVault: true })}
          onLocate={() => void handleLocateVault()}
          onOpenAnother={() => void handlePickAndAddVault()}
          onOpenListed={(vaultId) => void handleSwitchVault(vaultId)}
          onCreate={() => {
            setErrorMessage(null);
            setStartup('onboarding');
          }}
          busy={loading}
          error={errorMessage}
        />
        {vaultCopyDialog}
        {newVaultDialog}
      </>
    );
  }

  const handleViewModeChange = (mode: NavigationViewMode) => {
    commitNavigation((prev) => ({
      ...prev,
      viewMode: mode,
      selection: {
        ...prev.selection,
        folderPathNfc: null,
        artworkInvNo: null,
        eventId: null,
        venueKey: null,
        personKey: null,
      },
      // N-16: the person filter belongs to the People view; leaving it applied while the
      // selection resets made the two disagree (returning to People still showed the role).
      filters: {
        ...prev.filters,
        needsDetailsOnly: false,
        person: {},
      },
    }));
  };
  handleViewModeChangeRef.current = handleViewModeChange;

  const categoryTabPanelActive =
    !needsFirstRunIdentity && activeMode === 'browse' && isPrimaryCategoryTab(viewMode);
  const activeModeDef = registeredModes.find((m) => m.id === activeMode);
  const currentViewState: ViewState = {
    activeMode,
    browseLocation: activeMode === 'browse' ? navLocation : browseLocationRef.current,
    modeState: modeStateById,
  };
  const modeContextValue: ModeContextValue = {
    activeMode,
    modes: registeredModes,
    viewState: currentViewState,
    setMode: handleModeChange,
    goHome: handleHome,
  };

  return (
    <ModeContext.Provider value={modeContextValue}>
    <MetadataHistoryContext.Provider value={metadataHistoryContextValue}>
      <div className="h-screen w-screen flex flex-col overflow-hidden">
      <div
        data-testid="topbar-shell"
        className={
          needsFirstRunIdentity
            ? 'shrink-0 opacity-50 pointer-events-none select-none'
            : 'shrink-0'
        }
        inert={needsFirstRunIdentity}
        aria-hidden={needsFirstRunIdentity || undefined}
      >
      <TopBar
        stage={activeMode === 'ingest' ? 'ingest' : 'browse'}
        activeMode={activeMode}
        modes={registeredModes}
        onModeChange={handleModeChange}
        onHome={() => void handleHome()}
        homeTitle={showCuratorStart ? 'Home' : undefined}
        undoRedo={
          activeMode === 'browse' &&
          rightPanel === 'none' &&
          vaultLinked &&
          !metadataHistoryStatus.blockedReason &&
          (metadataHistoryStatus.canUndo || metadataHistoryStatus.canRedo)
            ? {
                canUndo: metadataHistoryStatus.canUndo,
                canRedo: metadataHistoryStatus.canRedo,
                undoLabel: metadataHistoryStatus.undoLabel,
                redoLabel: metadataHistoryStatus.redoLabel,
                busy: historyBusy,
                onUndo: () => void handleUndoMetadataSave(),
                onRedo: () => void handleRedoMetadataSave(),
              }
            : null
        }
        updateNotice={
          (activeMode === 'browse' || activeMode === CURATOR_START_MODE_ID) &&
          !needsFirstRunIdentity ? (
            <UpdateNotice onOpenSettings={handleOpenSettings} />
          ) : undefined
        }
        categoryTabs={
          activeMode === 'browse' && !needsFirstRunIdentity ? (
            <CategoryFolderTabs viewMode={viewMode} onViewModeChange={handleViewModeChange} />
          ) : undefined
        }
        onToggleJointEffort={() => commitNavigation((prev) => toggleJointEffortFilter(prev))}
        onStageChange={handleStageChange}
        shortcutsDisabled={isModalOrGateOpen}
        onOpenShortcuts={() => setShowShortcuts(true)}
        settingsOpen={showSettings}
        viewMode={viewMode}
        displayName={userProfile.displayName}
        summary={summary}
        search={search}
        canBack={needsFirstRunIdentity ? false : navStatus.canBack}
        canForward={needsFirstRunIdentity ? false : navStatus.canForward}
        onNavigateBack={handleNavigateBack}
        onNavigateForward={handleNavigateForward}
        onSearchChange={(val) =>
          commitNavigation(
            (prev) => ({ ...prev, filters: { ...prev.filters, search: val } }),
            { coalesceKey: 'search' },
          )
        }
        onSearchBlur={flushNavigation}
        onClearSearch={() =>
          commitNavigation((prev) => ({ ...prev, filters: { ...prev.filters, search: '' } }))
        }
        artworkFilter={artworkFilter}
        onArtworkFilterChange={(patch, coalesceKey) =>
          commitNavigation(
            (prev) => applyArtworkFilterChange(prev, patch),
            coalesceKey ? { coalesceKey } : undefined,
          )
        }
        onArtworkFilterBlur={flushNavigation}
        eventFilter={eventFilter}
        onEventFilterChange={(patch) =>
          commitNavigation((prev) => ({
            ...prev,
            filters: {
              ...prev.filters,
              event: cleanFilter({ ...prev.filters.event, ...patch }),
            },
          }))
        }
        venueFilter={venueFilter}
        onVenueFilterChange={(patch) =>
          commitNavigation((prev) => ({
            ...prev,
            filters: {
              ...prev.filters,
              venue: cleanFilter({ ...prev.filters.venue, ...patch }),
            },
          }))
        }
        personFilter={personFilter}
        onPersonFilterChange={(patch) =>
          commitNavigation((prev) => applyPersonFilterChange(prev, patch))
        }
        year={year}
        onYearChange={(val) =>
          commitNavigation((prev) => ({ ...prev, filters: { ...prev.filters, year: val } }))
        }
        assetRole={assetRole}
        onAssetRoleChange={(val) =>
          commitNavigation((prev) => ({ ...prev, filters: { ...prev.filters, assetRole: val } }))
        }
        missingJpegOnly={missingJpegOnly}
        onToggleMissingJpeg={() =>
          commitNavigation((prev) => ({
            ...prev,
            filters: { ...prev.filters, missingJpegOnly: !prev.filters.missingJpegOnly },
          }))
        }
        cloudOnly={cloudOnly}
        onToggleCloudOnly={() =>
          commitNavigation((prev) => ({
            ...prev,
            filters: { ...prev.filters, cloudOnly: !prev.filters.cloudOnly },
          }))
        }
        needsDetailsOnly={needsDetailsOnly}
        onToggleNeedsDetails={() => {
          commitFocusedField();
          updateSelectedShotKeys([]);
          commitNavigation(toggleNeedsDetailsFilter);
        }}
        onRescan={() => void handleRescan()}
        onOpenExport={
          needsFirstRunIdentity || !vaultLinked ? undefined : () => setShowExportModal(true)
        }
        theme={theme}
        onToggleTheme={handleToggleTheme}
        loading={loading}
        onOpenSettings={needsFirstRunIdentity ? undefined : handleOpenSettings}
      />
      </div>

      <VaultLinkBanner
        status={vaultLink}
        busy={loading}
        onUseFound={(folderPath) => void relocateOpenVault(folderPath)}
        onLocate={() => void handleLocateOpenVault()}
        onRestoreIdentity={() => void answerVaultLink(() => window.teka.restoreVaultIdentity())}
        onKeepFolder={() => void answerVaultLink(() => window.teka.keepVaultFolder())}
      />

      {vaultState.viewingArchiveId && (
        <div
          data-testid="read-only-archive-banner"
          role="status"
          className="px-4 py-1.5 text-[12px] border-b flex items-center justify-between gap-3 shrink-0"
          style={{
            color: 'var(--text-primary)',
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--surface-panel)',
          }}
        >
          <span>
            You are looking at an artist’s archive. Nothing in it can be changed; you can copy works
            out of it.
          </span>
          {vaultState.activeVaultId && (
            <button
              type="button"
              data-testid="read-only-archive-back"
              onClick={() => void handleSwitchVault(vaultState.activeVaultId!)}
              className="h-6 px-2 text-[11px] border rounded-[5px] bg-transparent text-[var(--text-primary)] cursor-pointer hover:bg-[var(--state-hover)]"
              style={{ borderColor: 'var(--border-strong)' }}
            >
              Back to my vault
            </button>
          )}
        </div>
      )}

      {historyNotice && (
        <div
          data-testid="vault-switch-history-notice"
          role="status"
          className="px-4 py-1.5 text-[12px] border-b flex items-center justify-between gap-3 shrink-0"
          style={{
            color: 'var(--text-secondary)',
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--surface-panel)',
          }}
        >
          <span>{historyNotice}</span>
          <button
            type="button"
            onClick={() => setHistoryNotice(null)}
            className="text-[11px] px-1.5 py-0.5 border cursor-pointer"
            style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
          >
            Dismiss
          </button>
        </div>
      )}

      {!needsFirstRunIdentity &&
        activeMode === 'browse' &&
        rightPanel === 'none' &&
        (() => {
          const displayedRefusal =
            historyRefusal?.code === 'RENAME_CONFIRMATION_REQUIRED' ? null : historyRefusal;
          const blockedOrRefusal =
            displayedRefusal !== null || metadataHistoryStatus.blockedReason !== null;
          const displayMessage = displayedRefusal?.message ?? metadataHistoryStatus.blockedMessage;
          const displayNextSteps = displayedRefusal?.nextSteps ?? metadataHistoryStatus.nextSteps;
          const largeUndone =
            largeUndo && largeUndo.redoTxId === metadataHistoryStatus.redoCommand?.txId
              ? largeUndo
              : null;
          if (!blockedOrRefusal && !dirtyDraftNotice && !largeUndone) return null;
          return (
            <div
              data-testid="app-history-notice"
              className="px-4 py-2 text-[12px] border-b flex flex-col gap-1.5 shrink-0"
              style={{
                color: 'var(--text-primary)',
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--surface-panel)',
              }}
            >
              {dirtyDraftNotice && (
                <div role="status" className="flex items-center justify-between gap-3">
                  <span style={{ color: 'var(--text-secondary)' }}>{dirtyDraftNotice}</span>
                  <button
                    type="button"
                    onClick={onDismissDirtyNotice}
                    className="text-[11px] px-2 py-0.5 border-0 rounded-[5px] bg-transparent cursor-pointer hover:bg-[var(--state-hover)]"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Dismiss
                  </button>
                </div>
              )}
              {largeUndone && (
                <div
                  data-testid="large-undo-notice"
                  role="status"
                  className="flex items-center justify-between gap-3"
                >
                  <span>
                    {`${largeUndone.fileCount} files are back to their previous names. Links to them — an image placed in InDesign, a file opened from Photoshop — will break again.`}
                  </span>
                  <button
                    type="button"
                    data-testid="large-undo-redo"
                    disabled={!metadataHistoryStatus.canRedo || historyBusy}
                    onClick={() => void handleRedoMetadataSave()}
                    className="text-[11px] px-2 py-0.5 border-0 rounded-[5px] bg-transparent cursor-pointer hover:bg-[var(--state-hover)] disabled:opacity-40 shrink-0"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    Redo
                  </button>
                </div>
              )}
              {blockedOrRefusal && (
                <div
                  data-testid="metadata-history-refusal"
                  role="alert"
                  className="pl-2.5 border-0 border-l-2 flex flex-col gap-1"
                  style={{ borderColor: 'var(--alert-error)' }}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex flex-col gap-0.5">
                      {displayMessage && (
                        <div style={{ color: 'var(--alert-error)' }}>{displayMessage}</div>
                      )}
                      {displayNextSteps && (
                        <div style={{ color: 'var(--text-secondary)' }}>{displayNextSteps}</div>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isRetirableRefusal(displayedRefusal) &&
                        metadataHistoryStatus.blockedReason === null && (
                          <button
                            type="button"
                            data-testid="metadata-retire-conflict-btn"
                            disabled={historyBusy}
                            onClick={() =>
                              void handleRetireMetadataHistoryCommand(
                                displayedRefusal.commandTxId,
                                displayedRefusal.code,
                              )
                            }
                            className="h-6 px-2 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer hover:bg-[var(--state-hover)] disabled:opacity-40"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {SKIP_CHANGE_LABEL}
                          </button>
                        )}
                      {displayedRefusal !== null && (
                        <button
                          type="button"
                          data-testid="metadata-refusal-dismiss-btn"
                          onClick={onDismissRefusal}
                          className="h-6 px-2 text-[11px] border-0 rounded-[5px] bg-transparent cursor-pointer hover:bg-[var(--state-hover)]"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          Dismiss
                        </button>
                      )}
                    </div>
                  </div>
                  {displayedRefusal?.affectedPaths && displayedRefusal.affectedPaths.length > 0 && (
                    <ul
                      data-testid="metadata-refusal-paths"
                      className="m-0 pl-4 flex flex-col gap-0.5 text-[10px] font-mono"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {displayedRefusal.affectedPaths.map((p) => (
                        <li key={p} className="break-all">
                          {p}
                        </li>
                      ))}
                    </ul>
                  )}
                  {displayedRefusal?.details && (
                    <details className="text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                      <summary className="cursor-pointer">Details</summary>
                      <div className="break-all">{displayedRefusal.details}</div>
                    </details>
                  )}
                </div>
              )}
            </div>
          );
        })()}

      {!needsFirstRunIdentity &&
        (activeMode === 'browse' || activeMode === CURATOR_START_MODE_ID) &&
        resumableImports.length > 0 && (
        <div className="px-4 pt-2">
          <ResumeBanner
            sessions={resumableImports}
            onResume={(id) => {
              setPendingImportResumeId(id);
              handleStageChange('ingest');
            }}
            stageFilter={awaitingEditsStageFilter}
          />
        </div>
      )}

      {errorMessage && (
        <div
          data-testid="app-error-banner"
          className="px-4 py-2 text-[12px] border-b flex items-center justify-between gap-3"
          style={{
            color: 'var(--alert-error)',
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--surface-panel)',
          }}
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="text-[11px] px-1.5 py-0.5 border cursor-pointer"
            style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
          >
            Dismiss
          </button>
        </div>
      )}

      {!needsFirstRunIdentity && (
      <SelectionDock
        stacks={checkedStacks}
        open={selectionDockOpen}
        onToggleOpen={() => setSelectionDockOpen((v) => !v)}
        onRemove={(shotKey) =>
          updateSelectedShotKeys(selectedShotKeysRef.current.filter((k) => k !== shotKey))
        }
        onClear={() => updateSelectedShotKeys([])}
        onOpenStack={(shotKey) => {
          updateSelectedShotKeys([]);
          commitNavigation((prev) => applyFocusShot(prev, shotKey));
        }}
        onCopyToVault={
          vaultLinked
            ? () =>
                setCopyToVaultRequest({
                  selection: { shotKeys: checkedStacks.map((s) => s.shotKey) },
                  label: `${checkedStacks.length} selected ${checkedStacks.length === 1 ? 'shot' : 'shots'}`,
                })
            : undefined
        }
      />
      )}

      <div
        ref={browseContentRef}
        className="flex-1 flex min-h-0 min-w-0"
        role={categoryTabPanelActive ? 'tabpanel' : undefined}
        id={categoryTabPanelActive ? CATEGORY_TABPANEL_ID : undefined}
        aria-labelledby={categoryTabPanelActive ? getCategoryTabDomId(viewMode) : undefined}
      >
        {needsFirstRunIdentity ? (
          <FirstRunIdentityGate
            vaultLabel={activeVault?.label ?? 'New Vault'}
            initialProfile={vaultIdentityStatus?.profile}
            initialMainLanguage={vaultIdentityStatus?.mainLanguage}
            initialSecondLanguage={vaultIdentityStatus?.secondLanguage}
            initialAccent={accent}
            onAccentPreview={setAccent}
            onComplete={async (profile) => {
              const status = await submitFirstRunIdentity(
                profile,
                (input) => window.teka.completeFirstRunIdentity(input),
              );
              setUserProfile(status.profile);
              setVaultIdentityStatus(status);
            }}
          />
        ) : (
          <>
        {activeMode === CURATOR_START_MODE_ID && (
          <CuratorStartView
            key={vaultState.activeVaultId ?? 'no-vault'}
            dataRevision={`${rehydrateSeq}:${summary?.indexedAt ?? 0}:${scrollToTopSeq}`}
            archives={vaultState.archives ?? []}
            onOpenArchive={(id) => void handleOpenArchive(id)}
            onAddArchive={() => void handleLinkArchive()}
            onOpenExhibition={openExhibitionFromStart}
            onAddExhibition={() => openExhibitionFromStart(null)}
          />
        )}
        {activeMode === 'browse' && (
          <>
            <LeftSidebar
              summary={summary}
              viewMode={viewMode}
              onViewModeChange={handleViewModeChange}
              selectedYear={artworkFilter.year ?? null}
              onSelectYear={(yr) => {
                commitNavigation((prev) =>
                  applyArtworkFilterChange(
                    {
                      ...prev,
                      viewMode: 'artworks',
                      selection: {
                        ...prev.selection,
                        artworkInvNo: null,
                        loupeShotKey: null,
                      },
                    },
                    { year: yr },
                  ),
                );
              }}
              artworks={artworks}
              selectedArtworkInvNo={selectedArtworkInvNo}
              onSelectArtwork={(invNo) => {
                commitNavigation((prev) => ({
                  ...prev,
                  viewMode: 'artworks',
                  selection: {
                    ...prev.selection,
                    artworkInvNo: invNo,
                    eventId: null,
                    folderPathNfc: null,
                    venueKey: null,
                    personKey: null,
                  },
                }));
              }}
              events={events}
              selectedEventId={selectedEventId}
              onSelectEvent={(evId) => {
                commitNavigation((prev) => ({
                  ...prev,
                  viewMode: 'events',
                  selection: {
                    ...prev.selection,
                    eventId: evId,
                    artworkInvNo: null,
                    folderPathNfc: null,
                    venueKey: null,
                    personKey: null,
                  },
                }));
              }}
              venues={venues}
              selectedVenueKey={selectedVenueKey}
              onSelectVenue={(venueKey) => {
                commitNavigation((prev) => ({
                  ...prev,
                  viewMode: 'venues',
                  selection: {
                    ...prev.selection,
                    venueKey,
                    personKey: null,
                    eventId: null,
                    artworkInvNo: null,
                    folderPathNfc: null,
                  },
                }));
              }}
              people={people}
              selectedPersonKey={effectiveSelectedPersonKey}
              onSelectPerson={(personKey) => {
                commitNavigation((prev) => ({
                  ...prev,
                  viewMode: 'people',
                  selection: {
                    ...prev.selection,
                    personKey,
                    venueKey: null,
                    eventId: null,
                    artworkInvNo: null,
                    folderPathNfc: null,
                  },
                  filters:
                    personKey === null && prev.selection.personKey === null
                      ? { ...prev.filters, person: {} }
                      : prev.filters,
                }));
              }}
              vaultState={vaultState}
              userRole={userProfile.role}
              onSwitchVault={(id) => void handleSwitchVault(id)}
              onAddVault={() => void handlePickAndAddVault()}
              onCreateVault={handleStartNewVault}
              onLocateVault={() => void handleLocateVault()}
              onRemoveVault={(id) => void handleRemoveVault(id)}
              onShowVaults={() => void refreshVaultState()}
              onOpenArchive={(id) => void handleOpenArchive(id)}
              onLinkArchive={() => void handleLinkArchive()}
              onUnlinkArchive={(id) => void handleUnlinkArchive(id)}
              onShowDocuments={setDocumentsArchiveId}
              onCopyWholeVault={
                vaultLinked
                  ? () =>
                      setCopyToVaultRequest({
                        selection: { all: true },
                        label: 'Every shot in this vault',
                      })
                  : undefined
              }
            />

            {!summary ? (
              <EmptyState onOpenArchive={() => void handlePickAndAddVault()} />
            ) : viewMode === 'artworks' ? (
              <ArtworksView
                artworks={artworks}
                vaultEmpty={summary.totalStacks === 0}
                filtered={Object.values(effectiveArtworkFilter).some(Boolean)}
                onImport={() => handleStageChange('ingest')}
                detail={artworkDetail}
                disagreements={disagreements}
                focusedShotKey={panelShotKey}
                selectedShotKeys={selectedShotKeys}
                onSelectArtwork={(invNo) => {
                  commitNavigation((prev) => {
                    const work = invNo ? artworks.find((a) => a.artworkInvNo === invNo) : undefined;
                    return {
                      ...prev,
                      selection: {
                        ...prev.selection,
                        artworkInvNo: invNo,
                        folderPathNfc: work?.folderPathNfc ?? prev.selection.folderPathNfc,
                      },
                    };
                  });
                }}
                onOpenEvent={openEventFromAnywhere}
                onSelectStack={handleClickShot}
                onFocusStack={handleFocusShot}
                onToggleSelectStack={handleToggleShotSelection}
                onOpenLoupe={handleOpenLoupe}
                onReorderShots={handleReorderArtworkShots}
                onCopyArtworkToVault={
                  vaultLinked
                    ? (artworkInvNo, title) =>
                        setCopyToVaultRequest({
                          selection: { artworkInvNos: [artworkInvNo] },
                          label: title || 'Selected artwork',
                        })
                    : undefined
                }
                gridColumns={gridColumns}
                onAdjustGridColumns={handleAdjustGridColumns}
                showStackIndicators={appSettings?.showStackIndicators ?? false}
                headingTitle={heading.title}
                headingSubtitle={heading.subtitle}
              />
            ) : viewMode === 'events' ? (
              <EventsView
                events={events}
                vaultEmpty={summary.totalStacks === 0}
                filtered={Object.values(effectiveEventFilter).some(Boolean)}
                onImport={() => handleStageChange('ingest')}
                detail={eventDetail}
                disagreements={disagreements}
                focusedShotKey={focusedShotKey}
                selectedShotKeys={selectedShotKeys}
                onSelectEvent={(evId) =>
                  commitNavigation((prev) => ({
                    ...prev,
                    selection: {
                      ...prev.selection,
                      eventId: evId,
                    },
                  }))
                }
                onOpenArtwork={openArtworkFromAnywhere}
                onSelectStack={handleClickShot}
                onFocusStack={handleFocusShot}
                onToggleSelectStack={handleToggleShotSelection}
                onOpenLoupe={handleOpenLoupe}
                onEditEvent={handleEditEvent}
                onCorrectEvent={handleCorrectEventFromNotice}
                showStackIndicators={appSettings?.showStackIndicators ?? false}
                headingTitle={heading.title}
                headingSubtitle={heading.subtitle}
              />
            ) : viewMode === 'venues' ? (
              <VenuesView
                venues={venues}
                selectedVenueKey={selectedVenueKey}
                onSelectVenue={(venueKey) =>
                  commitNavigation((prev) => ({
                    ...prev,
                    selection: {
                      ...prev.selection,
                      venueKey,
                    },
                  }))
                }
                onOpenEvent={openEventFromAnywhere}
                headingTitle={heading.title}
                headingSubtitle={heading.subtitle}
                records={
                  <VenueRecords
                    // Typing is never carried into another vault.
                    key={`${vaultState.activeVaultId}:${vaultState.viewingArchiveId ?? ''}`}
                    drafts={venueDrafts}
                    draftKey={`${vaultState.activeVaultId}:${vaultState.viewingArchiveId ?? ''}`}
                    readOnly={Boolean(vaultState.viewingArchiveId)}
                    refreshKey={summary}
                    onOpenEvent={openEventFromAnywhere}
                  />
                }
                onRefreshVenueCover={async (venueKey, options) => {
                  const res = await window.teka.refreshVenueCover(venueKey, options);
                  if (res.ok) {
                    setVenues(await window.teka.listVenues(effectiveVenueFilter));
                  }
                  return res;
                }}
                onSetVenueCoverFromTeka={async (venueKey, fileId) => {
                  const res = await window.teka.setVenueCoverFromTeka(venueKey, fileId);
                  if (res.ok) {
                    setVenues(await window.teka.listVenues(effectiveVenueFilter));
                  }
                  return res;
                }}
                onPickVenueCoverFromDisk={async (venueKey) => {
                  const res = await window.teka.pickVenueCoverFromDisk(venueKey);
                  if (res.ok) {
                    setVenues(await window.teka.listVenues(effectiveVenueFilter));
                  }
                  return res;
                }}
                onListVenueCoverCandidates={(venueKey, options) =>
                  window.teka.listVenueCoverCandidates(venueKey, options)
                }
              />
            ) : viewMode === 'people' ? (
              <PeopleView
                people={people}
                artworks={artworks}
                events={events}
                selectedPersonKey={effectiveSelectedPersonKey}
                selectedRole={personFilter.role ?? null}
                onSelectPerson={(personKey) =>
                  commitNavigation((prev) => ({
                    ...prev,
                    selection: {
                      ...prev.selection,
                      personKey,
                    },
                  }))
                }
                onSelectRole={(role) =>
                  commitNavigation((prev) => applyPersonFilterChange(prev, { role }))
                }
                onOpenArtwork={openArtworkFromAnywhere}
                onOpenEvent={openEventFromAnywhere}
                headingTitle={heading.title}
                headingSubtitle={heading.subtitle}
                vaultId={vaultState.activeVaultId}
                profileDrafts={profileDrafts}
                profileDraftKey={`${vaultState.activeVaultId}:${vaultState.viewingArchiveId ?? ''}`}
                records={
                  <PersonRecords
                    // Typing is never carried into another vault.
                    key={`${vaultState.activeVaultId}:${vaultState.viewingArchiveId ?? ''}`}
                    drafts={personDrafts}
                    draftKey={`${vaultState.activeVaultId}:${vaultState.viewingArchiveId ?? ''}`}
                    readOnly={Boolean(vaultState.viewingArchiveId)}
                    refreshKey={summary}
                  />
                }
                onArtistSaved={() => void refreshArchiveViews()}
              />
            ) : viewMode === 'other_files' ? (
              <OtherFilesView
                stacks={stacks}
                loading={stacksLoading}
                error={stacksError}
                filtered={Boolean(search.trim() || cloudOnly)}
                focusedShotKey={focusedShotKey}
                selectedShotKeys={selectedShotKeys}
                onSelectStack={handleClickShot}
                onFocusStack={handleFocusShot}
                onToggleSelectStack={handleToggleShotSelection}
                onOpenLoupe={handleOpenLoupe}
                onShowInFileManager={(folderPathNfc) =>
                  void handleShowFolderInFileManager(folderPathNfc)
                }
                onRetry={() => void refreshStacks()}
                gridColumns={gridColumns}
                onAdjustGridColumns={handleAdjustGridColumns}
                showStackIndicators={appSettings?.showStackIndicators ?? false}
              />
            ) : needsDetailsOnly && summary.needsDetailsCount === 0 ? (
              <main className="flex-1 flex items-center justify-center min-w-0 px-6">
                <p className="text-[13px]" style={{ color: 'var(--text-muted)' }}>
                  Everything is described. No photo is missing details.
                </p>
              </main>
            ) : (
              <GalleryGrid
                stacks={stacks}
                focusedShotKey={focusedShotKey}
                selectedShotKeys={selectedShotKeys}
                onSelectStack={handleClickShot}
                onFocusStack={handleFocusShot}
                onToggleSelectStack={handleToggleShotSelection}
                onOpenLoupe={handleOpenLoupe}
                headingTitle={heading.title}
                headingSubtitle={heading.subtitle}
                gridColumns={gridColumns}
                onAdjustGridColumns={handleAdjustGridColumns}
                showStackIndicators={appSettings?.showStackIndicators ?? false}
                groupByYear={false}
              />
            )}

            {rightPanel === 'event' && selectedEventId ? (
              <EventPanel
                key={eventPanelKey}
                eventId={selectedEventId}
                drafts={eventDrafts}
                draftKey={eventPanelKey}
                revision={eventDetail}
                focusTitle={focusEventTitle}
                onTitleFocused={handleEventTitleFocused}
                onSave={handleCorrectEvent}
              />
            ) : rightPanel === 'photo' ? (
            <DetailsPanel
              onBackToEvent={
                viewMode === 'events' &&
                selectedEventId &&
                checkedStacks.length === 0 &&
                inspectorStacks.length === 1
                  ? () => commitNavigation((prev) => applyFocusShot(prev, null))
                  : undefined
              }
              onShowLargePhoto={handleOpenLoupe}
              onCopyToVault={
                vaultLinked
                  ? (shotKeys) =>
                      setCopyToVaultRequest({
                        selection: { shotKeys },
                        label: `${shotKeys.length} ${shotKeys.length === 1 ? 'shot' : 'shots'}`,
                      })
                  : undefined
              }
              summary={summary}
              selectedStacks={inspectorStacks}
              allArtworks={artworks}
              disagreements={disagreements}
              requiredFields={appSettings?.requiredFields}
              onSaveStackMetadata={handleSaveStackMetadata}
              onBatchSaveMetadata={handleBatchSaveMetadata}
              onRescan={handleRescan}
              onRefresh={async () => {
                await refreshArchiveViews();
                await refreshStacks();
              }}
              onEditEvent={handleEditEvent}
              onCorrectEvent={handleCorrectEventFromNotice}
              onRevealFolder={(folderPathNfc) => {
                void handleShowFolderInFileManager(folderPathNfc);
              }}
            />
            ) : null}
          </>
        )}

        {ingestMounted && (
          <div
            data-testid="ingest-mode-pane"
            hidden={activeMode !== 'ingest'}
            className={activeMode === 'ingest' ? 'flex-1 flex min-h-0 min-w-0' : 'hidden'}
          >
            <IngestWizard
              active={activeMode === 'ingest'}
              defaultArchiveRoot={activeVaultRawPath}
              archiveArtworks={artworks}
              requiredFields={appSettings?.requiredFields}
              onClose={() => handleModeChange('browse')}
              onShowShortcuts={() => setShowShortcuts(true)}
              onCompleted={async (targetRoot) => {
                setIngestMounted(false);
                await openVaultAtPath(targetRoot, false, {
                  announceHistoryCleared:
                    openedPathRef.current !== null &&
                    targetRoot.normalize('NFC') !== openedPathRef.current,
                });
                handleModeChange('browse');
              }}
              pendingResumeId={pendingImportResumeId}
              onPendingResumeConsumed={() => setPendingImportResumeId(null)}
              onOpenVault={async (vaultPath) => {
                setIngestMounted(false);
                await openChosenFolder(vaultPath);
                handleModeChange('browse');
              }}
            />
          </div>
        )}

        {activeMode !== 'browse' && activeMode !== 'ingest' && activeModeDef?.component && (
          <activeModeDef.component
            key={summary?.archiveHash}
            dataRevision={`${rehydrateSeq}:${summary?.indexedAt ?? 0}`}
            vaultAccent={accent}
            saveMetadata={handleSaveMetadataCommand}
            undoMetadataSave={handleUndoMetadataSave}
            summary={summary}
            activeVaultRawPath={activeVaultRawPath}
            activeVaultId={vaultState.activeVaultId}
            vaultLinked={vaultLinked}
            introDrafts={introDrafts}
            versionNameDrafts={versionNameDrafts}
            introDraftKey={`${vaultState.activeVaultId}:${vaultState.viewingArchiveId ?? ''}`}
            setMode={handleModeChange}
            openArtistVault={(vaultId) => {
              const archive = vaultState.archives?.find((a) => a.vaultId === vaultId);
              if (archive) void handleOpenArchive(archive.archiveId);
              else if (vaultId === vaultState.activeVaultId) handleModeChange('browse');
              else void handleSwitchVault(vaultId);
            }}
            openArtworkInBrowse={openArtworkFromAnywhere}
            modeState={modeStateById[activeMode] ?? {}}
            setModeState={(updater) =>
              setModeStateById((prev) => ({
                ...prev,
                [activeMode]: updater(prev[activeMode] ?? {}),
              }))
            }
          />
        )}
          </>
        )}
      </div>

      {!needsFirstRunIdentity && loupeShotKey && activeMode === 'browse' && (
        <LoupeOverlay
          stacks={knownStacks}
          activeShotKey={loupeShotKey}
          onChangeStack={(nextKey) => {
            commitNavigation((prev) => ({
              ...prev,
              selection: {
                ...prev.selection,
                loupeShotKey: nextKey,
                shotKeys: [nextKey],
              },
            }));
          }}
          onClose={() =>
            commitNavigation((prev) => ({
              ...prev,
              selection: {
                ...prev.selection,
                loupeShotKey: null,
              },
            }))
          }
        />
      )}

      {!needsFirstRunIdentity && vaultLinked && showExportModal && summary && (
        <ExportModal
          activeVaultRoot={activeVaultRawPath ?? summary.archiveRootNfc}
          selectedShotKeys={activeSelectedShotKeys}
          visibleShotKeys={visibleShotKeys}
          totalArchiveCount={summary.totalStacks}
          onClose={() => setShowExportModal(false)}
        />
      )}

      {!needsFirstRunIdentity && vaultLinked && copyToVaultRequest && (
        <CopyToVaultModal
          selection={copyToVaultRequest.selection}
          selectionLabel={copyToVaultRequest.label}
          onClose={() => setCopyToVaultRequest(null)}
        />
      )}

      {!needsFirstRunIdentity &&
        vaultState.archives
          ?.filter((archive) => archive.archiveId === documentsArchiveId)
          .map((archive) => (
            <DocumentsDialog
              key={archive.archiveId}
              archive={archive}
              readOnly={Boolean(vaultState.viewingArchiveId)}
              onClose={() => setDocumentsArchiveId(null)}
              onPicturesSaved={() => {
                void refreshArchiveViews();
                void refreshStacks();
              }}
            />
          ))}

      {!needsFirstRunIdentity && showSettings && (
        <SettingsDrawer
          key={vaultState.activeVaultId ?? 'no-vault'}
          onClose={handleCloseSettings}
          drafts={settingsDrafts}
          returnFocusTo={settingsTriggerRef.current}
          identityLocked={resolveSettingsIdentityLocked(vaultIdentityStatus)}
          initialData={initialState?.settingsInitialData}
          onRescan={() => void handleRescan()}
          onOpenMe={() => {
            handleCloseSettings();
            handleStageChange('browse');
            commitNavigation((prev) => ({
              ...prev,
              viewMode: 'people',
              selection: {
                ...prev.selection,
                personKey: people.find((p) => p.isSelf)?.personKey ?? null,
              },
            }));
          }}
          importActive={stage === 'ingest'}
          onUserProfileSaved={(updatedProfile) => {
            setUserProfile(updatedProfile);
            if (updatedProfile.displayName.trim().length > 0) {
              setVaultIdentityStatus((prev) =>
                prev
                  ? {
                      ...prev,
                      hasVaultProfile: true,
                      needsFirstRunIdentity: false,
                      profile: updatedProfile,
                    }
                  : prev,
              );
            }
          }}
          onVaultLanguagesSaved={(languages) => {
            setVaultIdentityStatus((prev) =>
              prev
                ? {
                    ...prev,
                    mainLanguage: languages.mainLanguage,
                    secondLanguage: languages.secondLanguage,
                  }
                : prev,
            );
          }}
          onSettingsSaved={(updated) => {
            setActiveDateFormat(updated.dateFormat);
            if (updated.systemLocale || updated.systemDate) {
              setActiveSystemLocale(updated.systemLocale, updated.systemDate?.customFormat);
            }
            const clamped = clampGridColumns(updated.gridColumns);
            setAppSettings(updated);
            // Other required fields change which photos miss details, and how many.
            if (String(updated.requiredFields) !== String(appSettings?.requiredFields)) {
              void refreshArchiveViews();
            }
            gridColumnsRef.current = clamped;
            setGridColumns(clamped);
            // A Settings draft kept from before the last theme switch still carries the old theme.
            if (normalizeTheme(updated.theme) !== theme) persistTheme(theme);
          }}
          vaultState={vaultState}
          onAddVault={() => void handlePickAndAddVault()}
          onCreateVault={handleStartNewVault}
          onSwitchVault={(id) => void handleSwitchVault(id)}
          onLocateVault={() => void handleLocateVault()}
          onUpdateVault={handleUpdateVault}
          vaultNameParts={vaultIdentityStatus?.nameParts}
          vaultBirthDate={vaultIdentityStatus?.birthDate}
          onSaveVaultName={handleSaveVaultName}
          onRemoveVault={handleRemoveVault}
          accent={accent}
          onAccentChange={vaultState.activeVaultId ? handleAccentChange : undefined}
        />
      )}

      {vaultCopyDialog}
      {newVaultDialog}
      {showShortcuts && (
        <ShortcutsDialog modes={registeredModes} onClose={() => setShowShortcuts(false)} />
      )}

      <CrashRecoveryModal
        transactions={offeredRecovery}
        onRecover={async (txId, action) => {
          await window.teka.recoverTransaction(txId, action);
          setPendingRecovery(await window.teka.listPendingRecoveryTransactions());
          await refreshArchiveViews();
          await refreshStacks();
          setHistoryRefusal(null);
          await refreshMetadataHistoryStatus();
        }}
      />
      </div>
    </MetadataHistoryContext.Provider>
    </ModeContext.Provider>
  );
};
