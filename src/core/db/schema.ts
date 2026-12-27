/**
 * The index is never migrated: any other version is set aside and rebuilt from the vault's files, so
 * bump this whenever the schema below, or the meaning of a stored value, changes.
 */
export const SCHEMA_VERSION = 21;

/**
 * S5B-08 / S6: disposable cross-session draft suggestions, rebuilt from paused session records.
 * Never authoritative: committed archive values always win over draft rows.
 */
const DRAFT_SUGGESTIONS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS draft_suggestions (
  session_id TEXT NOT NULL,
  field      TEXT NOT NULL,
  value_key  TEXT NOT NULL,
  value_nfc  TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (session_id, field, value_key)
);
CREATE INDEX IF NOT EXISTS idx_draft_suggestions_field  ON draft_suggestions(field, value_key);
CREATE INDEX IF NOT EXISTS idx_draft_suggestions_session ON draft_suggestions(session_id);
`;

/**
 * Provenance tables (Phase 2A) referencing `files(file_id)`.
 * Stored in the same disposable SQLite WAL cache as the file index.
 */
const PROVENANCE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS provenance_fingerprint (
  asset_id TEXT PRIMARY KEY REFERENCES files(file_id) ON DELETE CASCADE,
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
  asset_id TEXT PRIMARY KEY REFERENCES files(file_id) ON DELETE CASCADE,
  source_asset_id TEXT REFERENCES files(file_id) ON DELETE SET NULL,
  status TEXT NOT NULL,
  method TEXT NOT NULL,
  confidence TEXT NOT NULL,
  evidence TEXT NOT NULL,
  reason TEXT,
  updated_at TEXT NOT NULL
);
`;

/**
 * Disposable SQLite WAL schema.
 * Stored strictly in the OS app data directory (`<app data>/teka/archives/<vaultId>/index.sqlite`, D-113) — never inside the user's archive.
 * Crash-recovery state is not here: see `ops-db.ts`.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS files (
  file_id TEXT PRIMARY KEY,
  raw_fs_path TEXT NOT NULL,
  canonical_nfc_path TEXT NOT NULL UNIQUE,
  relative_nfc_path TEXT NOT NULL,
  parent_dir_nfc TEXT NOT NULL,
  logical_parent_dir_nfc TEXT NOT NULL,
  file_name_nfc TEXT NOT NULL,
  extension TEXT NOT NULL,
  shot_key TEXT NOT NULL,
  asset_role TEXT NOT NULL,
  image_role TEXT NOT NULL,
  pixel_width INTEGER,
  pixel_height INTEGER,
  st_dev INTEGER NOT NULL,
  st_ino INTEGER NOT NULL,
  st_size INTEGER NOT NULL,
  st_mtime_ms INTEGER NOT NULL,
  is_dataless INTEGER NOT NULL DEFAULT 0,
  image_data_hash TEXT,
  pdq TEXT,
  head_tail_hash TEXT,
  xmp_doc_id TEXT,
  xmp_instance_id TEXT,
  -- The shot's display order, copied from .teka/presentation.json (setStackOrders).
  stack_order INTEGER,
  metadata_json TEXT,
  indexed_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_files_parent_dir ON files(parent_dir_nfc);
CREATE INDEX IF NOT EXISTS idx_files_logical_parent ON files(logical_parent_dir_nfc);
CREATE INDEX IF NOT EXISTS idx_files_shot_key ON files(shot_key);
CREATE INDEX IF NOT EXISTS idx_files_asset_role ON files(asset_role);
CREATE INDEX IF NOT EXISTS idx_files_image_role ON files(image_role);
CREATE INDEX IF NOT EXISTS idx_files_dev_ino ON files(st_dev, st_ino);

CREATE TABLE IF NOT EXISTS artworks (
  artwork_inv_no TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  -- S5B-04: canonicalNameKey(title); every title write carries it in the same statement.
  title_key TEXT,
  -- D-143: the display-only second-language title and the BCP-47 tag it is stored under.
  title_secondary TEXT,
  title_secondary_lang TEXT,
  creator TEXT,
  creators_json TEXT,
  year TEXT,
  dimensions_raw TEXT,
  height_cm REAL,
  width_cm REAL,
  depth_cm REAL,
  medium TEXT,
  media_json TEXT,
  medium_parts_json TEXT,
  artwork_type TEXT,
  types_json TEXT,
  copyright TEXT
);

CREATE TABLE IF NOT EXISTS artwork_references (
  artwork_inv_no TEXT NOT NULL,
  file_id TEXT NOT NULL,
  struct_index INTEGER NOT NULL DEFAULT 0,
  ref_role TEXT NOT NULL,
  PRIMARY KEY (artwork_inv_no, file_id, struct_index),
  FOREIGN KEY (file_id) REFERENCES files(file_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_artwork_refs_inv ON artwork_references(artwork_inv_no);
CREATE INDEX IF NOT EXISTS idx_artwork_refs_file ON artwork_references(file_id);

CREATE TABLE IF NOT EXISTS events (
  event_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  kind TEXT,
  composition TEXT,
  year TEXT,
  opening_date TEXT,
  closing_date TEXT,
  venue TEXT,
  city TEXT,
  country TEXT,
  curators_json TEXT,
  text_authors_json TEXT,
  default_folder_path TEXT,
  -- 0: only guessed from folder and file names; no photo names the event yet.
  confirmed INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS event_participants (
  event_id TEXT NOT NULL,
  person_name TEXT NOT NULL,
  is_self INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id, person_name),
  FOREIGN KEY (event_id) REFERENCES events(event_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_event_participants_event ON event_participants(event_id);
CREATE INDEX IF NOT EXISTS idx_event_participants_person ON event_participants(person_name);

CREATE TABLE IF NOT EXISTS artwork_events (
  artwork_inv_no TEXT NOT NULL,
  event_id TEXT NOT NULL,
  PRIMARY KEY (artwork_inv_no, event_id),
  FOREIGN KEY (artwork_inv_no) REFERENCES artworks(artwork_inv_no) ON DELETE CASCADE,
  FOREIGN KEY (event_id) REFERENCES events(event_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_artwork_events_artwork ON artwork_events(artwork_inv_no);
CREATE INDEX IF NOT EXISTS idx_artwork_events_event ON artwork_events(event_id);

CREATE TABLE IF NOT EXISTS file_events (
  file_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  PRIMARY KEY (file_id, event_id),
  FOREIGN KEY (file_id) REFERENCES files(file_id) ON DELETE CASCADE,
  FOREIGN KEY (event_id) REFERENCES events(event_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_file_events_file ON file_events(file_id);
CREATE INDEX IF NOT EXISTS idx_file_events_event ON file_events(event_id);

CREATE TABLE IF NOT EXISTS file_artworks (
  file_id TEXT NOT NULL,
  artwork_inv_no TEXT NOT NULL,
  shot_variant TEXT CHECK (shot_variant IS NULL OR shot_variant IN ('crop', 'wall', 'view', 'detail', 'angle', 'verso')),
  is_primary INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (file_id, artwork_inv_no),
  FOREIGN KEY (file_id) REFERENCES files(file_id) ON DELETE CASCADE,
  FOREIGN KEY (artwork_inv_no) REFERENCES artworks(artwork_inv_no) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_file_artworks_file ON file_artworks(file_id);
CREATE INDEX IF NOT EXISTS idx_file_artworks_artwork ON file_artworks(artwork_inv_no);
${PROVENANCE_SCHEMA_SQL}
${DRAFT_SUGGESTIONS_SCHEMA_SQL}`;
