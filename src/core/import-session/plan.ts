import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hydrateDraftsFromSession } from '../../shared/card-draft-session';
import {
  applyImportContextToDefaults,
  IMPORT_CONTEXT_FILE,
  IMPORT_EDITED_DIR,
  type ImportContextFile,
} from '../../shared/import-context';
import {
  buildIngestItemDecisions,
  buildTitleCandidates,
  createDefaultBatchDefaults,
  sessionArtworksFromDrafts,
  type CardDraft,
} from '../../shared/ingest-draft';
import type { KeptLine, OutlierLine, PlanSummary } from '../../shared/import-session';
import {
  createTaskProgressEmitter,
  type TaskProgressSink,
} from '../../shared/progress';
import type {
  AppSettings,
  ArtworkObjectEntry,
  ArtworkSummary,
  IngestCard,
  IngestCardFile,
  IngestItemDecision,
  IngestPlan,
  IngestRequest,
} from '../../shared/types';
import { resolvePreferencesPath } from '../db/paths';
import { planIngest, type PlanIngestOptions } from '../ingest/ingest-engine';
import { normalizePathNfc } from '../naming/unicode';
import { createDefaultPlatformAdapter } from '../platform';
import { shouldIgnoreFsEntry } from '../scanner/classify';
import { resolveVaultPath } from '../vault/paths';
import { readAppVersionFromPackageJson } from '../app-version';
import { readJson } from './atomic-json';
import { deriveSessionCards } from './cards';
import { fileChangeLines } from './file-changes';
import { loadImportSessionProvenance } from './provenance';
import { getSession, getSessionWithContext, setStage } from './service';
import { ImportRefusalError, type SessionRecord } from './types';

/**
 * Built plans live in MAIN, identified (R-09 / spec §2.2): the renderer gets a `planId` and a
 * review summary, never the payload. The map is disposable memory — a restart re-plans, because
 * re-planning is cheap and idempotent (spec §2.4).
 */
const plannedImports = new Map<string, IngestPlan>();
const plannedSummaries = new Map<string, PlanSummary>();
const PLAN_LIMIT = 32;

/** The review summary a planId was built with, so commit can write the report without re-deriving. */
export function getPlannedImportSummary(planId: string): PlanSummary | null {
  return plannedSummaries.get(planId) ?? null;
}

/** Commit's way of resolving a plan the review screen showed. Null means: re-plan. */
export function getPlannedImport(planId: string): IngestPlan | null {
  return plannedImports.get(planId) ?? null;
}

function storePlan(plan: IngestPlan, summary: PlanSummary): string {
  const planId = crypto.randomUUID();
  while (plannedImports.size >= PLAN_LIMIT) {
    const oldest = plannedImports.keys().next().value;
    if (oldest === undefined) break;
    plannedImports.delete(oldest);
    plannedSummaries.delete(oldest);
  }
  plannedImports.set(planId, plan);
  plannedSummaries.set(planId, summary);
  return planId;
}

function shotLabel(card: IngestCard): string {
  return card.seq !== null ? `shot ${String(card.seq).padStart(3, '0')}` : `shot ${card.baseName}`;
}

/** The same archive-eligible filter `planIngest` applies (ingest-engine.ts:510), reused here. */
function isArchivable(file: IngestCardFile): boolean {
  return file.imageRole === 'master' || file.imageRole === 'web';
}

function hasArchivableRaster(card: IngestCard): boolean {
  return card.files.some((file) => file.mediaFamily === 'raster' && isArchivable(file));
}

/**
 * `planIngest` derives a tier from `imageRole === 'web' ? web : master`, so a kept (`other`) file
 * left on the card would be planned as a second master. Hand it only the archivable roles (plus
 * raw/sidecar, which it ignores): the intra-stack collision assert stays unreachable by
 * construction (spec §6.8, plan note 12).
 */
function planningCard(card: IngestCard): IngestCard {
  return {
    ...card,
    files: card.files.filter(
      (file) => isArchivable(file) || file.mediaFamily === 'raw' || file.mediaFamily === 'sidecar',
    ),
  };
}

/** Why a raster is kept in the import instead of archived. Never a code, always a sentence. */
function keptReason(file: IngestCardFile): string {
  switch (file.verdict) {
    case 'uncertain':
      return 'not verified as the same frame';
    case 'divergent':
      return 'cannot confirm this is the same shot';
    case 'unverified':
      return 'the pixels could not be checked';
    default:
      return 'a re-edit is added instead';
  }
}

function keptLines(cards: readonly IngestCard[]): KeptLine[] {
  const lines: KeptLine[] = [];
  for (const card of cards) {
    for (const file of card.files) {
      if (file.mediaFamily !== 'raster' || isArchivable(file)) continue;
      lines.push({
        shot: shotLabel(card),
        file: file.fileNameNfc,
        reason: keptReason(file),
      });
    }
  }
  return lines;
}

/**
 * Every staged file that is not on a card gets one kept line naming its true fate: written by the
 * plan (the event branch's accompanying-texts copy) or written by nothing (it stays in the
 * import). Sorted by relative path so the summary is deterministic.
 */
function stagedFileLines(
  sessionDir: string,
  plan: IngestPlan,
  cards: readonly IngestCard[],
): KeptLine[] {
  const editedDir = path.join(sessionDir, IMPORT_EDITED_DIR);
  const staged: string[] = [];
  const collect = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (shouldIgnoreFsEntry(entry.name) || entry.isSymbolicLink()) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) collect(fullPath);
      else if (entry.isFile()) staged.push(fullPath);
    }
  };
  collect(editedDir);
  staged.sort((a, b) =>
    path.relative(editedDir, a).localeCompare(path.relative(editedDir, b)),
  );

  const cardPaths = new Set<string>();
  for (const card of cards) {
    for (const file of card.files) cardPaths.add(normalizePathNfc(file.rawFsPath));
  }

  const writtenPaths = new Set<string>();
  for (const operation of plan.operations) {
    if (operation.sourcePath) writtenPaths.add(normalizePathNfc(operation.sourcePath));
  }

  const lines: KeptLine[] = [];
  for (const fsPath of staged) {
    const normalized = normalizePathNfc(fsPath);
    if (cardPaths.has(normalized)) continue;
    lines.push({
      shot: 'the import',
      file: path.basename(fsPath),
      reason: writtenPaths.has(normalized)
        ? "not an image — copied into the event's texts folder"
        : 'not an image — it stays in the import folder',
    });
  }
  return lines;
}

function outlierLines(cards: readonly IngestCard[]): OutlierLine[] {
  const lines: OutlierLine[] = [];
  for (const card of cards) {
    for (const flag of card.flags) {
      lines.push({
        shot: shotLabel(card),
        file: path.basename(flag.fsPath),
        reason: flag.reason,
      });
    }
  }
  return lines;
}

function readContext(sessionDir: string): ImportContextFile | null {
  try {
    return readJson<ImportContextFile>(path.join(sessionDir, IMPORT_CONTEXT_FILE));
  } catch {
    // A missing or unreadable context degrades to the defaults; the plan still builds.
    return null;
  }
}

function missingMetadataLines(
  cards: readonly IngestCard[],
  drafts: Readonly<Record<string, CardDraft>>,
): string[] {
  const lines: string[] = [];
  for (const card of cards) {
    // The draft, not the saved record: it also holds what the photo's file already says.
    const draft = drafts[card.cardId];
    if (draft?.classification !== 'artwork' || !hasArchivableRaster(card)) continue;
    const title = draft.workTitle.trim();
    const medium = draft.medium.trim() || draft.media.join('; ').trim();
    if (title && medium) continue;
    const missing = !title && !medium ? 'title or medium' : !title ? 'title' : 'medium';
    lines.push(`${shotLabel(card)} has no ${missing}`);
  }
  return lines;
}

/**
 * The archive target is the vault that owns `<vault>/imports`, never the session folder: the
 * session is the source of the commit, the vault is its destination.
 */
function archiveRootOf(importsRoot: string): string {
  return path.dirname(path.resolve(importsRoot));
}

function defaultsFor(record: SessionRecord, context: ImportContextFile | null) {
  const defaults = context
    ? applyImportContextToDefaults(createDefaultBatchDefaults(), context)
    : createDefaultBatchDefaults();
  defaults.captureType = record.branch === 'event' ? 'exhibition' : 'studio';
  return defaults;
}

/** `SessionRecord.plannedTargets` as absolute paths. The record syncs, so a target outside the vault is dropped. */
function plannedTargetsFor(
  record: SessionRecord,
  sessionDir: string,
  vaultRoot: string,
): Map<string, Map<string, string>> {
  const editedDir = path.join(sessionDir, IMPORT_EDITED_DIR);
  const byCard = new Map<string, Map<string, string>>();
  for (const [cardId, files] of Object.entries(record.plannedTargets ?? {})) {
    const targets = new Map<string, string>();
    for (const [editedRel, vaultRel] of Object.entries(files)) {
      const target = resolveVaultPath(vaultRoot, vaultRel);
      if (target) targets.set(normalizePathNfc(path.resolve(editedDir, editedRel)), target);
    }
    byCard.set(cardId, targets);
  }
  return byCard;
}

/**
 * Advances the session to `review` when it is already at a stage the sweep produces. Earlier
 * stages are left alone: planning is still a read, and the stage machine, not this helper,
 * refuses an illegal edit. `classify` is the wizard's real entry — leaving the sweep is the
 * `classify → describe` transition the stage table defines.
 */
function advanceToReview(importsRoot: string, id: string): void {
  let stage = getSession(importsRoot, id).stage;
  if (stage === 'classify') {
    setStage(importsRoot, id, 'describe');
    stage = 'describe';
  }
  if (stage === 'describe') {
    setStage(importsRoot, id, 'review');
  }
}

/** Reads persisted `appSettings` from preferences.json, migrating legacy `webJpegLongEdge`. */
export function readPersistedAppSettings(configBaseDir: string): Partial<AppSettings> {
  const prefsPath = resolvePreferencesPath(configBaseDir);
  let parsed: unknown;
  try {
    parsed = readJson<unknown>(prefsPath);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const rawSettings = (parsed as Record<string, unknown>).appSettings;
  if (!rawSettings || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) return {};
  const copy = { ...(rawSettings as Partial<AppSettings> & { webJpegLongEdge?: number }) };
  if (copy.jpegLongEdge === undefined && typeof copy.webJpegLongEdge === 'number') {
    copy.jpegLongEdge = copy.webJpegLongEdge;
  }
  delete copy.webJpegLongEdge;
  return copy;
}

export interface PlanImportResult {
  planId: string;
  summary: PlanSummary;
}

export interface PlanImportOptions {
  /**
   * The archive's own works, exactly as the old wizard passed them: `buildTitleCandidates` needs
   * them to resolve recorded `visibleArtworkInvNos`, and `planIngest` needs them for its
   * title/year auto-link. Without them a describe-stage link is silently dropped.
   */
  existingArtworks?: readonly ArtworkSummary[];
  /** The archive's own events; see `PlanIngestOptions.existingEvents`. */
  existingEvents?: PlanIngestOptions['existingEvents'];
  /**
   * The session's own works, normally rebuilt from `session.json` by `planImport` itself. A caller
   * that already holds them (the renderer does, in state) may pass them instead; both paths end in
   * the same candidate list.
   */
  sessionArtworks?: readonly ArtworkObjectEntry[];
  /** Planning progress, one tick per session item plus a throttled final 100% update. */
  onProgress?: TaskProgressSink;
  /** Optional `appSettings` overrides (e.g., `jpegLongEdge`) forwarded to `planIngest`. */
  settings?: Partial<AppSettings>;
}

/**
 * `planImport` (spec §10.1): derive the session's cards (decisions, overrides and roles already
 * layered by I8), refuse an undecided shot, then delegate to the untouched `planIngest`. Only the
 * review summary leaves this module; the plan stays in main and is resolved by `planId`.
 */
export async function planImport(
  importsRoot: string,
  id: string,
  options: PlanImportOptions = {},
): Promise<PlanImportResult> {
  const existingArtworks = options.existingArtworks ?? [];
  const { record, sessionDir } = getSessionWithContext(importsRoot, id);
  const cards = await deriveSessionCards(importsRoot, id);
  const pendingCards = cards.filter((card) => !record.shots[card.cardId]?.committedAt);
  const alreadyCommitted = cards.length - pendingCards.length;

  const undecided = pendingCards.filter(
    (card) => hasArchivableRaster(card) && !record.shots[card.cardId]?.classification,
  );
  if (undecided.length > 0) {
    const named = undecided
      .slice(0, 5)
      .map((card) => card.baseName)
      .join(', ');
    throw new ImportRefusalError(
      'CARD_UNDECIDED',
      `${undecided.length} shot${undecided.length === 1 ? '' : 's'} still need a decision before they can be planned: ${named}${undecided.length > 5 ? ', …' : ''}.`,
      ['Return to Classify and decide every shot: Artwork, View, Other or Reject.'],
    );
  }

  // A decided card with images but no master would plan zero writes and vanish without a word.
  const withoutArchivable = pendingCards.filter((card) => {
    const classification = record.shots[card.cardId]?.classification;
    return (
      (classification === 'artwork' || classification === 'view' || classification === 'other') &&
      card.files.some((file) => file.mediaFamily === 'raster') &&
      !hasArchivableRaster(card)
    );
  });
  if (withoutArchivable.length > 0) {
    const named = withoutArchivable
      .slice(0, 5)
      .map((card) => card.baseName)
      .join(', ');
    throw new ImportRefusalError(
      'NO_ARCHIVABLE_FILE',
      `${withoutArchivable.length} shot${withoutArchivable.length === 1 ? ' has' : 's have'} no image that can be added to the vault: ${named}${withoutArchivable.length > 5 ? ', …' : ''}.`,
      ['Return to Classify and choose a master for the shot, or reject it.'],
    );
  }

  const context = readContext(sessionDir);
  const defaults = defaultsFor(record, context);
  const drafts = hydrateDraftsFromSession(cards, defaults, record.shots);
  // The works this session describes travel through `session.json` (each shot's describe patch), so a
  // view's `visibleArtworkInvNos` resolves here — without them every session work is filtered out and
  // the view archives with "Works Visible (0)".
  const sessionArtworks =
    options.sessionArtworks ?? sessionArtworksFromDrafts(drafts, defaults);
  const candidates = buildTitleCandidates(sessionArtworks, existingArtworks);

  // `buildIngestItemDecisions` drops an id it has no candidate for; refuse here instead, so a view
  // never reaches the archive with fewer visible works than the artist named.
  const knownInvNos = new Set(candidates.map((candidate) => candidate.invNo));
  const unresolvedWorks: string[] = [];
  for (const card of pendingCards) {
    const draft = drafts[card.cardId];
    if (draft?.classification !== 'view') continue;
    for (const invNo of draft.visibleArtworkInvNos) {
      if (!knownInvNos.has(invNo)) unresolvedWorks.push(`${card.baseName} (${invNo})`);
    }
  }
  if (unresolvedWorks.length > 0) {
    throw new ImportRefusalError(
      'VISIBLE_WORK_UNRESOLVED',
      `${unresolvedWorks.length} visible work${unresolvedWorks.length === 1 ? '' : 's'} could not be found: ${unresolvedWorks.slice(0, 5).join(', ')}${unresolvedWorks.length > 5 ? ', …' : ''}.`,
      ['In Describe, remove the work from Works Visible or add it again.'],
    );
  }

  const items: IngestItemDecision[] = buildIngestItemDecisions(
    pendingCards,
    drafts,
    candidates,
    defaults,
  );

  const request: IngestRequest = {
    branch: record.branch === 'event' ? 'exhibition' : 'studio',
    inputFolder: path.join(sessionDir, IMPORT_EDITED_DIR),
    targetArchiveRoot: archiveRootOf(importsRoot),
    importSessionLabel: record.folderName,
    batchDefaults: defaults,
    items,
    ...(options.settings ? { settings: options.settings } : {}),
  };

  const progress = createTaskProgressEmitter('plan', request.items.length, options.onProgress);
  let plan: IngestPlan;
  try {
    const platform = createDefaultPlatformAdapter();
    const sessionProvenance = loadImportSessionProvenance(
      platform,
      record.id,
      record.folderName,
    );
    plan = await planIngest(request, pendingCards.map(planningCard), existingArtworks, {
      platform,
      plannedTargets: plannedTargetsFor(record, sessionDir, request.targetArchiveRoot),
      ...(sessionProvenance
        ? { sessionProvenance, appVersion: readAppVersionFromPackageJson() }
        : {}),
      ...(options.existingEvents ? { existingEvents: options.existingEvents } : {}),
      onProgress: (done) => progress.tick(done, 'Checking what will be added'),
    });
  } catch (error) {
    if (error instanceof ImportRefusalError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new ImportRefusalError(
      'SLOT_CONFLICT',
      `The plan could not be built: ${detail}`,
      ['Review the failing shot(s) in Describe and re-plan.'],
    );
  }

  // S5B-06: the planner writes every card failure as a sentence — a `NAME_KEY_COLLISION` line names
  // both titles — and the Review screen shows `reason` verbatim. The summary carries them unchanged;
  // one refused card never removes the others from the plan.
  const failedCards = [...(plan.failedCards ?? [])];
  const failedIds = new Set(failedCards.map((entry) => entry.cardId));
  const plannedCards = pendingCards.filter((card) => !failedIds.has(card.cardId));
  const fileChanges = fileChangeLines(plannedCards, plan.operations, shotLabel);

  const summary: PlanSummary = {
    artworks: plannedCards.filter((card) => record.shots[card.cardId]?.classification === 'artwork')
      .length,
    views: plannedCards.filter((card) => record.shots[card.cardId]?.classification === 'view').length,
    others: plannedCards.filter((card) => record.shots[card.cardId]?.classification === 'other')
      .length,
    rejected: pendingCards.filter((card) => record.shots[card.cardId]?.classification === 'reject')
      .length,
    willWrite: plan.operations.length,
    kept: [...keptLines(plannedCards), ...stagedFileLines(sessionDir, plan, cards)],
    outlierLines: outlierLines(pendingCards),
    missingMetadata: missingMetadataLines(plannedCards, drafts),
    ...(fileChanges.length > 0 ? { fileChanges } : {}),
    validationValid: plan.validation.valid,
    validationErrors: [...plan.validation.errors],
    failedCards,
    alreadyCommitted,
  };

  advanceToReview(importsRoot, id);

  progress.finish(request.items.length, 'Plan ready');
  const planId = storePlan(plan, summary);
  return { planId, summary };
}
