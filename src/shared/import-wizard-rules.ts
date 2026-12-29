import type {
  ImportCommitResult,
  ImportShotView,
  PlanSummary,
  ResumableSummary,
} from './import-session';
import { personNames } from './person-names';
import type { EventKind, IngestCard } from './types';

/**
 * The import wizard's pure decisions (spec §3): Fair prefill, host-gallery visibility, the studio
 * name shape, the counts line and the summary sentence. Keeping them here lets the tests state the
 * rules without a renderer, and keeps the components to layout plus local input state.
 */

export type ImportBranch = 'event' | 'studio';

export interface EventDraft {
  kind: EventKind;
  eventName: string;
  /** Once the artist types a title it stops following the venue; clearing it resumes the fallback. */
  eventNameDirty: boolean;
  openingDate: string;
  closingDate: string;
  venue: string;
  /** Kept even when Kind is switched away from Fair (D-133 Q-4); only the rendering is hidden. */
  hostGalleries: string[];
  curator: string[];
  /** Not shown on the form yet; carried so that editing the context does not drop it. */
  exhibitionTextAuthor: string[];
  photographer: string;
  city: string;
  country: string;
  /** Once the artist edits Country directly, City lookups stop overwriting it; clearing resumes derivation. */
  countryDirty?: boolean;
  credit: string;
}

/** Today as `YYYY-MM-DD`. Never a default for an event's date: an older show would get the wrong year. */
export function todayIsoDate(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** The year read-only chip next to the opening date; empty when the date is not a full date. */
export function deriveYear(openingDate: string): string {
  const match = /^(\d{4})-\d{2}-\d{2}/.exec(openingDate.trim());
  return match ? match[1] : '';
}

/**
 * Fair rule (D-130): the venue is the title. Append the year only when the venue does not already
 * carry a four-digit year, so "Art Basel 2026" never becomes "Art Basel 2026 2026".
 */
export function fairEventName(venue: string, year: string): string {
  const cleanVenue = venue.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!cleanVenue) return '';
  if (/\b\d{4}\b/.test(cleanVenue)) return cleanVenue;
  const cleanYear = year.trim();
  return cleanYear ? `${cleanVenue} ${cleanYear}` : cleanVenue;
}

function withFairName(draft: EventDraft): EventDraft {
  if (draft.kind !== 'fair' || draft.eventNameDirty) return draft;
  return {
    ...draft,
    eventName: fairEventName(draft.venue, deriveYear(draft.openingDate)),
  };
}

/** Switching Kind never drops host galleries; it only changes what is rendered. */
export function setEventKind(draft: EventDraft, kind: EventKind): EventDraft {
  return withFairName({ ...draft, kind });
}

export function setVenue(draft: EventDraft, venue: string): EventDraft {
  return withFairName({ ...draft, venue });
}

export function setOpeningDate(draft: EventDraft, openingDate: string): EventDraft {
  return withFairName({ ...draft, openingDate });
}

/** Typing takes over; clearing returns the Fair title to the venue-derived value. */
export function editEventName(draft: EventDraft, eventName: string): EventDraft {
  if (eventName.trim().length > 0) {
    return { ...draft, eventName, eventNameDirty: true };
  }
  return withFairName({ ...draft, eventName: '', eventNameDirty: false });
}

/** Host galleries are rendered only for a Fair (D-133 Q-4). */
export function hostGalleriesVisible(kind: EventKind): boolean {
  return kind === 'fair';
}

export function visibleHostGalleries(draft: EventDraft): string[] {
  return hostGalleriesVisible(draft.kind) ? draft.hostGalleries : [];
}

export function addHostGallery(draft: EventDraft, value: string): EventDraft {
  const clean = value.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!clean) return draft;
  if (draft.hostGalleries.some((entry) => entry.toLowerCase() === clean.toLowerCase())) {
    return draft;
  }
  return { ...draft, hostGalleries: [...draft.hostGalleries, clean] };
}

export function removeHostGallery(draft: EventDraft, index: number): EventDraft {
  return { ...draft, hostGalleries: draft.hostGalleries.filter((_, i) => i !== index) };
}

/**
 * Screen 2's gate. A Fair cannot proceed without a venue — in the artist's words, a fair has no
 * title of its own; every other event needs a title. An unknown opening date stays empty.
 */
export function canAdvanceEvent(draft: EventDraft): boolean {
  if (draft.kind === 'fair') return draft.venue.trim().length > 0;
  return draft.eventName.trim().length > 0;
}

export function canAdvanceStudio(importName: string): boolean {
  return importName.trim().length > 0;
}

/** `studio-YYYY-MM-DD-NN`, the shape the prefill verb returns. */
export function studioImportName(dateIso: string, ordinal: number): string {
  return `studio-${dateIso.slice(0, 10)}-${String(ordinal).padStart(2, '0')}`;
}

export function isStudioImportName(value: string): boolean {
  return /^studio-\d{4}-\d{2}-\d{2}-\d{2}$/.test(value.trim());
}

/** `8 images · 4 shots` — the source screen's factual line (spec §3.4). */
export function formatCountsLine(imageCount: number, shotCount: number): string {
  const images = `${imageCount} ${imageCount === 1 ? 'image' : 'images'}`;
  const shots = `${shotCount} ${shotCount === 1 ? 'shot' : 'shots'}`;
  return `${images} · ${shots}`;
}

/** `N files look unrelated to the rest — see why` (D-133 Q-3). */
export function formatOutliersLine(count: number): string {
  return count === 1
    ? '1 file looks unrelated to the rest — see why'
    : `${count} files look unrelated to the rest — see why`;
}

/** The honest line on screen 5: the delivery is read, never modified (D-48/D-94). */
export function sourceNeverModifiedSentence(sourcePath: string): string {
  return `${sourcePath} is never modified.`;
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = unit === 0 || value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unit]}`;
}

/** The label of the button that puts the photos in the vault; every earlier screen points to it. */
export const ADD_TO_VAULT_LABEL = 'Add to vault';

/** The first of the two steps only copies, so the button says copy: `Copy 8 images and continue`. */
export function formatCopyButtonLabel(imageCount: number): string {
  return `Copy ${imageCount} ${imageCount === 1 ? 'image' : 'images'} and continue`;
}

/** The same button when only the camera originals are copied, because the photos are edited first. */
export function formatCopyOriginalsButtonLabel(originalCount: number): string {
  const noun = originalCount === 1 ? 'camera original' : 'camera originals';
  return `Copy ${originalCount} ${noun} and continue`;
}

/** Until the last button: the photos are not in the vault yet, and what is left to do. */
export function notInVaultYetSentence(
  step: 'copy' | 'awaiting-edits' | 'classify' | 'describe',
  shotsInVault = 0,
): string {
  const shots = shotsInVault === 1 ? '1 shot is' : `${shotsInVault} shots are`;
  const state =
    shotsInVault > 0
      ? `${shots} in your vault; the rest are not yet.`
      : 'Your photos are not in the vault yet.';
  const last = `then press “${ADD_TO_VAULT_LABEL}”`;
  switch (step) {
    case 'copy':
      return `${state} After the copy, classify and describe them, ${last}.`;
    case 'awaiting-edits':
      return `${state} When your edited photos are ready, press Resume, classify and describe them, ${last}.`;
    case 'classify':
      return `${state} Still to do: classify them here, describe them, ${last}.`;
    case 'describe':
      return `${state} Still to do: describe them here, review, ${last}.`;
  }
}

/** Review: how many image files the button below adds, and to which vault folder. */
export function willAddSentence(fileCount: number, vaultFolder: string): string {
  if (fileCount <= 0) return 'No image files will be added to the vault.';
  const files = `${fileCount} image ${fileCount === 1 ? 'file' : 'files'}`;
  return `${files} will be added to your vault: ${vaultFolder.trim()}`;
}

export const ORIGINALS_NOT_DELETED_SENTENCE =
  'Your originals are not deleted or changed. They stay where they are.';

/** Updates City and clears an auto-derived Country when City is cleared (while keeping manual Country). */
export function editCity(draft: EventDraft, city: string): EventDraft {
  if (!city.trim() && !draft.countryDirty) {
    return { ...draft, city, country: '' };
  }
  return { ...draft, city };
}

/** Records manual Country edits; clearing Country re-enables automatic City-to-Country derivation. */
export function editCountry(draft: EventDraft, country: string): EventDraft {
  return {
    ...draft,
    country,
    countryDirty: country.trim().length > 0,
  };
}

/** Applies an async City-to-Country lookup unless the artist edited Country or changed City meanwhile. */
export function applyDerivedCountry(
  draft: EventDraft,
  expectedCity: string,
  derivedCountry: string | null,
): EventDraft {
  if (draft.countryDirty) return draft;
  if (draft.city.trim().toLowerCase() !== expectedCity.trim().toLowerCase()) return draft;
  const nextCountry = (derivedCountry ?? '').trim();
  if (draft.country === nextCountry) return draft;
  return { ...draft, country: nextCountry };
}

/** Applies a chosen City suggestion and its Country unless the artist manually edited Country. */
export function applyCitySuggestion(
  draft: EventDraft,
  city: string,
  countryName: string | null,
): EventDraft {
  if (draft.countryDirty) return { ...draft, city };
  const cleanCountry = countryName?.trim() ?? '';
  return cleanCountry ? { ...draft, city, country: cleanCountry } : { ...draft, city };
}

export interface EditedCopiesSummary {
  fileCount: number;
  totalBytes: number;
}

/** Totals unique staged files and their byte size across the session's cards. */
export function summarizeEditedCopies(cards: readonly IngestCard[]): EditedCopiesSummary {
  const seen = new Set<string>();
  let fileCount = 0;
  let totalBytes = 0;
  for (const card of cards) {
    for (const file of card.files) {
      if (seen.has(file.rawFsPath)) continue;
      seen.add(file.rawFsPath);
      fileCount += 1;
      if (Number.isFinite(file.stSize) && file.stSize > 0) {
        totalBytes += file.stSize;
      }
    }
  }
  return { fileCount, totalBytes };
}

export interface EditedCleanupCopyInput {
  fileCount: number;
  totalBytes: number;
  sessionName?: string | null;
  /** Image files this import added to the vault. */
  filesAdded?: number;
  vaultFolder?: string;
}

export interface EditedCleanupCopy {
  heading: string;
  /** Where the photos are now; empty when the folder is not known. */
  destination: string;
  explanation: string;
  reassurance: string;
  keepLabel: string;
  deleteLabel: string;
}

/** The finish line: the photos are in the vault and where, then the offer to delete the working copies. */
export function formatEditedCleanupCopy(input: EditedCleanupCopyInput): EditedCleanupCopy {
  const folderLabel = input.sessionName ? `imports/${input.sessionName}/edited/` : 'edited/';
  const filePhrase = `${input.fileCount} ${input.fileCount === 1 ? 'file' : 'files'}`;
  const sizeLabel = formatByteSize(input.totalBytes);
  const added = input.filesAdded ?? 0;
  const vaultFolder = input.vaultFolder?.trim() ?? '';
  return {
    heading:
      added > 0
        ? `Done — ${added} image ${added === 1 ? 'file was' : 'files were'} added to your vault`
        : 'Done — your photos are in your vault',
    destination: vaultFolder ? `Vault folder: ${vaultFolder}` : '',
    explanation: `${filePhrase} (${sizeLabel}) ${input.fileCount === 1 ? 'is' : 'are'} still in the working folder ${folderLabel}. You can delete these working copies to free disk space, or keep them for now.`,
    reassurance:
      'Deleting these copies only removes files inside edited/. Your vault files, your camera originals in raw/, and your original source folder are untouched.',
    keepLabel: 'Keep working copies',
    deleteLabel: input.fileCount > 0 ? `Delete ${filePhrase} (${sizeLabel})` : 'Delete working copies',
  };
}

/** Whether a planned import has at least one valid write ready to commit. */
export function canCommitPlan(summary: PlanSummary): boolean {
  return summary.validationValid && summary.willWrite > 0;
}

/** Label for the Review screen's commit button, naming partial splits explicitly. */
export function formatCommitButtonLabel(summary: PlanSummary): string {
  const failedCount = summary.failedCards?.length ?? 0;
  if (failedCount === 0 || summary.willWrite <= 0) {
    return ADD_TO_VAULT_LABEL;
  }
  const plannedShots = summary.artworks + summary.views + summary.others;
  if (plannedShots > 0) {
    return `Add ${plannedShots} ${plannedShots === 1 ? 'shot' : 'shots'} to vault · ${failedCount} left for Resume`;
  }
  return `${ADD_TO_VAULT_LABEL} · ${failedCount} left for Resume`;
}

export function isPartialCommitResult(result: ImportCommitResult): boolean {
  return Boolean(result.partial) || (result.remainingShots ?? 0) > 0;
}

export interface PartialCommitCopy {
  heading: string;
  body: string;
  guidance: string;
}

/** Explicit post-commit summary when some shots were archived and others remain for Resume. */
export function formatPartialCommitCopy(result: ImportCommitResult): PartialCommitCopy {
  const archived =
    result.committedShots ??
    result.summary.artworks + result.summary.views + result.summary.others;
  const remaining =
    result.remainingShots ??
    result.failedCards?.length ??
    result.summary.failedCards?.length ??
    0;
  const archivedWord = archived === 1 ? 'shot' : 'shots';
  const remainingWord = remaining === 1 ? 'shot remains' : 'shots remain';
  const stopped = result.stoppedReason ? ` The import stopped early: ${result.stoppedReason}` : '';
  return {
    heading: `Partly done — ${archived} ${archivedWord} added to your vault · ${remaining} not yet`,
    body: `${archived} ${archivedWord} ${archived === 1 ? 'was' : 'were'} added to your vault. ${remaining} ${remainingWord} in this import session.${stopped}`,
    guidance:
      'You can return to Describe to fix the remaining shots now, or close and add them later with Resume. The working copies in edited/ stay until every shot is in the vault.',
  };
}

/** Counts committed vs total archivable shots on a session record (null until at least one is committed). */
export function summarizeResumableShots(
  shots: Readonly<Record<string, Pick<ImportShotView, 'classification' | 'committedAt'>>>,
): { committedShots: number; totalShots: number } | null {
  const archivable = Object.values(shots).filter(
    (shot) => shot.classification !== 'reject',
  );
  const committedShots = archivable.filter((shot) => Boolean(shot.committedAt)).length;
  if (committedShots === 0) return null;
  return { committedShots, totalShots: archivable.length };
}

/** Remaining-shot phrase for partially committed resumable imports (e.g. `1 of 7 shots left`). */
export function formatResumePartialProgress(
  session: Pick<ResumableSummary, 'committedShots' | 'totalShots'>,
): string | null {
  if (
    typeof session.committedShots === 'number' &&
    session.committedShots > 0 &&
    typeof session.totalShots === 'number' &&
    session.totalShots > 0
  ) {
    const remaining = Math.max(0, session.totalShots - session.committedShots);
    return `${remaining} of ${session.totalShots} ${session.totalShots === 1 ? 'shot' : 'shots'} left`;
  }
  return null;
}

export function formatResumeProgress(
  session: Pick<ResumableSummary, 'progress' | 'committedShots' | 'totalShots'>,
): string {
  return formatResumePartialProgress(session) ?? session.progress;
}

/** The line above the shots after a resume; null when the import was only just copied. */
export function formatResumeNotice(input: {
  resumed: boolean;
  shotCount: number;
  classifiedCount: number;
  inVaultCount: number;
  remainingCount: number;
}): string | null {
  if (!input.resumed) return null;
  const { shotCount, classifiedCount, inVaultCount, remainingCount } = input;
  if (inVaultCount > 0) {
    return `Resumed — ${inVaultCount} in your vault · ${remainingCount} ${
      remainingCount === 1 ? 'shot' : 'shots'
    } left`;
  }
  return classifiedCount === shotCount
    ? `Resumed — all ${shotCount} shots classified`
    : `Resumed — ${classifiedCount} of ${shotCount} shots classified`;
}

export type EventAutofillField =
  | 'eventName'
  | 'kind'
  | 'openingDate'
  | 'closingDate'
  | 'venue'
  | 'city'
  | 'country'
  | 'curator';

export type EventAutofillMap = Partial<Record<EventAutofillField, boolean>>;

export interface EventSelectionSource {
  eventId: string;
  title: string;
  kind: EventKind | null;
  year: string | null;
  openingDate?: string | null;
  closingDate?: string | null;
  venue: string | null;
  city: string | null;
  country: string | null;
  curators: readonly string[];
}

/** Secondary line for event suggestions: `venue · city · year` so same-name shows are distinguishable. */
export function formatEventCandidateDetail(
  event: Pick<EventSelectionSource, 'venue' | 'city' | 'year' | 'openingDate'>,
): string | undefined {
  const parts = [
    event.venue?.trim() ?? '',
    event.city?.trim() ?? '',
    event.year?.trim() || deriveYear(event.openingDate ?? ''),
  ].filter((part) => part.length > 0);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

const EVENT_OPTIONAL_STRING_FIELDS = [
  'openingDate',
  'closingDate',
  'venue',
  'city',
  'country',
] as const;

/**
 * Applies a chosen archive event onto the StepContext draft without clobbering any field the user
 * has manually edited in this session, marking newly filled fields as autofilled.
 */
export function applyEventSelection(input: {
  draft: EventDraft;
  event: EventSelectionSource;
  manualFields: Readonly<EventAutofillMap>;
  autofilledFields: Readonly<EventAutofillMap>;
  eventFilledFields?: Readonly<EventAutofillMap>;
}): { draft: EventDraft; autofilledFields: EventAutofillMap } {
  const { draft, event, manualFields, autofilledFields, eventFilledFields } = input;
  const previouslyFilled = eventFilledFields ?? autofilledFields;
  const nextDraft: EventDraft = {
    ...draft,
    eventName: event.title,
    eventNameDirty: event.title.trim().length > 0,
  };
  const nextAutofilled: EventAutofillMap = { ...autofilledFields };

  if (event.title.trim().length > 0) {
    nextAutofilled.eventName = true;
  } else {
    delete nextAutofilled.eventName;
  }

  if (manualFields.kind) {
    delete nextAutofilled.kind;
  } else if (event.kind) {
    nextDraft.kind = event.kind;
    nextAutofilled.kind = true;
  } else {
    delete nextAutofilled.kind;
  }

  for (const field of EVENT_OPTIONAL_STRING_FIELDS) {
    if (manualFields[field]) {
      delete nextAutofilled[field];
      continue;
    }
    const val = event[field]?.trim() ?? '';
    if (val) {
      nextDraft[field] = val;
      nextAutofilled[field] = true;
      if (field === 'country') {
        nextDraft.countryDirty = false;
      }
    } else {
      delete nextAutofilled[field];
      if (previouslyFilled[field]) {
        nextDraft[field] = '';
        if (field === 'country') {
          nextDraft.countryDirty = false;
        }
      }
    }
  }

  const curators = personNames(event.curators);
  if (manualFields.curator) {
    delete nextAutofilled.curator;
  } else if (curators.length > 0) {
    nextDraft.curator = curators;
    nextAutofilled.curator = true;
  } else {
    delete nextAutofilled.curator;
    if (previouslyFilled.curator) nextDraft.curator = [];
  }

  return { draft: nextDraft, autofilledFields: nextAutofilled };
}
