import crypto from 'node:crypto';
import fs from 'node:fs';
import { HistoryCorruptError } from '../../shared/history';
import type { RawTagRecord } from '../metadata/exiftool-adapter';
import { isRestorableTag } from '../metadata/mutation-tags';
import type {
  MetadataJournalEntry,
  MetadataJournalSnapshot,
} from '../metadata/journal';

/**
 * P4 §2.3/§2.5 — versioned metadata journal records and canonical snapshot comparison.
 *
 * This module owns:
 *  - the v2 record interfaces (implemented exactly as P4-HISTORY-PLAN §2.3);
 *  - canonical JSON + sha256 digests used for `selfDigest` and snapshot binding;
 *  - raw restorable-tag snapshot extraction (class 1 only, absence preserved, JSON null rejected);
 *  - parsing/reading of a mixed v1/v2 NDJSON journal with idempotent folding and typed corruption.
 *
 * Canonicalisation (stable across processes and Node versions):
 *  - recursively sorted object keys, arrays keep their order, no whitespace;
 *  - strings use JSON escaping, numbers use JSON number formatting, booleans/null are literals;
 *  - `undefined`, functions, symbols and non-finite numbers are rejected rather than silently
 *    dropped, so a digest can never hide a field.
 * `computeSelfDigest(record)` hashes those canonical UTF-8 bytes with the `selfDigest` key removed.
 *
 * Corrupt journals are reported, never repaired or rewritten here. A v1-only journal keeps the
 * historical tolerance for malformed lines (reported, not fatal); once any v2-shaped record exists,
 * a malformed newline-terminated line, a selfDigest mismatch or a conflicting duplicate makes the
 * whole read `HISTORY_CORRUPT`.
 */

// ── §2.3 record contracts ─────────────────────────────────────────────────────────────────────

export interface MetadataSnapshotV2 {
  /** Raw ExifTool values for every RESTORABLE tag. Key = raw tag name; absence is meaningful. */
  tags: Record<string, unknown>;
  /** sha256 over the canonical tags object (object order ignored, array order retained). */
  digest: string;
}

export interface FileFingerprint {
  stSize: number;
  stMtimeMs: number;
  stDev: number;
  stIno: number;
}

export interface MetadataSessionRecordV2 {
  schemaVersion: 2;
  recordType: 'session';
  selfDigest: string;
  activationId: string;
  historySessionId: string;
  previousSessionId: string | null;
  timestamp: string;
}

export interface MetadataFileRecordV2 {
  schemaVersion: 2;
  recordType: 'file';
  selfDigest: string;
  opId: string;
  txId: string;
  historySessionId: string;
  sequence: number;
  timestamp: string;
  operation: 'metadata_save' | 'metadata_undo' | 'metadata_redo';
  documentId: string;
  originalDocumentId: string | null;
  instanceIdBefore: string | null;
  instanceIdAfter: string;
  /** Relative to the vault (D-165); resolve it with `resolveVaultPath`. A hint: `documentId` finds the file. */
  filePath: string;
  before: MetadataSnapshotV2;
  after: MetadataSnapshotV2;
  beforeStat: FileFingerprint;
  afterStat: FileFingerprint;
  /** Lowercase hex SHA-256 of the post-write file bytes; omitted on legacy v2 records. */
  afterContentSha256?: string;
}

/**
 * One path move a command performed, in the direction the command performed it. In the journal both paths are
 * relative to the vault (older records hold absolute ones). The journal syncs and `selfDigest` is not a signature,
 * so a reader resolves them through `resolveVaultPath` and refuses any that leave the vault.
 */
export interface HistoryFileOp {
  from: string;
  to: string;
  kind: 'file' | 'dir';
}

export interface MetadataCommandRecordV2 {
  schemaVersion: 2;
  recordType: 'command';
  selfDigest: string;
  outcome: 'committed' | 'rolled_back';
  txId: string;
  historySessionId: string;
  sequence: number;
  timestamp: string;
  kind: 'save' | 'undo' | 'redo';
  targetTxId: string | null;
  label: string;
  opIds: string[];
  snapshotDigest: string;
  /**
   * Renames this command performed, in execution order. Absent when the command moved nothing, so
   * every existing record still digests and validates exactly as before.
   */
  fileOps?: readonly HistoryFileOp[];
}

export interface MetadataRetirementRecordV2 {
  schemaVersion: 2;
  recordType: 'retirement';
  selfDigest: string;
  retirementId: string;
  historySessionId: string;
  sequence: number;
  targetTxId: string;
  timestamp: string;
  reason: 'HISTORY_CONFLICT' | 'HISTORY_FILE_MISSING' | 'HISTORY_AMBIGUOUS_ID';
}

export type JournalRecordV2 =
  | MetadataSessionRecordV2
  | MetadataFileRecordV2
  | MetadataCommandRecordV2
  | MetadataRetirementRecordV2;

// ── Canonical JSON and digests ───────────────────────────────────────────────────────────────

export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) {
        throw new Error(`Canonical JSON refuses non-finite number: ${String(value)}`);
      }
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      const parts = keys.map((key) => {
        const child = record[key];
        if (child === undefined) {
          throw new Error(`Canonical JSON refuses an undefined value at key "${key}"`);
        }
        return `${JSON.stringify(key)}:${canonicalJson(child)}`;
      });
      return `{${parts.join(',')}}`;
    }
    default:
      throw new Error(`Canonical JSON refuses a ${typeof value} value`);
  }
}

function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * sha256 over the canonical record bytes with `selfDigest` removed. Computed from a copy, so the
 * caller's object is never mutated.
 */
export function computeSelfDigest(record: object): string {
  const source = record as Record<string, unknown>;
  const withoutDigest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (key === 'selfDigest') continue;
    withoutDigest[key] = value;
  }
  return sha256Hex(canonicalJson(withoutDigest));
}

/** Deterministic digest binding the restorable tag map (object order ignored, array order kept). */
export function canonicalSnapshotDigest(snapshot: Pick<MetadataSnapshotV2, 'tags'>): string {
  return sha256Hex(canonicalJson(snapshot.tags));
}

/**
 * §2.3 `MetadataCommandRecordV2.snapshotDigest`: binds the COMPLETE ORDERED file-record set of one
 * command. Each record contributes its own content digest (the canonical bytes the record's
 * `selfDigest` frames), so the value is reproducible from the journal — strip `selfDigest` from each
 * record, hash it, hash the ordered list of those hashes. Array order is the command's op order and
 * is therefore significant; a reordered or incomplete set has a different digest.
 */
export function canonicalRecordSetDigest(records: readonly object[]): string {
  return sha256Hex(canonicalJson(records.map((record) => computeSelfDigest(record))));
}

// ── Raw snapshot extraction ─────────────────────────────────────────────────────────────────

function cloneJsonValue(value: unknown, pathLabel: string): unknown {
  if (value === null) {
    throw new Error(`JSON null is forbidden in a metadata snapshot (${pathLabel})`);
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => cloneJsonValue(item, `${pathLabel}[${index}]`));
  }
  if (typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const copy: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(source)) {
      if (child === undefined) continue;
      copy[key] = cloneJsonValue(child, `${pathLabel}.${key}`);
    }
    return copy;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error(`Non-finite number is forbidden in a metadata snapshot (${pathLabel})`);
  }
  return value;
}

/**
 * Captures every class-1 restorable tag PRESENT on the raw ExifTool record with its exact raw
 * value. Absent restorable tags are omitted (absence is meaningful). A raw JSON null is a bug and
 * throws before it can become the literal "null" text A3 forbids.
 *
 * Iterating the raw record (rather than the exact-name list) is what makes a lang-alt member
 * (`XMP-dc:Title-de`, `XMP-iptcExt:Event-x-default`, …) part of the captured state: A3's whole
 * point is that a bare family write must not silently delete the other languages, which undo can
 * only honour if the member was snapshotted in the first place. `isRestorableTag` is the single
 * classification both sides share.
 */
export function extractRestorableSnapshot(raw: RawTagRecord): MetadataSnapshotV2 {
  const tags: Record<string, unknown> = {};
  for (const [tag, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (!isRestorableTag(tag)) continue;
    tags[tag] = cloneJsonValue(value, tag);
  }
  const snapshot = { tags, digest: '' };
  snapshot.digest = canonicalSnapshotDigest(snapshot);
  return snapshot;
}

// ── v1 shape validation (kept the same as the legacy journal) ───────────────────────────────

function isValidSnapshot(value: unknown): value is MetadataJournalSnapshot {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return (
    Array.isArray(rec.xmpSubject) &&
    Array.isArray(rec.iptcKeywords) &&
    Boolean(rec.teka) &&
    typeof rec.teka === 'object' &&
    !Array.isArray(rec.teka)
  );
}

export function isValidV1JournalEntry(value: unknown): value is MetadataJournalEntry {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.txId === 'string' &&
    rec.txId.length > 0 &&
    typeof rec.timestamp === 'string' &&
    typeof rec.operation === 'string' &&
    typeof rec.documentId === 'string' &&
    typeof rec.filePath === 'string' &&
    rec.filePath.length > 0 &&
    isValidSnapshot(rec.before) &&
    isValidSnapshot(rec.after)
  );
}

// ── v2 shape validation ─────────────────────────────────────────────────────────────────────

type JsonRecord = Record<string, unknown>;

function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isFingerprint(value: unknown): value is FileFingerprint {
  if (!isJsonRecord(value)) return false;
  return (
    isNumber(value.stSize) &&
    isNumber(value.stMtimeMs) &&
    isNumber(value.stDev) &&
    isNumber(value.stIno)
  );
}

function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function isSnapshotShape(value: unknown): value is MetadataSnapshotV2 {
  if (!isJsonRecord(value)) return false;
  if (!isJsonRecord(value.tags) || typeof value.digest !== 'string') return false;
  return canonicalSnapshotDigest({ tags: value.tags }) === value.digest;
}

function isSessionRecordShape(rec: JsonRecord): rec is JsonRecord & MetadataSessionRecordV2 {
  return (
    rec.schemaVersion === 2 &&
    rec.recordType === 'session' &&
    typeof rec.selfDigest === 'string' &&
    isNonEmptyString(rec.activationId) &&
    isNonEmptyString(rec.historySessionId) &&
    isStringOrNull(rec.previousSessionId) &&
    typeof rec.timestamp === 'string'
  );
}

function isFileRecordShape(rec: JsonRecord): rec is JsonRecord & MetadataFileRecordV2 {
  return (
    rec.schemaVersion === 2 &&
    rec.recordType === 'file' &&
    typeof rec.selfDigest === 'string' &&
    isNonEmptyString(rec.opId) &&
    isNonEmptyString(rec.txId) &&
    isNonEmptyString(rec.historySessionId) &&
    isNumber(rec.sequence) &&
    typeof rec.timestamp === 'string' &&
    (rec.operation === 'metadata_save' ||
      rec.operation === 'metadata_undo' ||
      rec.operation === 'metadata_redo') &&
    isNonEmptyString(rec.documentId) &&
    isStringOrNull(rec.originalDocumentId) &&
    isStringOrNull(rec.instanceIdBefore) &&
    isNonEmptyString(rec.instanceIdAfter) &&
    typeof rec.filePath === 'string' &&
    isSnapshotShape(rec.before) &&
    isSnapshotShape(rec.after) &&
    isFingerprint(rec.beforeStat) &&
    isFingerprint(rec.afterStat) &&
    (rec.afterContentSha256 === undefined || isSha256Hex(rec.afterContentSha256))
  );
}

function isFileOp(value: unknown): value is HistoryFileOp {
  if (!isJsonRecord(value)) return false;
  return (
    isNonEmptyString(value.from) &&
    isNonEmptyString(value.to) &&
    (value.kind === 'file' || value.kind === 'dir')
  );
}

function isFileOps(value: unknown): value is HistoryFileOp[] {
  return Array.isArray(value) && value.every(isFileOp);
}

function isCommandRecordShape(rec: JsonRecord): rec is JsonRecord & MetadataCommandRecordV2 {
  return (
    rec.schemaVersion === 2 &&
    rec.recordType === 'command' &&
    typeof rec.selfDigest === 'string' &&
    (rec.outcome === 'committed' || rec.outcome === 'rolled_back') &&
    isNonEmptyString(rec.txId) &&
    isNonEmptyString(rec.historySessionId) &&
    isNumber(rec.sequence) &&
    typeof rec.timestamp === 'string' &&
    (rec.kind === 'save' || rec.kind === 'undo' || rec.kind === 'redo') &&
    isStringOrNull(rec.targetTxId) &&
    typeof rec.label === 'string' &&
    Array.isArray(rec.opIds) &&
    rec.opIds.every((id) => typeof id === 'string') &&
    typeof rec.snapshotDigest === 'string' &&
    (rec.fileOps === undefined || isFileOps(rec.fileOps))
  );
}

function isRetirementRecordShape(rec: JsonRecord): rec is JsonRecord & MetadataRetirementRecordV2 {
  return (
    rec.schemaVersion === 2 &&
    rec.recordType === 'retirement' &&
    typeof rec.selfDigest === 'string' &&
    isNonEmptyString(rec.retirementId) &&
    isNonEmptyString(rec.historySessionId) &&
    isNumber(rec.sequence) &&
    isNonEmptyString(rec.targetTxId) &&
    typeof rec.timestamp === 'string' &&
    (rec.reason === 'HISTORY_CONFLICT' ||
      rec.reason === 'HISTORY_FILE_MISSING' ||
      rec.reason === 'HISTORY_AMBIGUOUS_ID')
  );
}

function isV2Candidate(value: JsonRecord): boolean {
  return (
    value.schemaVersion === 2 ||
    typeof value.recordType === 'string' ||
    typeof value.selfDigest === 'string'
  );
}

interface V2ParseOutcome {
  record: JournalRecordV2 | null;
  claimsV2: boolean;
  reason: string | null;
}

function parseV2Record(value: JsonRecord): V2ParseOutcome {
  const claimsV2 = isV2Candidate(value);
  if (!claimsV2) return { record: null, claimsV2: false, reason: null };
  if (value.schemaVersion !== 2) {
    return { record: null, claimsV2: true, reason: 'v2-shaped record without schemaVersion 2' };
  }
  if (typeof value.selfDigest !== 'string' || value.selfDigest.length === 0) {
    return { record: null, claimsV2: true, reason: 'v2 record without selfDigest' };
  }
  const validShape =
    isSessionRecordShape(value) ||
    isFileRecordShape(value) ||
    isCommandRecordShape(value) ||
    isRetirementRecordShape(value);
  if (!validShape) {
    return { record: null, claimsV2: true, reason: 'v2 record has an unexpected shape' };
  }
  const expected = computeSelfDigest(value);
  if (expected !== value.selfDigest) {
    return { record: null, claimsV2: true, reason: 'selfDigest mismatch' };
  }
  return { record: value as unknown as JournalRecordV2, claimsV2: true, reason: null };
}

// ── Line parsing ────────────────────────────────────────────────────────────────────────────

export type ParsedJournalLine =
  | { kind: 'blank' }
  | { kind: 'v1'; record: MetadataJournalEntry }
  | { kind: 'v2'; record: JournalRecordV2 }
  | { kind: 'invalid'; reason: string; claimsV2: boolean };

export function parseJournalLine(rawLine: string): ParsedJournalLine {
  const trimmed = rawLine.trim();
  if (trimmed.length === 0) return { kind: 'blank' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { kind: 'invalid', reason: 'malformed JSON', claimsV2: false };
  }

  if (isJsonRecord(parsed)) {
    const v2 = parseV2Record(parsed);
    if (v2.record !== null) return { kind: 'v2', record: v2.record };
    if (v2.claimsV2) {
      return { kind: 'invalid', reason: v2.reason ?? 'invalid v2 record', claimsV2: true };
    }
  }

  if (isValidV1JournalEntry(parsed)) return { kind: 'v1', record: parsed };
  return { kind: 'invalid', reason: 'unrecognised journal record shape', claimsV2: false };
}

// ── Journal read result ─────────────────────────────────────────────────────────────────────

export type JournalLineKind = 'blank' | 'v1' | 'v2' | 'invalid';

export interface JournalLineInfo {
  lineNumber: number;
  /** Raw bytes of the line without its terminator. */
  raw: string;
  terminated: boolean;
  /** The line's original terminator: `'\n'`, `'\r\n'`, or `''` for an unterminated final fragment. */
  terminator: string;
  kind: JournalLineKind;
  record: MetadataJournalEntry | JournalRecordV2 | null;
  claimsV2: boolean;
}

export interface JournalReadResult {
  filePath: string | null;
  content: string;
  lines: JournalLineInfo[];
  /**
   * Valid records in true file order (v1 and v2 interleaved by line number); identical v2
   * duplicates are folded to their first occurrence.
   */
  records: Array<MetadataJournalEntry | JournalRecordV2>;
  v1Entries: MetadataJournalEntry[];
  v2Records: JournalRecordV2[];
  hasV2: boolean;
  /** Line numbers of malformed NEWLINE-TERMINATED lines (never the final fragment). */
  malformedTerminatedLines: number[];
  /**
   * Line numbers of valid-JSON v2 records whose `selfDigest` does not match their canonical
   * bytes. Always a subset of `malformedTerminatedLines`; reported separately because a digest
   * mismatch is a diagnosable integrity failure, not an unparseable line.
   */
  selfDigestMismatchLines: number[];
  /** Number of identical v2 duplicates that folded away. */
  duplicateRecordCount: number;
  /** Raw bytes of an unterminated final fragment that is not a valid record. */
  crashTail: string | null;
  /** True when the final line is a valid record but lacks its terminating newline. */
  unterminatedFinalRecord: boolean;
  corruption: HistoryCorruptError | null;
}

const V2_KEY_PREFIX: Record<JournalRecordV2['recordType'], string> = {
  session: 'session',
  file: 'file',
  command: 'command',
  retirement: 'retirement',
};

/** Idempotence keys per §2.5: file→opId, command→(txId,outcome), session→activationId, retirement→retirementId. */
export function v2RecordKey(record: JournalRecordV2): string {
  switch (record.recordType) {
    case 'session':
      return `${V2_KEY_PREFIX.session}:${record.activationId}`;
    case 'file':
      return `${V2_KEY_PREFIX.file}:${record.opId}`;
    case 'command':
      return `${V2_KEY_PREFIX.command}:${record.txId}:${record.outcome}`;
    case 'retirement':
      return `${V2_KEY_PREFIX.retirement}:${record.retirementId}`;
  }
}

interface RawLine {
  lineNumber: number;
  raw: string;
  terminated: boolean;
  terminator: string;
}

function splitRawLines(content: string): RawLine[] {
  if (content.length === 0) return [];
  const segments = content.split('\n');
  const lines: RawLine[] = [];
  for (let index = 0; index < segments.length; index += 1) {
    const isLast = index === segments.length - 1;
    if (isLast && segments[index] === '') break;
    let raw = segments[index];
    const terminated = !isLast || content.endsWith('\n');
    // Keep the exact terminator: a rewrite must not turn an externally edited CRLF journal into LF.
    const terminator = terminated ? (raw.endsWith('\r') ? '\r\n' : '\n') : '';
    if (terminated && raw.endsWith('\r')) raw = raw.slice(0, -1);
    lines.push({ lineNumber: index + 1, raw, terminated, terminator });
  }
  return lines;
}

function corruptionError(filePath: string | null, message: string): HistoryCorruptError {
  return new HistoryCorruptError(
    filePath,
    `${message} The history journal was left unchanged.`,
  );
}

export function parseJournalRecords(
  content: string,
  filePath: string | null = null,
): JournalReadResult {
  const rawLines = splitRawLines(content);

  const lines: JournalLineInfo[] = [];
  const v1Entries: MetadataJournalEntry[] = [];
  const v1WithLines: Array<{ lineNumber: number; record: MetadataJournalEntry }> = [];
  const v2Candidates: Array<{ lineNumber: number; record: JournalRecordV2 }> = [];
  const malformedTerminatedLines: number[] = [];
  const selfDigestMismatchLines: number[] = [];
  let hasV2 = false;
  let crashTail: string | null = null;
  let unterminatedFinalRecord = false;

  for (let index = 0; index < rawLines.length; index += 1) {
    const line = rawLines[index];
    const parsed = parseJournalLine(line.raw);
    const isLast = index === rawLines.length - 1;

    if (parsed.kind === 'blank') {
      lines.push({
        lineNumber: line.lineNumber,
        raw: line.raw,
        terminated: line.terminated,
        terminator: line.terminator,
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
        lineNumber: line.lineNumber,
        raw: line.raw,
        terminated: line.terminated,
        terminator: line.terminator,
        kind: parsed.kind,
        record: parsed.record,
        claimsV2: parsed.kind === 'v2',
      });
      if (parsed.kind === 'v1') {
        v1Entries.push(parsed.record);
        v1WithLines.push({ lineNumber: line.lineNumber, record: parsed.record });
      } else {
        v2Candidates.push({ lineNumber: line.lineNumber, record: parsed.record });
      }
      if (!line.terminated) unterminatedFinalRecord = true;
      continue;
    }

    // Invalid line.
    lines.push({
      lineNumber: line.lineNumber,
      raw: line.raw,
      terminated: line.terminated,
      terminator: line.terminator,
      kind: 'invalid',
      record: null,
      claimsV2: parsed.claimsV2,
    });
    if (line.terminated) {
      malformedTerminatedLines.push(line.lineNumber);
      if (parsed.reason === 'selfDigest mismatch') {
        selfDigestMismatchLines.push(line.lineNumber);
      }
    } else if (isLast) {
      // Only the final unterminated fragment is a crash tail, never a corrupt record.
      crashTail = line.raw;
    }
  }

  // Fold identical v2 duplicates in file order; differing duplicates are corruption.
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

  // `records` is the mixed v1+v2 union in TRUE file order, not "all v1 then all v2".
  const records = [...v1WithLines, ...v2WithLines]
    .sort((left, right) => left.lineNumber - right.lineNumber)
    .map((entry) => entry.record);

  let corruption: HistoryCorruptError | null = null;
  if (hasV2 && selfDigestMismatchLines.length > 0) {
    // A valid-JSON record whose framing digest disagrees with its bytes is distinct from an
    // unparseable line: name it so the operator can tell truncation/tampering from bad JSON.
    corruption = corruptionError(
      filePath,
      `The history journal contains a record with a selfDigest mismatch at line ${selfDigestMismatchLines[0]}.`,
    );
  } else if (hasV2 && malformedTerminatedLines.length > 0) {
    corruption = corruptionError(
      filePath,
      `The history journal contains a malformed line at line ${malformedTerminatedLines[0]}.`,
    );
  } else if (conflictMessage !== null) {
    corruption = corruptionError(filePath, conflictMessage);
  }

  return {
    filePath,
    content,
    lines,
    records,
    v1Entries,
    v2Records,
    hasV2,
    malformedTerminatedLines,
    selfDigestMismatchLines,
    duplicateRecordCount,
    crashTail,
    unterminatedFinalRecord,
    corruption,
  };
}

export const EMPTY_JOURNAL_CONTENT = '';

export async function readJournalRecords(filePath: string): Promise<JournalReadResult> {
  let content: string;
  try {
    content = await fs.promises.readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return parseJournalRecords(EMPTY_JOURNAL_CONTENT, filePath);
    }
    throw error;
  }
  return parseJournalRecords(content, filePath);
}
