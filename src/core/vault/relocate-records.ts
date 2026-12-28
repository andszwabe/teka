import fs from 'node:fs';
import path from 'node:path';
import type { OpsDb } from '../db/ops-db';
import type { ArchiveCachePaths } from '../db/paths';
import { openSqliteConnection } from '../db/sqlite-driver';
import {
  canonicalRecordSetDigest,
  computeSelfDigest,
  parseJournalLine,
  type JournalRecordV2,
  type MetadataFileRecordV2,
} from '../history/journal-records';
import type { MetadataJournalEntry } from '../metadata/journal';
import { normalizePathNfc } from '../naming/unicode';
import { resolveVaultPath, toVaultRelativePath } from './paths';

/**
 * `ops.sqlite` is found by the vault's id, and the paths in it are relative to the vault (D-165), so a move
 * changes none of them. Records from before D-165 hold absolute paths; they are made relative once, when the
 * vault is next opened. `ops_meta.vault_root` says which folder those belong to, and that a vault has moved.
 */
const VAULT_ROOT_KEY = 'vault_root';
const RELATIVE_PATHS_KEY = 'relative_paths';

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

type RelativePath = (stored: string) => string | null;

/** The vault-relative form of a stored path; null when it is in none of the vault's folders. */
function relativeTo(root: string, recordedRoot: string | null): RelativePath {
  return (stored) => {
    if (!path.isAbsolute(stored)) return resolveVaultPath(root, stored) === null ? null : stored;
    // The recorded folder first: that is where an absolute path was written.
    for (const base of recordedRoot === null ? [root] : [recordedRoot, root]) {
      if (resolveVaultPath(base, stored) !== null) return toVaultRelativePath(base, stored);
    }
    return null;
  };
}

function sealed<T extends JournalRecordV2>(record: T): T {
  return { ...record, selfDigest: computeSelfDigest(record) };
}

/**
 * Makes the paths of the undo history relative. A path outside the vault stays as it is, and undo refuses
 * it; with `refuseOutside` such a path makes this return false, having changed nothing. A command is bound
 * to its file records by a digest: it is renewed only where it was right before, so a damaged history stays
 * recognisably damaged.
 */
function makeHistoryRelative(ops: OpsDb, relative: RelativePath, refuseOutside: boolean): boolean {
  const rows = ops.db
    .prepare('SELECT seq, payload_json FROM journal_entries ORDER BY seq ASC')
    .all() as Array<{ seq: number; payload_json: string }>;
  const lines = rows.map((row) => ({ ...row, line: parseJournalLine(row.payload_json) }));
  const files = new Map<string, { before: MetadataFileRecordV2; after: MetadataFileRecordV2 }>();
  const next: Array<{ seq: number; record: JournalRecordV2 | MetadataJournalEntry }> = [];
  let outside = false;
  const convert = (stored: string): string => {
    const converted = relative(stored);
    if (converted === null) outside = true;
    return converted ?? stored;
  };

  for (const { seq, line } of lines) {
    if (line.kind === 'v1') {
      // Never blocks: undoing an old keyword cleanup finds a file by its DocumentID when the path is no use.
      const filePath = relative(line.record.filePath) ?? line.record.filePath;
      next.push({ seq, record: { ...line.record, filePath } });
    } else if (line.kind === 'v2' && line.record.recordType === 'file') {
      const after = sealed({ ...line.record, filePath: convert(line.record.filePath) });
      files.set(line.record.opId, { before: line.record, after });
      next.push({ seq, record: after });
    }
  }
  for (const { seq, line } of lines) {
    if (line.kind !== 'v2' || line.record.recordType !== 'command') continue;
    const command = line.record;
    const own = command.opIds.flatMap((opId) => files.get(opId) ?? []);
    const intact = canonicalRecordSetDigest(own.map((f) => f.before)) === command.snapshotDigest;
    const fileOps = command.fileOps?.map((op) => ({
      from: convert(op.from),
      to: convert(op.to),
      kind: op.kind,
    }));
    next.push({
      seq,
      record: sealed({
        ...command,
        ...(intact ? { snapshotDigest: canonicalRecordSetDigest(own.map((f) => f.after)) } : {}),
        ...(fileOps ? { fileOps } : {}),
      }),
    });
  }
  if (outside && refuseOutside) return false;

  const stored = new Map(rows.map((row) => [row.seq, row.payload_json]));
  const update = ops.db.prepare(
    'UPDATE journal_entries SET payload_json = ?, self_digest = ? WHERE seq = ?',
  );
  for (const { seq, record } of next) {
    const payload = JSON.stringify(record);
    if (payload === stored.get(seq)) continue;
    update.run(payload, 'selfDigest' in record ? record.selfDigest : null, seq);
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
 * Makes the paths of an interrupted write that still waits for Resume or Roll back relative. A path outside
 * the vault (an import's source, staging in the cache) stays as it is; recovery itself refuses a target
 * outside the vault.
 */
function makeInterruptedWritesRelative(ops: OpsDb, relative: RelativePath): void {
  const rows = ops.db
    .prepare(
      `SELECT o.op_id, o.source_path, o.target_path, o.staging_path, o.journal_json
       FROM tx_ops o JOIN batch_tx t ON t.tx_id = o.tx_id WHERE t.state = 'COMMITTING'`,
    )
    .all() as InterruptedOp[];
  const update = ops.db.prepare(
    'UPDATE tx_ops SET source_path = ?, target_path = ?, staging_path = ?, journal_json = ? WHERE op_id = ?',
  );
  const convert = (stored: string): string => relative(stored) ?? stored;
  for (const row of rows) {
    let journalJson = row.journal_json;
    if (journalJson !== null) {
      try {
        const payload = JSON.parse(journalJson) as { filePath: string };
        journalJson = JSON.stringify({ ...payload, filePath: convert(payload.filePath) });
      } catch {
        // Unreadable recovery facts are judged by recovery, not here.
      }
    }
    update.run(
      convert(row.source_path),
      convert(row.target_path),
      row.staging_path === null ? null : convert(row.staging_path),
      journalJson,
      row.op_id,
    );
  }
}

/** For records imported from the vault's own old journal, which hold absolute paths. */
export function storeHistoryPathsRelative(ops: OpsDb, root: string): void {
  ops.db
    .transaction(() => makeHistoryRelative(ops, relativeTo(path.resolve(root), null), false))
    .immediate();
}

/**
 * Readies the records for the folder the vault is in now, all in one transaction. Returns null when that is
 * where it was. After a move, undo history that names files outside the vault is cleared, all of it: half a
 * history would undo steps out of order.
 */
export function relocateVaultRecords(
  ops: OpsDb,
  recordedRoot: string | null,
  root: string,
): { from: string; historyCleared: boolean } | null {
  const rootNfc = normalizePathNfc(path.resolve(root));
  const movedFrom =
    recordedRoot !== null && normalizePathNfc(recordedRoot) !== rootNfc ? recordedRoot : null;
  return ops.db
    .transaction((): { from: string; historyCleared: boolean } | null => {
      const converted = ops.db
        .prepare('SELECT 1 FROM ops_meta WHERE key = ?')
        .get(RELATIVE_PATHS_KEY);
      let historyCleared = false;
      if (movedFrom !== null || converted === undefined) {
        const relative = relativeTo(path.resolve(root), recordedRoot);
        historyCleared = !makeHistoryRelative(ops, relative, movedFrom !== null);
        if (historyCleared) setHistoryAside(ops);
        makeInterruptedWritesRelative(ops, relative);
      }
      const setMeta = ops.db.prepare(
        `INSERT INTO ops_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      );
      setMeta.run(VAULT_ROOT_KEY, rootNfc);
      setMeta.run(RELATIVE_PATHS_KEY, '1');
      return movedFrom === null ? null : { from: movedFrom, historyCleared };
    })
    .immediate();
}
