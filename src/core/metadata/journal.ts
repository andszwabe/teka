import fs from 'node:fs';
import path from 'node:path';
import { HistoryCorruptError } from '../../shared/history';
import type { OpsDb } from '../db/ops-db';
import { resolveMetadataJournalPath, resolveVaultJournalPath } from '../db/paths';
import {
  canonicalJson,
  computeSelfDigest,
  parseJournalLine,
  parseJournalRecords,
  v2RecordKey,
  type JournalLineInfo,
  type JournalReadResult,
  type JournalRecordV2,
  type MetadataCommandRecordV2,
  type MetadataFileRecordV2,
  type MetadataRetirementRecordV2,
  type MetadataSessionRecordV2,
} from '../history/journal-records';
import { normalizePathNfc } from '../naming/unicode';
import type { RawTagRecord } from './exiftool-adapter';

export { resolveMetadataJournalPath, resolveVaultJournalPath };
export type {
  FileFingerprint,
  JournalLineInfo,
  JournalReadResult,
  JournalRecordV2,
  MetadataCommandRecordV2,
  MetadataFileRecordV2,
  MetadataRetirementRecordV2,
  MetadataSessionRecordV2,
  MetadataSnapshotV2,
} from '../history/journal-records';

export type MetadataJournalOperation =
  | 'metadata_write'
  | 'metadata_undo'
  | 'metadata_redo'
  | 'keyword_patch'
  | 'set_stack_order' // only in journals written before shot order left the photos
  | 'legacy_cleanup'
  | 'legacy_cleanup_undo';

export interface MetadataJournalSnapshot {
  xmpSubject: string[];
  iptcKeywords: string[];
  teka: Record<string, unknown>;
}

export interface MetadataJournalEntry {
  txId: string;
  timestamp: string;
  operation: MetadataJournalOperation;
  documentId: string;
  instanceIdBefore: string | null;
  instanceIdAfter: string | null;
  filePath: string;
  before: MetadataJournalSnapshot;
  after: MetadataJournalSnapshot;
}

export interface MetadataJournalOptions {
  maxEntries?: number;
  maxBytes?: number;
  maxAgeDays?: number;
}

export interface JournalAppendResult {
  status: 'appended' | 'folded';
  record: JournalRecordV2;
}

export interface JournalPruneResult {
  kept: number;
  removed: number;
  /** True when a v2-containing journal was left untouched because it is corrupt. */
  blocked: boolean;
}

export interface SessionCompactionResult {
  /** Always null now that checkpoints live in `ops.sqlite`'s `journal_checkpoints` table. */
  checkpointPath: string | null;
  /** Inserted row sequence in `journal_checkpoints`, or null when nothing folded. */
  checkpointSeq?: number | null;
  /** Session-scoped v2 rows removed from `journal_entries`. */
  foldedLines: number;
  /** Session-scoped records retained in the checkpoint row. */
  retainedLines: number;
}

export interface JournalCheckpointRecord {
  checkpointSeq: number;
  historySessionId: string;
  createdAt: string;
  recordCount: number;
  payloadJson: string;
}

export interface LegacyJournalMigrationResult {
  migrated: boolean;
  importedCount: number;
  skippedCount: number;
}

interface JournalEntryRow {
  seq: number;
  schema_version: number;
  record_type: string;
  record_key: string | null;
  payload_json: string;
}

const DEFAULT_MAX_ENTRIES = 5000;
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_AGE_DAYS = 180;
const MS_PER_DAY = 86_400_000;
const LEGACY_MIGRATION_META_KEY = 'legacy_journal_migrated_at';

/**
 * Extracts all `XMP-teka:*` properties present on a raw ExifTool tag record.
 */
export function extractTekaTagsSnapshot(raw: RawTagRecord): Record<string, unknown> {
  const teka: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (!key.startsWith('XMP-teka:')) continue;
    if (val === undefined) continue;
    teka[key.slice('XMP-teka:'.length)] = Array.isArray(val) ? [...val] : val;
  }
  return teka;
}

function corruptionFor(dbPath: string, message: string): HistoryCorruptError {
  return new HistoryCorruptError(
    dbPath,
    `${message} The history journal was left unchanged.`,
  );
}

function readResultForPrune(result: JournalReadResult): JournalPruneResult {
  const kept = result.lines.filter((line) => line.kind === 'v1' || line.kind === 'v2').length;
  return { kept, removed: 0, blocked: true };
}

function insertJournalRecord(
  ops: OpsDb,
  record: MetadataJournalEntry | JournalRecordV2,
  rawJson?: string,
  /** An explicit position; null appends. */
  seq: number | null = null,
): void {
  const payloadJson = rawJson ?? JSON.stringify(record);
  if ('recordType' in record) {
    ops.db
      .prepare(
        `INSERT INTO journal_entries (
           seq, schema_version, record_type, record_key, history_session_id,
           tx_id, document_id, timestamp, payload_json, self_digest
         ) VALUES (?, 2, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        seq,
        record.recordType,
        v2RecordKey(record),
        record.historySessionId,
        'txId' in record ? record.txId : null,
        record.recordType === 'file' ? record.documentId : null,
        record.timestamp,
        payloadJson,
        record.selfDigest,
      );
    return;
  }

  ops.db
    .prepare(
      `INSERT INTO journal_entries (
         seq, schema_version, record_type, record_key, history_session_id,
         tx_id, document_id, timestamp, payload_json, self_digest
       ) VALUES (?, 1, 'v1', NULL, NULL, ?, ?, ?, ?, NULL)`,
    )
    .run(seq, record.txId, record.documentId, record.timestamp, payloadJson);
}

/**
 * Adds the legacy records `ops.sqlite` does not hold yet. When the artist has already worked here, they
 * go before what exists, so the current session stays the last one. When only empty sessions were
 * opened, they go after it: the next activation then resumes the legacy session and its undo.
 */
function insertLegacyRecords(
  ops: OpsDb,
  records: ReadonlyArray<MetadataJournalEntry | JournalRecordV2>,
): number {
  const hasKey = ops.db.prepare('SELECT 1 FROM journal_entries WHERE record_key = ?');
  const hasV1 = ops.db.prepare(
    'SELECT 1 FROM journal_entries WHERE schema_version = 1 AND tx_id = ? AND payload_json = ?',
  );
  const missing = records.filter((record) =>
    'recordType' in record
      ? !hasKey.get(v2RecordKey(record))
      : !hasV1.get(record.txId, JSON.stringify(record)),
  );
  const { worked, first } = ops.db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM journal_entries WHERE record_type <> 'session')
              OR EXISTS (SELECT 1 FROM journal_checkpoints) AS worked,
              (SELECT MIN(seq) FROM journal_entries) AS first`,
    )
    .get() as { worked: number; first: number | null };
  const start = worked && first !== null ? first - missing.length : null;
  missing.forEach((record, index) => {
    insertJournalRecord(ops, record, undefined, start === null ? null : start + index);
  });
  return missing.length;
}

/**
 * One-time, read-only import of a legacy `<vault>/.teka/journal/metadata-journal.jsonl` file into
 * `ops.sqlite`. Only the marker in `ops_meta`, written together with the records, says it is done:
 * a file that is missing or cannot be read now (cloud-only while offline) is tried again on the next
 * open, whatever the journal holds by then. Invalid/malformed records are warned and skipped; the
 * legacy file is never modified or deleted, and Drive conflict copies of that file are ignored.
 */
export function migrateLegacyVaultJournalOnce(
  ops: OpsDb,
  vaultRoot: string,
): LegacyJournalMigrationResult {
  const nothing: LegacyJournalMigrationResult = {
    migrated: false,
    importedCount: 0,
    skippedCount: 0,
  };
  const isDone = (): boolean =>
    ops.db.prepare('SELECT 1 FROM ops_meta WHERE key = ?').get(LEGACY_MIGRATION_META_KEY) !==
    undefined;
  try {
    if (isDone()) return nothing;

    const legacyPath = resolveVaultJournalPath(vaultRoot);
    let content: string;
    try {
      content = fs.readFileSync(legacyPath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(
          `[TEKA] Could not read legacy vault journal at ${legacyPath}; the next open tries again: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      return nothing;
    }

    const parsed = parseJournalRecords(content, legacyPath);
    let skippedCount = parsed.malformedTerminatedLines.length + (parsed.crashTail !== null ? 1 : 0);
    if (skippedCount === 0 && parsed.corruption !== null) {
      skippedCount = 1;
    }
    if (skippedCount > 0 || parsed.corruption !== null) {
      console.warn(
        `[TEKA] Legacy vault journal ${legacyPath} had ${skippedCount} invalid record(s) skipped during migration to ops.sqlite${
          parsed.corruption ? ` (${parsed.corruption.message})` : ''
        }.`,
      );
    }

    return ops.db
      .transaction((): LegacyJournalMigrationResult => {
        if (isDone()) return nothing;
        const importedCount = insertLegacyRecords(ops, parsed.records);
        ops.db
          .prepare('INSERT INTO ops_meta (key, value) VALUES (?, ?)')
          .run(LEGACY_MIGRATION_META_KEY, new Date().toISOString());
        return { migrated: true, importedCount, skippedCount };
      })
      .immediate();
  } catch (err) {
    console.warn(
      `[TEKA] Skipping legacy vault journal migration because ops.sqlite journal tables are unavailable: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return nothing;
  }
}

/**
 * Append-only metadata undo/redo journal stored in local `ops.sqlite`
 * (`<app data>/teka/archives/<vaultId>/ops.sqlite`, D-148 exception to D-113).
 * Nothing is written under `<vault>/.teka/journal/`.
 *
 * The v1 API is unchanged for legacy callers. New history writes use the v2 append methods,
 * which add digest framing, idempotent folding, and corruption refusal.
 */
export class MetadataJournal {
  readonly journalPath: string;
  private readonly ops: OpsDb;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly maxAgeDays: number;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(ops: OpsDb, options: MetadataJournalOptions = {}) {
    this.ops = ops;
    this.journalPath = ops.dbPath;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.maxBytes = Math.max(1024, options.maxBytes ?? DEFAULT_MAX_BYTES);
    this.maxAgeDays = Math.max(0, options.maxAgeDays ?? DEFAULT_MAX_AGE_DAYS);
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(fn, fn);
    this.writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  getByteSize(): number {
    const row = this.ops.db
      .prepare(
        'SELECT COALESCE(SUM(LENGTH(CAST(payload_json AS BLOB))), 0) AS bytes FROM journal_entries',
      )
      .get() as { bytes: number };
    return Number(row.bytes) || 0;
  }

  readCheckpoints(): JournalCheckpointRecord[] {
    const rows = this.ops.db
      .prepare(
        `SELECT checkpoint_seq, history_session_id, created_at, record_count, payload_json
         FROM journal_checkpoints
         ORDER BY checkpoint_seq ASC`,
      )
      .all() as Array<{
      checkpoint_seq: number;
      history_session_id: string;
      created_at: string;
      record_count: number;
      payload_json: string;
    }>;
    return rows.map((row) => ({
      checkpointSeq: row.checkpoint_seq,
      historySessionId: row.history_session_id,
      createdAt: row.created_at,
      recordCount: row.record_count,
      payloadJson: row.payload_json,
    }));
  }

  private readJournalSync(): JournalReadResult {
    const rows = this.ops.db
      .prepare(
        `SELECT seq, schema_version, record_type, record_key, payload_json
         FROM journal_entries
         ORDER BY seq ASC`,
      )
      .all() as JournalEntryRow[];

    const lines: JournalLineInfo[] = [];
    const v1Entries: MetadataJournalEntry[] = [];
    const v1WithLines: Array<{ lineNumber: number; record: MetadataJournalEntry }> = [];
    const v2Candidates: Array<{ lineNumber: number; record: JournalRecordV2 }> = [];
    const malformedTerminatedLines: number[] = [];
    const selfDigestMismatchLines: number[] = [];
    let hasV2 = false;

    for (const row of rows) {
      const parsed = parseJournalLine(row.payload_json);
      if (row.schema_version === 2) hasV2 = true;

      if (parsed.kind === 'blank') {
        lines.push({
          lineNumber: row.seq,
          raw: row.payload_json,
          terminated: true,
          terminator: '\n',
          kind: 'blank',
          record: null,
          claimsV2: false,
        });
        continue;
      }

      if (parsed.kind === 'invalid' && parsed.claimsV2) hasV2 = true;

      if (parsed.kind === 'v1' || parsed.kind === 'v2') {
        if (parsed.kind === 'v2') hasV2 = true;
        lines.push({
          lineNumber: row.seq,
          raw: row.payload_json,
          terminated: true,
          terminator: '\n',
          kind: parsed.kind,
          record: parsed.record,
          claimsV2: parsed.kind === 'v2',
        });
        if (parsed.kind === 'v1') {
          v1Entries.push(parsed.record);
          v1WithLines.push({ lineNumber: row.seq, record: parsed.record });
        } else {
          v2Candidates.push({ lineNumber: row.seq, record: parsed.record });
        }
        continue;
      }

      lines.push({
        lineNumber: row.seq,
        raw: row.payload_json,
        terminated: true,
        terminator: '\n',
        kind: 'invalid',
        record: null,
        claimsV2: parsed.claimsV2,
      });
      malformedTerminatedLines.push(row.seq);
      if (parsed.reason === 'selfDigest mismatch') {
        selfDigestMismatchLines.push(row.seq);
      }
    }

    const seen = new Map<string, string>();
    const v2Records: JournalRecordV2[] = [];
    const v2WithLines: Array<{ lineNumber: number; record: JournalRecordV2 }> = [];
    let duplicateRecordCount = 0;
    let conflictMessage: string | null = null;

    for (const candidate of v2Candidates) {
      const record = candidate.record;
      const key = v2RecordKey(record);
      const canonical = canonicalJson(record);
      const previous = seen.get(key);
      if (previous === undefined) {
        seen.set(key, canonical);
        v2Records.push(record);
        v2WithLines.push({ lineNumber: candidate.lineNumber, record });
        continue;
      }
      if (previous === canonical) {
        duplicateRecordCount += 1;
        continue;
      }
      if (conflictMessage === null) {
        conflictMessage = `Conflicting duplicate history record (${key}).`;
      }
    }

    const records = [...v1WithLines, ...v2WithLines]
      .sort((left, right) => left.lineNumber - right.lineNumber)
      .map((entry) => entry.record);

    let corruption: HistoryCorruptError | null = null;
    if (hasV2 && selfDigestMismatchLines.length > 0) {
      corruption = corruptionFor(
        this.journalPath,
        `The history journal contains a record with a selfDigest mismatch at line ${selfDigestMismatchLines[0]}.`,
      );
    } else if (hasV2 && malformedTerminatedLines.length > 0) {
      corruption = corruptionFor(
        this.journalPath,
        `The history journal contains a malformed line at line ${malformedTerminatedLines[0]}.`,
      );
    } else if (conflictMessage !== null) {
      corruption = corruptionFor(this.journalPath, conflictMessage);
    }

    const content = rows.length === 0 ? '' : `${rows.map((r) => r.payload_json).join('\n')}\n`;

    return {
      filePath: this.journalPath,
      content,
      lines,
      records,
      v1Entries,
      v2Records,
      hasV2,
      malformedTerminatedLines,
      selfDigestMismatchLines,
      duplicateRecordCount,
      crashTail: null,
      unterminatedFinalRecord: false,
      corruption,
    };
  }

  async append(entry: MetadataJournalEntry): Promise<void> {
    return this.enqueue(async () => {
      this.ops.db.transaction(() => {
        insertJournalRecord(this.ops, entry);
        const stats = this.ops.db
          .prepare(
            `SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(CAST(payload_json AS BLOB))), 0) AS bytes
             FROM journal_entries
             WHERE schema_version = 1`,
          )
          .get() as { count: number; bytes: number };
        if (stats.count > this.maxEntries || stats.bytes > this.maxBytes) {
          this.pruneInternalSync(Date.now());
        }
      }).immediate();
    });
  }

  /**
   * Appends one v2 record with a freshly computed `selfDigest` inside an immediate transaction.
   * Identical duplicates (same idempotence key and bytes) fold to a no-op; a conflict is
   * `HISTORY_CORRUPT`.
   */
  async appendV2Record<T extends JournalRecordV2>(
    record: Omit<T, 'selfDigest'> | T,
  ): Promise<JournalAppendResult> {
    return this.enqueue(() => Promise.resolve(this.appendV2InternalSync(record)));
  }

  async appendSessionRecord(
    record: Omit<MetadataSessionRecordV2, 'selfDigest'> | MetadataSessionRecordV2,
  ): Promise<JournalAppendResult> {
    return this.appendV2Record<MetadataSessionRecordV2>(record);
  }

  async appendFileRecord(
    record: Omit<MetadataFileRecordV2, 'selfDigest'> | MetadataFileRecordV2,
  ): Promise<JournalAppendResult> {
    return this.appendV2Record<MetadataFileRecordV2>(record);
  }

  async appendCommandRecord(
    record: Omit<MetadataCommandRecordV2, 'selfDigest'> | MetadataCommandRecordV2,
  ): Promise<JournalAppendResult> {
    return this.appendV2Record<MetadataCommandRecordV2>(record);
  }

  async appendRetirementRecord(
    record: Omit<MetadataRetirementRecordV2, 'selfDigest'> | MetadataRetirementRecordV2,
  ): Promise<JournalAppendResult> {
    return this.appendV2Record<MetadataRetirementRecordV2>(record);
  }

  /**
   * §2.5 step 5 / A4 tightening 2 — the explicit RECOVERY-ONLY exception to the corruption refusal.
   * Resume must be able to re-append a file record it reconciled from `journal_json`, and rollback
   * must be able to write its `rolled_back` tombstone, even when the journal already contains
   * unrelated corruption (a malformed row elsewhere). Identical duplicates still fold and a
   * conflicting duplicate for the same key still refuses.
   */
  async appendRecoveryFileRecord(
    record: Omit<MetadataFileRecordV2, 'selfDigest'> | MetadataFileRecordV2,
  ): Promise<JournalAppendResult> {
    return this.enqueue(() =>
      Promise.resolve(
        this.appendV2InternalSync<MetadataFileRecordV2>(record, { allowCorruptJournal: true }),
      ),
    );
  }

  async appendRecoveryCommandRecord(
    record: Omit<MetadataCommandRecordV2, 'selfDigest'> | MetadataCommandRecordV2,
  ): Promise<JournalAppendResult> {
    const recordType = (record as { recordType?: unknown }).recordType;
    if (recordType !== 'command') {
      throw new Error('appendRecoveryCommandRecord only accepts a command record.');
    }
    return this.enqueue(() =>
      Promise.resolve(
        this.appendV2InternalSync<MetadataCommandRecordV2>(record, { allowCorruptJournal: true }),
      ),
    );
  }

  /**
   * A5 / §2.5 step 4: the typed reason a history-eligible media write must refuse before it starts,
   * or null when the journal in `ops.sqlite` is usable. Does not write, repair, or delete anything.
   * Legacy vault `.teka/journal/` conflict files are never checked (D-148).
   */
  async detectHistoryCorruption(): Promise<HistoryCorruptError | null> {
    let read: JournalReadResult;
    try {
      read = this.readJournalSync();
    } catch (err) {
      if (err instanceof HistoryCorruptError) return err;
      return corruptionFor(
        this.journalPath,
        `Could not read history journal from ops.sqlite: ${
          err instanceof Error ? err.message : String(err)
        }.`,
      );
    }
    if (read.corruption !== null) return read.corruption;
    if (read.malformedTerminatedLines.length > 0) {
      return corruptionFor(
        this.journalPath,
        `The history journal contains a malformed line at line ${read.malformedTerminatedLines[0]}.`,
      );
    }
    return null;
  }

  private appendV2InternalSync<T extends JournalRecordV2>(
    input: Omit<T, 'selfDigest'> | T,
    options: { allowCorruptJournal?: boolean } = {},
  ): JournalAppendResult {
    return this.ops.db.transaction(() => {
      const read = this.readJournalSync();
      if (!options.allowCorruptJournal) {
        if (read.corruption !== null) throw read.corruption;
        if (read.malformedTerminatedLines.length > 0) {
          throw corruptionFor(
            this.journalPath,
            `The history journal contains a malformed line at line ${read.malformedTerminatedLines[0]}.`,
          );
        }
      }

      const withoutDigest: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
        if (key === 'selfDigest') continue;
        withoutDigest[key] = value;
      }
      const candidate = {
        ...withoutDigest,
        selfDigest: computeSelfDigest(withoutDigest),
      };
      const candidateLine = JSON.stringify(candidate);
      const parsed = parseJournalLine(candidateLine);
      if (parsed.kind !== 'v2') {
        throw new Error(
          `Refusing to append an invalid v2 journal record (${parsed.kind === 'invalid' ? parsed.reason : parsed.kind}).`,
        );
      }

      const key = v2RecordKey(parsed.record);
      const existing = read.v2Records.find((record) => v2RecordKey(record) === key);
      if (existing !== undefined) {
        if (canonicalJson(existing) === canonicalJson(parsed.record)) {
          return { status: 'folded' as const, record: existing };
        }
        throw corruptionFor(
          this.journalPath,
          `Conflicting duplicate history record (${key}).`,
        );
      }

      insertJournalRecord(this.ops, parsed.record, candidateLine);
      return { status: 'appended' as const, record: parsed.record };
    }).immediate();
  }

  /** The typed history read: v1 entries plus folded v2 records and a typed corruption result. */
  async readHistoryRecords(): Promise<JournalReadResult> {
    return this.readJournalSync();
  }

  async readAll(): Promise<MetadataJournalEntry[]> {
    const result = this.readJournalSync();
    return result.v1Entries;
  }

  async findByDocumentId(documentId: string): Promise<MetadataJournalEntry[]> {
    if (!documentId) return [];
    const all = await this.readAll();
    return all.filter((e) => e.documentId === documentId);
  }

  async findByPath(filePath: string): Promise<MetadataJournalEntry[]> {
    const normTarget = normalizePathNfc(path.resolve(filePath));
    const all = await this.readAll();
    return all.filter((e) => normalizePathNfc(path.resolve(e.filePath)) === normTarget);
  }

  async findByTxId(txId: string): Promise<MetadataJournalEntry[]> {
    if (!txId) return [];
    const all = await this.readAll();
    return all.filter((e) => e.txId === txId);
  }

  async findLatestLegacyCleanupBatch(txId?: string): Promise<MetadataJournalEntry[]> {
    const all = await this.readAll();
    const cleanups = all.filter((e) => e.operation === 'legacy_cleanup');
    if (cleanups.length === 0) return [];
    const targetTxId = txId ?? cleanups[cleanups.length - 1].txId;
    return cleanups.filter((e) => e.txId === targetTxId);
  }

  private retainV1Lines(v1Lines: JournalLineInfo[], nowMs: number): JournalLineInfo[] {
    let keptLines = [...v1Lines];
    if (this.maxAgeDays > 0) {
      const cutoff = nowMs - this.maxAgeDays * MS_PER_DAY;
      keptLines = keptLines.filter((line) => {
        const entry = line.record as MetadataJournalEntry | null;
        if (entry === null) return true;
        const parsedTs = Date.parse(entry.timestamp);
        if (!Number.isFinite(parsedTs)) return true;
        return parsedTs >= cutoff;
      });
    }

    if (keptLines.length > this.maxEntries) {
      keptLines = keptLines.slice(keptLines.length - this.maxEntries);
    }

    const lineBytes = (line: JournalLineInfo): number => Buffer.byteLength(line.raw, 'utf8');
    let totalBytes = keptLines.reduce((sum, line) => sum + lineBytes(line), 0);

    while (keptLines.length > 1 && totalBytes > this.maxBytes) {
      const dropped = keptLines.shift()!;
      totalBytes -= lineBytes(dropped);
    }

    return keptLines;
  }

  private pruneInternalSync(nowMs: number): JournalPruneResult {
    const read = this.readJournalSync();
    if (read.hasV2) return this.pruneMixedSync(read, nowMs);
    return this.pruneLegacySync(read, nowMs);
  }

  /** v1-only journals keep the exact legacy age/count/byte policy and malformed-row cleanup. */
  private pruneLegacySync(read: JournalReadResult, nowMs: number): JournalPruneResult {
    const v1Lines = read.lines.filter((line) => line.kind === 'v1');
    const keptLines = this.retainV1Lines(v1Lines, nowMs);
    const keepSeqs = new Set(keptLines.map((line) => line.lineNumber));

    const deleteSeqs: number[] = [];
    for (const line of read.lines) {
      if (line.kind === 'v1' && !keepSeqs.has(line.lineNumber)) {
        deleteSeqs.push(line.lineNumber);
      } else if (line.kind === 'invalid') {
        deleteSeqs.push(line.lineNumber);
      }
    }

    if (deleteSeqs.length > 0) {
      const delStmt = this.ops.db.prepare('DELETE FROM journal_entries WHERE seq = ?');
      for (const seq of deleteSeqs) delStmt.run(seq);
    }

    return { kept: keptLines.length, removed: v1Lines.length - keptLines.length, blocked: false };
  }

  /**
   * A mixed (v2-containing) journal: valid v2 rows survive untouched and are exempt from all
   * triggers. Valid v1 entries keep the legacy retention. Any corruption blocks the prune
   * atomically, leaving all rows unchanged.
   */
  private pruneMixedSync(read: JournalReadResult, nowMs: number): JournalPruneResult {
    if (read.corruption !== null || read.malformedTerminatedLines.length > 0) {
      return readResultForPrune(read);
    }

    const v1Lines = read.lines.filter((line) => line.kind === 'v1');
    const retainedV1 = this.retainV1Lines(v1Lines, nowMs);
    const keepV1Seqs = new Set(retainedV1.map((line) => line.lineNumber));

    const droppedV1Seqs = v1Lines
      .filter((line) => !keepV1Seqs.has(line.lineNumber))
      .map((line) => line.lineNumber);

    const v2LineCount = read.lines.filter((line) => line.kind === 'v2').length;
    const kept = v2LineCount + retainedV1.length;

    if (droppedV1Seqs.length > 0) {
      const delStmt = this.ops.db.prepare('DELETE FROM journal_entries WHERE seq = ?');
      for (const seq of droppedV1Seqs) delStmt.run(seq);
    }

    return { kept, removed: droppedV1Seqs.length, blocked: false };
  }

  async prune(nowMs = Date.now()): Promise<JournalPruneResult> {
    return this.enqueue(() =>
      Promise.resolve(this.ops.db.transaction(() => this.pruneInternalSync(nowMs)).immediate()),
    );
  }

  /**
   * A4: fold an explicitly superseded history session into a `journal_checkpoints` row in
   * `ops.sqlite`. Every session, command outcome, and retirement of that session is retained, plus
   * the last file record per DocumentId. The folded rows are deleted from `journal_entries` inside
   * the same transaction. The active session is never folded.
   */
  async compactSupersededSession(
    sessionId: string,
    options: { activeSessionId?: string | null } = {},
  ): Promise<SessionCompactionResult> {
    return this.enqueue(() =>
      Promise.resolve(
        this.ops.db.transaction(() => {
          if (!sessionId) throw new Error('compactSupersededSession requires a history session id.');
          if (options.activeSessionId === sessionId) {
            throw new Error('Refusing to compact the active history session.');
          }

          const read = this.readJournalSync();
          if (read.corruption !== null) throw read.corruption;

          const sessionLines = read.lines.filter((line) => {
            if (line.kind !== 'v2') return false;
            const record = line.record as JournalRecordV2 | null;
            return record !== null && record.historySessionId === sessionId;
          });
          if (sessionLines.length === 0) {
            return {
              checkpointPath: null,
              checkpointSeq: null,
              foldedLines: 0,
              retainedLines: 0,
            };
          }

          const retainedLineNumbers = new Set<number>();
          const lastFileLineByDocument = new Map<string, number>();

          for (const line of sessionLines) {
            const record = line.record as JournalRecordV2;
            switch (record.recordType) {
              case 'command':
              case 'retirement':
              case 'session':
                retainedLineNumbers.add(line.lineNumber);
                break;
              case 'file':
                lastFileLineByDocument.set(record.documentId, line.lineNumber);
                break;
            }
          }
          for (const lineNumber of lastFileLineByDocument.values()) {
            retainedLineNumbers.add(lineNumber);
          }

          const checkpointLines = sessionLines.filter((line) =>
            retainedLineNumbers.has(line.lineNumber),
          );
          const checkpointContent = `${checkpointLines.map((line) => line.raw).join('\n')}\n`;

          const insertInfo = this.ops.db
            .prepare(
              `INSERT INTO journal_checkpoints (
                 history_session_id, created_at, record_count, payload_json
               ) VALUES (?, ?, ?, ?)`,
            )
            .run(sessionId, new Date().toISOString(), checkpointLines.length, checkpointContent);

          const delStmt = this.ops.db.prepare('DELETE FROM journal_entries WHERE seq = ?');
          for (const line of sessionLines) {
            delStmt.run(line.lineNumber);
          }

          return {
            checkpointPath: null,
            checkpointSeq: Number(insertInfo.lastInsertRowid),
            foldedLines: sessionLines.length,
            retainedLines: checkpointLines.length,
          };
        }).immediate(),
      ),
    );
  }
}
