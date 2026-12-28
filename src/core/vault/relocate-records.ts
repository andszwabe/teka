import fs from 'node:fs';
import path from 'node:path';
import type { OpsDb } from '../db/ops-db';
import type { ArchiveCachePaths } from '../db/paths';
import { openSqliteConnection } from '../db/sqlite-driver';
import {
  canonicalRecordSetDigest,
  computeSelfDigest,
  parseJournalLine,
  type HistoryFileOp,
  type JournalRecordV2,
  type MetadataFileRecordV2,
} from '../history/journal-records';
import type { MetadataJournalEntry } from '../metadata/journal';
import { normalizePathNfc } from '../naming/unicode';
import { resolveVaultPath } from './paths';

/**
 * `ops.sqlite` is found by the vault's id, so it survives a move, but the paths in it are absolute. The
 * folder they belong to is recorded beside them (`ops_meta.vault_root`); when the vault opens anywhere else
 * they are rewritten for the new folder before anything can use them (D-164).
 */
const VAULT_ROOT_KEY = 'vault_root';

/** Where this vault was last open on this computer, or null. Never creates a database. */
export function readRecordedVaultRoot(paths: ArchiveCachePaths): string | null {
  const sources = [
    { file: paths.opsDbPath, sql: `SELECT value FROM ops_meta WHERE key = '${VAULT_ROOT_KEY}'` },
    // Records from before D-164: only the index knows.
    { file: paths.dbPath, sql: "SELECT value FROM meta WHERE key = 'archive_root_nfc'" },
  ];
  for (const { file, sql } of sources) {
    if (!fs.existsSync(file)) continue;
    try {
      const db = openSqliteConnection(file);
      try {
        const row = db.prepare(sql).get() as { value: string } | undefined;
        if (row?.value) return row.value;
      } finally {
        db.close();
      }
    } catch {
      // Damaged or from another version: opening the vault deals with that.
    }
  }
  return null;
}

type MovePath = (stored: string) => string | null;

/** Maps a stored path from the old folder to the new one; null when it belongs to neither. */
function pathMover(from: string, to: string): MovePath {
  return (stored) => {
    if (!path.isAbsolute(stored)) return resolveVaultPath(to, stored) === null ? null : stored;
    const before = resolveVaultPath(from, stored);
    if (before !== null) return path.join(to, path.relative(path.resolve(from), before));
    return resolveVaultPath(to, stored) === null ? null : stored;
  };
}

function moveFileOps(ops: readonly HistoryFileOp[], move: MovePath): HistoryFileOp[] | null {
  const moved: HistoryFileOp[] = [];
  for (const op of ops) {
    const from = move(op.from);
    const to = move(op.to);
    if (from === null || to === null) return null;
    moved.push({ from, to, kind: op.kind });
  }
  return moved;
}

function sealed<T extends JournalRecordV2>(record: T): T {
  return { ...record, selfDigest: computeSelfDigest(record) };
}

/**
 * Rewrites the undo history. Returns false, having changed nothing, when a record names a path outside
 * both folders. A command is bound to its file records by a digest: it is renewed only where it was right
 * before, so a damaged history stays recognisably damaged.
 */
function moveHistory(ops: OpsDb, move: MovePath): boolean {
  const rows = ops.db
    .prepare('SELECT seq, payload_json FROM journal_entries ORDER BY seq ASC')
    .all() as Array<{ seq: number; payload_json: string }>;
  const lines = rows.map((row) => ({ seq: row.seq, line: parseJournalLine(row.payload_json) }));
  const files = new Map<string, { before: MetadataFileRecordV2; after: MetadataFileRecordV2 }>();
  const next: Array<{ seq: number; record: JournalRecordV2 | MetadataJournalEntry }> = [];

  for (const { seq, line } of lines) {
    if (line.kind === 'v1') {
      // Never blocks: undoing an old keyword cleanup finds a file by its DocumentID when the path is no use.
      const filePath = move(line.record.filePath);
      if (filePath === null) continue;
      next.push({ seq, record: { ...line.record, filePath: normalizePathNfc(filePath) } });
    } else if (line.kind === 'v2' && line.record.recordType === 'file') {
      const filePath = move(line.record.filePath);
      if (filePath === null) return false;
      const after = sealed({ ...line.record, filePath: normalizePathNfc(filePath) });
      files.set(line.record.opId, { before: line.record, after });
      next.push({ seq, record: after });
    }
  }
  for (const { seq, line } of lines) {
    if (line.kind !== 'v2' || line.record.recordType !== 'command') continue;
    const command = line.record;
    const fileOps = command.fileOps ? moveFileOps(command.fileOps, move) : undefined;
    if (fileOps === null) return false;
    const own = command.opIds.flatMap((opId) => files.get(opId) ?? []);
    const intact = canonicalRecordSetDigest(own.map((f) => f.before)) === command.snapshotDigest;
    next.push({
      seq,
      record: sealed({
        ...command,
        ...(intact ? { snapshotDigest: canonicalRecordSetDigest(own.map((f) => f.after)) } : {}),
        ...(fileOps ? { fileOps } : {}),
      }),
    });
  }

  const update = ops.db.prepare(
    'UPDATE journal_entries SET payload_json = ?, self_digest = ? WHERE seq = ?',
  );
  for (const { seq, record } of next) {
    update.run(JSON.stringify(record), 'selfDigest' in record ? record.selfDigest : null, seq);
  }
  return true;
}

/** Takes the undo history out of use: its records go into one checkpoint row, which undo never reads. */
function setHistoryAside(ops: OpsDb): void {
  const rows = ops.db
    .prepare('SELECT payload_json FROM journal_entries WHERE schema_version = 2 ORDER BY seq ASC')
    .all() as Array<{ payload_json: string }>;
  ops.db
    .prepare(
      `INSERT INTO journal_checkpoints (history_session_id, created_at, record_count, payload_json)
       VALUES (?, ?, ?, ?)`,
    )
    .run(
      'outside-vault',
      new Date().toISOString(),
      rows.length,
      `${rows.map((row) => row.payload_json).join('\n')}\n`,
    );
  ops.db.prepare('DELETE FROM journal_entries WHERE schema_version = 2').run();
}

interface InterruptedOp {
  op_id: string;
  source_path: string;
  target_path: string;
  staging_path: string | null;
  journal_json: string | null;
}

/**
 * Rewrites an interrupted write that still waits for Resume or Roll back. A path that belongs to neither
 * folder (an import's source, staging in the cache) stays as it is; recovery itself refuses a target
 * outside the vault.
 */
function moveInterruptedWrites(ops: OpsDb, move: MovePath): void {
  const rows = ops.db
    .prepare(
      `SELECT o.op_id, o.source_path, o.target_path, o.staging_path, o.journal_json
       FROM tx_ops o JOIN batch_tx t ON t.tx_id = o.tx_id WHERE t.state = 'COMMITTING'`,
    )
    .all() as InterruptedOp[];
  const update = ops.db.prepare(
    'UPDATE tx_ops SET source_path = ?, target_path = ?, staging_path = ?, journal_json = ? WHERE op_id = ?',
  );
  const moved = (stored: string): string => move(stored) ?? stored;
  for (const row of rows) {
    let journalJson = row.journal_json;
    if (journalJson !== null) {
      try {
        const payload = JSON.parse(journalJson) as { filePath: string };
        const filePath = normalizePathNfc(moved(payload.filePath));
        journalJson = JSON.stringify({ ...payload, filePath });
      } catch {
        // Unreadable recovery facts are judged by recovery, not here.
      }
    }
    update.run(
      moved(row.source_path),
      moved(row.target_path),
      row.staging_path === null ? null : moved(row.staging_path),
      journalJson,
      row.op_id,
    );
  }
}

/**
 * Makes the stored paths belong to `root`, all in one transaction. Returns null when the vault is where it
 * was. When the undo history names files outside the vault, all of it is cleared: half a history would undo
 * steps out of order.
 */
export function relocateVaultRecords(
  ops: OpsDb,
  recordedRoot: string | null,
  root: string,
): { from: string; historyCleared: boolean } | null {
  const rootNfc = normalizePathNfc(path.resolve(root));
  return ops.db
    .transaction((): { from: string; historyCleared: boolean } | null => {
      let result: { from: string; historyCleared: boolean } | null = null;
      if (recordedRoot !== null && normalizePathNfc(recordedRoot) !== rootNfc) {
        const move = pathMover(recordedRoot, path.resolve(root));
        const historyCleared = !moveHistory(ops, move);
        if (historyCleared) setHistoryAside(ops);
        moveInterruptedWrites(ops, move);
        result = { from: recordedRoot, historyCleared };
      }
      ops.db
        .prepare(
          `INSERT INTO ops_meta (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        )
        .run(VAULT_ROOT_KEY, rootNfc);
      return result;
    })
    .immediate();
}
