import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_CREDIT_TEMPLATE, resolveCredit } from '../../shared/credit';
import { resolveCreditArtistName } from '../../shared/profile';
import {
  applyCandidateToDraft,
  applyShotSuggestions,
  buildTitleCandidates,
  canEditShot,
  classifyCardDraft,
  countUndecidedCards,
  createDefaultBatchDefaults,
  createInitialCardDraft,
  findFirstUncommittedCardIndex,
  firstDescribeCardIndex,
  isClassifyComplete,
  formatDimensionsRaw,
  nextEditableCardIndex,
  orderCardsForDescribe,
  parseNumOrNull,
  sessionArtworksFromDrafts,
  updateCardDraft,
  withAutoJudged,
  applyFieldToOtherShots,
  otherShotsToChange,
  SESSION_WIDE_FIELDS,
  type SessionWideField,
  remainingToClassify,
  planTitleCorrection,
  renameSessionWork,
  type BatchOverrideKey,
  type CardDraft,
  type IngestWizardStep,
} from '../../shared/ingest-draft';
import { applyDraftChanges, diffDrafts, type DraftChanges } from '../../shared/draft-undo';
import { applyImportContextToDefaults } from '../../shared/import-context';
import {
  ORIGINALS_NOT_DELETED_SENTENCE,
  canCommitPlan,
  formatCommitButtonLabel,
  formatEditedCleanupCopy,
  formatPartialCommitCopy,
  formatResumeNotice,
  isPartialCommitResult,
  notInVaultYetSentence,
  summarizeEditedCopies,
  willAddSentence,
} from '../../shared/import-wizard-rules';
import {
  DEFAULT_REQUIRED_FIELDS,
  normalizeRequiredFields,
} from '../../shared/required-fields';
import {
  normalizeTitleQuery,
  resolveTitleSubmission,
  type TitleCandidate,
} from '../../shared/title-matcher';
import { DEFAULT_MAIN_LANGUAGE } from '../../shared/title-languages';
import {
  mergeMediumParts,
  mediumPartSuggestionValues,
  parseMediumParts,
  renderMediumParts,
} from '../../shared/medium-parts';
import {
  ARTWORK_TYPE_SEEDS,
  CURATOR_SEEDS,
  VIEW_KIND_SEEDS,
  deduplicateMultiValues,
  formatArtworkTypeLabel,
  normalizeArtworkTypeValue,
  parseMultiValueString,
} from '../../shared/vocabularies';
import type {
  ArchiveFieldSuggestions,
  ArtworkObjectEntry,
  ArtworkSummary,
  BatchIngestDefaults,
  CardCaptureBranch,
  IngestClassification,
  IngestCard,
  SuggestField,
} from '../../shared/types';
import type { TaskProgress } from '../../shared/progress';
import {
  isImportRefusal,
  type ImportCommitResult,
  type ImportPlanHandle,
  type ImportShotSuggestion,
  type ImportStageName,
  type PlanSummary,
} from '../../shared/import-session';
import {
  cardDraftClassification,
  cardDraftToDescribePatch,
  hydrateDraftsFromSession,
} from '../../shared/card-draft-session';
import {
  cardEmbeddedFields,
  syncEventFieldsWithFile,
} from '../../shared/embedded-fields';
import { cardMasterCandidates, swapCardMaster } from '../../shared/ingest-cards';
import { CardRail } from './ingest/CardRail';
import { useAdvanceShortcut } from './advance-shortcut';
import { ClassifyStage } from './ingest/ClassifyStage';
import { DescribeStage, resolveDescribePhotographerCredit } from './ingest/DescribeStage';
import type { SessionWideOffer } from './ingest/SessionWideChoice';
import { ImportFlow } from './import/ImportFlow';
import { ProgressBar } from './ProgressBar';
import { runWithTypedText } from './save-shortcut';
import type { ComboboxOption } from './SmartCombobox';
import { hasOpenDialog } from './TopBar';
import { resolveActiveEditableElement } from '../lib/keyboard-focus';

type DraftPass = 'classify' | 'describe';

/** One undoable change of the classify or describe pass. */
interface DraftStep {
  changes: DraftChanges;
  /** Set for "All remaining are Artwork": how many shots it classified. */
  bulkCount?: number;
  /** Set for "All other shots": the shot and field the value came from. */
  wide?: { cardId: string; field: SessionWideField; appliedCount: number };
}

type DraftHistory = Record<DraftPass, { undo: readonly DraftStep[]; redo: readonly DraftStep[] }>;

const EMPTY_DRAFT_HISTORY: DraftHistory = {
  classify: { undo: [], redo: [] },
  describe: { undo: [], redo: [] },
};

/**
 * Ctrl+Tab / Ctrl+Shift+Tab cycle shots like browser tabs. Unlike the plain navigation keys this
 * must fire while focus sits in a text input, so the keydown handler checks it before the
 * editable-target guard.
 */
export function shotCycleDelta(event: {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}): -1 | 0 | 1 {
  if (event.key !== 'Tab' || (!event.ctrlKey && !event.metaKey) || event.altKey) return 0;
  return event.shiftKey ? -1 : 1;
}

/** Walk the describe order by one slot, clamped at both ends; shared by ↓/→ and Next Shot. */
export function stepShotIndex(
  order: readonly number[],
  currentIdx: number,
  delta: number,
): number {
  const pos = order.indexOf(currentIdx);
  const base = pos < 0 ? 0 : pos;
  const target = order[Math.min(order.length - 1, Math.max(0, base + delta))];
  return target ?? currentIdx;
}

/** Classification shortcut on the Classify pass; `3` (Other) works in every capture type. */
export function classifyShortcutDecision(
  key: string,
  captureType: BatchIngestDefaults['captureType'],
): IngestClassification | null {
  if (key === '1') return 'artwork';
  if (key === '2' && captureType !== 'studio') return 'view';
  if (key === '3') return 'other';
  if (key.toLowerCase() === 'x') return 'exclude';
  return null;
}

/** The primary button of each wizard pass; Ctrl+Enter clicks exactly this one. */
export function ingestAdvanceSelector(step: IngestWizardStep): string | null {
  if (step === 'classify') return '[data-testid="ingest-classify-continue-btn"]';
  if (step === 'describe') return '[data-testid="ingest-review-summary-btn"]';
  if (step === 'summary') return '[data-testid="import-commit"]';
  return null;
}

/**
 * Derives the batch-default credit line from profile/display defaults without letting the
 * cosmetic `'TEKA'` placeholder leak into credits on a fresh vault.
 */
export function resolveWizardDefaultCredit(input: {
  creditTemplate: string;
  artistProfileName?: string | null;
  userDisplayName?: string | null;
  photographer?: string | null;
  venue?: string | null;
  year?: string | null;
}): string {
  const artistName = resolveCreditArtistName({
    artistName: input.artistProfileName,
    displayName: input.userDisplayName,
  });
  if (!artistName) return '';
  return resolveCredit({
    template: input.creditTemplate,
    artistName,
    photographer: input.photographer,
    venue: input.venue,
    year: input.year,
  });
}

export interface EditedCopiesCleanupPromptProps {
  fileCount: number;
  totalBytes: number;
  sessionName?: string | null;
  /** Image files this import added, and the vault folder they are in now. */
  filesAdded?: number;
  vaultFolder?: string;
  busy: boolean;
  onKeep: () => void;
  onDelete: () => void;
}

/** The finish line: done and where, then the offer to delete the `edited/` working copies. */
export const EditedCopiesCleanupPrompt: React.FC<EditedCopiesCleanupPromptProps> = ({
  fileCount,
  totalBytes,
  sessionName,
  filesAdded,
  vaultFolder,
  busy,
  onKeep,
  onDelete,
}) => {
  const copy = formatEditedCleanupCopy({
    fileCount,
    totalBytes,
    sessionName,
    filesAdded,
    vaultFolder,
  });
  return (
    <div
      data-testid="import-committed"
      className="py-2 flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1.5">
        <h3
          data-testid="import-edited-heading"
          className="font-editorial text-[22px] font-normal m-0"
        >
          {copy.heading}
        </h3>
        {copy.destination && (
          <div data-testid="import-destination" className="break-all">
            {copy.destination}
          </div>
        )}
        <div data-testid="import-edited-explanation" style={{ color: 'var(--text-secondary)' }}>
          {copy.explanation}
        </div>
        <div
          data-testid="import-edited-reassurance"
          className="text-[12px]"
          style={{ color: 'var(--text-muted)' }}
        >
          {copy.reassurance}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="import-keep-copies"
          disabled={busy}
          onClick={onKeep}
          className="h-8 px-4 text-[12px] font-medium border-0 rounded-[5px] cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default"
          style={{
            backgroundColor: 'var(--accent-bg)',
            color: 'var(--accent-fg)',
          }}
        >
          {copy.keepLabel}
        </button>
        <button
          type="button"
          data-testid="import-delete-copies"
          disabled={busy}
          onClick={onDelete}
          className="h-8 px-4 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
          style={{ color: 'var(--text-secondary)' }}
        >
          {copy.deleteLabel}
        </button>
      </div>
    </div>
  );
};

export interface PartialCommitNoticeProps {
  result: ImportCommitResult;
  busy?: boolean;
  onReturnToDescribe?: () => void;
  onDone?: () => void;
}

/** Explicit post-commit summary when some shots were archived and others remain for Resume. */
export const PartialCommitNotice: React.FC<PartialCommitNoticeProps> = ({
  result,
  busy = false,
  onReturnToDescribe,
  onDone,
}) => {
  const copy = formatPartialCommitCopy(result);
  return (
    <div
      data-testid="import-partial-committed"
      className="py-2 flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1.5">
        <div data-testid="import-partial-heading" className="font-medium">
          {copy.heading}
        </div>
        <div data-testid="import-partial-body" style={{ color: 'var(--text-secondary)' }}>
          {copy.body}
        </div>
        <div
          data-testid="import-partial-guidance"
          className="text-[12px]"
          style={{ color: 'var(--text-muted)' }}
        >
          {copy.guidance}
        </div>
      </div>
      {(onReturnToDescribe || onDone) && (
        <div className="flex flex-wrap gap-2">
          {onReturnToDescribe && (
            <button
              type="button"
              data-testid="import-partial-fix-btn"
              disabled={busy}
              onClick={onReturnToDescribe}
              className="h-8 px-4 text-[12px] font-medium border-0 rounded-[5px] cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default"
              style={{
                backgroundColor: 'var(--accent-bg)',
                color: 'var(--accent-fg)',
              }}
            >
              Fix remaining in Describe
            </button>
          )}
          {onDone && (
            <button
              type="button"
              data-testid="import-partial-done-btn"
              disabled={busy}
              onClick={onDone}
              className="h-8 px-4 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
              style={{ color: 'var(--text-secondary)' }}
            >
              Done for now
            </button>
          )}
        </div>
      )}
    </div>
  );
};

/** Counts committed vs remaining archivable shots (excluding rejected shots), matching `summarizeResumableShots`. */
export function countResumableWizardShots(
  cards: readonly IngestCard[],
  drafts: Readonly<Record<string, CardDraft | undefined>>,
): { committedCount: number; remainingCount: number; totalArchivableCount: number } {
  const archivable = cards.filter(
    (card) => drafts[card.cardId]?.classification !== 'exclude',
  );
  const committedCount = archivable.filter(
    (card) => !canEditShot(drafts[card.cardId]),
  ).length;
  return {
    committedCount,
    remainingCount: archivable.length - committedCount,
    totalArchivableCount: archivable.length,
  };
}

/** Creates the fresh draft for a split card without modifying the source card's draft. */
export function createSplitCardDrafts(
  prevDrafts: Readonly<Record<string, CardDraft>>,
  _prevCards: readonly IngestCard[],
  nextCards: readonly IngestCard[],
  _sourceCardId: string,
  newCardId: string,
  defaults: BatchIngestDefaults,
): { fresh: CardDraft; nextDrafts: Record<string, CardDraft> } {
  const splitCard = nextCards.find((card) => card.cardId === newCardId);
  const fresh = createInitialCardDraft(defaults, splitCard);
  return {
    fresh,
    nextDrafts: {
      ...prevDrafts,
      [newCardId]: fresh,
    },
  };
}

export interface ImportCommitButtonProps {
  summary: PlanSummary;
  busy: boolean;
  onCommit: () => void;
}

/** Review commit button: stays enabled whenever at least one valid write is planned. */
export const ImportCommitButton: React.FC<ImportCommitButtonProps> = ({
  summary,
  busy,
  onCommit,
}) => (
  <button
    type="button"
    data-testid="import-commit"
    disabled={busy || !canCommitPlan(summary)}
    onClick={onCommit}
    className="h-8 px-4 text-[12px] font-medium border-0 rounded-[5px] cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default"
    style={{
      backgroundColor: 'var(--accent-bg)',
      color: 'var(--accent-fg)',
    }}
  >
    {formatCommitButtonLabel(summary)}
  </button>
);

export interface ImportReviewContentProps {
  plan: ImportPlanHandle;
  drafts: Readonly<Record<string, CardDraft>>;
  targetArchiveRoot: string;
  importSessionName?: string | null;
  commitResult: ImportCommitResult | null;
  editedCopiesSummary: { fileCount: number; totalBytes: number };
  busy: boolean;
  onKeepCopies: () => void;
  onDeleteCopies: () => void;
  onReturnToDescribe?: () => void;
  onDoneAfterPartial?: () => void;
}

/** Review screen body: counts, persistent failed-card list, zero-write notice, and commit result. */
export const ImportReviewContent: React.FC<ImportReviewContentProps> = ({
  plan,
  drafts,
  targetArchiveRoot,
  importSessionName,
  commitResult,
  editedCopiesSummary,
  busy,
  onKeepCopies,
  onDeleteCopies,
  onReturnToDescribe,
  onDoneAfterPartial,
}) => {
  const failedCards = plan.summary.failedCards ?? [];
  const alreadyCommitted = plan.summary.alreadyCommitted ?? 0;
  const fileChanges = plan.summary.fileChanges ?? [];

  return (
    <div
      data-testid="import-review"
      className="flex-1 overflow-y-auto p-6 flex flex-col gap-4 text-[13px]"
    >
      <div className="flex flex-col gap-1">
        {!commitResult && (
          <h3
            data-testid="import-review-title"
            className="font-editorial text-[22px] font-normal m-0"
          >
            {canCommitPlan(plan.summary) ? 'Ready to add to your vault' : 'Not ready to add yet'}
          </h3>
        )}
        {importSessionName && (
          <div data-testid="import-review-name" style={{ color: 'var(--text-secondary)' }}>
            Import: {importSessionName}
          </div>
        )}
        <div data-testid="import-review-counts" className="font-medium">
          {plan.summary.artworks} artwork{plan.summary.artworks === 1 ? '' : 's'} ·{' '}
          {plan.summary.views} view{plan.summary.views === 1 ? '' : 's'} ·{' '}
          {plan.summary.others} other{plan.summary.others === 1 ? '' : 's'} ·{' '}
          {plan.summary.rejected} rejected
          {alreadyCommitted > 0 ? ` · ${alreadyCommitted} already in your vault` : ''}
        </div>
        {!commitResult && (
          <>
            <div data-testid="import-review-will-write" className="break-all">
              {willAddSentence(plan.summary.willWrite, targetArchiveRoot)}
            </div>
            <div
              data-testid="import-originals-not-deleted"
              style={{ color: 'var(--text-secondary)' }}
            >
              {ORIGINALS_NOT_DELETED_SENTENCE}
            </div>
          </>
        )}
      </div>

      {failedCards.length > 0 && (
        <div
          data-testid="import-failed-cards"
          className="border-l-2 pl-3 py-0.5 flex flex-col gap-2"
          style={{
            borderColor: 'var(--alert-error)',
          }}
        >
          <div
            data-testid="import-failed-cards-heading"
            className="font-medium"
            style={{ color: 'var(--alert-error)' }}
          >
            Cannot be added yet — left for Resume
          </div>
          <ul className="m-0 pl-4 flex flex-col gap-1 text-[12px]">
            {failedCards.map((entry) => {
              const title = drafts[entry.cardId]?.workTitle.trim() || entry.baseName;
              return (
                <li
                  key={entry.cardId}
                  data-testid="import-failed-card-row"
                  data-card-id={entry.cardId}
                >
                  <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                    {title}
                  </span>
                  {' — '}
                  <span style={{ color: 'var(--text-secondary)' }}>{entry.reason}</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {!commitResult && plan.summary.willWrite <= 0 && (
        <div
          data-testid="import-nothing-to-commit"
          className="py-1 text-[12px]"
          style={{ color: 'var(--text-secondary)' }}
        >
          {failedCards.length > 0
            ? 'Nothing can be added yet — fix the shots listed above in Describe, then review again.'
            : 'Nothing can be added yet — no shot in this import has an image file to add.'}
        </div>
      )}

      {plan.summary.kept.length > 0 && (
        <details
          data-testid="import-kept"
          className="py-1"
        >
          <summary className="cursor-pointer">
            {plan.summary.kept.length} images stay in the import (see below)
          </summary>
          <ul
            className="mt-2 flex flex-col gap-1 text-[12px]"
            style={{ color: 'var(--text-secondary)' }}
          >
            {plan.summary.kept.map((line) => (
              <li key={`${line.shot}:${line.file}`} data-testid="import-kept-line">
                {line.shot}: {line.file} — {line.reason}
              </li>
            ))}
          </ul>
        </details>
      )}

      {plan.summary.outlierLines.length > 0 && (
        <details
          data-testid="import-outliers-review"
          className="py-1"
        >
          <summary className="cursor-pointer">
            {plan.summary.outlierLines.length} files look unrelated to the rest (see why)
          </summary>
          <ul
            className="mt-2 flex flex-col gap-1 text-[12px]"
            style={{ color: 'var(--text-secondary)' }}
          >
            {plan.summary.outlierLines.map((line) => (
              <li
                key={`${line.shot}:${line.file}:${line.reason}`}
                data-testid="import-outlier-line"
              >
                {line.shot}: {line.file} — {line.reason}
              </li>
            ))}
          </ul>
        </details>
      )}

      {fileChanges.length > 0 && (
        <details
          data-testid="import-file-changes"
          className="py-1"
        >
          <summary className="cursor-pointer">
            {fileChanges.length} value{fileChanges.length === 1 ? '' : 's'} already in the files will
            change
          </summary>
          <ul
            className="mt-2 flex flex-col gap-1 text-[12px]"
            style={{ color: 'var(--text-secondary)' }}
          >
            {fileChanges.map((line, index) => (
              <li
                key={`${line.shot}:${line.field}:${index}`}
                data-testid="import-file-change-line"
              >
                {line.shot} — {line.field}: “{line.before}”{' '}
                {line.after ? `becomes “${line.after}”` : 'is removed'}
              </li>
            ))}
          </ul>
        </details>
      )}

      {plan.summary.missingMetadata.length > 0 && (
        <div data-testid="import-missing-metadata" style={{ color: 'var(--text-secondary)' }}>
          Details missing: {plan.summary.missingMetadata.join('; ')}
        </div>
      )}

      {!plan.summary.validationValid && (
        <div data-testid="import-validation-error" style={{ color: 'var(--alert-error)' }}>
          These photos cannot be added yet:{' '}
          {plan.summary.validationErrors[0] ?? 'go back to Classify and check each shot.'}
        </div>
      )}

      {commitResult &&
        (isPartialCommitResult(commitResult) ? (
          <PartialCommitNotice
            result={commitResult}
            busy={busy}
            onReturnToDescribe={onReturnToDescribe}
            onDone={onDoneAfterPartial}
          />
        ) : (
          <EditedCopiesCleanupPrompt
            fileCount={editedCopiesSummary.fileCount}
            totalBytes={editedCopiesSummary.totalBytes}
            sessionName={importSessionName}
            filesAdded={commitResult.filesWritten}
            vaultFolder={targetArchiveRoot}
            busy={busy}
            onKeep={onKeepCopies}
            onDelete={onDeleteCopies}
          />
        ))}
    </div>
  );
};

export type IngestSaveNoticeState = 'saved' | 'writing' | 'hidden';

export interface IngestSaveNoticeInput {
  /** A session is on screen and can still be resumed (not finished or fully committed). */
  resumable: boolean;
  /** A write of the session is pending or on the wire. */
  writing: boolean;
  /** The last write failed; the existing error surface speaks instead of this notice. */
  failed: boolean;
}

/** Green only when the session is resumable, a write is not pending, and nothing failed. */
export function resolveIngestSaveNotice(input: IngestSaveNoticeInput): IngestSaveNoticeState {
  if (!input.resumable || input.failed) return 'hidden';
  return input.writing ? 'writing' : 'saved';
}

/**
 * The header's truthful save notice. It is absent when there is nothing to resume, grey while the
 * session is being written, and green only once every pending write has landed.
 */
export const IngestSaveNotice: React.FC<{ state: IngestSaveNoticeState }> = ({ state }) => {
  if (state === 'hidden') return null;
  const writing = state === 'writing';
  return (
    <div
      data-testid="ingest-save-notice"
      data-state={state}
      className="text-[11px] shrink-0"
      style={{ color: writing ? 'var(--text-muted)' : 'var(--alert-success)' }}
    >
      {writing ? 'Writing…' : 'Import progress is saved — safe to close and resume later.'}
    </div>
  );
};

interface IngestWizardProps {
  defaultArchiveRoot: string | null;
  archiveArtworks: ArtworkSummary[];
  requiredFields?: readonly string[];
  onClose: () => void;
  onCompleted: (targetArchiveRoot: string) => Promise<void>;
  /** A session id handed over from the Browse banner's Resume; consumed once, then cleared. */
  pendingResumeId?: string | null;
  onPendingResumeConsumed?: () => void;
  /** Opens a source folder refused as a vault, then leaves the wizard. */
  onOpenVault?: (vaultPath: string) => Promise<void> | void;
  /** Opens the list of keyboard shortcuts. */
  onShowShortcuts?: () => void;
  /** False while hidden behind another mode so shortcuts and focus actions pause without losing state. */
  active?: boolean;
}

export const IngestWizard: React.FC<IngestWizardProps> = ({
  defaultArchiveRoot,
  archiveArtworks,
  requiredFields = DEFAULT_REQUIRED_FIELDS,
  onClose,
  onCompleted,
  pendingResumeId,
  onPendingResumeConsumed,
  onOpenVault,
  onShowShortcuts,
  active = true,
}) => {
  const reqFieldSet = useMemo(
    () => new Set(normalizeRequiredFields(requiredFields)),
    [requiredFields],
  );
  const isReq = (key: string) => reqFieldSet.has(key);

  const [step, setStep] = useState<IngestWizardStep>('prestage');
  const [importSessionId, setImportSessionId] = useState<string | null>(null);
  const [importSessionName, setImportSessionName] = useState<string | null>(null);
  const [editedDir, setEditedDir] = useState<string | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);

  const [targetArchiveRoot, setTargetArchiveRoot] = useState<string>(defaultArchiveRoot ?? '');
  const [batchDefaults, setBatchDefaults] = useState<BatchIngestDefaults>(() =>
    createDefaultBatchDefaults(),
  );
  const [creditTouched] = useState(false);
  const [creditTemplate, setCreditTemplate] = useState(DEFAULT_CREDIT_TEMPLATE);
  const [userDisplayName, setUserDisplayName] = useState('');
  const [mainLanguage, setMainLanguage] = useState(DEFAULT_MAIN_LANGUAGE);
  const [secondLanguage, setSecondLanguage] = useState<string | null>(null);
  const [artistProfileName, setArtistProfileName] = useState('');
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
  // Set as soon as the artist edits the medium chips. The profile/vault defaults arrive asynchronously and used to
  // re-seed `defaultMedia` after a deliberate clear, so a cleared chip came back a second later.
  const mediumTouchedRef = useRef(false);

  // The import-session core writes `<vault>/imports/<name>`; every verb and every card read uses
  // that same root, so the session the flow created is the one the classify pass reads back.
  const importsRoot = useMemo(() => {
    const vault = targetArchiveRoot.trim();
    return vault ? `${vault.replace(/[\\/]+$/, '')}/imports` : '';
  }, [targetArchiveRoot]);

  const sessionIdRef = useRef<string | null>(null);
  const sessionStageRef = useRef<ImportStageName | null>(null);
  const importsRootRef = useRef('');
  const hydratedRef = useRef(false);
  const draftsRef = useRef<Record<string, CardDraft>>({});
  const persistedRef = useRef<Map<string, string>>(new Map());
  const pendingRef = useRef<Set<string>>(new Set());
  // Shots whose form was filled in but never saved; saved before planning, which reads the session.
  const neverSavedRef = useRef<Set<string>>(new Set());
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cardsRef = useRef<readonly IngestCard[]>([]);
  const batchDefaultsRef = useRef<BatchIngestDefaults>(createDefaultBatchDefaults());
  const stepRef = useRef<IngestWizardStep>('prestage');
  const activeCardIdxRef = useRef(0);
  // Bumped when a session opens or the wizard goes away: a late answer must not touch newer decisions.
  const suggestionRunRef = useRef(0);
  const describeOrderRef = useRef<number[]>([]);
  // The work a shot was linked to before its title was retyped: typing clears the link.
  const unlinkedRef = useRef<{ cardId: string; invNo: string } | null>(null);

  const [cards, setCards] = useState<IngestCard[]>([]);
  const [activeCardIdx, setActiveCardIdx] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, CardDraft>>({});
  const [sessionWorks, setSessionWorks] = useState<ArtworkObjectEntry[]>([]);
  const [resumeNotice, setResumeNotice] = useState<string | null>(null);
  const [renameAsk, setRenameAsk] = useState<{
    cardId: string;
    invNo: string;
    oldTitle: string;
    artwork: ArtworkObjectEntry;
  } | null>(null);
  // Fields the user just changed on one shot, and how many other shots took the change since.
  const [sessionWideEdit, setSessionWideEdit] = useState<{
    cardId: string;
    fields: Partial<Record<SessionWideField, { appliedCount?: number }>>;
    /** The field changed last; Ctrl+Shift+A applies it. */
    last?: SessionWideField;
  } | null>(null);
  // Esc on the rename question opens the title field again with what was typed.
  const [titleEditRequest, setTitleEditRequest] = useState<{
    cardId: string;
    previous: string;
  } | null>(null);
  const [draftHistory, setDraftHistory] = useState<DraftHistory>(EMPTY_DRAFT_HISTORY);
  const draftHistoryRef = useRef<DraftHistory>(EMPTY_DRAFT_HISTORY);
  // Ctrl+Z in a text field takes back typing, unless a change to many shots came after the typing.
  const undoInFieldRef = useRef(false);
  const applyLastToAllShotsRef = useRef<() => boolean>(() => false);
  const [suggestions, setSuggestions] = useState<Record<string, ImportShotSuggestion>>({});
  const [masterNotice, setMasterNotice] = useState<string | null>(null);
  const [splitOpen, setSplitOpen] = useState(false);

  const [plan, setPlan] = useState<ImportPlanHandle | null>(null);
  const [commitResult, setCommitResult] = useState<ImportCommitResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [writesInFlight, setWritesInFlight] = useState(0);
  const [taskProgress, setTaskProgress] = useState<TaskProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Latest values for the flush path (unmount runs with the first-render closure).
  sessionIdRef.current = importSessionId;
  importsRootRef.current = importsRoot;
  draftsRef.current = drafts;
  cardsRef.current = cards;
  batchDefaultsRef.current = batchDefaults;
  stepRef.current = step;
  activeCardIdxRef.current = activeCardIdx;

  /**
   * A truthful count of the session writes still on the wire. The write verbs are fire-and-forget
   * in several places, so the header had no state it could read; counting the promises that are
   * actually pending is the only way to never claim "saved" mid-write.
   */
  const trackWrite = useCallback(<T,>(write: Promise<T>): Promise<T> => {
    setWritesInFlight((count) => count + 1);
    return write.finally(() => {
      setWritesInFlight((count) => Math.max(0, count - 1));
    });
  }, []);

  /**
   * D-72's discipline, new destination: at most one write 300 ms after the artist stops editing,
   * one more on a switch/unmount, and only for drafts that actually changed. Each changed card is a
   * `describeShot` merge on `session.json`; classification travels through `decideShot` instead.
   */
  const flushNow = useCallback(() => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    if (!hydratedRef.current) return;
    const sessionId = sessionIdRef.current;
    const root = importsRootRef.current;
    const cardsNow = cardsRef.current;
    if (!sessionId || !root || cardsNow.length === 0) return;

    const draftsNow = draftsRef.current;
    for (const card of cardsNow) {
      const draft = draftsNow[card.cardId];
      if (!draft || !canEditShot(draft)) continue;
      const serialized = JSON.stringify(draft);
      if (persistedRef.current.get(card.cardId) === serialized) {
        pendingRef.current.delete(card.cardId);
        continue;
      }
      persistedRef.current.set(card.cardId, serialized);
      pendingRef.current.delete(card.cardId);
      void trackWrite(
        window.teka.describeImportShot(
          root,
          sessionId,
          card.cardId,
          cardDraftToDescribePatch(draft),
        ),
      ).catch(() => {
        persistedRef.current.delete(card.cardId);
        pendingRef.current.add(card.cardId);
      });
    }
  }, [trackWrite]);

  /**
   * Persist every dirty describe draft and wait for the writes. The plan reads the session record,
   * not component state, so the last keystrokes must be on disk before `getImportPlan` is called.
   */
  const flushAndWait = useCallback(async () => {
    flushNow();
    if (!hydratedRef.current) return;
    const sessionId = sessionIdRef.current;
    const root = importsRootRef.current;
    const cardsNow = cardsRef.current;
    if (!sessionId || !root || cardsNow.length === 0) return;

    const draftsNow = draftsRef.current;
    const writes: Array<Promise<unknown>> = [];
    for (const card of cardsNow) {
      const draft = draftsNow[card.cardId];
      if (!draft || !canEditShot(draft)) continue;
      const serialized = JSON.stringify(draft);
      if (persistedRef.current.get(card.cardId) === serialized) continue;
      persistedRef.current.set(card.cardId, serialized);
      pendingRef.current.delete(card.cardId);
      writes.push(
        trackWrite(
          window.teka
            .describeImportShot(root, sessionId, card.cardId, cardDraftToDescribePatch(draft))
            .catch((error: unknown) => {
              persistedRef.current.delete(card.cardId);
              pendingRef.current.add(card.cardId);
              throw error;
            }),
        ),
      );
    }
    await Promise.all(writes);
  }, [flushNow, trackWrite]);

  const selectCard = useCallback(
    (idx: number) => {
      flushNow();
      setActiveCardIdx(idx);
      setMasterNotice(null);
      setTitleEditRequest(null);
      // The split panel belongs to the card it was opened on; a single-file card has no strip to
      // close it, so navigation ends split mode too.
      setSplitOpen(false);
    },
    [flushNow],
  );

  /** One classification decision, recorded through the session verb; undo can make it undecided. */
  const persistClassification = useCallback(
    (cardId: string, classification: IngestClassification) => {
      const sessionId = sessionIdRef.current;
      const root = importsRootRef.current;
      if (!sessionId || !root) return;
      void trackWrite(
        window.teka.decideImportShot(
          root,
          sessionId,
          cardId,
          cardDraftClassification(classification),
        ),
      ).catch((err) => setError(err instanceof Error ? err.message : String(err)));
    },
    [trackWrite],
  );

  /** The works a view takes from its file are works of this session, like the ones typed into it. */
  const addDraftWorks = useCallback((added: readonly CardDraft[]) => {
    const works = added.flatMap((draft) => draft.createdWorks ?? []);
    setSessionWorks((prev) => {
      const next = [...prev];
      for (const work of works) {
        if (!next.some((known) => known.invNo === work.invNo)) next.push(work);
      }
      return next.length > prev.length ? next : prev;
    });
  }, []);

  /**
   * Pre-selects Artwork or View on shots nobody has classified, where the picture is clear. Each one is
   * an ordinary decision on the session record. It is not an undo step: it lands while the user works,
   * and Ctrl+Z must take back what the user did last. The selected shot stays selected.
   */
  const suggestClassifications = useCallback(
    async (cardIds: string[]): Promise<void> => {
      const sessionId = sessionIdRef.current;
      const root = importsRootRef.current;
      if (!sessionId || !root || cardIds.length === 0) return;
      if (batchDefaultsRef.current.captureType === 'studio') return;
      if (typeof window.teka.suggestImportClassifications !== 'function') return;
      const run = suggestionRunRef.current;
      // Suggestions only save time: without them every shot is classified by hand.
      const reply = await window.teka
        .suggestImportClassifications(root, sessionId, cardIds)
        .catch(() => null);
      if (!reply || isImportRefusal(reply)) return;
      if (run !== suggestionRunRef.current || stepRef.current !== 'classify') return;
      const { drafts: after, applied } = applyShotSuggestions(
        draftsRef.current,
        cardsRef.current,
        reply.data,
        batchDefaultsRef.current.captureType,
      );
      if (applied.length === 0) return;
      draftsRef.current = after;
      setDrafts(after);
      addDraftWorks(applied.map(({ cardId }) => after[cardId]));
      setSuggestions((prev) => ({
        ...prev,
        ...Object.fromEntries(applied.map((entry) => [entry.cardId, entry])),
      }));
      for (const { cardId } of applied) persistClassification(cardId, after[cardId].classification);
    },
    [addDraftWorks, persistClassification],
  );

  useEffect(
    () => () => {
      suggestionRunRef.current += 1;
    },
    [],
  );

  const changeDraftHistory = useCallback((next: DraftHistory) => {
    draftHistoryRef.current = next;
    setDraftHistory(next);
  }, []);

  /** Makes the change from `before` to `after` undoable in its pass. */
  const recordDraftStep = useCallback(
    (
      pass: DraftPass,
      before: Record<string, CardDraft>,
      after: Record<string, CardDraft>,
      extra: Omit<DraftStep, 'changes'> = {},
    ) => {
      const changes = diffDrafts(before, after);
      if (!changes) return;
      undoInFieldRef.current = true;
      const history = draftHistoryRef.current;
      changeDraftHistory({
        ...history,
        [pass]: { undo: [...history[pass].undo, { ...extra, changes }], redo: [] },
      });
    },
    [changeDraftHistory],
  );

  /** Undo or redo in one pass. Returns false when there is nothing to take back or do again. */
  const runDraftStep = useCallback(
    (pass: DraftPass, direction: 'undo' | 'redo'): boolean => {
      const history = draftHistoryRef.current;
      const { undo, redo } = history[pass];
      const step = (direction === 'undo' ? undo : redo).at(-1);
      if (!step) return false;
      const before = draftsRef.current;
      const { drafts: after, changedCardIds } = applyDraftChanges(before, step.changes, direction);
      draftsRef.current = after;
      setDrafts(after);
      changeDraftHistory({
        ...history,
        [pass]:
          direction === 'undo'
            ? { undo: undo.slice(0, -1), redo: [...redo, step] }
            : { undo: [...undo, step], redo: redo.slice(0, -1) },
      });
      undoInFieldRef.current = true;
      for (const cardId of changedCardIds) {
        if (after[cardId].classification !== before[cardId].classification) {
          persistClassification(cardId, after[cardId].classification);
        }
      }
      // Show the shot it was about; a change to all remaining shots leaves the view where it is.
      const shownCardId = step.wide?.cardId ?? (step.bulkCount === undefined ? changedCardIds[0] : null);
      const shownIdx = cardsRef.current.findIndex((card) => card.cardId === shownCardId);
      if (shownIdx >= 0 && shownIdx !== activeCardIdxRef.current) selectCard(shownIdx);
      const { wide } = step;
      if (wide) {
        setSessionWideEdit((prev) => ({
          cardId: wide.cardId,
          fields: {
            ...(prev?.cardId === wide.cardId ? prev.fields : {}),
            [wide.field]: direction === 'undo' ? {} : { appliedCount: wide.appliedCount },
          },
          last: wide.field,
        }));
      }
      return true;
    },
    [changeDraftHistory, persistClassification, selectCard],
  );

  /** Mixed-capture branch toggle: switching a card to Studio turns a view back into an artwork. */
  const handleBranchChange = useCallback(
    (cardId: string, branch: CardCaptureBranch) => {
      if (!canEditShot(draftsRef.current[cardId])) return;
      const current = draftsRef.current[cardId];
      const classification =
        branch === 'studio' && current?.classification === 'view'
          ? 'artwork'
          : (current?.classification ?? 'artwork');
      if (classification !== current?.classification) {
        persistClassification(cardId, classification);
      }
      const card = cardsRef.current.find((entry) => entry.cardId === cardId);
      setDrafts((prev) => {
        const next = updateCardDraft(prev, cardId, { cardBranch: branch, classification });
        if (!next[cardId]) return next;
        // A studio shot has its own event, an event shot the import's: decide those fields again.
        return {
          ...next,
          [cardId]: syncEventFieldsWithFile(
            classification === current?.classification
              ? next[cardId]
              : withAutoJudged(next[cardId], false),
            cardEmbeddedFields(card),
            batchDefaultsRef.current,
          ),
        };
      });
    },
    [persistClassification],
  );

  /** `M`: the chosen file becomes the archived master; the file itself is untouched. */
  const handlePickMaster = useCallback((cardId: string, fsPath: string) => {
    if (!canEditShot(draftsRef.current[cardId])) return;
    const sessionId = sessionIdRef.current;
    const root = importsRootRef.current;
    const name = fsPath.split(/[\\/]/).pop() ?? fsPath;
    const nextCards = swapCardMaster(cardsRef.current, cardId, fsPath);
    cardsRef.current = nextCards;
    setCards(nextCards);
    setMasterNotice(`${name} is now the master.`);
    if (!sessionId || !root) return;
    void trackWrite(
      window.teka.pickImportMaster(root, sessionId, cardId, fsPath),
    ).catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [trackWrite]);

  /**
   * `S`: move the selected files into a new card. The engine records the split and re-derives the
   * cards; the new card takes focus, so the next `1`/`2`/`X` decides it. Its draft starts
   * `unassigned` and every other card keeps the draft it already had.
   */
  const handleSplitCard = useCallback(
    async (cardId: string, fsPaths: string[]) => {
      if (!canEditShot(draftsRef.current[cardId])) return;
      const sessionId = sessionIdRef.current;
      const root = importsRootRef.current;
      if (!sessionId || !root || fsPaths.length === 0) return;
      const newCardId = crypto.randomUUID();
      try {
        await flushAndWait();
        const reply = await trackWrite(
          window.teka.splitImportShot(root, sessionId, cardId, newCardId, fsPaths),
        );
        if (isImportRefusal(reply)) {
          setError(reply.message);
          return;
        }
        const cardsReply = await window.teka.getImportCards(root, sessionId);
        if (isImportRefusal(cardsReply)) {
          setError(cardsReply.message);
          return;
        }
        // The engine ignores a split whose files are no longer on that card. If the new card did not
        // appear, nothing moved: leave the panel open so the artist can cancel, and touch no state.
        const idx = cardsReply.data.findIndex((card) => card.cardId === newCardId);
        if (idx < 0) {
          setError('Nothing was split — those files are no longer part of that shot.');
          return;
        }
        const prevCards = cardsRef.current;
        cardsRef.current = cardsReply.data;
        setCards(cardsReply.data);
        const { fresh, nextDrafts } = createSplitCardDrafts(
          draftsRef.current,
          prevCards,
          cardsReply.data,
          cardId,
          newCardId,
          batchDefaultsRef.current,
        );
        draftsRef.current = nextDrafts;
        setDrafts(nextDrafts);
        persistedRef.current.set(newCardId, JSON.stringify(fresh));
        neverSavedRef.current.add(newCardId);
        pendingRef.current.delete(newCardId);
        setActiveCardIdx(idx);
        setSplitOpen(false);
        setMasterNotice(null);
        void suggestClassifications([newCardId]);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [flushAndWait, suggestClassifications, trackWrite],
  );

  // Persist at most 300 ms after the artist stops editing a card.
  useEffect(() => {
    draftsRef.current = drafts;
    if (!hydratedRef.current || !sessionIdRef.current) return;
    let dirty = false;
    for (const [cardId, draft] of Object.entries(drafts)) {
      if (persistedRef.current.get(cardId) !== JSON.stringify(draft)) {
        pendingRef.current.add(cardId);
        dirty = true;
      }
    }
    if (!dirty) return;
    if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    flushTimerRef.current = setTimeout(() => {
      flushTimerRef.current = null;
      flushNow();
    }, 300);
  }, [drafts, flushNow]);

  // Flush the last keystrokes when the wizard unmounts.
  useEffect(() => () => flushNow(), [flushNow]);

  useEffect(() => {
    if (defaultArchiveRoot && !targetArchiveRoot) {
      setTargetArchiveRoot(defaultArchiveRoot);
    }
  }, [defaultArchiveRoot, targetArchiveRoot]);

  // Once the artist is known (profile or customised display name), upgrade an untouched credit line.
  useEffect(() => {
    if (creditTouched) return;
    const artistName = resolveCreditArtistName({
      artistName: artistProfileName,
      displayName: userDisplayName,
    });
    if (!artistName) return;
    setBatchDefaults((prev) => {
      const nextCredit = resolveWizardDefaultCredit({
        creditTemplate,
        artistProfileName,
        userDisplayName,
        photographer: prev.photographer,
        venue: prev.venue,
        year: prev.year,
      });
      if (!nextCredit || nextCredit === prev.credit) return prev;
      return { ...prev, credit: nextCredit };
    });
  }, [artistProfileName, userDisplayName, creditTemplate, creditTouched]);

  useEffect(() => {
    // Vault defaults (`.teka/vault.json`) win over the artist profile when configured.
    const defaultsPromise =
      typeof window.teka.getIngestDefaults === 'function'
        ? window.teka.getIngestDefaults().catch(() => null)
        : Promise.resolve(null);
    void Promise.all([window.teka.getArtistProfile(), defaultsPromise]).then(
      ([prof, vaultDefaults]) => {
      const effectiveMedia =
        vaultDefaults && vaultDefaults.defaultMedia.length > 0
          ? vaultDefaults.defaultMedia
          : prof.defaultMedia;
      const effectiveTypes =
        vaultDefaults && vaultDefaults.defaultTypes.length > 0
          ? vaultDefaults.defaultTypes
          : prof.defaultTypes;
      const profMedia = Array.isArray(effectiveMedia)
        ? deduplicateMultiValues(effectiveMedia)
        : parseMultiValueString(prof.defaultMedium);
      const profParts = mergeMediumParts(
        Array.isArray(prof.defaultMediumParts) && prof.defaultMediumParts.length > 0
          ? prof.defaultMediumParts
          : parseMediumParts(profMedia.join('; ')),
      );
      const renderedProfMedium = renderMediumParts(profParts);
      const profTypes = Array.isArray(effectiveTypes)
        ? deduplicateMultiValues(effectiveTypes)
            .map((t) => normalizeArtworkTypeValue(t))
            .filter(Boolean)
        : [];
      const profTemplate =
        vaultDefaults && vaultDefaults.creditTemplate
          ? vaultDefaults.creditTemplate
          : typeof prof.defaultCreditTemplate === 'string'
            ? prof.defaultCreditTemplate
            : DEFAULT_CREDIT_TEMPLATE;
      setCreditTemplate(profTemplate);
      if (vaultDefaults?.untitledWord?.trim()) {
        const seededWord = vaultDefaults.untitledWord.trim();
        setBatchDefaults((prev) => ({ ...prev, untitledWord: seededWord }));
      }
      setArtistProfileName(prof.artistName || '');
      setBatchDefaults((prev) => {
        const mediumTouched = mediumTouchedRef.current;
        const hasLocalMedia = (prev.defaultMediumParts ?? []).length > 0;
        const nextParts =
          mediumTouched
            ? (prev.defaultMediumParts ?? [])
            : hasLocalMedia
              ? mergeMediumParts(prev.defaultMediumParts ?? [])
              : profParts;
        const nextRendered = renderMediumParts(nextParts);
        const nextMedia = mediumTouched
          ? (nextRendered ? [nextRendered] : [])
          : nextRendered
            ? [nextRendered]
            : prev.defaultMedia && prev.defaultMedia.length > 0
              ? prev.defaultMedia
              : profMedia;
        const nextTypes =
          prev.defaultTypes && prev.defaultTypes.length > 0 ? prev.defaultTypes : profTypes;
        return {
          ...prev,
          artistName: prev.artistName || prof.artistName || '',
          defaultMedium: mediumTouched
            ? nextRendered
            : nextRendered || renderedProfMedium || prev.defaultMedium || '',
          defaultMedia: nextMedia,
          defaultMediumParts: nextParts,
          defaultTypes: nextTypes,
          defaultCopyright: prev.defaultCopyright || prof.defaultCopyright || '',
          city: prev.city || prof.defaultCity || '',
          country: prev.country || prof.defaultCountry || '',
        };
      });
      },
    );
    if (typeof window.teka.getUserProfile === 'function') {
      void window.teka.getUserProfile().then((up) => setUserDisplayName(up.displayName || ''));
    }
    if (typeof window.teka.getVaultLanguages === 'function') {
      void window.teka.getVaultLanguages().then((languages) => {
        setMainLanguage(languages.mainLanguage);
        setSecondLanguage(languages.secondLanguage);
      });
    }
    if (typeof window.teka.getArchiveFieldSuggestions === 'function') {
      void window.teka.getArchiveFieldSuggestions().then(setArchiveSuggestions);
    }
  }, []);

  const allCandidates: TitleCandidate[] = useMemo(
    () => buildTitleCandidates(sessionWorks, archiveArtworks),
    [sessionWorks, archiveArtworks],
  );

  /**
   * One classification decision. The session verb records it; on the classify pass the selection
   * then moves to the next shot in order, pre-selected ones included, because each still needs a look.
   * On describe it stays put, because there it is an edit.
   */
  const decideCard = useCallback(
    (cardId: string, classification: IngestClassification) => {
      if (!canEditShot(draftsRef.current[cardId])) return;
      const card = cardsRef.current.find((entry) => entry.cardId === cardId);
      const { captureType } = batchDefaultsRef.current;
      const classify = (prev: Record<string, CardDraft>): Record<string, CardDraft> =>
        classifyCardDraft(prev, card, cardId, classification, captureType);
      const before = draftsRef.current;
      const prospective = classify(before);
      if (stepRef.current === 'classify') recordDraftStep('classify', before, prospective);
      draftsRef.current = prospective;
      setDrafts(classify);
      if (prospective[cardId]) addDraftWorks([prospective[cardId]]);
      persistClassification(cardId, classification);

      if (stepRef.current !== 'classify' || classification === 'unassigned') return;
      const from = cardsRef.current.findIndex((card) => card.cardId === cardId);
      if (from < 0) return;
      const nextIdx = nextEditableCardIndex(cardsRef.current, prospective, from);
      if (nextIdx !== from) selectCard(nextIdx);
    },
    [addDraftWorks, persistClassification, recordDraftStep, selectCard],
  );

  /** `A`: every shot nobody has classified yet becomes an Artwork, as one step to undo. */
  const classifyRemaining = useCallback(() => {
    const before = draftsRef.current;
    const cardIds = remainingToClassify(cardsRef.current, before);
    if (cardIds.length === 0) return;
    const after = { ...before };
    for (const cardId of cardIds) after[cardId] = { ...before[cardId], classification: 'artwork' };
    recordDraftStep('classify', before, after, { bulkCount: cardIds.length });
    draftsRef.current = after;
    setDrafts(after);
    for (const cardId of cardIds) persistClassification(cardId, 'artwork');
  }, [persistClassification, recordDraftStep]);

  /** Prev/next follows the describe order, so J/K walks works before views. */
  const moveCard = useCallback(
    (delta: number) => {
      const list = stepRef.current === 'describe' ? describeOrderRef.current : cardsRef.current.map((_, i) => i);
      const target = stepShotIndex(list, activeCardIdxRef.current, delta);
      if (target !== activeCardIdxRef.current) selectCard(target);
    },
    [selectCard],
  );

  const prevActiveRef = useRef(active);
  useEffect(() => {
    if (prevActiveRef.current && !active) {
      flushNow();
    }
    prevActiveRef.current = active;
  }, [active, flushNow]);

  // Ctrl+Enter on the pass's primary button (S5A-4). The import flow above wires its own steps.
  useAdvanceShortcut(active && !renameAsk ? ingestAdvanceSelector(step) : null);

  // Keyboard shortcuts: ↑/↓ and J/K/←/→ navigate on both passes. 1/2/3/X decide on the classify
  // pass only — describe edits metadata and never classification. M swaps the archived master there
  // and A classifies all remaining shots. A new key also goes into `ShortcutsDialog`.
  useEffect(() => {
    if (!active || (step !== 'classify' && step !== 'describe') || cards.length === 0 || renameAsk) return;
    const onKey = (e: KeyboardEvent) => {
      if (hasOpenDialog()) return;
      const cycle = shotCycleDelta(e);
      if (cycle !== 0) {
        e.preventDefault();
        moveCard(cycle);
        return;
      }

      const target = e.target as HTMLElement | null;
      if (
        target &&
        ((['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) &&
          !(target instanceof HTMLInputElement && target.type === 'checkbox')) ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const card = cards[activeCardIdx];
      if (!card) return;

      const keyLower = e.key.toLowerCase();
      const shortcutDecision =
        step === 'classify' ? classifyShortcutDecision(e.key, batchDefaults.captureType) : null;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || keyLower === 'j') {
        e.preventDefault();
        moveCard(1);
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft' || keyLower === 'k') {
        e.preventDefault();
        moveCard(-1);
      } else if (shortcutDecision) {
        if (!canEditShot(draftsRef.current[card.cardId])) return;
        e.preventDefault();
        decideCard(card.cardId, shortcutDecision);
      } else if (step === 'classify' && keyLower === 'm') {
        if (!canEditShot(draftsRef.current[card.cardId])) return;
        e.preventDefault();
        const candidates = cardMasterCandidates(card);
        if (candidates.length < 2) return;
        const current = candidates.findIndex((file) => file.imageRole === 'master');
        const next = candidates[(current + 1) % candidates.length];
        if (next) handlePickMaster(card.cardId, next.rawFsPath);
      } else if (step === 'classify' && keyLower === 's') {
        if (!canEditShot(draftsRef.current[card.cardId])) return;
        if (card.files.length > 1) {
          e.preventDefault();
          setSplitOpen((value) => !value);
        }
      } else if (step === 'classify' && keyLower === 'a') {
        e.preventDefault();
        classifyRemaining();
      } else if (e.key === 'Escape' && splitOpen) {
        setSplitOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    active,
    step,
    cards,
    activeCardIdx,
    batchDefaults.captureType,
    splitOpen,
    selectCard,
    moveCard,
    decideCard,
    classifyRemaining,
    handlePickMaster,
    renameAsk,
  ]);

  // Ctrl+Z / Ctrl+Shift+Z for the shots, and Ctrl+Shift+A for "All other shots", also while typing.
  useEffect(() => {
    if (!active || (step !== 'classify' && step !== 'describe') || busy || renameAsk) return;
    const onInput = () => {
      undoInFieldRef.current = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || !(e.ctrlKey || e.metaKey) || hasOpenDialog()) return;
      const keyLower = e.key.toLowerCase();
      let handled = false;
      if (keyLower === 'z') {
        if (resolveActiveEditableElement(e.target, document) && !undoInFieldRef.current) return;
        handled = runDraftStep(step, e.shiftKey ? 'redo' : 'undo');
      } else if (keyLower === 'a' && e.shiftKey && step === 'describe') {
        handled = runWithTypedText(document, () => applyLastToAllShotsRef.current());
      }
      if (!handled) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('input', onInput, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('input', onInput, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [active, step, busy, renameAsk, runDraftStep]);

  /**
   * The import flow's hand-off (I7's missing half): the session already exists and the copy already
   * landed, so read its cards and its typed context instead of preparing the folder a second time.
   */
  const handleImportEnterClassify = async (handoff: {
    sessionId: string;
    editedDir: string;
    resumed?: boolean;
  }): Promise<void> => {
    if (!targetArchiveRoot.trim()) {
      setError('Open a vault before importing.');
      return;
    }
    setError(null);
    setSourceError(null);
    hydratedRef.current = false;
    suggestionRunRef.current += 1;
    setSuggestions({});
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    try {
      const viewReply = await window.teka.getImportSessionView(
        importsRoot,
        handoff.sessionId,
      );
      if (isImportRefusal(viewReply)) {
        setError(viewReply.message);
        return;
      }
      const cardsReply = await window.teka.getImportCards(importsRoot, handoff.sessionId);
      if (isImportRefusal(cardsReply)) {
        setError(cardsReply.message);
        return;
      }

      const { record, context } = viewReply.data;
      const effectiveDefaults = context
        ? applyImportContextToDefaults(batchDefaultsRef.current, context)
        : batchDefaultsRef.current;
      setBatchDefaults(effectiveDefaults);

      const hydrated = hydrateDraftsFromSession(
        cardsReply.data,
        effectiveDefaults,
        record.shots,
      );

      persistedRef.current.clear();
      pendingRef.current.clear();
      neverSavedRef.current.clear();
      for (const [cardId, draft] of Object.entries(hydrated)) {
        persistedRef.current.set(cardId, JSON.stringify(draft));
        if (record.shots[cardId]?.describe?.dirtyFieldsJson === undefined) {
          neverSavedRef.current.add(cardId);
        }
      }
      draftsRef.current = hydrated;
      cardsRef.current = cardsReply.data;
      setDrafts(hydrated);
      setSessionWorks(sessionArtworksFromDrafts(hydrated, effectiveDefaults));
      setCards(cardsReply.data);

      const alreadyDescribing =
        record.stage === 'describe' ||
        record.stage === 'review' ||
        record.stage === 'commit';
      const { committedCount, remainingCount } = countResumableWizardShots(
        cardsReply.data,
        hydrated,
      );
      const firstUndecided = cardsReply.data.findIndex(
        (card) => (hydrated[card.cardId]?.classification ?? 'unassigned') === 'unassigned',
      );
      const landingIdx =
        alreadyDescribing || committedCount > 0
          ? findFirstUncommittedCardIndex(cardsReply.data, hydrated)
          : firstUndecided >= 0
            ? firstUndecided
            : findFirstUncommittedCardIndex(cardsReply.data, hydrated);
      setActiveCardIdx(landingIdx);

      const classified = cardsReply.data.filter(
        (card) => (hydrated[card.cardId]?.classification ?? 'unassigned') !== 'unassigned',
      ).length;
      setResumeNotice(
        formatResumeNotice({
          resumed: handoff.resumed === true,
          shotCount: cardsReply.data.length,
          classifiedCount: classified,
          inVaultCount: committedCount,
          remainingCount,
        }),
      );

      setImportSessionId(record.id);
      sessionStageRef.current = record.stage;
      setImportSessionName(record.folderName);
      setEditedDir(handoff.editedDir);
      setMasterNotice(null);
      setTitleEditRequest(null);
      changeDraftHistory(EMPTY_DRAFT_HISTORY);
      setSplitOpen(false);
      hydratedRef.current = true;

      setStep(alreadyDescribing ? 'describe' : 'classify');
      if (!alreadyDescribing) {
        // These refs follow the next render; the request and a quick answer need them now.
        sessionIdRef.current = record.id;
        batchDefaultsRef.current = effectiveDefaults;
        stepRef.current = 'classify';
        void suggestClassifications(remainingToClassify(cardsReply.data, hydrated));
      }
    } catch (err) {
      sessionStageRef.current = null;
      setCards([]);
      setDrafts({});
      draftsRef.current = {};
      persistedRef.current.clear();
      pendingRef.current.clear();
      setError(err instanceof Error ? err.message : 'Failed to read the import session');
    }
  };

  /** Leaving the sweep lands on the first card that still needs describing, not the last one decided. */
  const handleContinueFromClassify = async () => {
    if (busy || !isClassifyComplete(cards, drafts)) return;
    flushNow();
    const sessionId = sessionIdRef.current;
    const root = importsRootRef.current;
    if (
      sessionId &&
      root &&
      sessionStageRef.current === 'classify' &&
      typeof window.teka.setImportStage === 'function'
    ) {
      setBusy(true);
      setError(null);
      try {
        const reply = await window.teka.setImportStage(root, sessionId, 'describe');
        if (isImportRefusal(reply)) {
          setError(reply.message);
          return;
        }
        sessionStageRef.current = reply.data.stage;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to advance the import stage');
        return;
      } finally {
        setBusy(false);
      }
    }
    setActiveCardIdx(firstDescribeCardIndex(cards, drafts));
    setTitleEditRequest(null);
    setResumeNotice(null);
    setStep('describe');
  };

  const handleBuildSummary = async () => {
    if (!editedDir || !importSessionId) {
      setError('The import folder is not known yet.');
      return;
    }
    setBusy(true);
    setError(null);
    setTaskProgress({ task: 'plan', done: 0, total: 0, label: 'Checking what will be added' });
    try {
      for (const cardId of neverSavedRef.current) persistedRef.current.delete(cardId);
      await flushAndWait();
      neverSavedRef.current.clear();
      const reply = await window.teka.getImportPlan(importsRoot, importSessionId, setTaskProgress);
      if (isImportRefusal(reply)) {
        setError(reply.message);
        return;
      }
      setPlan(reply.data);
      if (sessionStageRef.current === 'classify' || sessionStageRef.current === 'describe') {
        sessionStageRef.current = 'review';
      }
      setCommitResult(null);
      setStep('summary');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to prepare the import plan');
    } finally {
      setBusy(false);
      setTaskProgress(null);
    }
  };

  /** The one commit: the reviewed plan into the archive, then the D-134 offer (default keep). */
  const handleExecute = async () => {
    if (!plan || !importSessionId) return;
    setBusy(true);
    setError(null);
    setTaskProgress({ task: 'commit', done: 0, total: 0, label: 'Adding to the vault' });
    try {
      const reply = await window.teka.commitImportSession(
        importsRoot,
        importSessionId,
        plan.planId,
        setTaskProgress,
      );
      if (isImportRefusal(reply)) {
        setError(reply.message);
        return;
      }
      setCommitResult(reply.data);
      if (isPartialCommitResult(reply.data)) {
        sessionStageRef.current = 'describe';
        try {
          const refreshed = await window.teka.getImportSessionView(
            importsRoot,
            importSessionId,
          );
          if (!isImportRefusal(refreshed)) {
            sessionStageRef.current = refreshed.data.record.stage;
            setDrafts((prev) => {
              const next: Record<string, CardDraft> = { ...prev };
              for (const [cardId, shot] of Object.entries(refreshed.data.record.shots)) {
                const existing = next[cardId];
                if (existing && shot.committedAt) {
                  const updated = { ...existing, committedAt: shot.committedAt };
                  next[cardId] = updated;
                  persistedRef.current.set(cardId, JSON.stringify(updated));
                }
              }
              draftsRef.current = next;
              return next;
            });
          }
        } catch {
          // A failed refresh never hides the partial-commit result already returned by commit.
        }
      } else {
        sessionStageRef.current = 'committed';
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Adding to the vault did not finish.');
    } finally {
      setBusy(false);
      setTaskProgress(null);
    }
  };

  const handleReturnToDescribeAfterPartial = () => {
    setCommitResult(null);
    setPlan(null);
    setActiveCardIdx(
      findFirstUncommittedCardIndex(cardsRef.current, draftsRef.current),
    );
    setStep('describe');
  };

  const finishCommitted = async () => {
    await onCompleted(targetArchiveRoot.trim());
    onClose();
  };

  const handleKeepCopies = () => {
    void finishCommitted();
  };

  const handleDeleteCopies = async () => {
    if (!importSessionId) return;
    setBusy(true);
    setError(null);
    try {
      const reply = await window.teka.cleanupImportEdited(importsRoot, importSessionId);
      if (isImportRefusal(reply)) {
        setError(reply.message);
        return;
      }
      await finishCommitted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The copies could not be deleted');
    } finally {
      setBusy(false);
    }
  };

  const activeCard = cards[activeCardIdx] ?? null;
  const editedCopiesSummary = useMemo(() => summarizeEditedCopies(cards), [cards]);
  const activeDraft = activeCard ? (drafts[activeCard.cardId] ?? null) : null;

  // A draft that differs from what the session holds is a write waiting to happen; together with
  // the promises on the wire and the wizard's own busy flag it covers every write this stage makes.
  const hasUnpersistedDraft = cards.some((card) => {
    const draft = drafts[card.cardId];
    if (!draft || !canEditShot(draft)) return false;
    return persistedRef.current.get(card.cardId) !== JSON.stringify(draft);
  });
  const sessionFinished = commitResult !== null && !isPartialCommitResult(commitResult);
  const saveNoticeState = resolveIngestSaveNotice({
    resumable: importSessionId !== null && step !== 'prestage' && !sessionFinished,
    writing: busy || writesInFlight > 0 || hasUnpersistedDraft,
    failed: error !== null,
  });

  // Works first so a view can reference a title that already exists in this session.
  const describeOrder = useMemo(() => orderCardsForDescribe(cards, drafts), [cards, drafts]);
  describeOrderRef.current = describeOrder;
  const activeDescribePos = describeOrder.indexOf(activeCardIdx);
  const prevShotDisabled = activeDescribePos <= 0;
  const nextShotDisabled =
    activeDescribePos < 0 || activeDescribePos >= describeOrder.length - 1;

  const patchActiveDraft = (
    patch: Partial<CardDraft>,
    dirtyKeys: readonly BatchOverrideKey[] = [],
    autofillOverrides?: Readonly<Record<string, boolean>>,
  ) => {
    if (!activeCard || !canEditShot(activeDraft)) return;
    undoInFieldRef.current = false;
    const changedWide = SESSION_WIDE_FIELDS.filter((field) => dirtyKeys.includes(field));
    if (changedWide.length > 0) {
      setSessionWideEdit((prev) => ({
        cardId: activeCard.cardId,
        fields: {
          ...(prev?.cardId === activeCard.cardId ? prev.fields : {}),
          ...Object.fromEntries(changedWide.map((field) => [field, {}])),
        },
        last: changedWide[0],
      }));
    }
    if (
      patch.classification !== undefined &&
      patch.classification !== activeDraft?.classification
    ) {
      persistClassification(activeCard.cardId, patch.classification);
    }
    if (patch.artworkInvNo === '' && activeDraft?.artworkInvNo) {
      unlinkedRef.current = { cardId: activeCard.cardId, invNo: activeDraft.artworkInvNo };
    }
    setDrafts((prev) => {
      const current = prev[activeCard.cardId];
      if (!current) return prev;
      const nextAutofilled = { ...(current.autofilledFields ?? {}) };
      for (const k of Object.keys(patch)) {
        if (autofillOverrides && Object.prototype.hasOwnProperty.call(autofillOverrides, k)) {
          if (autofillOverrides[k]) nextAutofilled[k] = true;
          else delete nextAutofilled[k];
        } else {
          delete nextAutofilled[k];
        }
      }
      if (autofillOverrides) {
        for (const [k, v] of Object.entries(autofillOverrides)) {
          if (v) nextAutofilled[k] = true;
          else delete nextAutofilled[k];
        }
      }
      return updateCardDraft(
        prev,
        activeCard.cardId,
        { ...patch, autofilledFields: nextAutofilled },
        dirtyKeys,
      );
    });

    // Keep linked session work in sync when editing year, dimensions, medium, or type
    if (
      activeDraft?.artworkInvNo &&
      sessionWorks.some((w) => w.invNo === activeDraft.artworkInvNo) &&
      (patch.year !== undefined ||
        patch.heightStr !== undefined ||
        patch.widthStr !== undefined ||
        patch.depthStr !== undefined ||
        patch.medium !== undefined ||
        patch.media !== undefined ||
        patch.artworkType !== undefined ||
        patch.artworkTypes !== undefined)
    ) {
      setSessionWorks((prevWorks) =>
        prevWorks.map((w) => {
          if (w.invNo !== activeDraft.artworkInvNo) return w;
          const nextTypes = patch.artworkTypes ?? activeDraft.artworkTypes;
          const nextParts = patch.mediumParts ?? activeDraft.mediumParts;
          const nextMedia = nextParts.length > 0
            ? (() => { const r = renderMediumParts(nextParts); return r ? [r] : []; })()
            : (patch.media ?? activeDraft.media);
          const nextH = parseNumOrNull(patch.heightStr ?? activeDraft.heightStr);
          const nextW = parseNumOrNull(patch.widthStr ?? activeDraft.widthStr);
          const nextD = parseNumOrNull(patch.depthStr ?? activeDraft.depthStr);
          return {
            ...w,
            year: (patch.year ?? activeDraft.year).trim() || w.year,
            medium: nextMedia[0] ?? null,
            media: nextMedia,
            mediumParts: nextParts,
            artworkType: nextTypes[0] ?? null,
            artworkTypes: nextTypes,
            heightCm: nextH,
            widthCm: nextW,
            depthCm: nextD,
            dimensionsRaw: formatDimensionsRaw(nextH, nextW, nextD),
          };
        }),
      );
    }
  };

  const sessionWideFields =
    activeCard && sessionWideEdit?.cardId === activeCard.cardId ? sessionWideEdit.fields : {};
  const sessionWideOffers: SessionWideOffer[] = SESSION_WIDE_FIELDS.flatMap((field) => {
    const edit = sessionWideFields[field];
    if (!edit || !activeCard) return [];
    const lastWide = draftHistory.describe.undo.at(-1)?.wide;
    return [
      {
        field,
        otherCount: otherShotsToChange(drafts, activeCard.cardId, field).length,
        shortcut: sessionWideEdit?.last === field,
        canUndo: lastWide?.cardId === activeCard.cardId && lastWide.field === field,
        ...edit,
      },
    ];
  });

  /** The change already belongs to this shot alone; this only puts the question away. */
  const handleSessionWideThisShot = (field: SessionWideField) => {
    setSessionWideEdit((prev) => {
      if (!prev) return prev;
      const fields = { ...prev.fields };
      delete fields[field];
      return { ...prev, fields };
    });
  };

  const handleSessionWideAllShots = (field: SessionWideField) => {
    if (!activeCard || !canEditShot(activeDraft)) return;
    const { cardId } = activeCard;
    const before = draftsRef.current;
    const appliedCount = otherShotsToChange(before, cardId, field).length;
    const after = applyFieldToOtherShots(before, cardId, field, (draft) =>
      resolveDescribePhotographerCredit({
        creditTemplate,
        artistName: batchDefaults.artistName,
        userDisplayName,
        photographer: draft.photographer,
        venue: draft.venue || batchDefaults.venue || '',
        year: draft.year || batchDefaults.year,
      }),
    );
    recordDraftStep('describe', before, after, { wide: { cardId, field, appliedCount } });
    draftsRef.current = after;
    setDrafts(after);
    setSessionWideEdit((prev) => ({
      cardId,
      fields: {
        ...(prev?.cardId === cardId ? prev.fields : {}),
        [field]: { appliedCount },
      },
      last: field,
    }));
  };

  applyLastToAllShotsRef.current = () => {
    const offer = sessionWideOffers.find(
      (entry) => entry.shortcut && entry.appliedCount === undefined && entry.otherCount > 0,
    );
    if (!offer) return false;
    handleSessionWideAllShots(offer.field);
    return true;
  };

  const handleAcceptTitleCandidate = (candidate: TitleCandidate) => {
    if (!activeCard || !canEditShot(activeDraft)) return;
    if (typeof window.teka.recordSessionSuggestion === 'function') {
      void window.teka.recordSessionSuggestion('work_title', candidate.title);
    }
    unlinkedRef.current = null;
    setDrafts((prev) => {
      const current = prev[activeCard.cardId];
      if (!current) return prev;
      return {
        ...prev,
        [activeCard.cardId]: applyCandidateToDraft(current, candidate),
      };
    });
  };

  const addSessionWork = (cardId: string, artwork: ArtworkObjectEntry) => {
    setSessionWorks((prev) => [...prev, artwork]);
    setDrafts((prev) =>
      updateCardDraft(prev, cardId, { artworkInvNo: artwork.invNo, workTitle: artwork.title }),
    );
  };

  const renameWork = (cardId: string, invNo: string, title: string) => {
    const input = { sessionWorks, cardId, invNo, title };
    setDrafts((prev) => renameSessionWork({ ...input, drafts: prev }).drafts);
    setSessionWorks(renameSessionWork({ ...input, drafts: {} }).sessionWorks);
  };

  const handleRenameForAll = () => {
    if (!renameAsk) return;
    renameWork(renameAsk.cardId, renameAsk.invNo, renameAsk.artwork.title);
    setRenameAsk(null);
  };

  const handleMakeNewWork = () => {
    if (!renameAsk) return;
    addSessionWork(renameAsk.cardId, renameAsk.artwork);
    setRenameAsk(null);
  };

  const handleRenameCancel = () => {
    if (!renameAsk) return;
    const { cardId, invNo, oldTitle } = renameAsk;
    // The next Enter asks again.
    unlinkedRef.current = { cardId, invNo };
    setRenameAsk(null);
    const idx = cards.findIndex((card) => card.cardId === cardId);
    if (idx >= 0 && idx !== activeCardIdx) selectCard(idx);
    setTitleEditRequest({ cardId, previous: oldTitle });
  };

  const handleCreateOrLinkTitle = (cleanTitle: string) => {
    if (!activeCard || !activeDraft || !canEditShot(activeDraft)) return;
    if (typeof window.teka.recordSessionSuggestion === 'function') {
      void window.teka.recordSessionSuggestion('work_title', cleanTitle);
    }
    const h = parseNumOrNull(activeDraft.heightStr);
    const w = parseNumOrNull(activeDraft.widthStr);
    const d = parseNumOrNull(activeDraft.depthStr);
    const yearVal = activeDraft.year.trim() || null;
    const mediaList = activeDraft.media;
    const mediumParts = activeDraft.mediumParts;
    const typesList = activeDraft.artworkTypes;
    const invPrefix = (yearVal || batchDefaults.year || String(new Date().getFullYear())).slice(-2);

    const res = resolveTitleSubmission(cleanTitle, allCandidates, (title) => ({
      invNo: `TK-${invPrefix}-${Date.now().toString(36).toUpperCase()}`,
      title,
      creator: batchDefaults.artistName?.trim() || null,
      year: yearVal,
      medium: mediaList[0] ?? null,
      media: mediaList,
      mediumParts,
      artworkType: typesList[0] ?? null,
      artworkTypes: typesList,
      heightCm: h,
      widthCm: w,
      depthCm: d,
      dimensionsRaw: formatDimensionsRaw(h, w, d),
      copyright: batchDefaults.defaultCopyright?.trim() || null,
    }));

    if (res.kind === 'existing') {
      handleAcceptTitleCandidate(res.candidate);
    } else if (res.kind === 'created') {
      const { cardId } = activeCard;
      const unlinked = unlinkedRef.current;
      const linkedInvNo =
        activeDraft.artworkInvNo || (unlinked?.cardId === cardId ? unlinked.invNo : '');
      unlinkedRef.current = null;
      const correction = planTitleCorrection({
        drafts: draftsRef.current,
        cardId,
        linkedInvNo,
        title: res.artwork.title,
        sessionWorks,
        archiveArtworks,
      });
      const work = sessionWorks.find((entry) => entry.invNo === linkedInvNo);
      if (correction === 'rename') {
        renameWork(cardId, linkedInvNo, res.artwork.title);
      } else if (correction === 'ask' && work) {
        // The shot stays unlinked until answered.
        setRenameAsk({ cardId, invNo: linkedInvNo, oldTitle: work.title, artwork: res.artwork });
      } else {
        addSessionWork(cardId, res.artwork);
      }
    }
  };

  const mediumOptions: ComboboxOption[] = useMemo(
    () =>
      mediumPartSuggestionValues(archiveSuggestions.mediums ?? []).map((v) => ({
        value: v,
        label: v,
      })),
    [archiveSuggestions.mediums],
  );

  const artworkTypeOptions: ComboboxOption[] = useMemo(() => {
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

  const viewKindOptions: ComboboxOption[] = useMemo(
    () =>
      deduplicateMultiValues([...VIEW_KIND_SEEDS, ...(archiveSuggestions.viewKinds ?? [])]).map(
        (v) => ({ value: v }),
      ),
    [archiveSuggestions.viewKinds],
  );

  const curatorOptions: ComboboxOption[] = useMemo(
    () =>
      deduplicateMultiValues([...(archiveSuggestions.curators ?? []), ...CURATOR_SEEDS]).map(
        (v) => ({ value: v }),
      ),
    [archiveSuggestions.curators],
  );

  const loadUnifiedOptions = async (
    field: SuggestField,
    query: string,
    fallback: readonly ComboboxOption[],
  ): Promise<ComboboxOption[]> => {
    if (typeof window.teka.suggestField !== 'function') {
      return [...fallback];
    }
    const hits = await window.teka.suggestField(field, query, 12);
    const merged: ComboboxOption[] = hits.map((h) => ({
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
    // Always keep the built-in seeds behind the learned values: a vault with an empty vocabulary must still offer
    // `on canvas`, `oil`, the event kinds and so on, or the field is unusable on first run.
    const qNorm = normalizeTitleQuery(query);
    const seen = new Set(merged.map((o) => normalizeTitleQuery(o.value)));
    for (const opt of fallback) {
      const key = normalizeTitleQuery(opt.value);
      if (!key || seen.has(key)) continue;
      if (qNorm && !normalizeTitleQuery(opt.label ?? opt.value).includes(qNorm)) continue;
      seen.add(key);
      merged.push({ ...opt, badge: opt.badge ?? 'Suggested' });
    }
    return merged;
  };

  const recordSessionValue = (field: SuggestField, val: string) => {
    if (typeof window.teka.recordSessionSuggestion === 'function' && val.trim()) {
      void window.teka.recordSessionSuggestion(field, val);
    }
  };

  const inputClass =
    'w-full h-8 px-2.5 text-[12px] border outline-none bg-[var(--surface-app)] border-[var(--border-hairline)] text-[var(--text-primary)]';

  const resumeBanner = resumeNotice ? (
    <div
      data-testid="ingest-resume-notice"
      className="px-6 py-1.5 text-[11px] shrink-0"
      style={{ color: 'var(--text-secondary)' }}
    >
      {resumeNotice}
    </div>
  ) : null;

  const stepLabel =
    step === 'prestage'
      ? 'Import'
      : step === 'classify'
        ? 'Classify'
        : step === 'describe'
          ? 'Describe'
          : sessionFinished
            ? 'Done'
            : 'Review';

  // Until the last button is pressed, every pass says the photos are not in the vault yet.
  const notInVaultBanner =
    step === 'classify' || step === 'describe' ? (
      <div
        data-testid="import-not-in-vault"
        className="px-6 py-2 text-[12px] border-b shrink-0"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        {notInVaultYetSentence(step, countResumableWizardShots(cards, drafts).committedCount)}
      </div>
    ) : null;

  return (
    <div
      data-testid="ingest-stage"
      className="flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden"
      style={{ backgroundColor: 'var(--surface-panel)' }}
    >
      {/* Header */}
      <div
        className="px-6 py-3 border-b flex flex-wrap items-center justify-between gap-3 shrink-0"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div>
          <h2 className="font-editorial text-[20px] font-normal m-0">Import</h2>
          <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Source files are never modified or deleted ·{' '}
            <span className="uppercase tracking-[0.06em]">{stepLabel}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <IngestSaveNotice state={saveNoticeState} />
          <button
            type="button"
            data-testid="ingest-back-to-browse-btn"
            onClick={() => {
              if (commitResult) {
                void finishCommitted();
              } else {
                onClose();
              }
            }}
            className="h-7 px-3 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            Back to Browse
          </button>
        </div>
      </div>

      {error && (
        <div
          data-testid="ingest-error-banner"
          className="px-6 py-2 text-[12px] shrink-0"
          style={{ color: 'var(--alert-error)' }}
        >
          {error}
        </div>
      )}

      {sourceError && (
        <div
          data-testid="ingest-source-error"
          className="px-6 py-2 text-[12px] shrink-0"
          style={{ color: 'var(--alert-error)' }}
        >
          {sourceError}
        </div>
      )}

      {/* Import: type → context → source → summary → copy, then the classify pass */}
      {step === 'prestage' && (
        <div className="flex-1 overflow-y-auto p-6">
          <ImportFlow
            vault={targetArchiveRoot}
            onEnterClassify={handleImportEnterClassify}
            initialResumeId={pendingResumeId ?? null}
            onInitialResumeHandled={onPendingResumeConsumed}
            onOpenVault={onOpenVault}
            requiredFields={requiredFields}
            active={active}
          />
        </div>
      )}

      {/* Pass 1 — classify: the shot large, its files under it, one decision each */}
      {step === 'classify' && (
        <>
          {notInVaultBanner}
          {resumeBanner}
          <ClassifyStage
            cards={cards}
            drafts={drafts}
            activeCardIdx={activeCardIdx}
            captureType={batchDefaults.captureType}
            masterNotice={masterNotice}
            suggestions={suggestions}
            bulkCount={draftHistory.classify.undo.at(-1)?.bulkCount ?? null}
            onClassifyRemaining={classifyRemaining}
            onUndoBulk={() => runDraftStep('classify', 'undo')}
            splitOpen={splitOpen}
            onSelect={selectCard}
            onClassify={decideCard}
            onPickMaster={handlePickMaster}
            onShowShortcuts={onShowShortcuts}
            onToggleSplit={() => {
              if (!canEditShot(activeDraft)) return;
              setSplitOpen((value) => !value);
            }}
            onCloseSplit={() => setSplitOpen(false)}
            onSplit={handleSplitCard}
          />
        </>
      )}

      {/* Pass 2 — describe: left cards rail | centre preview | right scrollable inspector */}
      {step === 'describe' && activeCard && activeDraft && (
        <>
          {notInVaultBanner}
          {resumeBanner}
          <div className="flex-1 flex min-h-0 min-w-0 overflow-hidden">
          <CardRail
            cards={cards}
            drafts={drafts}
            order={describeOrder}
            activeCardIdx={activeCardIdx}
            captureType={batchDefaults.captureType}
            onSelect={selectCard}
            onBranchChange={handleBranchChange}
          />
          <DescribeStage
            cards={cards}
            activeCardIdx={activeCardIdx}
            activeCard={activeCard}
            activeDraft={activeDraft}
            active={active}
            batchDefaults={batchDefaults}
            allCandidates={allCandidates}
            archiveSuggestions={archiveSuggestions}
            sessionWorks={sessionWorks}
            setSessionWorks={setSessionWorks}
            creditTemplate={creditTemplate}
            userDisplayName={userDisplayName}
            mainLanguage={mainLanguage}
            secondLanguage={secondLanguage}
            curatorOptions={curatorOptions}
            inputClass={inputClass}
            mediumOptions={mediumOptions}
            artworkTypeOptions={artworkTypeOptions}
            viewKindOptions={viewKindOptions}
            loadUnifiedOptions={loadUnifiedOptions}
            isReq={isReq}
            patchActiveDraft={patchActiveDraft}
            flushNow={flushNow}
            recordSessionValue={recordSessionValue}
            handleAcceptTitleCandidate={handleAcceptTitleCandidate}
            handleCreateOrLinkTitle={handleCreateOrLinkTitle}
            renameAsk={
              renameAsk ? { oldTitle: renameAsk.oldTitle, newTitle: renameAsk.artwork.title } : null
            }
            onRenameForAll={handleRenameForAll}
            onMakeNewWork={handleMakeNewWork}
            onRenameCancel={handleRenameCancel}
            titleEditRequest={
              titleEditRequest?.cardId === activeCard.cardId ? titleEditRequest : null
            }
            onPrevShot={() => moveCard(-1)}
            prevShotDisabled={prevShotDisabled}
            onNextShot={() => moveCard(1)}
            nextShotDisabled={nextShotDisabled}
            sessionWideOffers={sessionWideOffers}
            onSessionWideThisShot={handleSessionWideThisShot}
            onSessionWideAllShots={handleSessionWideAllShots}
            onSessionWideUndo={() => runDraftStep('describe', 'undo')}
          />
          </div>
        </>
      )}

      {/* Review: what will be written, what stays, and the one commit — no 1/2/X here. */}
      {step === 'summary' && plan && (
        <ImportReviewContent
          plan={plan}
          drafts={drafts}
          targetArchiveRoot={targetArchiveRoot}
          importSessionName={importSessionName}
          commitResult={commitResult}
          editedCopiesSummary={editedCopiesSummary}
          busy={busy}
          onKeepCopies={handleKeepCopies}
          onDeleteCopies={() => void handleDeleteCopies()}
          onReturnToDescribe={handleReturnToDescribeAfterPartial}
          onDoneAfterPartial={() => void finishCommitted()}
        />
      )}

      {/* Footer Navigation */}
      {step !== 'prestage' && (
      <div
        className="px-6 py-3 border-t flex flex-wrap items-center justify-between gap-2 shrink-0"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <button
          type="button"
          data-testid="ingest-back-btn"
          disabled={busy || sessionFinished}
          onClick={() => {
            if (step === 'classify') {
              flushNow();
              setStep('prestage');
            } else if (step === 'describe') {
              flushNow();
              setStep('classify');
            } else if (step === 'summary') {
              if (commitResult && isPartialCommitResult(commitResult)) {
                handleReturnToDescribeAfterPartial();
              } else {
                flushNow();
                setStep('describe');
              }
            }
          }}
          className="h-8 px-3 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent"
          style={{ color: 'var(--text-secondary)' }}
        >
          Back
        </button>

        {busy && taskProgress && (step === 'describe' || step === 'summary') && (
          <ProgressBar progress={taskProgress} className="mx-4 flex-1" />
        )}

        <div className="flex gap-2">
          {step === 'classify' && (
            <button
              type="button"
              data-testid="ingest-classify-continue-btn"
              disabled={busy || !isClassifyComplete(cards, drafts)}
              onClick={() => void handleContinueFromClassify()}
              className="h-8 px-4 text-[12px] font-medium border-0 rounded-[5px] cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default"
              style={{
                backgroundColor: 'var(--accent-bg)',
                color: 'var(--accent-fg)',
              }}
            >
              {isClassifyComplete(cards, drafts)
                ? 'Continue'
                : `Continue (${cards.length - countUndecidedCards(cards, drafts)} of ${cards.length} classified)`}
            </button>
          )}
          {step === 'describe' && (
            <button
              type="button"
              data-testid="ingest-review-summary-btn"
              disabled={busy}
              onClick={() => void handleBuildSummary()}
              className="h-8 px-4 text-[12px] font-medium border-0 rounded-[5px] cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40 disabled:cursor-default"
              style={{
                backgroundColor: 'var(--accent-bg)',
                color: 'var(--accent-fg)',
              }}
            >
              Review
            </button>
          )}
          {step === 'summary' && plan && !commitResult && (
            <ImportCommitButton
              summary={plan.summary}
              busy={busy}
              onCommit={() => void handleExecute()}
            />
          )}
        </div>
      </div>
      )}
    </div>
  );
};
