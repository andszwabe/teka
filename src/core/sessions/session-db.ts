import type Database from 'better-sqlite3';
import { resolveSessionCachePaths } from '../db/paths';
import { openSqliteConnection } from '../db/sqlite-driver';
import { normalizePathNfc } from '../naming/unicode';

export type SessionAssetRole = 'raw' | 'export';

export interface SessionAssetRow {
  assetId: string;
  sessionId: string;
  role: SessionAssetRole;
  relPath: string;
  fsPath: string;
  originalName: string;
  maker: string;
  createdAt: string;
}

interface RawSessionAssetRow {
  asset_id: string;
  session_id: string;
  role: string;
  rel_path: string;
  fs_path: string;
  original_name: string;
  maker: string;
  created_at: string;
}

const SESSION_DB_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS session_assets (
  asset_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  fs_path TEXT NOT NULL,
  original_name TEXT NOT NULL,
  maker TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_session_assets_session ON session_assets(session_id);
CREATE INDEX IF NOT EXISTS idx_session_assets_fs_path ON session_assets(fs_path);

CREATE TABLE IF NOT EXISTS provenance_fingerprint (
  asset_id TEXT PRIMARY KEY REFERENCES session_assets(asset_id) ON DELETE CASCADE,
  pdq BLOB NOT NULL,
  pdq_quality REAL NOT NULL,
  file_sha256 TEXT,
  image_data_hash TEXT,
  anchor_source TEXT NOT NULL,
  anchor_width INTEGER,
  anchor_height INTEGER,
  computed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pf_pdq ON provenance_fingerprint(pdq);

CREATE TABLE IF NOT EXISTS provenance_link (
  asset_id TEXT PRIMARY KEY REFERENCES session_assets(asset_id) ON DELETE CASCADE,
  source_asset_id TEXT REFERENCES session_assets(asset_id) ON DELETE SET NULL,
  status TEXT NOT NULL,
  method TEXT NOT NULL,
  confidence TEXT NOT NULL,
  evidence TEXT NOT NULL,
  reason TEXT,
  updated_at TEXT NOT NULL
);
`;

function mapSessionAssetRow(row: RawSessionAssetRow): SessionAssetRow {
  return {
    assetId: row.asset_id,
    sessionId: row.session_id,
    role: row.role as SessionAssetRole,
    relPath: row.rel_path,
    fsPath: row.fs_path,
    originalName: row.original_name,
    maker: row.maker,
    createdAt: row.created_at,
  };
}

export class SessionProvenanceDb {
  readonly db: Database.Database;
  readonly dbPath: string;

  constructor(cacheBaseDir: string, sessionId: string) {
    const { dbPath } = resolveSessionCachePaths(cacheBaseDir, sessionId);
    this.dbPath = dbPath;
    this.db = openSqliteConnection(dbPath);
    this.db.exec(SESSION_DB_SCHEMA_SQL);
  }

  close(): void {
    this.db.close();
  }
}

export function openSessionProvenanceDb(
  cacheBaseDir: string,
  sessionId: string,
): SessionProvenanceDb {
  return new SessionProvenanceDb(cacheBaseDir, sessionId);
}

export function upsertSessionAsset(db: Database.Database, row: SessionAssetRow): void {
  db.prepare(
    `INSERT INTO session_assets (
      asset_id, session_id, role, rel_path, fs_path, original_name, maker, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(asset_id) DO UPDATE SET
      session_id = excluded.session_id,
      role = excluded.role,
      rel_path = excluded.rel_path,
      fs_path = excluded.fs_path,
      original_name = excluded.original_name,
      maker = excluded.maker,
      created_at = excluded.created_at`,
  ).run(
    row.assetId,
    row.sessionId,
    row.role,
    row.relPath,
    normalizePathNfc(row.fsPath),
    row.originalName,
    row.maker,
    row.createdAt,
  );
}

export function listSessionAssets(
  db: Database.Database,
  sessionId?: string,
): SessionAssetRow[] {
  const rows = sessionId
    ? (db
        .prepare('SELECT * FROM session_assets WHERE session_id = ? ORDER BY rel_path ASC')
        .all(sessionId) as RawSessionAssetRow[])
    : (db
        .prepare('SELECT * FROM session_assets ORDER BY rel_path ASC')
        .all() as RawSessionAssetRow[]);
  return rows.map(mapSessionAssetRow);
}

export function getSessionAssetById(
  db: Database.Database,
  assetId: string,
): SessionAssetRow | null {
  const row = db
    .prepare('SELECT * FROM session_assets WHERE asset_id = ?')
    .get(assetId) as RawSessionAssetRow | undefined;
  return row ? mapSessionAssetRow(row) : null;
}

export function clearSessionLinkSource(db: Database.Database, assetId: string): void {
  db.prepare('UPDATE provenance_link SET source_asset_id = NULL WHERE asset_id = ?').run(assetId);
}
