import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { IMPORT_EDITED_DIR } from '../../shared/import-context';
import type {
  ImportCommitResult,
  PlanCardFailure,
  PlanSummary,
} from '../../shared/import-session';
import type { AppSettings, ArtworkSummary, IngestOperation } from '../../shared/types';
import {
  createTaskProgressEmitter,
  type TaskProgressSink,
} from '../../shared/progress';
import { openVaultOps } from '../db/ops-db';
import { executeIngestPlan } from '../ingest/ingest-engine';
import { PersistentExifToolEngine } from '../metadata/exiftool-adapter';
import { toNfc } from '../naming/unicode';
import { createDefaultPlatformAdapter, type PlatformAdapter } from '../platform';
import { WalTransactionEngine } from '../transactions/tx-engine';
import { VaultLinkError } from '../vault/root-guard';
import { VaultVocabularyService } from '../vocab/vault-vocabulary';
import { readJson, writeJsonAtomic } from './atomic-json';
import { isCloudOnly } from './cloud-only';
import {
  assertSpaceForGroups,
  groupPlanOperations,
  type CommitGroup,
  type CommitGroupLimits,
} from './commit-groups';
import {
  getPlannedImport,
  getPlannedImportSummary,
  planImport,
  type PlanImportOptions,
} from './plan';
import {
  getSession,
  getSessionWithContext,
  markShotsCommitted,
  recordArchivedEditedFiles,
  recordPlannedTargets,
  sessionSubfolder,
  setStage,
  transitionCommitStage,
} from './service';
import { ImportRefusalError } from './types';

/** The only file besides the two records that survives a commit (spec §2.3). */
export const IMPORT_REPORT_FILE = 'import-report.json';

const EMPTY_SUMMARY: PlanSummary = {
  artworks: 0,
  views: 0,
  others: 0,
  rejected: 0,
  willWrite: 0,
  kept: [],
  outlierLines: [],
  missingMetadata: [],
  validationValid: false,
  validationErrors: [],
  failedCards: [],
  alreadyCommitted: 0,
};

function emptySummary(): PlanSummary {
  return {
    ...EMPTY_SUMMARY,
    kept: [],
    outlierLines: [],
    missingMetadata: [],
    validationErrors: [],
    failedCards: [],
  };
}

function reportPathOf(sessionDir: string): string {
  return path.join(sessionDir, IMPORT_REPORT_FILE);
}

function sha256FileSync(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
    while (bytesRead > 0) {
      hash.update(buffer.subarray(0, bytesRead));
      bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function editedRelativePosix(editedDir: string, fsPath: string): string | null {
  const resolvedRoot = path.resolve(editedDir);
  const resolvedFile = path.resolve(fsPath);
  const rel = path.relative(resolvedRoot, resolvedFile);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return toNfc(rel.split(path.sep).join('/'));
}

/** Each planned shot's files, as `SessionRecord.plannedTargets` stores them. */
function plannedTargetsOf(
  editedDir: string,
  operations: readonly IngestOperation[],
): Record<string, Record<string, string>> {
  const targets: Record<string, Record<string, string>> = {};
  for (const operation of operations) {
    if (!operation.cardId || !operation.sourcePath) continue;
    // A generated web image is made from the archived master, so it has no file in `edited/`.
    const rel = editedRelativePosix(editedDir, operation.sourcePath);
    if (rel) (targets[operation.cardId] ??= {})[rel] = operation.relativeTargetNfc;
  }
  return targets;
}

/** The rotated home of an earlier report: `<session>/import-report.previous-NN.json`. */
function previousReportPath(directory: string, ordinal: number): string {
  return path.join(directory, `import-report.previous-${String(ordinal).padStart(2, '0')}.json`);
}

/**
 * Never silently overwrite an earlier report: before a new report is written, an existing one is
 * renamed to the first free `previous-NN` slot, byte-for-byte preserved. Only an interrupted
 * commit's resume ever reaches this — `committedNoop` returns before any write.
 */
function rotateExistingReport(reportPath: string): boolean {
  if (!fs.existsSync(reportPath)) return false;
  const directory = path.dirname(reportPath);
  let ordinal = 1;
  while (fs.existsSync(previousReportPath(directory, ordinal))) ordinal += 1;
  fs.renameSync(reportPath, previousReportPath(directory, ordinal));
  return true;
}

/**
 * A committed session is terminal: asking to commit again is a no-op, never a second write and
 * never a stage violation. The existing report is the record of what happened.
 */
function committedNoop(sessionDir: string): ImportCommitResult {
  const reportPath = reportPathOf(sessionDir);
  let summary = emptySummary();
  try {
    const report = readJson<{ summary?: PlanSummary }>(reportPath);
    if (report?.summary) summary = report.summary;
  } catch {
    // A missing or unreadable report leaves the zero summary; the stage still refuses nothing.
  }
  return {
    filesWritten: 0,
    reportPath,
    summary,
    failedCards: summary.failedCards ?? [],
    committedShots: 0,
    remainingShots: 0,
    partial: false,
  };
}

/** `review` is the only legal door into `commit`; the sweep's own stages walk forward to it. */
function ensureReviewStage(importsRoot: string, id: string): void {
  let stage = getSession(importsRoot, id).stage;
  if (stage === 'classify') {
    setStage(importsRoot, id, 'describe');
    stage = 'describe';
  }
  if (stage === 'describe') {
    setStage(importsRoot, id, 'review');
    stage = 'review';
  }
  if (stage === 'commit' || stage === 'committed' || stage === 'review') return;
  // Earlier stages are refused by the stage machine at the next transition; say why here instead
  // of failing with a generic message.
  throw new ImportRefusalError(
    'STAGE_ILLEGAL',
    `Cannot commit an import session that is at "${stage}"; a commit is only legal from "review".`,
    ['Finish the copy, classify pass and describe pass first.'],
  );
}

export interface ReportFile {
  schema: 1;
  generatedAt: string;
  sessionId: string;
  sessionLabel: string;
  planId: string;
  targetArchiveRoot: string;
  /** True when this report replaced an earlier one that was rotated to previous-NN. */
  resumed: boolean;
  operationCount: number;
  filesWritten: number;
  committedShots: number;
  remainingShots: number;
  partial: boolean;
  /** Why the commit stopped before its last group. */
  stoppedReason?: string;
  failedCards: PlanCardFailure[];
  kept: PlanSummary['kept'];
  flags: PlanSummary['outlierLines'];
  missingMetadata: string[];
  warnings: string[];
  summary: PlanSummary;
}

/** Reads a report; older reports written before `resumed` existed read as `resumed: false`. */
export function readReport(filePath: string): ReportFile | null {
  const report = readJson<Partial<ReportFile>>(filePath);
  if (!report) return null;
  return { ...(report as ReportFile), resumed: report.resumed === true };
}

function writeImportReport(
  sessionDir: string,
  record: { id: string; folderName: string },
  planId: string,
  plan: { targetArchiveRoot: string; operations: unknown[]; warnings?: string[] },
  filesWritten: number,
  summary: PlanSummary,
  partialInfo: {
    failedCards: PlanCardFailure[];
    committedShots: number;
    remainingShots: number;
    partial: boolean;
    stoppedReason?: string;
  },
  /** `resumed` of the report this same pass wrote after an earlier group: replaced, not rotated. */
  samePassResumed?: boolean,
): { reportPath: string; resumed: boolean } {
  const reportPath = reportPathOf(sessionDir);
  const resumed = samePassResumed ?? rotateExistingReport(reportPath);
  const report: ReportFile = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    sessionId: record.id,
    sessionLabel: record.folderName,
    planId,
    targetArchiveRoot: plan.targetArchiveRoot,
    resumed,
    operationCount: plan.operations.length,
    filesWritten,
    committedShots: partialInfo.committedShots,
    remainingShots: partialInfo.remainingShots,
    partial: partialInfo.partial,
    ...(partialInfo.stoppedReason ? { stoppedReason: partialInfo.stoppedReason } : {}),
    failedCards: partialInfo.failedCards,
    kept: summary.kept,
    flags: summary.outlierLines,
    missingMetadata: summary.missingMetadata,
    warnings: plan.warnings ?? [],
    summary,
  };
  writeJsonAtomic(reportPath, report, { createDir: false });
  return { reportPath, resumed };
}

const RECOVERY_HINT = 'Restart TEKA, choose “Finish saving” or “Put everything back”, then run this import again.';

/**
 * An interrupted transaction may own some of this plan's targets. Committing around it would number
 * a second copy beside them, or mark shots as committed that a rollback then removes.
 */
function assertNoPendingRecovery(platform: PlatformAdapter, vaultRoot: string): void {
  const { ops } = openVaultOps(platform, vaultRoot);
  try {
    ops.assertNoUnresolvedRecord();
    const pending = ops.db.prepare(`SELECT 1 FROM batch_tx WHERE state = 'COMMITTING' LIMIT 1`).get();
    if (pending) {
      throw new Error(`TEKA closed while saving to this vault, and that has to be settled first. ${RECOVERY_HINT}`);
    }
  } finally {
    ops.close();
  }
}

/** A target that filled up after the plan was made is refused before its group touches the archive. */
function assertTargetsFree(group: CommitGroup): void {
  const occupied = group.operations.find(
    (operation) => fs.lstatSync(operation.targetPath, { throwIfNoEntry: false }) !== undefined,
  );
  if (occupied) {
    throw new Error(
      `Refusing to commit over an existing file: ${occupied.targetPath}. The vault changed after this import was prepared.`,
    );
  }
}

/**
 * `commitImport` (spec §9): the review's plan, committed in groups (`groupPlanOperations`), then the
 * terminal stage. Each group is its own `executeIngestPlan` transaction, and its report, hashes and
 * shot marks are durable before the next group starts. A group that fails leaves the earlier ones in
 * the archive: when it touched nothing the result is `partial`; when it was interrupted while
 * writing, only that group waits for Resume or Rollback. An unknown plan re-plans (spec §2.4); a committed session is a
 * no-op. The ctx is the one the archive service builds: defaults for platform and ExifTool, staging
 * in the disposable cache, the vault's transaction journal, no legacy session id (I8 dropped its
 * provenance lookup).
 */
export interface CommitImportOptions {
  /** Commit progress, one tick per planned operation plus a throttled final 100% update. */
  onProgress?: TaskProgressSink;
  /** Forwarded to `planImport` when `commitImport` has to re-plan. */
  existingArtworks?: readonly ArtworkSummary[];
  /** Forwarded to `planImport` when `commitImport` has to re-plan. */
  existingEvents?: PlanImportOptions['existingEvents'];
  /** Forwarded to `planImport` when `commitImport` has to re-plan. */
  settings?: Partial<AppSettings>;
  /** Overrides `DEFAULT_COMMIT_GROUP_LIMITS`. */
  groupLimits?: CommitGroupLimits;
  /** Called after each group that placed files, so the caller knows its index is behind. */
  onArchiveChanged?: () => void;
}

export async function commitImport(
  importsRoot: string,
  id: string,
  planId?: string,
  options: CommitImportOptions = {},
): Promise<ImportCommitResult> {
  const { record, sessionDir } = getSessionWithContext(importsRoot, id);

  if (record.stage === 'committed') return committedNoop(sessionDir);

  // At "commit" an earlier attempt already executed: recovery may have placed or removed files since,
  // so the plan made before it no longer describes the archive.
  const planIsCurrent = record.stage !== 'commit';
  let plan = planId && planIsCurrent ? getPlannedImport(planId) : null;
  let summary = planId && planIsCurrent ? getPlannedImportSummary(planId) : null;

  if (!plan || !summary) {
    const planned = await planImport(importsRoot, id, {
      ...(options.existingArtworks ? { existingArtworks: options.existingArtworks } : {}),
      ...(options.existingEvents ? { existingEvents: options.existingEvents } : {}),
      ...(options.settings ? { settings: options.settings } : {}),
    });
    planId = planned.planId;
    summary = planned.summary;
    plan = getPlannedImport(planId);
  }
  if (!plan || !summary) {
    throw new Error(
      'The plan could not be resolved after re-planning; nothing was written.',
    );
  }
  const resolvedPlanId = planId as string;
  const platform = createDefaultPlatformAdapter();
  assertNoPendingRecovery(platform, plan.targetArchiveRoot);

  ensureReviewStage(importsRoot, id);
  // A retry after a failed execution resumes at "commit"; the stage machine forbids commit→commit.
  if (getSession(importsRoot, id).stage !== 'commit') {
    transitionCommitStage(importsRoot, id, 'commit');
  }

  // Finalize-only shortcut: a re-plan found everything already ingested (or a fresh commit has a
  // genuinely empty plan). Nothing is executed and no ExifTool engine is constructed.
  const plannedFailedCards = plan.failedCards ?? [];
  if (plan.operations.length === 0 && plannedFailedCards.length === 0) {
    const idempotentCardIds = plan.idempotentCardIds ?? [];
    const existingReportPath = reportPathOf(sessionDir);
    const existingReport = fs.existsSync(existingReportPath);
    const commitSummary: PlanSummary = { ...summary, failedCards: [] };
    // When the report already exists and no cards still need their idempotent mark, the previous
    // pass already reached the report: leave it byte-for-byte untouched. Otherwise a report is due
    // (rotating the old one aside, which sets resumed=true).
    let reportPath = existingReportPath;
    if (idempotentCardIds.length > 0 || !existingReport) {
      ({ reportPath } = writeImportReport(
        sessionDir,
        record,
        resolvedPlanId,
        plan,
        0,
        commitSummary,
        {
          failedCards: [],
          committedShots: idempotentCardIds.length,
          remainingShots: 0,
          partial: false,
        },
      ));
    }
    if (idempotentCardIds.length > 0) {
      markShotsCommitted(importsRoot, id, idempotentCardIds);
    }
    transitionCommitStage(importsRoot, id, 'committed');
    return {
      filesWritten: 0,
      reportPath,
      summary: commitSummary,
      failedCards: [],
      committedShots: idempotentCardIds.length,
      remainingShots: 0,
      partial: false,
    };
  }

  const committedPlan = plan;
  const reviewSummary = summary;
  const { targetArchiveRoot } = committedPlan;
  const groups = groupPlanOperations(committedPlan, options.groupLimits);
  const plannedCardIds = groups.flatMap((group) => group.cardIds);
  const idempotentCardIds = committedPlan.idempotentCardIds ?? [];
  const failedCardById = new Map(plannedFailedCards.map((failure) => [failure.cardId, failure]));
  const writtenCardIds = new Set<string>();
  const placedOperations: IngestOperation[] = [];
  let filesWritten = 0;
  let stoppedReason: string | undefined;
  let samePassResumed: boolean | undefined;

  /**
   * What this pass has done so far, in the shape of the final result. `committedShots` counts the
   * shots this pass placed plus those it found already placed but not yet marked: the interrupted
   * pass reported those as failed, or left no report. Shots marked by an earlier pass are in that
   * pass's report and are not counted again. `filesWritten` stays what this pass itself wrote.
   */
  const outcome = () => {
    const failedCards = [...failedCardById.values()];
    const notAttempted = plannedCardIds.filter(
      (cardId) => !writtenCardIds.has(cardId) && !failedCardById.has(cardId),
    ).length;
    const remainingShots = failedCards.length + notAttempted;
    return {
      failedCards,
      committedShots: writtenCardIds.size + idempotentCardIds.length,
      remainingShots,
      partial: remainingShots > 0,
      ...(stoppedReason ? { stoppedReason } : {}),
    };
  };

  const saveReport = (): string => {
    const current = outcome();
    const written = writeImportReport(
      sessionDir,
      record,
      resolvedPlanId,
      committedPlan,
      filesWritten,
      { ...reviewSummary, failedCards: current.failedCards },
      current,
      samePassResumed,
    );
    samePassResumed = written.resumed;
    return written.reportPath;
  };

  /**
   * The report is durable before the mark hides the shots from a re-plan: a crash between the two
   * must still leave the true report on disk. The hashes go in between, because a marked shot is
   * never visited again and cleanup deletes only what they prove.
   */
  const settle = async (
    operations: readonly IngestOperation[],
    cardIds: readonly string[],
  ): Promise<string> => {
    const savedPath = saveReport();
    const editedDir = path.join(sessionDir, IMPORT_EDITED_DIR);
    const archivedByRel = new Map<string, string>();
    for (const operation of operations) {
      if (!operation.sourcePath) continue;
      const rel = editedRelativePosix(editedDir, operation.sourcePath);
      if (!rel || archivedByRel.has(rel)) continue;
      if (!fs.existsSync(operation.sourcePath)) continue;
      // Without a hash the cleanup keeps the file, which costs less than downloading it here.
      if (await isCloudOnly(platform, operation.sourcePath)) continue;
      archivedByRel.set(rel, sha256FileSync(operation.sourcePath));
    }
    recordArchivedEditedFiles(
      importsRoot,
      id,
      [...archivedByRel.entries()].map(([relativePath, sha256]) => ({ relativePath, sha256 })),
    );
    markShotsCommitted(importsRoot, id, [...new Set([...cardIds, ...idempotentCardIds])]);
    return savedPath;
  };

  // The old two-stage import learned the committed vocabulary into `<vault>/.teka/vault.json`
  // (ArchiveService.executePlan). The session commit keeps that promise: the values the artist
  // confirmed — medium parts, support, view kinds, photographer, venue, … — land in the vault's
  // vocabulary. recordFromMetadata only merges counts and recents; it never writes `defaults` and
  // never replaces an existing entry, so nothing is applied backwards. Disposable state: a
  // learning failure must never fail a successful archive write.
  const learnVocabulary = async (vaultId: string): Promise<void> => {
    if (placedOperations.length === 0) return;
    try {
      const vocabulary = new VaultVocabularyService();
      vocabulary.openVault(targetArchiveRoot, { vaultId });
      for (const operation of placedOperations) {
        if (operation.metadata) vocabulary.recordFromMetadata(operation.metadata);
      }
      await vocabulary.flush();
      vocabulary.closeVault();
    } catch {
      // Vocabulary is disposable; the archive and the report are the durable record.
    }
  };

  recordPlannedTargets(
    importsRoot,
    id,
    plannedTargetsOf(path.join(sessionDir, IMPORT_EDITED_DIR), committedPlan.operations),
  );

  const exiftool = new PersistentExifToolEngine();
  const progress = createTaskProgressEmitter(
    'commit',
    committedPlan.operations.length,
    options.onProgress,
  );
  let reportPath: string | null = null;
  // Its own connection: the commit also runs headlessly, with no vault open.
  const { ops, paths, guard } = openVaultOps(platform, targetArchiveRoot);
  try {
    const txEngine = new WalTransactionEngine({
      ops,
      platform,
      exiftool,
      stagingRootDir: paths.stagingRootDir,
      backupRootDir: paths.backupRootDir,
      vaultRoot: targetArchiveRoot,
      guard,
    });
    let doneBefore = 0;
    for (const [index, group] of groups.entries()) {
      let result: Awaited<ReturnType<typeof executeIngestPlan>>;
      try {
        await assertSpaceForGroups(groups.slice(index), paths.stagingRootDir, targetArchiveRoot);
        assertTargetsFree(group);
        result = await executeIngestPlan(
          { ...committedPlan, operations: group.operations },
          {
            platform,
            exiftool,
            stagingRootDir: paths.stagingRootDir,
            txEngine,
            onProgress: (done) => progress.tick(doneBefore + done, 'Adding to the vault'),
          },
        );
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        const interrupted = txEngine.listPendingRecoveryTransactions().length > 0;
        const earlierGroupsPlaced = placedOperations.length > 0;
        // The report lives in the folder that went away, so there is nothing to save it to.
        if (err instanceof VaultLinkError) {
          if (interrupted || !earlierGroupsPlaced) throw err;
          throw new VaultLinkError(
            err.state,
            'The vault folder went away during the import. What was already written stays there. Find the folder again, then commit this import again.',
          );
        }
        if (earlierGroupsPlaced) {
          stoppedReason = reason;
          for (const cardId of group.cardIds) {
            const baseName =
              group.operations.find((operation) => operation.cardId === cardId)?.cardBaseName ??
              cardId;
            failedCardById.set(cardId, { cardId, baseName, reason });
          }
          reportPath = saveReport();
        }
        if (interrupted) {
          await learnVocabulary(guard.vaultId);
          throw new Error(`The import was interrupted while writing: ${reason}. ${RECOVERY_HINT}`, {
            cause: err,
          });
        }
        if (!earlierGroupsPlaced) throw err;
        break;
      }

      filesWritten += result.filesWritten;
      const groupCardIds = result.committedCardIds ?? [];
      for (const cardId of groupCardIds) writtenCardIds.add(cardId);
      for (const failure of result.failedCards ?? []) failedCardById.set(failure.cardId, failure);

      // Texts are held back while no shot of the import has arrived; the next group brings them.
      const textsPlaced =
        groupCardIds.length > 0 || idempotentCardIds.length > 0 || group.cardIds.length === 0;
      const groupPlaced = group.operations.filter((operation) =>
        operation.cardId ? writtenCardIds.has(operation.cardId) : textsPlaced,
      );
      doneBefore += group.operations.length;
      const next = groups[index + 1];
      if (!textsPlaced && next) {
        const texts = group.operations.filter((operation) => !operation.cardId);
        next.operations.push(...texts);
        doneBefore -= texts.length;
      }

      placedOperations.push(...groupPlaced);
      if (groupPlaced.length > 0) options.onArchiveChanged?.();
      reportPath = await settle(groupPlaced, groupCardIds);
    }
  } finally {
    ops.close();
    await exiftool.close().catch(() => undefined);
  }
  // No group at all: every planned shot failed planning or was already in the archive.
  reportPath ??= await settle([], []);
  if (!stoppedReason) progress.finish(committedPlan.operations.length, 'Added to your vault');

  await learnVocabulary(guard.vaultId);

  const final = outcome();
  transitionCommitStage(importsRoot, id, final.partial ? 'describe' : 'committed');

  return {
    filesWritten,
    reportPath,
    summary: { ...reviewSummary, failedCards: final.failedCards },
    ...final,
  };
}

/**
 * D-134 (owner-ruled): only files in `edited/` that TEKA placed or confirmed archived (matching
 * recorded SHA-256) are deleted after a committed import; anything else is kept and listed in
 * `keptFiles`. `raw/` and the source are never touched. A cloud-only file cannot be compared without
 * downloading it, so it is kept too.
 */
export async function cleanupEditedCopies(
  importsRoot: string,
  id: string,
): Promise<{ deletedCount: number; keptFiles: string[] }> {
  const platform = createDefaultPlatformAdapter();
  const { record, sessionDir } = getSessionWithContext(importsRoot, id);
  // A link in place of `edited/` is checked before any stage or report guard: it is record corruption, not state.
  const editedDir = sessionSubfolder(sessionDir, IMPORT_EDITED_DIR);
  if (record.stage !== 'committed') {
    throw new ImportRefusalError(
      'STAGE_ILLEGAL',
      `The copies in ${path.join(sessionDir, IMPORT_EDITED_DIR)} can only be deleted after the import is committed; this session is at "${record.stage}".`,
      ['Commit the import first: the copies are what the plan reads.'],
    );
  }
  if (!readReport(reportPathOf(sessionDir))) {
    throw new ImportRefusalError(
      'STAGE_ILLEGAL',
      `Cannot delete copies in ${path.join(sessionDir, IMPORT_EDITED_DIR)}: no commit report exists for this session.`,
      ['Commit the import before cleaning up temporary copies.'],
    );
  }

  const placed = record.placedEditedHashes ?? {};
  const archived = record.archivedEditedHashes ?? {};
  let deletedCount = 0;
  const keptFiles: string[] = [];

  const walk = async (dir: string): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        const relPosix = toNfc(path.relative(editedDir, fullPath).split(path.sep).join('/'));
        const expectedPlaced = placed[relPosix];
        const expectedArchived = archived[relPosix];
        if (!expectedPlaced && !expectedArchived) {
          keptFiles.push(relPosix);
          continue;
        }
        if (await isCloudOnly(platform, fullPath)) {
          keptFiles.push(relPosix);
          continue;
        }
        const actualSha = sha256FileSync(fullPath);
        if (actualSha === expectedPlaced || actualSha === expectedArchived) {
          fs.unlinkSync(fullPath);
          deletedCount += 1;
        } else {
          keptFiles.push(relPosix);
        }
      }
      // A symlink is neither a directory nor a regular file here: it is left in place and never
      // followed, so a link can never turn a cleanup into a delete outside the session.
    }
  };

  await walk(editedDir);
  keptFiles.sort((a, b) => a.localeCompare(b));
  return { deletedCount, keptFiles };
}
