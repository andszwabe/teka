import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DualLayerMetadata,
  PendingTransactionInfo,
  TransactionState,
} from '../../shared/types';
import {
  HistoryConflictError,
  HistoryCorruptError,
  HistoryUnsupportedError,
} from '../../shared/history';
import { normalizeKeywordKey } from '../../shared/keywords';
import { ONLY_IN_DRIVE_NEXT_STEP, onlyInDriveMessage } from '../../shared/plain-words';
import type { OpsDb } from '../db/ops-db';
import { hashFileStream } from '../identity';
import {
  canonicalRecordSetDigest,
  extractRestorableSnapshot,
  v2RecordKey,
  type FileFingerprint,
  type HistoryFileOp,
  type MetadataFileRecordV2,
  type MetadataSnapshotV2,
} from '../history/journal-records';
import {
  checkClass3ProvenanceUnchanged,
  fingerprintsEqual,
} from '../history/metadata-history';
import {
  buildDualLayerWritePlan,
  type ExistingKeywordSets,
  type KeywordPatch,
} from '../metadata/dual-layer';
import {
  retryOnTransientFsError,
  type ExifToolEngine,
  type RawTagRecord,
} from '../metadata/exiftool-adapter';
import {
  LOCK_TAG_PATHS,
  LockedFieldViolationError,
  lockTagPathKey,
  parseLockedFields,
  snapshotLockedValues,
  type LockKey,
  type LockPatch,
} from '../metadata/field-locks';
import {
  extractTekaTagsSnapshot,
  type JournalReadResult,
  type MetadataJournal,
  type MetadataJournalOperation,
  type MetadataJournalSnapshot,
} from '../metadata/journal';
import {
  assertWritableMetadataPath,
  detectMalformedNamespaceWarnings,
} from '../metadata/namespace';
import { extractRawKeywordSets, parseDualLayerMetadata } from '../metadata/reader';
import {
  ConcurrentFileModificationError,
  extractExpectedTekaFromWritePlan,
  MetadataValidationError,
  validateSourceBeforeWrite,
  verifyStagedMetadataFile,
} from '../metadata/write-verify';
import { validateDestinationPaths } from '../naming/engine';
import { normalizePathNfc, toNfc } from '../naming/unicode';
import type { FsEntryStat, PlatformAdapter } from '../platform/types';
import { classifyImageRole } from '../scanner/classify';
import { isReallyInside, resolveVaultPath, toStoredPath } from '../vault/paths';
import { ensureDirInVault, VaultLinkError, type VaultRootGuard } from '../vault/root-guard';
import { DiskSpaceNeeds, entryBytes, METADATA_GROWTH_BYTES } from './disk-space';

export interface RenamePair {
  sourcePath: string;
  targetPath: string;
}

/**
 * Breaks rename cycles (A -> B, B -> A) and case-only renames on case-insensitive APFS
 * (Work.jpg -> work.jpg) by inserting unique temporary intermediate filenames.
 */
export function planSafeRenameOrder(pairs: RenamePair[]): RenamePair[] {
  const active = pairs.filter((p) => p.sourcePath !== p.targetPath);
  if (active.length === 0) return [];

  const result: RenamePair[] = [];
  const remaining = new Map<string, RenamePair>();
  for (const p of active) {
    remaining.set(toNfc(p.sourcePath).toLowerCase(), p);
  }

  // First handle case-only renames (same path case-insensitively, different case)
  const caseOnly: RenamePair[] = [];
  for (const [key, pair] of Array.from(remaining.entries())) {
    if (toNfc(pair.sourcePath).toLowerCase() === toNfc(pair.targetPath).toLowerCase()) {
      caseOnly.push(pair);
      remaining.delete(key);
    }
  }
  for (const pair of caseOnly) {
    const tmp = path.join(
      path.dirname(pair.sourcePath),
      `.teka-rename-${crypto.randomUUID()}${path.extname(pair.sourcePath)}`,
    );
    result.push({ sourcePath: pair.sourcePath, targetPath: tmp });
    result.push({ sourcePath: tmp, targetPath: pair.targetPath });
  }

  // Iteratively emit non-blocked renames; whenever only cycles remain, break one via temp name
  while (remaining.size > 0) {
    let progressed = false;
    for (const [srcKey, pair] of Array.from(remaining.entries())) {
      const dstKey = toNfc(pair.targetPath).toLowerCase();
      if (!remaining.has(dstKey)) {
        result.push(pair);
        remaining.delete(srcKey);
        progressed = true;
      }
    }

    if (!progressed) {
      // Break cycle by moving one source to a unique intermediate path
      const firstEntry = remaining.entries().next().value as [string, RenamePair];
      const [cycleKey, cyclePair] = firstEntry;
      const tmp = path.join(
        path.dirname(cyclePair.sourcePath),
        `.teka-rename-${crypto.randomUUID()}${path.extname(cyclePair.sourcePath)}`,
      );
      result.push({ sourcePath: cyclePair.sourcePath, targetPath: tmp });
      remaining.delete(cycleKey);
      remaining.set(toNfc(tmp).toLowerCase(), { sourcePath: tmp, targetPath: cyclePair.targetPath });
    }
  }

  return result;
}

/** One directory entry under two spellings: a case-only rename on a case-insensitive volume. */
function isSameEntry(a: string, b: string): boolean {
  if (a === b) return true;
  if (toNfc(a).toLowerCase() !== toNfc(b).toLowerCase()) return false;
  const statA = fs.lstatSync(a, { throwIfNoEntry: false });
  const statB = fs.lstatSync(b, { throwIfNoEntry: false });
  return !!statA && !!statB && statA.dev === statB.dev && statA.ino === statB.ino;
}

/** `lstat`, not `existsSync`: a dangling symlink at the target is an entry a rename would replace too. */
function isRenameTargetOccupied(sourcePath: string, targetPath: string): boolean {
  return (
    fs.lstatSync(targetPath, { throwIfNoEntry: false }) !== undefined &&
    !isSameEntry(sourcePath, targetPath)
  );
}

/**
 * Where the entry `target` names after the `applied` moves sits on disk now, or null when one of those moves has
 * already taken it away.
 */
function pathBeforeMoves(target: string, applied: readonly RenamePair[]): string | null {
  let current = target;
  for (const move of [...applied].reverse()) {
    if (current === move.targetPath || current.startsWith(`${move.targetPath}${path.sep}`)) {
      current = `${move.sourcePath}${current.slice(move.targetPath.length)}`;
    } else if (
      isSameEntry(current, move.sourcePath) ||
      current.startsWith(`${move.sourcePath}${path.sep}`)
    ) {
      return null;
    }
  }
  return current;
}

/**
 * Refuses a batch whose renames would replace an existing entry, or rename a camera original (D-82). A shot's own
 * sidecar follows its shot; artwork rename filters sidecars at plan time, so they never reach the engine.
 * A target may be occupied now only when an EARLIER rename in the batch moves its occupant away: a later one would come
 * too late to save it.
 */
function assertRenamesAreSafe(ops: readonly TxOpInput[]): void {
  const applied: RenamePair[] = [];
  for (const op of ops) {
    if (op.opType !== 'rename' && op.opType !== 'rename_dir') continue;
    if (op.opType === 'rename') {
      const role = classifyImageRole(path.extname(op.sourcePath), false);
      if (role === 'raw') {
        throw new Error(
          `Refusing to rename ${path.basename(op.sourcePath)}: camera originals keep their names.`,
        );
      }
    }
    const sourceNow = pathBeforeMoves(op.sourcePath, applied) ?? op.sourcePath;
    const targetNow = pathBeforeMoves(op.targetPath, applied);
    if (targetNow !== null && isRenameTargetOccupied(sourceNow, targetNow)) {
      throw new Error(`Refusing to rename over an existing file: ${op.targetPath}`);
    }
    applied.push({ sourcePath: op.sourcePath, targetPath: op.targetPath });
  }
}

export type TxOpInput =
  | {
      opType: 'metadata_write';
      sourcePath: string;
      targetPath: string;
      metadata: DualLayerMetadata;
      keywordPatch?: KeywordPatch;
      existingKeywords?: ExistingKeywordSets;
      /** S5B-08: differential lock bag edit, applied inside staging against `rawBefore`. */
      lockPatch?: LockPatch;
      /**
       * P4 §2.6: when set, keyword delta is computed inside staging from the engine's fresh
       * `rawBefore` so no TOCTOU window exists between service planning and WAL staging.
       */
      desiredKeywords?: string[];
    }
  | {
      opType: 'exif_args_write';
      sourcePath: string;
      targetPath: string;
      args: string[];
      jsonPayload?: Record<string, unknown>;
      stampIptcDigest?: boolean;
      operation: MetadataJournalOperation;
      expectedTeka?: Record<string, unknown>;
      expectedRawTags?: Record<string, unknown>;
      expectedCurrentDigest?: string;
      expectedCurrentInstanceId?: string | null;
      expectedCurrentStat?: FileFingerprint;
    }
  | {
      opType: 'rename';
      sourcePath: string;
      targetPath: string;
    }
  | {
      // P-3: a directory move through the journal. Same commit path as a file rename (a directory
      // rename is one atomic syscall), but resume/rollback verify the directory identity before acting.
      opType: 'rename_dir';
      sourcePath: string;
      targetPath: string;
    }
  | {
      opType: 'commit_staged';
      sourcePath: string;
      targetPath: string;
      stagingPath: string;
    };

export interface TxExecuteOptions {
  /** Test-only hook to simulate an abrupt process crash during staging or committing */
  simulateCrashAt?: 'mid_staging' | 'mid_committing';
  /**
   * Test-only hook (P-3): simulate the crash right after op `simulateCrashAfterOpIndex` commits, so a
   * multi-op plan can be tested at every cut point: each run must leave "old everywhere or new
   * everywhere" with the WAL saying exactly which ops are done.
   */
  simulateCrashAfterOpIndex?: number;
  /**
   * Test-only hook (P4 H2): the §2.5 history cut points that only exist once a command must be
   * journaled durably. `after_replace_before_after_stat` fires on the first history-eligible op
   * (media replaced, no SQLite DONE, no afterStat, no file record); the two transaction cut points
   * fire around the command marker.
   */
  simulateHistoryCrashAt?:
    | 'after_replace_before_after_stat'
    | 'after_file_record_before_command'
    | 'after_command_before_completed';
  /**
   * P4 §2.5: marks this transaction history-eligible. When absent, behavior is exactly the legacy
   * v1 path (no `journal_json` writes, no v2 records, no command marker).
   */
  historyContext?: TxHistoryContext;
}

/** P4 §2.5 command-level facts for a history-eligible transaction. */
export interface TxHistoryContext {
  historySessionId: string;
  kind: 'save' | 'undo' | 'redo';
  /** Undo/redo reference the original save command; a save has none. */
  targetTxId: string | null;
  label: string;
  /** Base sequence for the command; file records take `sequence + op order`. */
  sequence: number;
  /**
   * P4 §2.4: when true, `save` refuses any modification to class-3 provenance tags (apart from
   * DocumentID first-mint). Undo/redo enforce class-3 immutability unconditionally.
   */
  enforceClass3Immutability?: boolean;
  /**
   * Renames this command performed alongside its metadata writes, in execution order. A rename
   * performed by one transaction can therefore belong to the command another transaction journals
   * (an artwork rename moves the files, then writes the titles that carry the new label).
   */
  fileOps?: readonly HistoryFileOp[];
}

/**
 * P4 §2.5 step 1: the TRANSIENT recovery scratch persisted in `tx_ops.journal_json` before
 * COMMITTING. It carries every pre-commit fact the v2 file record needs except `afterStat` (which
 * cannot exist yet) and `timestamp`. Cleared once the vault command marker is durable and the
 * transaction is COMPLETED; the NDJSON journal is the only durable undo authority.
 */
export interface TxJournalPayload {
  schemaVersion: 2;
  opId: string;
  txId: string;
  historySessionId: string;
  kind: 'save' | 'undo' | 'redo';
  targetTxId: string | null;
  label: string;
  /** Sequence of THIS op's file record. */
  sequence: number;
  /** Sequence of the command record (base + op count), persisted so recovery cannot drift. */
  commandSequence: number;
  operation: MetadataFileRecordV2['operation'];
  documentId: string;
  originalDocumentId: string | null;
  instanceIdBefore: string | null;
  instanceIdAfter: string;
  filePath: string;
  before: MetadataSnapshotV2;
  after: MetadataSnapshotV2;
  beforeStat: FileFingerprint;
  /** Renames the command performed, persisted so recovery can re-write an honest marker. */
  fileOps?: readonly HistoryFileOp[];
}

function toJournalOperation(kind: TxHistoryContext['kind']): MetadataFileRecordV2['operation'] {
  switch (kind) {
    case 'save':
      return 'metadata_save';
    case 'undo':
      return 'metadata_undo';
    case 'redo':
      return 'metadata_redo';
  }
}

function toFingerprint(stat: FsEntryStat): FileFingerprint {
  return {
    stSize: stat.stSize,
    stMtimeMs: stat.stMtimeMs,
    stDev: stat.stDev,
    stIno: stat.stIno,
  };
}

/** The exact v2 file-record payload for one op, from scratch facts plus the measured afterStat. */
export function buildHistoryFileRecordBody(
  payload: TxJournalPayload,
  afterStat: FileFingerprint,
  timestamp: string,
  afterContentSha256?: string,
): Omit<MetadataFileRecordV2, 'selfDigest'> {
  return {
    schemaVersion: 2,
    recordType: 'file',
    opId: payload.opId,
    txId: payload.txId,
    historySessionId: payload.historySessionId,
    sequence: payload.sequence,
    timestamp,
    operation: payload.operation,
    documentId: payload.documentId,
    originalDocumentId: payload.originalDocumentId,
    instanceIdBefore: payload.instanceIdBefore,
    instanceIdAfter: payload.instanceIdAfter,
    filePath: payload.filePath,
    before: payload.before,
    after: payload.after,
    beforeStat: payload.beforeStat,
    afterStat,
    ...(afterContentSha256 !== undefined ? { afterContentSha256 } : {}),
  };
}

/**
 * §2.5 step 5: `journal_json` is transient recovery scratch. A rollback must stay available even
 * when that scratch is unreadable, so parsing is lenient here: `none` means the op carries no
 * history facts, `unreadable` means it carries facts nobody can trust. Resume turns `unreadable`
 * into a conflict (it cannot reconcile the op); rollback treats it as "no history facts for this
 * op" and restores the backup exactly as before.
 */
type TxJournalPayloadParse =
  | { kind: 'none' }
  | { kind: 'payload'; payload: TxJournalPayload }
  | { kind: 'unreadable' };

function tryParseTxJournalPayload(raw: string | null): TxJournalPayloadParse {
  if (raw === null) return { kind: 'none' };
  let parsed: Partial<TxJournalPayload>;
  try {
    parsed = JSON.parse(raw) as Partial<TxJournalPayload>;
  } catch {
    return { kind: 'unreadable' };
  }
  if (
    parsed.schemaVersion !== 2 ||
    typeof parsed.opId !== 'string' ||
    typeof parsed.txId !== 'string' ||
    typeof parsed.historySessionId !== 'string' ||
    (parsed.kind !== 'save' && parsed.kind !== 'undo' && parsed.kind !== 'redo') ||
    typeof parsed.operation !== 'string' ||
    typeof parsed.instanceIdAfter !== 'string' ||
    typeof parsed.sequence !== 'number' ||
    typeof parsed.commandSequence !== 'number'
  ) {
    return { kind: 'unreadable' };
  }
  return { kind: 'payload', payload: parsed as TxJournalPayload };
}

/** `batch_tx.payload_json`: `stagedSha256` is added once, just before the transaction enters COMMITTING. */
interface TxPayload {
  opCount: number;
  /** opId -> SHA-256 of the exact bytes TEKA is about to put at the target: rollback's proof of authorship. */
  stagedSha256?: Record<string, string>;
}

/**
 * Rollback finished, but some files no longer hold what this transaction left there. They were not
 * touched, and the transaction's backup folder was kept.
 */
export class RollbackConflictError extends Error {
  readonly conflicts: readonly string[];
  readonly backupDir: string | null;

  constructor(conflicts: readonly string[], backupDir: string | null) {
    super(
      `Rollback conflict: ${conflicts.join('; ')}. These files were left as they are${
        backupDir ? `; the backups are kept in ${backupDir}` : ''
      }.`,
    );
    this.name = 'RollbackConflictError';
    this.conflicts = conflicts;
    this.backupDir = backupDir;
  }
}

/** Forces a file's bytes to disk. A read-only handle is enough, and works on a copied read-only file. */
async function fsyncPath(filePath: string): Promise<void> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

interface TxRow {
  tx_id: string;
  tx_type: string;
  state: TransactionState;
  payload_json: string;
  staging_dir: string | null;
  backup_dir: string | null;
  error_message: string | null;
  created_at: number;
  updated_at: number;
}

interface TxOpRow {
  op_id: string;
  tx_id: string;
  op_order: number;
  op_type: 'metadata_write' | 'exif_args_write' | 'rename' | 'rename_dir' | 'commit_staged';
  source_path: string;
  target_path: string;
  staging_path: string | null;
  backup_path: string | null;
  expected_instance_id: string | null;
  status: string;
  error_message: string | null;
  journal_json: string | null;
}

/**
 * Checks for Capture One session sidecars (`CaptureOne/Settings*`) alongside RAW files.
 */
export function detectCaptureOneWarnings(rawPaths: string[]): string[] {
  const warnings: string[] = [];
  for (const rawPath of rawPaths) {
    const dir = path.dirname(rawPath);
    const c1Dir = path.join(dir, 'CaptureOne');
    if (fs.existsSync(c1Dir)) {
      warnings.push(
        `Capture One session folder detected next to ${path.basename(rawPath)} — close Capture One before renaming RAWs.`,
      );
    }
  }
  return warnings;
}

/**
 * Single-writer sequential Two-Phase SQLite WAL Transaction Engine.
 * States: PLANNED -> STAGING -> COMMITTING -> COMPLETED | ABORTED | ROLLED_BACK.
 */
export class WalTransactionEngine {
  private readonly ops: OpsDb;
  private readonly platform: PlatformAdapter;
  private readonly exiftool: ExifToolEngine;
  private readonly stagingRootDir: string;
  private readonly backupRootDir: string;
  private readonly journal?: MetadataJournal;
  private readonly vaultRoot?: string;
  private readonly guard?: Pick<VaultRootGuard, 'assertWritable'>;
  /**
   * One queue per recovery record, shared by every engine in the process: the import commit opens its
   * own connection to the vault's record, and it must not interleave with the open vault's engine.
   */
  private static readonly writeQueues = new Map<string, Promise<void>>();
  /** Last observed history-journal integrity failure; H2c refuses new history saves while set. */
  private historyJournalCorruption: HistoryCorruptError | null = null;
  /** Test-only: the armed history crash cut, consumed once. */
  private pendingHistoryCrash: TxExecuteOptions['simulateHistoryCrashAt'] | null = null;

  constructor(params: {
    ops: OpsDb;
    platform: PlatformAdapter;
    exiftool: ExifToolEngine;
    stagingRootDir: string;
    backupRootDir: string;
    journal?: MetadataJournal;
    vaultRoot?: string;
    /** Asked before the transaction and before each file, so nothing is written into a folder that moved. */
    guard?: Pick<VaultRootGuard, 'assertWritable'>;
  }) {
    this.ops = params.ops;
    this.platform = params.platform;
    this.exiftool = params.exiftool;
    this.stagingRootDir = params.stagingRootDir;
    this.backupRootDir = params.backupRootDir;
    this.journal = params.journal;
    this.vaultRoot = params.vaultRoot;
    this.guard = params.guard;
  }

  /** Creates a target's folder, but never the vault folder itself. */
  private async ensureTargetDir(target: string): Promise<void> {
    if (this.vaultRoot !== undefined && resolveVaultPath(this.vaultRoot, target) !== null) {
      ensureDirInVault(this.vaultRoot, path.dirname(target));
    } else {
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
    }
  }

  /** Before each file of a transaction that has begun, so "nothing was changed" may no longer be true. */
  private async assertStillWritable(): Promise<void> {
    try {
      await this.guard?.assertWritable();
    } catch (err) {
      if (!(err instanceof VaultLinkError)) throw err;
      throw new VaultLinkError(
        err.state,
        'The vault folder went away while TEKA was writing. Find the folder again, then choose “Finish saving” or “Put everything back”.',
      );
    }
  }

  private enqueueExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const key = path.resolve(this.ops.dbPath);
    const run = (WalTransactionEngine.writeQueues.get(key) ?? Promise.resolve()).then(fn);
    WalTransactionEngine.writeQueues.set(
      key,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  /** Paths in the vault are recorded relative to it, so an interrupted write moves with it (D-165). */
  private toStored(target: string): string {
    return this.vaultRoot === undefined ? target : toStoredPath(this.vaultRoot, target);
  }

  /** The absolute path of a recorded one; null for a relative one that leaves the vault. */
  private fromStored(stored: string): string | null {
    if (path.isAbsolute(stored)) return stored;
    return this.vaultRoot === undefined ? null : resolveVaultPath(this.vaultRoot, stored);
  }

  /** The recorded steps in order, with absolute paths. Throws when one of them has none. */
  private readTxOps(txId: string): TxOpRow[] {
    const resolve = (stored: string): string => {
      const target = this.fromStored(stored);
      if (target === null) {
        throw new Error(`Recovery refused: ${stored} is outside the open vault; nothing was changed.`);
      }
      return target;
    };
    const rows = this.ops.db
      .prepare('SELECT * FROM tx_ops WHERE tx_id = ? ORDER BY op_order ASC')
      .all(txId) as TxOpRow[];
    return rows.map((row) => ({
      ...row,
      source_path: resolve(row.source_path),
      target_path: resolve(row.target_path),
      staging_path: row.staging_path === null ? null : resolve(row.staging_path),
    }));
  }

  private updateTxState(txId: string, state: TransactionState, errorMessage?: string | null): void {
    this.ops.db
      .prepare(
        `UPDATE batch_tx SET state = ?, error_message = ?, updated_at = ? WHERE tx_id = ?`,
      )
      .run(state, errorMessage ?? null, Date.now(), txId);
  }

  private updateOp(
    opId: string,
    patch: {
      status?: string;
      stagingPath?: string | null;
      backupPath?: string | null;
      expectedInstanceId?: string | null;
      errorMessage?: string | null;
      journalJson?: string;
    },
  ): void {
    this.ops.db
      .prepare(
        `UPDATE tx_ops
         SET status = COALESCE(?, status),
             staging_path = COALESCE(?, staging_path),
             backup_path = COALESCE(?, backup_path),
             expected_instance_id = COALESCE(?, expected_instance_id),
             error_message = COALESCE(?, error_message),
             journal_json = COALESCE(?, journal_json)
         WHERE op_id = ?`,
      )
      .run(
        patch.status ?? null,
        patch.stagingPath ? this.toStored(patch.stagingPath) : null,
        patch.backupPath ?? null,
        patch.expectedInstanceId ?? null,
        patch.errorMessage ?? null,
        patch.journalJson ?? null,
        opId,
      );
  }

  /** §2.5 step 3: `journal_json` is transient scratch, cleared once the command is durable. */
  private clearJournalPayloads(txId: string): void {
    this.ops.db.prepare('UPDATE tx_ops SET journal_json = NULL WHERE tx_id = ?').run(txId);
  }

  /**
   * H2c gate: true when the last history append/read found the journal unusable. Recovery's own
   * marker writes are still allowed (A4 tightening 2); new history-eligible saves are not.
   */
  getHistoryJournalStatus(): { corrupt: boolean; corruption: HistoryCorruptError | null } {
    return {
      corrupt: this.historyJournalCorruption !== null,
      corruption: this.historyJournalCorruption,
    };
  }

  private async withHistoryJournal<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof HistoryCorruptError) this.historyJournalCorruption = err;
      throw err;
    }
  }

  private maybeHistoryCrash(cut: NonNullable<TxExecuteOptions['simulateHistoryCrashAt']>): void {
    if (this.pendingHistoryCrash === cut) {
      this.pendingHistoryCrash = null;
      throw new Error(`SIMULATED_CRASH_HISTORY_${cut.toUpperCase()}`);
    }
  }

  private async runPreFlight(ops: TxOpInput[]): Promise<void> {
    // 1. Validate all destination paths (excluding internal intermediate rename temps). Files written in place are
    // checked apart from moves: a case-only rename of a file this batch also writes names one file twice, and
    // `assertRenamesAreSafe` already refuses a move onto any other file.
    const finalOps = ops.filter((o) => !path.basename(o.targetPath).startsWith('.teka-rename-'));
    const rootDir = this.vaultRoot;
    const errors = [true, false].flatMap(
      (inPlace) =>
        validateDestinationPaths(
          finalOps
            .filter((o) => (o.sourcePath === o.targetPath) === inPlace)
            .map((o) => o.targetPath),
          rootDir ? { rootDir } : undefined,
        ).errors,
    );
    if (errors.length > 0) {
      throw new Error(`Pre-flight path validation failed: ${errors.join('; ')}`);
    }

    assertRenamesAreSafe(ops);

    // 2. Abort if any source file is SF_DATALESS + add up the bytes this transaction will write: a staged copy of each
    // edited file, and one backup of each original. A file staged by the caller is already on disk and only moves.
    await fs.promises.mkdir(this.stagingRootDir, { recursive: true });
    await fs.promises.mkdir(this.backupRootDir, { recursive: true });
    const space = new DiskSpaceNeeds();
    space.addWrite(this.stagingRootDir, 0, 'cache');
    const backedUp = new Set<string>();
    const addBackup = (origPath: string, bytes: number): void => {
      if (backedUp.has(origPath)) return;
      backedUp.add(origPath);
      space.addWrite(this.backupRootDir, bytes, 'cache');
    };
    /** Paths this batch creates earlier than it reads them (undo reverses a folder, then its child). */
    const producedByEarlierOps: string[] = [];
    for (const op of ops) {
      if (path.basename(op.sourcePath).startsWith('.teka-rename-')) {
        producedByEarlierOps.push(op.targetPath);
        continue;
      }
      if (op.opType === 'commit_staged') {
        const st = await this.platform.statEntry(op.stagingPath);
        space.addMove(path.dirname(op.stagingPath), path.dirname(op.targetPath), st.stSize);
        continue;
      }
      let st: FsEntryStat;
      try {
        st = await this.platform.statEntry(op.sourcePath);
      } catch (err) {
        // A missing source is only tolerable when an EARLIER op in this batch produces it — undo
        // reverses an artwork folder and then moves its child folder, whose source only exists once
        // the folder is back. Any other missing source stays a pre-flight failure, as it always was.
        const producedEarlier = producedByEarlierOps.some(
          (produced) =>
            op.sourcePath === produced || op.sourcePath.startsWith(`${produced}${path.sep}`),
        );
        if (
          (op.opType === 'rename' || op.opType === 'rename_dir') &&
          (err as NodeJS.ErrnoException).code === 'ENOENT' &&
          producedEarlier
        ) {
          continue;
        }
        throw err;
      }
      if (st.isDataless) {
        throw new Error(
          `${onlyInDriveMessage(path.basename(op.sourcePath))} ${ONLY_IN_DRIVE_NEXT_STEP}`,
        );
      }
      if (op.opType === 'rename' || op.opType === 'rename_dir') {
        // The backup of a folder holds everything inside it.
        const bytes = st.isDirectory ? await entryBytes(op.sourcePath) : st.stSize;
        addBackup(op.sourcePath, bytes);
        space.addMove(path.dirname(op.sourcePath), path.dirname(op.targetPath), bytes);
        producedByEarlierOps.push(op.targetPath);
      } else {
        const stagedBytes = st.stSize + METADATA_GROWTH_BYTES;
        space.addWrite(this.stagingRootDir, stagedBytes, 'cache');
        addBackup(op.sourcePath, st.stSize);
        space.addReplace(this.stagingRootDir, path.dirname(op.targetPath), stagedBytes);
      }
    }

    // 3. Free space check on every volume the transaction writes to
    await space.assertAvailable('Pre-flight aborted');
  }

  /**
   * Executes a batch of metadata writes and/or renames atomically via two-phase WAL commit.
   */
  async execute(
    txType: string,
    rawOps: TxOpInput[],
    options: TxExecuteOptions = {},
  ): Promise<{ txId: string; opsCompleted: number }> {
    this.pendingHistoryCrash = options.simulateHistoryCrashAt ?? null;
    try {
      return await this.enqueueExclusive(async () => {
      this.ops.assertNoUnresolvedRecord();
      await this.guard?.assertWritable();
      const history = options.historyContext;
      if (history) {
        if (!this.journal) {
          throw new Error('History-eligible transaction requires a metadata journal.');
        }
        // A5 / §2.1: refuse history-eligible media writes BEFORE touching anything when the journal
        // is corrupt or a Drive conflict copy sits beside it.
        const corruption = await this.journal.detectHistoryCorruption();
        this.historyJournalCorruption = corruption;
        if (corruption) throw corruption;
      }
      await this.runPreFlight(rawOps);

      const txId = `tx-${crypto.randomUUID()}`;
      const stagingDir = path.join(this.stagingRootDir, txId);
      const backupDir = path.join(this.backupRootDir, txId);
      const now = Date.now();

      // Persist PLANNED intent in SQLite WAL
      this.ops.db.transaction(() => {
        this.ops.db
          .prepare(
            `INSERT INTO batch_tx (tx_id, tx_type, state, payload_json, staging_dir, backup_dir, created_at, updated_at)
             VALUES (?, ?, 'PLANNED', ?, ?, ?, ?, ?)`,
          )
          .run(txId, txType, JSON.stringify({ opCount: rawOps.length }), stagingDir, backupDir, now, now);

        const insOp = this.ops.db.prepare(
          `INSERT INTO tx_ops (op_id, tx_id, op_order, op_type, source_path, target_path, status)
           VALUES (?, ?, ?, ?, ?, ?, 'PENDING')`,
        );

        rawOps.forEach((op, idx) => {
          insOp.run(
            `${txId}-op-${idx}`,
            txId,
            idx,
            op.opType,
            this.toStored(op.sourcePath),
            this.toStored(op.targetPath),
          );
        });
      })();

      // Phase 1: Isolated Staging
      this.updateTxState(txId, 'STAGING');
      await fs.promises.mkdir(stagingDir, { recursive: true });
      await fs.promises.mkdir(backupDir, { recursive: true });

      const opMetaMap = new Map<
        number,
        {
          stagingPath: string | null;
          expectedInstanceId: string | null;
          preStat?: FsEntryStat;
          journalRecord?: {
            operation: MetadataJournalOperation;
            documentId: string;
            instanceIdBefore: string | null;
            instanceIdAfter: string | null;
            before: MetadataJournalSnapshot;
            after: MetadataJournalSnapshot;
          };
          /** P4: pre-commit v2 facts for a history-eligible op (also persisted in journal_json). */
          historyPayload?: TxJournalPayload;
        }
      >();
      /** History-eligible ops in commit order, for the command marker. */
      const historyOpIds: string[] = [];
      const historyFileRecords: Array<Omit<MetadataFileRecordV2, 'selfDigest'>> = [];
      const stagedSha256: Record<string, string> = {};

      try {
        for (let idx = 0; idx < rawOps.length; idx++) {
          const op = rawOps[idx];
          const opId = `${txId}-op-${idx}`;

          if (options.simulateCrashAt === 'mid_staging' && idx === Math.floor(rawOps.length / 2)) {
            // Simulate sudden crash mid-staging (leaving tx in STAGING state in WAL!)
            throw new Error('SIMULATED_CRASH_MID_STAGING');
          }

          if (op.opType === 'metadata_write' || op.opType === 'exif_args_write') {
            assertWritableMetadataPath(op.sourcePath);
            const preStat = await this.platform.statEntry(op.sourcePath);
            await validateSourceBeforeWrite(op.sourcePath, this.exiftool);

            const rawBefore = await this.exiftool.readRawTags(op.sourcePath);
            const nsBefore = detectMalformedNamespaceWarnings([], rawBefore);
            if (nsBefore.length > 0) {
              throw new MetadataValidationError(op.sourcePath, 'namespace', nsBefore);
            }
            const beforeKeywords = extractRawKeywordSets(rawBefore);
            const beforeTeka = extractTekaTagsSnapshot(rawBefore);
            const docIdBefore =
              typeof rawBefore['XMP-xmpMM:DocumentID'] === 'string'
                ? rawBefore['XMP-xmpMM:DocumentID']
                : null;
            const instanceIdBefore =
              typeof rawBefore['XMP-xmpMM:InstanceID'] === 'string'
                ? rawBefore['XMP-xmpMM:InstanceID']
                : null;

            let args: string[];
            let jsonPayload: Record<string, unknown> | undefined;
            let stampIptcDigest = true;
            let expectedTeka: Record<string, unknown> | undefined;
            let expectedRawTags: Record<string, unknown> | undefined;
            let operation: MetadataJournalOperation;

            if (op.opType === 'exif_args_write') {
              if (op.expectedCurrentDigest !== undefined) {
                const currentSnap = extractRestorableSnapshot(rawBefore);
                if (currentSnap.digest !== op.expectedCurrentDigest) {
                  throw new HistoryConflictError(
                    op.sourcePath,
                    `Pre-write check failed for ${path.basename(op.sourcePath)}: metadata changed after planning (expected digest ${op.expectedCurrentDigest.slice(0, 12)}, found ${currentSnap.digest.slice(0, 12)}).`,
                  );
                }
              }
              if (op.expectedCurrentInstanceId !== undefined) {
                if (instanceIdBefore !== op.expectedCurrentInstanceId) {
                  throw new HistoryConflictError(
                    op.sourcePath,
                    `Pre-write check failed for ${path.basename(op.sourcePath)}: XMP-xmpMM:InstanceID changed after planning.`,
                  );
                }
              }
              if (op.expectedCurrentStat !== undefined) {
                if (!fingerprintsEqual(toFingerprint(preStat), op.expectedCurrentStat)) {
                  throw new HistoryConflictError(
                    op.sourcePath,
                    `Pre-write check failed for ${path.basename(op.sourcePath)}: file size/mtime/inode changed after planning.`,
                  );
                }
              }
            }

            if (op.opType === 'metadata_write') {
              let effectiveKeywordPatch = op.keywordPatch;
              if (effectiveKeywordPatch === undefined && op.desiredKeywords !== undefined) {
                const prevParsed = parseDualLayerMetadata(rawBefore);
                const prevKeywords = prevParsed.keywords ?? [];
                const prevKeySet = new Set(
                  prevKeywords.map((k) => normalizeKeywordKey(k)).filter(Boolean),
                );
                const nextKeySet = new Set(
                  op.desiredKeywords.map((k) => normalizeKeywordKey(k)).filter(Boolean),
                );
                const add = op.desiredKeywords.filter((k) => {
                  const key = normalizeKeywordKey(k);
                  return Boolean(key) && !prevKeySet.has(key);
                });
                const remove: string[] = [];
                const seenRemove = new Set<string>();
                for (const rawKw of [...beforeKeywords.xmpSubject, ...beforeKeywords.iptcKeywords]) {
                  const key = normalizeKeywordKey(rawKw);
                  if (key && prevKeySet.has(key) && !nextKeySet.has(key) && !seenRemove.has(rawKw)) {
                    seenRemove.add(rawKw);
                    remove.push(rawKw);
                  }
                }
                if (add.length > 0 || remove.length > 0) {
                  effectiveKeywordPatch = {
                    ...(add.length > 0 ? { add } : {}),
                    ...(remove.length > 0 ? { remove } : {}),
                  };
                }
              }
              const plan = buildDualLayerWritePlan(op.metadata, {
                keywordPatch: effectiveKeywordPatch,
                existingKeywords: op.existingKeywords ?? beforeKeywords,
                existingRawTags: rawBefore,
                lockPatch: op.lockPatch,
              });
              args = plan.args;
              jsonPayload = plan.jsonPayload;
              stampIptcDigest = true;
              expectedTeka = extractExpectedTekaFromWritePlan(jsonPayload, args);
              operation = 'metadata_write';
            } else {
              args = op.args;
              jsonPayload = op.jsonPayload;
              stampIptcDigest = op.stampIptcDigest !== false;
              expectedRawTags = op.expectedRawTags;
              expectedTeka = expectedRawTags
                ? undefined
                : (op.expectedTeka ?? extractExpectedTekaFromWritePlan(jsonPayload, args));
              operation = op.operation;
            }

            const stagedPath = path.join(stagingDir, `${opId}${path.extname(op.sourcePath)}`);
            const writeRes = await this.exiftool.writeMetadataToStaging(
              op.sourcePath,
              stagedPath,
              args,
              jsonPayload,
              { stampIptcDigest },
            );

            const truncWarnings = writeRes.warnings.filter((w) =>
              /exceeds length limit|truncated/i.test(w),
            );
            if (writeRes.errors.length > 0 || truncWarnings.length > 0) {
              throw new MetadataValidationError(op.sourcePath, 'write', [
                ...writeRes.errors,
                ...truncWarnings,
              ]);
            }

            const verified = await verifyStagedMetadataFile({
              stagedPath,
              originalPath: op.sourcePath,
              exiftool: this.exiftool,
              stampIptcDigest,
              expectedTeka,
              expectedRawTags,
            });

            // S5B-08 §3(c): the lock set in effect BEFORE this write must hold byte-identical
            // values in the staged file. Keys unlocked by this write are excluded; keys added by it
            // are not in `rawBefore` and therefore not required to have a previous value.
            if (op.opType === 'metadata_write') {
              const unlocked = new Set<string>(
                (op.lockPatch?.unlock ?? []).map((key) => String(key).trim()),
              );
              const locksBefore = parseLockedFields(rawBefore)
                .map((key) => key.trim())
                .filter((key) => !unlocked.has(key));
              if (locksBefore.length > 0) {
                const beforeSnapshot = snapshotLockedValues(rawBefore, locksBefore);
                const afterSnapshot = snapshotLockedValues(verified.rawTags, locksBefore);
                if (JSON.stringify(beforeSnapshot) !== JSON.stringify(afterSnapshot)) {
                  const differingTags = Object.keys(beforeSnapshot).filter(
                    (tag) => beforeSnapshot[tag] !== afterSnapshot[tag],
                  );
                  const differingKeys = locksBefore.filter((key) =>
                    (LOCK_TAG_PATHS[key as LockKey] ?? []).some((entry) =>
                      differingTags.includes(lockTagPathKey(entry)),
                    ),
                  );
                  throw new LockedFieldViolationError(
                    differingKeys.length > 0 ? differingKeys : locksBefore,
                    differingTags,
                    op.sourcePath,
                  );
                }
              }
            }

            if (history && (history.kind !== 'save' || history.enforceClass3Immutability)) {
              const class3Check = checkClass3ProvenanceUnchanged(rawBefore, verified.rawTags, {
                allowDocumentIdFirstMint: history.kind === 'save',
              });
              if (!class3Check.ok) {
                throw new HistoryUnsupportedError(op.sourcePath, class3Check.message);
              }
            }

            const docIdAfter =
              typeof verified.rawTags['XMP-xmpMM:DocumentID'] === 'string'
                ? verified.rawTags['XMP-xmpMM:DocumentID']
                : docIdBefore ?? `path:${normalizePathNfc(path.resolve(op.targetPath))}`;
            const instanceIdAfter =
              typeof verified.rawTags['XMP-xmpMM:InstanceID'] === 'string'
                ? verified.rawTags['XMP-xmpMM:InstanceID']
                : null;

            if (op.opType === 'metadata_write' && !instanceIdAfter) {
              throw new Error(`Staged XMP verification failed for ${path.basename(op.sourcePath)}`);
            }

            const afterKeywords = extractRawKeywordSets(verified.rawTags);
            const afterTeka = extractTekaTagsSnapshot(verified.rawTags);

            // §2.5 step 1: persist every pre-commit v2 fact while the op is STAGED, before
            // COMMITTING. `afterStat` cannot exist yet; resume measures it after confirming the
            // target's expected InstanceID. Only the NDJSON record is durable undo authority.
            let historyPayload: TxJournalPayload | undefined;
            if (history) {
              if (!instanceIdAfter) {
                throw new Error(
                  `History-eligible write did not mint an InstanceID for ${path.basename(op.sourcePath)}`,
                );
              }
              const originalDocumentId =
                typeof rawBefore['XMP-xmpMM:OriginalDocumentID'] === 'string'
                  ? rawBefore['XMP-xmpMM:OriginalDocumentID']
                  : null;
              historyPayload = {
                schemaVersion: 2,
                opId,
                txId,
                historySessionId: history.historySessionId,
                kind: history.kind,
                targetTxId: history.targetTxId,
                label: history.label,
                sequence: history.sequence + idx,
                commandSequence: history.sequence + rawOps.length,
                operation: toJournalOperation(history.kind),
                documentId: docIdAfter,
                originalDocumentId,
                instanceIdBefore,
                instanceIdAfter,
                filePath: this.toStored(normalizePathNfc(path.resolve(op.targetPath))),
                before: extractRestorableSnapshot(rawBefore),
                after: extractRestorableSnapshot(verified.rawTags),
                beforeStat: toFingerprint(preStat),
                ...(history.fileOps !== undefined && history.fileOps.length > 0
                  ? { fileOps: history.fileOps }
                  : {}),
              };
              historyOpIds.push(opId);
            }

            opMetaMap.set(idx, {
              stagingPath: stagedPath,
              expectedInstanceId: instanceIdAfter,
              preStat,
              journalRecord: {
                operation,
                documentId: docIdAfter,
                instanceIdBefore,
                instanceIdAfter,
                before: {
                  xmpSubject: beforeKeywords.xmpSubject,
                  iptcKeywords: beforeKeywords.iptcKeywords,
                  teka: beforeTeka,
                },
                after: {
                  xmpSubject: afterKeywords.xmpSubject,
                  iptcKeywords: afterKeywords.iptcKeywords,
                  teka: afterTeka,
                },
              },
              historyPayload,
            });
            this.updateOp(opId, {
              status: 'STAGED',
              stagingPath: stagedPath,
              expectedInstanceId: instanceIdAfter,
              ...(historyPayload === undefined
                ? {}
                : { journalJson: JSON.stringify(historyPayload) }),
            });
          } else if (op.opType === 'commit_staged') {
            opMetaMap.set(idx, { stagingPath: op.stagingPath, expectedInstanceId: null });
            this.updateOp(opId, { status: 'STAGED', stagingPath: op.stagingPath });
          } else {
            opMetaMap.set(idx, { stagingPath: null, expectedInstanceId: null });
            this.updateOp(opId, { status: 'STAGED' });
          }
        }
        // Backup originals into local backup/<tx_id>/ before entering Phase 2 COMMITTING
        const backedUpSources = new Map<string, string>();
        for (let idx = 0; idx < rawOps.length; idx++) {
          const op = rawOps[idx];
          const opId = `${txId}-op-${idx}`;
          const origPath = op.opType === 'commit_staged' ? op.targetPath : op.sourcePath;
          if (path.basename(origPath).startsWith('.teka-rename-')) continue;
          let backupPath = backedUpSources.get(origPath);
          if (!backupPath && fs.existsSync(origPath)) {
            backupPath = path.join(backupDir, `${opId}${path.extname(origPath)}`);
            // A directory can be moved as one operation (an artwork rename moves its folder), so the backup has to be
            // able to hold one too.
            if (fs.statSync(origPath).isDirectory()) {
              await fs.promises.cp(origPath, backupPath, { recursive: true });
            } else {
              await fs.promises.copyFile(origPath, backupPath);
              await fsyncPath(backupPath);
            }
            backedUpSources.set(origPath, backupPath);
          }
          if (backupPath) {
            this.updateOp(opId, { backupPath });
          }
        }

        // Make the staged bytes durable and record what they are BEFORE the first archive mutation, so
        // recovery can tell TEKA's own file from one somebody else put at the same path.
        for (const [idx, info] of opMetaMap) {
          if (!info.stagingPath) continue;
          await fsyncPath(info.stagingPath);
          stagedSha256[`${txId}-op-${idx}`] = await hashFileStream(info.stagingPath);
        }
        const payload: TxPayload = { opCount: rawOps.length, stagedSha256 };
        this.ops.db
          .prepare('UPDATE batch_tx SET payload_json = ? WHERE tx_id = ?')
          .run(JSON.stringify(payload), txId);
      } catch (err) {
        if (err instanceof Error && err.message === 'SIMULATED_CRASH_MID_STAGING') {
          // Leave WAL in STAGING state so startup recovery test can exercise cleanup!
          throw err;
        }
        this.updateTxState(txId, 'ABORTED', err instanceof Error ? err.message : String(err));
        this.clearJournalPayloads(txId);
        await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
        await fs.promises.rm(backupDir, { recursive: true, force: true }).catch(() => undefined);
        throw err;
      }

      // Phase 2: Coordinated Commit
      this.updateTxState(txId, 'COMMITTING');

      for (let idx = 0; idx < rawOps.length; idx++) {
        const op = rawOps[idx];
        const opId = `${txId}-op-${idx}`;
        const stagedInfo = opMetaMap.get(idx);

        try {
          await this.assertStillWritable();
          if (
            (op.opType === 'metadata_write' ||
              op.opType === 'exif_args_write' ||
              op.opType === 'commit_staged') &&
            stagedInfo?.stagingPath
          ) {
            if (
              (op.opType === 'metadata_write' || op.opType === 'exif_args_write') &&
              stagedInfo.preStat &&
              path.resolve(op.sourcePath) === path.resolve(op.targetPath)
            ) {
              const commitStat = await this.platform.statEntry(op.targetPath);
              if (
                commitStat.stSize !== stagedInfo.preStat.stSize ||
                commitStat.stMtimeMs !== stagedInfo.preStat.stMtimeMs ||
                commitStat.stIno !== stagedInfo.preStat.stIno
              ) {
                throw new ConcurrentFileModificationError(
                  op.targetPath,
                  stagedInfo.preStat,
                  commitStat,
                );
              }
            }
            if (
              op.opType === 'commit_staged' &&
              fs.existsSync(op.targetPath)
            ) {
              // R-09: a commit never overwrites. An occupied target means the archive changed after
              // the plan was built — the plan identity's occupancy check should have caught it, so
              // reaching here is a race; refusing beats a silent rename-over.
              throw new Error(`Refusing to commit over an existing file: ${op.targetPath}`);
            }
            await this.ensureTargetDir(op.targetPath);
            await retryOnTransientFsError(
              () => this.platform.coordinatedReplace(stagedInfo.stagingPath!, op.targetPath),
              {
                onRetry: (attempt, code, delayMs) => {
                  console.warn(
                    `[TEKA][wal-commit] ${path.basename(op.targetPath)} hit ${code}; retry #${attempt} in ${delayMs}ms`,
                  );
                },
              },
            );
          } else if (op.opType === 'rename' || op.opType === 'rename_dir') {
            // A directory op must find a directory where the plan left it — a file at that path means
            // the plan's assumptions broke; refusing beats a blind move through the tree.
            if (op.opType === 'rename_dir') {
              const st = await fs.promises.stat(op.sourcePath).catch(() => null);
              if (!st || !st.isDirectory()) {
                throw new Error(
                  `rename_dir: expected a directory at ${op.sourcePath}, found ${
                    st ? (st.isDirectory() ? 'a directory' : 'a file') : 'nothing'
                  }`,
                );
              }
            }
            if (isRenameTargetOccupied(op.sourcePath, op.targetPath)) {
              // Pre-flight found this target free, so something appeared there since: refuse, never replace it.
              throw new Error(`Refusing to rename over an existing file: ${op.targetPath}`);
            }
            await retryOnTransientFsError(
              () => this.platform.coordinatedMove(op.sourcePath, op.targetPath),
              {
                onRetry: (attempt, code, delayMs) => {
                  console.warn(
                    `[TEKA][wal-rename] ${path.basename(op.targetPath)} hit ${code}; retry #${attempt} in ${delayMs}ms`,
                  );
                },
              },
            );
          }
          if (!stagedInfo?.historyPayload) {
            // Legacy v1 path (unchanged): DONE then the per-file v1 journal append, both inside this
            // catch so a journal failure still marks the op FAILED as it always has.
            this.updateOp(opId, { status: 'DONE' });
            if (this.journal && stagedInfo?.journalRecord) {
              await this.journal.append({
                txId,
                timestamp: new Date().toISOString(),
                operation: stagedInfo.journalRecord.operation,
                documentId: stagedInfo.journalRecord.documentId,
                instanceIdBefore: stagedInfo.journalRecord.instanceIdBefore,
                instanceIdAfter: stagedInfo.journalRecord.instanceIdAfter,
                filePath: this.toStored(normalizePathNfc(path.resolve(op.targetPath))),
                before: stagedInfo.journalRecord.before,
                after: stagedInfo.journalRecord.after,
              });
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.updateOp(opId, { status: 'FAILED', errorMessage: msg });
          this.updateTxState(txId, 'COMMITTING', msg);
          throw err;
        }

        // §2.5 step 2: the media write happened. From here on a failure must NOT flip the op to
        // FAILED: the journal/afterStat are bookkeeping over a completed replacement, and recovery
        // reconciles them. Capture the fingerprint, then append+fsync the v2 file record.
        if (stagedInfo?.historyPayload && stagedInfo.stagingPath) {
          this.maybeHistoryCrash('after_replace_before_after_stat');
          this.updateOp(opId, { status: 'DONE' });
          try {
            const afterStat = await this.platform.statEntry(op.targetPath);
            const fileRecord = buildHistoryFileRecordBody(
              stagedInfo.historyPayload,
              toFingerprint(afterStat),
              new Date().toISOString(),
              stagedSha256[opId],
            );
            await this.withHistoryJournal(() =>
              this.journal!.appendFileRecord(fileRecord),
            );
            historyFileRecords.push(fileRecord);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.updateTxState(txId, 'COMMITTING', msg);
            throw err;
          }
        }

        if (options.simulateCrashAt === 'mid_committing' && idx === 0 && rawOps.length > 1) {
          // Simulate sudden power loss right after first archive mutation!
          throw new Error('SIMULATED_CRASH_MID_COMMITTING');
        }
        if (options.simulateCrashAfterOpIndex === idx && idx + 1 < rawOps.length) {
          // Test hook (P-3): power loss right after op `idx` committed — placed outside the op's own
          // catch, so the WAL records the DONE prefix a real crash would leave, not a FAILED op.
          throw new Error('SIMULATED_CRASH_MID_COMMITTING');
        }
      }

      // §2.5 step 3: the command marker is written only after every file record is durable, and
      // SQLite is only marked COMPLETED after the marker. Then the transient scratch can go.
      if (history && this.journal && historyFileRecords.length > 0) {
        this.maybeHistoryCrash('after_file_record_before_command');
        const commandSequence = history.sequence + rawOps.length;
        await this.withHistoryJournal(() =>
          this.journal!.appendCommandRecord({
            schemaVersion: 2,
            recordType: 'command',
            outcome: 'committed',
            txId,
            historySessionId: history.historySessionId,
            sequence: commandSequence,
            timestamp: new Date().toISOString(),
            kind: history.kind,
            targetTxId: history.targetTxId,
            label: history.label,
            opIds: historyOpIds,
            snapshotDigest: canonicalRecordSetDigest(historyFileRecords),
            ...(history.fileOps !== undefined && history.fileOps.length > 0
              ? { fileOps: history.fileOps }
              : {}),
          }),
        );
        this.maybeHistoryCrash('after_command_before_completed');
      }

      this.updateTxState(txId, 'COMPLETED');
      this.clearJournalPayloads(txId);
      await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      await fs.promises.rm(backupDir, { recursive: true, force: true }).catch(() => undefined);

      return { txId, opsCompleted: rawOps.length };
      });
    } finally {
      this.pendingHistoryCrash = null;
    }
  }

  /**
   * Startup cleanup for aborted PLANNED/STAGING transactions (archive was never touched).
   */
  async cleanupAbortedStagingTransactions(): Promise<number> {
    // Queued: a transaction another engine is staging right now is running, not aborted.
    return this.enqueueExclusive(async () => {
      const rows = this.ops.db
        .prepare(`SELECT * FROM batch_tx WHERE state IN ('PLANNED', 'STAGING')`)
        .all() as TxRow[];

      for (const row of rows) {
        if (row.staging_dir) {
          await fs.promises.rm(row.staging_dir, { recursive: true, force: true }).catch(() => undefined);
        }
        if (row.backup_dir) {
          await fs.promises.rm(row.backup_dir, { recursive: true, force: true }).catch(() => undefined);
        }
        this.updateTxState(row.tx_id, 'ABORTED', 'Cleaned up interrupted staging transaction on startup');
        this.clearJournalPayloads(row.tx_id);
      }

      return rows.length;
    });
  }

  /**
   * True while an unfinished commit still reads staged files from `dir`. A caller that staged files
   * for `commit_staged` must keep them then: Resume needs them, and recovery removes them.
   */
  isStagingInUse(dir: string): boolean {
    const prefix = `${dir}${path.sep}`;
    const rows = this.ops.db
      .prepare(
        `SELECT o.staging_path AS stagingPath FROM tx_ops o JOIN batch_tx t ON t.tx_id = o.tx_id
         WHERE t.state = 'COMMITTING' AND o.staging_path IS NOT NULL`,
      )
      .all() as Array<{ stagingPath: string }>;
    return rows.some((row) => this.fromStored(row.stagingPath)?.startsWith(prefix));
  }

  listRecentTransactions(limit = 20): PendingTransactionInfo[] {
    const rows = this.ops.db
      .prepare('SELECT * FROM batch_tx ORDER BY created_at DESC LIMIT ?')
      .all(limit) as TxRow[];

    return rows.map((row) => {
      const ops = this.ops.db
        .prepare('SELECT status FROM tx_ops WHERE tx_id = ?')
        .all(row.tx_id) as Array<{ status: string }>;
      return {
        txId: row.tx_id,
        txType: row.tx_type,
        state: row.state,
        opCount: ops.length,
        doneCount: ops.filter((o) => o.status === 'DONE').length,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        errorMessage: row.error_message,
      };
    });
  }

  /**
   * Lists interrupted COMMITTING transactions requiring user Resume/Rollback choice on startup.
   */
  listPendingRecoveryTransactions(): PendingTransactionInfo[] {
    const rows = this.ops.db
      .prepare(`SELECT * FROM batch_tx WHERE state = 'COMMITTING' ORDER BY created_at ASC`)
      .all() as TxRow[];

    return rows.map((row) => {
      const ops = this.ops.db
        .prepare('SELECT status FROM tx_ops WHERE tx_id = ?')
        .all(row.tx_id) as Array<{ status: string }>;
      return {
        txId: row.tx_id,
        txType: row.tx_type,
        state: row.state,
        opCount: ops.length,
        doneCount: ops.filter((o) => o.status === 'DONE').length,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        errorMessage: row.error_message,
      };
    });
  }

  /**
   * Executes Forward Recovery (resume) or Rollback for an interrupted COMMITTING transaction.
   */
  async recoverTransaction(txId: string, action: 'resume' | 'rollback'): Promise<void> {
    return this.enqueueExclusive(async () => {
      const tx = this.ops.db.prepare('SELECT * FROM batch_tx WHERE tx_id = ?').get(txId) as
        | TxRow
        | undefined;
      if (!tx || tx.state !== 'COMMITTING') return;
      await this.guard?.assertWritable();

      const ops = this.readTxOps(txId);
      this.assertRecoveryStaysInside(ops);
      const stagedSha256 = (JSON.parse(tx.payload_json) as TxPayload).stagedSha256 ?? {};
      const conflicts: string[] = [];

      const payloads = new Map<string, TxJournalPayload>();
      const unreadableOps: string[] = [];
      for (const op of ops) {
        const parsed = tryParseTxJournalPayload(op.journal_json);
        if (parsed.kind === 'payload') payloads.set(op.op_id, parsed.payload);
        else if (parsed.kind === 'unreadable') unreadableOps.push(op.op_id);
      }
      if (action === 'resume' && unreadableOps.length > 0) {
        // Resume cannot reconcile an op whose recovery scratch is unreadable: that is a conflict,
        // never permission to guess. Rollback stays available (see appendRolledBackMarker below).
        throw new Error(
          `Recovery conflict: op ${unreadableOps[0]} has an unreadable history recovery payload in tx_ops.journal_json; nothing was changed.`,
        );
      }
      const historyPayloads = ops
        .map((op) => payloads.get(op.op_id))
        .filter((payload): payload is TxJournalPayload => payload !== undefined);
      const historyTx = historyPayloads.length > 0;

      if (action === 'resume') {
        // §2.5 step 4 / A4 tightening 2: reconcile EVEN DONE ops against journal_json. The map keeps
        // the authoritative body per opId — an existing journaled record, or the one we re-append.
        // A damaged/missing/unavailable journal MUST NOT block transaction recovery (D-148).
        const historyBodies = new Map<
          string,
          Omit<MetadataFileRecordV2, 'selfDigest'> | MetadataFileRecordV2
        >();
        let journalAvailable = historyTx && Boolean(this.journal);
        if (historyTx && !this.journal) {
          console.warn(
            `[TEKA] Recovering history transaction ${txId} without a metadata journal; media recovery will proceed.`,
          );
        }
        let read: JournalReadResult | null;
        if (journalAvailable) {
          try {
            read = await this.withHistoryJournal(() => this.journal!.readHistoryRecords());
            // H2c gate: remember the integrity status even when recovery is allowed to proceed.
            this.historyJournalCorruption = read.corruption;
            for (const record of read.v2Records) {
              if (record.recordType === 'file') historyBodies.set(record.opId, record);
            }
          } catch (err) {
            this.historyJournalCorruption =
              err instanceof HistoryCorruptError
                ? err
                : new HistoryCorruptError(
                    this.journal!.journalPath,
                    err instanceof Error ? err.message : String(err),
                  );
            console.warn(
              `[TEKA] Journal unavailable during resume of ${txId}; continuing media recovery: ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
            journalAvailable = false;
          }
        }

        for (const op of ops) {
          await this.assertStillWritable();
          const payload = payloads.get(op.op_id);
          if (payload !== undefined) {
            if (op.op_type !== 'metadata_write' && op.op_type !== 'exif_args_write') {
              throw new Error(
                `Recovery conflict: op ${op.op_id} carries history facts but is not a metadata write.`,
              );
            }

            // Never apply staged bytes blindly: confirm the target is in the expected before state
            // (apply the staged file) or already in the expected after state (the replace happened).
            // A read failure or any other InstanceID is a conflict — no placeholder, no pre-stat.
            const currentInstanceId = await this.readRecoveryInstanceId(op.target_path);
            const alreadyApplied = currentInstanceId === payload.instanceIdAfter;
            if (!alreadyApplied) {
              if (op.status === 'DONE') {
                throw new Error(
                  `Recovery conflict: ${path.basename(
                    op.target_path,
                  )} no longer holds the version this transaction wrote; nothing was changed.`,
                );
              }
              if (currentInstanceId !== payload.instanceIdBefore) {
                throw new Error(
                  `Recovery conflict: ${path.basename(
                    op.target_path,
                  )} matches neither its expected before nor after version; nothing was changed.`,
                );
              }
              if (!op.staging_path || !fs.existsSync(op.staging_path)) {
                throw new Error(
                  `Recovery conflict: the staged file for ${path.basename(
                    op.target_path,
                  )} is missing; nothing was changed.`,
                );
              }
              await retryOnTransientFsError(() =>
                this.platform.coordinatedReplace(op.staging_path!, op.target_path),
              );
            }
            this.updateOp(op.op_id, { status: 'DONE' });

            if (!journalAvailable) continue;

            let body = historyBodies.get(payload.opId);
            if (body !== undefined) {
              if (body.txId !== payload.txId || body.instanceIdAfter !== payload.instanceIdAfter) {
                this.historyJournalCorruption = new HistoryCorruptError(
                  this.journal!.journalPath,
                  `Journaled file record ${payload.opId} disagrees with transaction ${payload.txId}.`,
                );
                console.warn(
                  `[TEKA] Skipping journal reconciliation for ${txId}: file record ${payload.opId} disagrees with recovered transaction.`,
                );
                journalAvailable = false;
              }
              continue;
            }

            // Missing/torn append: measure the CURRENT target, but only after re-confirming its
            // expected InstanceID. The measured fingerprint is the record's afterStat.
            if ((await this.readRecoveryInstanceId(op.target_path)) !== payload.instanceIdAfter) {
              throw new Error(
                `Recovery conflict: cannot re-measure ${path.basename(
                  op.target_path,
                )} because its expected InstanceID is not on disk; no record was appended.`,
              );
            }
            const measured = await this.platform.statEntry(op.target_path);
            const afterContentSha256 =
              stagedSha256[op.op_id] ??
              (!measured.isDataless ? await hashFileStream(op.target_path) : undefined);
            body = buildHistoryFileRecordBody(
              payload,
              toFingerprint(measured),
              new Date().toISOString(),
              afterContentSha256,
            );
            try {
              await this.withHistoryJournal(() =>
                this.journal!.appendRecoveryFileRecord(body as Omit<MetadataFileRecordV2, 'selfDigest'>),
              );
              historyBodies.set(payload.opId, body);
            } catch (err) {
              this.historyJournalCorruption =
                err instanceof HistoryCorruptError
                  ? err
                  : new HistoryCorruptError(
                      this.journal!.journalPath,
                      err instanceof Error ? err.message : String(err),
                    );
              console.warn(
                `[TEKA] Could not append recovered file record for ${payload.opId}; continuing transaction recovery: ${
                  err instanceof Error ? err.message : String(err)
                }`,
              );
              journalAvailable = false;
            }
            continue;
          }

          if (op.status === 'DONE') continue;

          if (op.op_type === 'metadata_write' || op.op_type === 'exif_args_write') {
            // Check xmpMM:InstanceID (or exact staged bytes when no InstanceID was minted) on
            // target first in case crash happened right after replace.
            let alreadyApplied = false;
            if (op.expected_instance_id && fs.existsSync(op.target_path)) {
              try {
                const tags = await this.exiftool.readRawTags(op.target_path);
                if (tags['XMP-xmpMM:InstanceID'] === op.expected_instance_id) {
                  alreadyApplied = true;
                }
              } catch {
                // proceed to fallback check / apply staged file
              }
            }
            if (
              !alreadyApplied &&
              fs.existsSync(op.target_path) &&
              (await this.holdsBytes(op.target_path, stagedSha256[op.op_id]))
            ) {
              alreadyApplied = true;
            }
            if (!alreadyApplied) {
              if (!op.staging_path || !fs.existsSync(op.staging_path)) {
                throw new Error(
                  `Recovery conflict: the staged file for ${path.basename(
                    op.target_path,
                  )} is missing; nothing was changed.`,
                );
              }
              await retryOnTransientFsError(() =>
                this.platform.coordinatedReplace(op.staging_path!, op.target_path),
              );
            }
            this.updateOp(op.op_id, { status: 'DONE' });
          } else if (op.op_type === 'commit_staged') {
            // R-09 holds in recovery too: an occupied target is fine only when it already holds the
            // staged bytes (the move happened, the DONE mark did not).
            if (fs.existsSync(op.target_path)) {
              if (!(await this.holdsBytes(op.target_path, stagedSha256[op.op_id]))) {
                throw new Error(
                  `Recovery conflict: another file already exists at ${op.target_path}; it was not overwritten.`,
                );
              }
            } else {
              if (!op.staging_path || !fs.existsSync(op.staging_path)) {
                throw new Error(
                  `Recovery conflict: the staged file for ${path.basename(op.target_path)} is missing.`,
                );
              }
              await this.ensureTargetDir(op.target_path);
              await retryOnTransientFsError(() =>
                this.platform.coordinatedReplace(op.staging_path!, op.target_path),
              );
            }
            this.updateOp(op.op_id, { status: 'DONE' });
          } else if (op.op_type === 'rename' || op.op_type === 'rename_dir') {
            if (fs.existsSync(op.source_path)) {
              // A rename op is idempotent at the fs level: if the source is gone the move already
              // happened, and the DONE mark below is just the journal catching up. For a dir op the
              // thing at the source must still BE a directory — the tree did not get replaced.
              if (op.op_type === 'rename_dir') {
                const st = await fs.promises.stat(op.source_path).catch(() => null);
                if (st && !st.isDirectory()) {
                  throw new Error(
                    `rename_dir resume: expected a directory at ${op.source_path}, found a file`,
                  );
                }
              }
              if (isRenameTargetOccupied(op.source_path, op.target_path)) {
                throw new Error(
                  `Recovery conflict: another file already exists at ${op.target_path}; it was not overwritten.`,
                );
              }
              await retryOnTransientFsError(() =>
                this.platform.coordinatedMove(op.source_path, op.target_path),
              );
            }
            this.updateOp(op.op_id, { status: 'DONE' });
          }
        }

        if (historyTx && journalAvailable) {
          try {
            // The marker is written from journal_json only AFTER the opId reconcile passes (A4).
            const bodiesInOrder = historyPayloads.map((payload) => historyBodies.get(payload.opId));
            if (bodiesInOrder.some((body) => body === undefined)) {
              throw new HistoryCorruptError(
                this.journal!.journalPath,
                'The ordered file-record set is incomplete; no command marker was written.',
              );
            }
            const first = historyPayloads[0];
            read = await this.withHistoryJournal(() => this.journal!.readHistoryRecords());
            this.historyJournalCorruption = read.corruption;
            const markerKey = `command:${txId}:committed`;
            const hasMarker = read.v2Records.some((record) => v2RecordKey(record) === markerKey);
            if (!hasMarker) {
              await this.withHistoryJournal(() =>
                this.journal!.appendRecoveryCommandRecord({
                  schemaVersion: 2,
                  recordType: 'command',
                  outcome: 'committed',
                  txId,
                  historySessionId: first.historySessionId,
                  sequence: first.commandSequence,
                  timestamp: new Date().toISOString(),
                  kind: first.kind,
                  targetTxId: first.targetTxId,
                  label: first.label,
                  opIds: historyPayloads.map((payload) => payload.opId),
                  snapshotDigest: canonicalRecordSetDigest(bodiesInOrder as object[]),
                  ...(first.fileOps !== undefined && first.fileOps.length > 0
                    ? { fileOps: first.fileOps }
                    : {}),
                }),
              );
            }
          } catch (err) {
            this.historyJournalCorruption =
              err instanceof HistoryCorruptError
                ? err
                : new HistoryCorruptError(
                    this.journal!.journalPath,
                    err instanceof Error ? err.message : String(err),
                  );
            console.warn(
              `[TEKA] Could not finalize journal command marker during resume of ${txId}; completing transaction recovery: ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          }
        }

        this.updateTxState(txId, 'COMPLETED', null);
      } else {
        // Rollback in reverse order using backup/<tx_id>/. Only what this transaction committed is
        // undone, and only while it is still what the transaction left there.
        for (const op of [...ops].reverse()) {
          await this.assertStillWritable();
          const conflict =
            op.op_type === 'rename' || op.op_type === 'rename_dir'
              ? await this.rollbackRename(op)
              : await this.rollbackWrite(op, stagedSha256[op.op_id]);
          if (conflict) conflicts.push(conflict);
          this.updateOp(op.op_id, {
            status: conflict ? 'CONFLICT' : 'ROLLED_BACK',
            errorMessage: conflict,
          });
        }

        if (historyTx) {
          if (!this.journal) {
            console.warn(
              `[TEKA] Rolling back history transaction ${txId} without a metadata journal; completing rollback.`,
            );
          } else {
            try {
              // §2.5 step 5: the tombstone is committed BEFORE SQLite says ROLLED_BACK, so an
              // already-committed-prefix file record can never become a phantom undo command. A
              // damaged/unavailable journal must NOT block rollback completion (D-148).
              await this.appendRolledBackMarker(txId, historyPayloads);
            } catch (err) {
              this.historyJournalCorruption =
                err instanceof HistoryCorruptError
                  ? err
                  : new HistoryCorruptError(
                      this.journal.journalPath,
                      err instanceof Error ? err.message : String(err),
                    );
              console.warn(
                `[TEKA] Could not append rolled_back marker for ${txId}; completing rollback: ${
                  err instanceof Error ? err.message : String(err)
                }`,
              );
            }
          }
        }

        this.updateTxState(txId, 'ROLLED_BACK', conflicts.length > 0 ? conflicts.join('; ') : null);
      }

      this.clearJournalPayloads(txId);
      if (tx.staging_dir) {
        await fs.promises.rm(tx.staging_dir, { recursive: true, force: true }).catch(() => undefined);
      }
      // Files staged by the caller (an ingest) live outside `staging_dir`; nothing needs them now.
      for (const op of ops) {
        if (op.op_type !== 'commit_staged' || !op.staging_path) continue;
        await fs.promises.rm(op.staging_path, { force: true }).catch(() => undefined);
        await fs.promises.rmdir(path.dirname(op.staging_path)).catch(() => undefined);
      }
      if (conflicts.length > 0) throw new RollbackConflictError(conflicts, tx.backup_dir);
      if (tx.backup_dir) {
        await fs.promises.rm(tx.backup_dir, { recursive: true, force: true }).catch(() => undefined);
      }
    });
  }

  /**
   * The recorded paths are as old as the interruption: the vault may have moved since, and another folder
   * may be at its old place (D-164). Checked before the first file is touched.
   */
  private assertRecoveryStaysInside(ops: readonly TxOpRow[]): void {
    const vaultRoot = this.vaultRoot;
    if (vaultRoot === undefined) return;
    const outside = ops
      .flatMap((op) =>
        op.op_type === 'rename' || op.op_type === 'rename_dir'
          ? [op.source_path, op.target_path]
          : [op.target_path],
      )
      .find((entry) => !isReallyInside(vaultRoot, entry));
    if (outside !== undefined) {
      throw new Error(`Recovery refused: ${outside} is outside the open vault; nothing was changed.`);
    }
  }

  /** False for anything that cannot be proven: no recorded hash, cloud-only, unreadable, a directory. */
  private async holdsBytes(filePath: string, sha256: string | undefined): Promise<boolean> {
    if (!sha256) return false;
    try {
      const st = await this.platform.statEntry(filePath);
      return st.isFile && !st.isDataless && (await hashFileStream(filePath)) === sha256;
    } catch {
      return false;
    }
  }

  /** Restores from a copy, so the backup itself outlives a rollback that is interrupted. */
  private async restoreBackup(backupPath: string, targetPath: string): Promise<void> {
    const copyPath = `${backupPath}.restore`;
    await fs.promises.rm(copyPath, { recursive: true, force: true });
    await fs.promises.cp(backupPath, copyPath, { recursive: true });
    await retryOnTransientFsError(() => this.platform.coordinatedReplace(copyPath, targetPath));
  }

  /** Undoes one rename. Returns the conflict to report, or null. */
  private async rollbackRename(op: TxOpRow): Promise<string | null> {
    // `lstat`: a dangling link at the old name is an entry the move back would replace.
    const source = fs.lstatSync(op.source_path, { throwIfNoEntry: false });
    const target = fs.lstatSync(op.target_path, { throwIfNoEntry: false });
    if (!source && target) {
      await retryOnTransientFsError(() =>
        this.platform.coordinatedMove(op.target_path, op.source_path),
      );
    } else if (!source && op.backup_path && fs.existsSync(op.backup_path)) {
      await this.restoreBackup(op.backup_path, op.source_path);
    } else if (source && target && op.status === 'DONE') {
      // On a case-insensitive volume a case-only rename shows one entry under both names.
      const sameEntry = source.dev === target.dev && source.ino === target.ino;
      if (!sameEntry) {
        return `${path.basename(op.target_path)} cannot be renamed back because ${path.basename(op.source_path)} exists again`;
      }
    }
    // Otherwise the source is where it was: the rename never happened, so there is nothing to undo.
    return null;
  }

  /** Undoes one file write (`metadata_write`, `exif_args_write`, `commit_staged`). */
  private async rollbackWrite(op: TxOpRow, stagedSha: string | undefined): Promise<string | null> {
    const name = path.basename(op.target_path);
    const backupPath = op.backup_path && fs.existsSync(op.backup_path) ? op.backup_path : null;

    if (!fs.existsSync(op.target_path)) {
      // A write that never reached its target (a rename that feeds it had not committed yet) must not
      // recreate that target from backup: doing so would leave a duplicate at the new path beside the
      // original the renames are about to carry back. A DONE write is always restored.
      if (op.status === 'DONE' && backupPath) await this.restoreBackup(backupPath, op.target_path);
      return null;
    }

    // A staged import file can be a verbatim copy, so equal bytes alone do not prove who put it there:
    // the commit moves the staged file, so it must also be gone from staging.
    const committed =
      op.op_type !== 'commit_staged' ||
      op.status === 'DONE' ||
      !op.staging_path ||
      !fs.existsSync(op.staging_path);
    if (committed && (await this.holdsBytes(op.target_path, stagedSha))) {
      if (backupPath) await this.restoreBackup(backupPath, op.target_path);
      else if (op.op_type === 'commit_staged') await fs.promises.rm(op.target_path, { force: true });
      else return `the backup of ${name} is missing`;
      return null;
    }

    if (backupPath && (await this.holdsBytes(op.target_path, await hashFileStream(backupPath)))) {
      return null; // Still the original: the write never happened.
    }
    return op.op_type === 'commit_staged'
      ? `${name} is not the file this transaction wrote`
      : `${name} was changed outside this transaction`;
  }

  /**
   * Reads the target's current `xmpMM:InstanceID`. A missing/unreadable target is a recovery
   * conflict, never permission to guess or to reuse a pre-replace stat.
   */
  private async readRecoveryInstanceId(targetPath: string): Promise<string | null> {
    if (!fs.existsSync(targetPath)) {
      throw new Error(
        `Recovery conflict: expected ${path.basename(targetPath)} to exist; nothing was changed.`,
      );
    }
    let tags: RawTagRecord;
    try {
      tags = await this.exiftool.readRawTags(targetPath);
    } catch (err) {
      throw new Error(
        `Recovery conflict: could not read ${path.basename(targetPath)}; nothing was changed.`,
        { cause: err },
      );
    }
    const value = tags['XMP-xmpMM:InstanceID'];
    return typeof value === 'string' ? value : null;
  }

  /**
   * §2.5 step 5 / A4: the `rolled_back` tombstone for a history transaction. Written with the
   * recovery override so unrelated journal corruption cannot stop it; `(txId, rolled_back)` makes
   * a crash during recovery idempotent.
   */
  private async appendRolledBackMarker(
    txId: string,
    historyPayloads: readonly TxJournalPayload[],
  ): Promise<void> {
    if (historyPayloads.length === 0) return;
    const first = historyPayloads[0];
    const read = await this.withHistoryJournal(() => this.journal!.readHistoryRecords());
    this.historyJournalCorruption = read.corruption;
    const markerKey = `command:${txId}:rolled_back`;
    if (read.v2Records.some((record) => v2RecordKey(record) === markerKey)) return;

    const opIds = historyPayloads.map((payload) => payload.opId);
    const bodies = opIds
      .map((opId) =>
        read.v2Records.find(
          (record): record is MetadataFileRecordV2 =>
            record.recordType === 'file' && record.opId === opId,
        ),
      )
      .filter((record): record is MetadataFileRecordV2 => record !== undefined);

    await this.withHistoryJournal(() =>
      this.journal!.appendRecoveryCommandRecord({
        schemaVersion: 2,
        recordType: 'command',
        outcome: 'rolled_back',
        txId,
        historySessionId: first.historySessionId,
        sequence: first.commandSequence,
        timestamp: new Date().toISOString(),
        kind: first.kind,
        targetTxId: first.targetTxId,
        label: first.label,
        opIds,
        snapshotDigest: canonicalRecordSetDigest(bodies),
        ...(first.fileOps !== undefined && first.fileOps.length > 0
          ? { fileOps: first.fileOps }
          : {}),
      }),
    );
  }
}
