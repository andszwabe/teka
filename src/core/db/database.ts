import path from 'node:path';
import type Database from 'better-sqlite3';
import type {
  ArchiveFieldSuggestions,
  ArtworkObjectEntry,
  ArtworkSummary,
  AssetRole,
  CanonicalShotVariant,
  DatabaseDiagnostics,
  DualLayerMetadata,
  EventComposition,
  EventKind,
  EventSummary,
  FileRecord,
  ImageRole,
} from '../../shared/types';
import { resolveCreators } from '../../shared/creators';
import { canonicalNameKey } from '../../shared/name-key';
import { personNames } from '../../shared/person-names';
import { normalizeTitleQuery } from '../../shared/title-matcher';
import { normalizeLanguageTagForXmp } from '../../shared/title-languages';

/** P-5 slice 2: bounded-rows coherence counters — what one derived-index rebuild actually touched. */
export interface RebuildStats {
  mode?: 'full' | 'scoped';
  filesScanned: number;
  artworkRowsWritten: number;
  eventRowsWritten: number;
  /** S5B-06: folders holding more than one committed artwork after the rebuild (0 = clean). */
  legacyNameCollisions?: number;
}

/**
 * S5B-06: a legacy folder holding two different works. Read-only — the report is shown, never
 * repaired automatically, and it can never block opening the vault.
 */
export interface CollidingArtworkGroup {
  targetFolder: string;
  invNos: string[];
  titles: string[];
}
import { deriveFileId } from '../identity';
import { findConflictOriginal, isConflictCopy, trustedFiles } from '../identity/conflict-copy';
import {
  parseMediumPartsJson,
  renderMediumParts,
  serializeMediumParts,
} from '../../shared/medium-parts';
import {
  normalizeArtworkTypeValue,
  parseMultiValueString,
  resolveEntryMedia,
  resolveEntryMediumParts,
  resolveEntryTypes,
} from '../../shared/vocabularies';
import { formatDimensionsDisplay } from '../naming/engine';
import {
  driveConflictMarker,
  extractBaseStemNfc,
  extractYearFromRelativePath,
  parseWorkInfoFromPath,
} from '../naming/patterns';
import { toNfc } from '../naming/unicode';
import { classifyMediaFamily, isReadOnlyMasterExtension } from '../scanner/classify';
import { assignMeasuredStackRoles } from '../scanner/stacker';
import type { RetiredShotCover } from '../vault/presentation';
import { reconcileExternalMove } from '../watcher/archive-watcher';
import {
  buildFallbackArtworkDiscriminators,
  createNumberedArtworkLookup,
  deriveEventId,
  deriveFileEventKey,
  eventFieldsFingerprint,
  guessEventFromPath,
  isPermanentEventId,
  normalizeShotVariant,
  parseDimensionsFromRaw,
  resolveArtworkInvNo,
  resolveEventYear,
} from './entity-identity';
import { SCHEMA_SQL, SCHEMA_VERSION } from './schema';
import {
  DamagedDatabaseError,
  openCheckedConnection,
  setAsideDatabase,
  type SetAsideLabel,
} from './sqlite-driver';

interface FileRow {
  file_id: string;
  raw_fs_path: string;
  canonical_nfc_path: string;
  relative_nfc_path: string;
  parent_dir_nfc: string;
  logical_parent_dir_nfc: string;
  file_name_nfc: string;
  extension: string;
  shot_key: string;
  asset_role: AssetRole;
  image_role: ImageRole;
  pixel_width: number | null;
  pixel_height: number | null;
  st_dev: number;
  st_ino: number;
  st_size: number;
  st_mtime_ms: number;
  is_dataless: number;
  image_data_hash: string | null;
  pdq: string | null;
  head_tail_hash: string | null;
  xmp_doc_id: string | null;
  xmp_instance_id: string | null;
  stack_order: number | null;
  metadata_json: string | null;
  indexed_at: number;
}

export interface ArtworkRow {
  artwork_inv_no: string;
  title: string;
  title_key: string | null;
  title_secondary: string | null;
  title_secondary_lang: string | null;
  creator: string | null;
  creators_json: string | null;
  year: string | null;
  dimensions_raw: string | null;
  height_cm: number | null;
  width_cm: number | null;
  depth_cm: number | null;
  medium: string | null;
  media_json: string | null;
  medium_parts_json: string | null;
  artwork_type: string | null;
  types_json: string | null;
  copyright: string | null;
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  } catch {
    return [];
  }
}

export interface EventRow {
  event_id: string;
  title: string;
  kind: string | null;
  composition: string | null;
  year: string | null;
  opening_date: string | null;
  closing_date: string | null;
  venue: string | null;
  city: string | null;
  country: string | null;
  curators_json: string | null;
  text_authors_json: string | null;
  default_folder_path: string | null;
  /** 0 while the event is only guessed from folder and file names. */
  confirmed: number;
}

export interface ArtworkEventRow {
  artwork_inv_no: string;
  event_id: string;
}

export interface FileEventRow {
  file_id: string;
  event_id: string;
}

export interface FileArtworkRow {
  file_id: string;
  artwork_inv_no: string;
  shot_variant: CanonicalShotVariant | null;
  is_primary: number;
}

export interface EventParticipantRow {
  event_id: string;
  person_name: string;
  is_self: number;
}

function rowToFileRecord(row: FileRow): FileRecord {
  const imageRole = row.image_role as ImageRole;
  return {
    fileId: row.file_id,
    rawFsPath: row.raw_fs_path,
    canonicalNfcPath: row.canonical_nfc_path,
    relativeNfcPath: row.relative_nfc_path,
    parentDirNfc: row.parent_dir_nfc,
    logicalParentDirNfc: row.logical_parent_dir_nfc,
    fileNameNfc: row.file_name_nfc,
    extension: row.extension,
    shotKey: row.shot_key,
    assetRole: row.asset_role,
    imageRole,
    mediaFamily: classifyMediaFamily(row.extension, imageRole === 'sidecar'),
    pixelWidth: row.pixel_width ?? null,
    pixelHeight: row.pixel_height ?? null,
    stDev: row.st_dev,
    stIno: row.st_ino,
    stSize: row.st_size,
    stMtimeMs: row.st_mtime_ms,
    isDataless: row.is_dataless === 1,
    imageDataHash: row.image_data_hash,
    pdq: row.pdq,
    headTailHash: row.head_tail_hash,
    xmpDocId: row.xmp_doc_id,
    xmpInstanceId: row.xmp_instance_id,
    stackOrder: row.stack_order ?? null,
    metadataJson: row.metadata_json,
    indexedAt: row.indexed_at,
  };
}

function resolveEffectiveRole(
  scannedRole: AssetRole,
  meta: DualLayerMetadata | null,
): AssetRole {
  if (scannedRole === 'sync_conflict') return 'sync_conflict';
  if (meta) {
    if (meta.assetType === 'view') return 'exhibition_view';
    if (meta.assetType === 'other') return 'other';
    if (meta.artworks.length > 0) return 'work_stack';
  }
  return scannedRole;
}

function parseMetaSafe(rawJson: string | null | undefined): DualLayerMetadata | null {
  if (!rawJson) return null;
  try {
    return JSON.parse(rawJson) as DualLayerMetadata;
  } catch {
    return null;
  }
}

/** Creates the schema in an empty database; false when the database holds any other schema version. */
function createOrMatchIndexSchema(db: Database.Database): boolean {
  return db
    .transaction(() => {
      const tables = (
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
          name: string;
        }>
      ).map((row) => row.name);
      if (tables.length === 0) {
        db.exec(SCHEMA_SQL);
        db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(
          String(SCHEMA_VERSION),
        );
        return true;
      }
      if (!tables.includes('meta')) return false;
      const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
        | { value: string }
        | undefined;
      return row?.value === String(SCHEMA_VERSION);
    })
    .immediate();
}

/** Before schema 19 cover choices lived only in the index; they are the artist's, so they are handed over. */
function readRetiredShotCovers(db: Database.Database): RetiredShotCover[] {
  const table = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'shot_covers'")
    .get();
  if (!table) return [];
  const rows = db
    .prepare(
      `SELECT f.*, c.updated_at AS chosen_at_ms
       FROM shot_covers c JOIN files f ON f.file_id = c.file_id`,
    )
    .all() as Array<FileRow & { chosen_at_ms: number }>;
  if (rows.length === 0) return [];
  const siblingRows = db
    .prepare(
      `SELECT f.* FROM files f
       WHERE f.shot_key IN (
         SELECT f2.shot_key FROM shot_covers c JOIN files f2 ON f2.file_id = c.file_id
       )`,
    )
    .all() as FileRow[];
  const byShotKey = new Map<string, FileRecord[]>();
  for (const row of siblingRows) {
    const file = rowToFileRecord(row);
    const list = byShotKey.get(file.shotKey);
    if (list) list.push(file);
    else byShotKey.set(file.shotKey, [file]);
  }
  return rows.map((row) => {
    const file = rowToFileRecord(row);
    return {
      file,
      chosenAtMs: row.chosen_at_ms,
      shotFiles: byShotKey.get(file.shotKey) ?? [file],
    };
  });
}

/** Before schema 18 the index also held the recovery record, so an old one may describe an unfinished write. */
function hasInterruptedWrite(db: Database.Database): boolean {
  const table = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'batch_tx'")
    .get();
  if (!table) return false;
  return Boolean(db.prepare("SELECT 1 FROM batch_tx WHERE state = 'COMMITTING' LIMIT 1").get());
}

export type KeepRetiredShotCovers = (covers: RetiredShotCover[]) => void;

/**
 * The index is disposable: a damaged one, or one of another schema version, is set aside and an empty
 * one takes its place. The scan that follows every open fills it from the vault's files. An old one
 * that records an unfinished write is set aside as `interrupted`, a name that blocks writing
 * (`OpsDb.assertNoUnresolvedRecord`) until a person has dealt with it.
 */
function openIndex(dbPath: string, keepCovers?: KeepRetiredShotCovers): Database.Database {
  let label: SetAsideLabel;
  try {
    let current = false;
    const db = openCheckedConnection(dbPath, (opened) => {
      current = createOrMatchIndexSchema(opened);
    });
    if (current) return db;
    try {
      label = hasInterruptedWrite(db) ? 'interrupted' : 'old';
    } catch (err) {
      db.close();
      throw err;
    }
    try {
      keepCovers?.(readRetiredShotCovers(db));
    } catch (err) {
      // The vault must still open; the choices stay readable in the index that is set aside below.
      console.warn('[TEKA] Cover choices of the old index were not carried over:', err);
    } finally {
      db.close();
    }
  } catch (err) {
    if (!(err instanceof DamagedDatabaseError)) throw err;
    label = 'corrupt';
  }
  const asidePath = setAsideDatabase(dbPath, label);
  console.warn(`[TEKA] Index rebuilt from the archive's files; the ${label} one is kept at ${asidePath}`);
  return openCheckedConnection(dbPath, createOrMatchIndexSchema);
}

export class CacheDb {
  readonly db: Database.Database;
  readonly dbPath: string;
  readonly cacheDir: string;

  constructor(dbPath: string, cacheDir: string, keepCovers?: KeepRetiredShotCovers) {
    this.dbPath = dbPath;
    this.cacheDir = cacheDir;
    this.db = openIndex(dbPath, keepCovers);
  }

  close(): void {
    this.db.close();
  }

  /**
   * S5B-06: reports artwork folders that already hold more than one work — the legacy state left
   * by the old `seq`-increment merge. It only reads. Renaming or moving anything here would be an
   * automatic repair of someone else's archive; that stays a user decision.
   */
  findCollidingArtworkGroups(): CollidingArtworkGroup[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT
           f.logical_parent_dir_nfc AS target_folder,
           fa.artwork_inv_no AS inv_no,
           a.title AS title
         FROM file_artworks fa
         JOIN files f ON f.file_id = fa.file_id
         JOIN artworks a ON a.artwork_inv_no = fa.artwork_inv_no
         WHERE f.logical_parent_dir_nfc IS NOT NULL AND f.logical_parent_dir_nfc <> ''
         ORDER BY f.logical_parent_dir_nfc ASC, a.title ASC`,
      )
      .all() as Array<{ target_folder: string; inv_no: string; title: string }>;

    const byFolder = new Map<string, CollidingArtworkGroup>();
    for (const row of rows) {
      const key = toNfc(row.target_folder).toLowerCase();
      const group = byFolder.get(key) ?? {
        targetFolder: toNfc(row.target_folder),
        invNos: [],
        titles: [],
      };
      if (!group.invNos.includes(row.inv_no)) group.invNos.push(row.inv_no);
      if (!group.titles.includes(row.title)) group.titles.push(row.title);
      byFolder.set(key, group);
    }

    return [...byFolder.values()].filter((group) => group.invNos.length > 1);
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  getDiagnostics(): DatabaseDiagnostics {
    const journalMode = String(this.db.pragma('journal_mode', { simple: true })).toLowerCase();
    const synchronous = Number(this.db.pragma('synchronous', { simple: true }));
    const tables = (
      this.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);

    return {
      dbPath: this.dbPath,
      cacheDir: this.cacheDir,
      journalMode,
      synchronous,
      tables,
    };
  }

  getAllFiles(): FileRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM files ORDER BY canonical_nfc_path ASC')
      .all() as FileRow[];
    return rows.map(rowToFileRecord);
  }

  getFileById(fileId: string): FileRecord | null {
    const row = this.db.prepare('SELECT * FROM files WHERE file_id = ?').get(fileId) as
      | FileRow
      | undefined;
    return row ? rowToFileRecord(row) : null;
  }

  getFileByCanonicalPath(canonicalNfcPath: string): FileRecord | null {
    const row = this.db
      .prepare('SELECT * FROM files WHERE canonical_nfc_path = ?')
      .get(canonicalNfcPath) as FileRow | undefined;
    return row ? rowToFileRecord(row) : null;
  }

  getFilesByShotKey(shotKey: string): FileRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM files WHERE shot_key = ? ORDER BY canonical_nfc_path ASC')
      .all(shotKey) as FileRow[];
    return rows.map(rowToFileRecord);
  }

  getFilesByEventId(eventId: string): FileRecord[] {
    const rows = this.db
      .prepare(
        `SELECT f.* FROM files f
         JOIN file_events fe ON fe.file_id = f.file_id
         WHERE fe.event_id = ?
         ORDER BY f.canonical_nfc_path ASC`,
      )
      .all(eventId) as FileRow[];
    return rows.map(rowToFileRecord);
  }

  /** The only writer of `files.stack_order`: copies the order held by `.teka/presentation.json`. */
  setStackOrders(orderByFileId: ReadonlyMap<string, number | null>): void {
    const update = this.db.prepare(
      'UPDATE files SET stack_order = @order WHERE file_id = @fileId AND stack_order IS NOT @order',
    );
    this.db.transaction(() => {
      for (const [fileId, order] of orderByFileId) update.run({ fileId, order });
    })();
  }

  /**
   * S5B-08 / S6: replaces one paused session's disposable draft suggestions in one transaction.
   * Values are normalized and keyed exactly like committed archive suggestions, so the pool can
   * deduplicate them by NFC + `normalizeTitleQuery`.
   */
  replaceDraftSuggestions(
    sessionId: string,
    values: Array<{ field: string; value: string }>,
  ): void {
    const now = new Date().toISOString();
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM draft_suggestions WHERE session_id = ?').run(sessionId);
      const insert = this.db.prepare(
        `INSERT INTO draft_suggestions (session_id, field, value_key, value_nfc, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      );
      const seen = new Set<string>();
      for (const item of values) {
        const field = item.field;
        if (!field) continue;
        const valueNfc = item.value.normalize('NFC').replace(/\s+/g, ' ').trim();
        if (!valueNfc) continue;
        const valueKey = normalizeTitleQuery(valueNfc);
        if (!valueKey) continue;
        const dedupeKey = `${field}\0${valueKey}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        insert.run(sessionId, field, valueKey, valueNfc, now);
      }
    });
    tx();
  }

  /** Drops one session's draft suggestions (on commit or abandon). */
  deleteDraftSuggestions(sessionId: string): void {
    this.db.prepare('DELETE FROM draft_suggestions WHERE session_id = ?').run(sessionId);
  }

  /** Empties the disposable draft-suggestions table. */
  clearDraftSuggestions(): void {
    this.db.prepare('DELETE FROM draft_suggestions').run();
  }

  getDraftSuggestionRows(sessionId?: string): Array<{
    session_id: string;
    field: string;
    value_nfc: string;
    value_key: string;
    updated_at: string;
  }> {
    const select = `SELECT session_id, field, value_nfc, value_key, updated_at FROM draft_suggestions`;
    if (sessionId !== undefined) {
      return this.db
        .prepare(`${select} WHERE session_id = ? ORDER BY session_id, field, value_key`)
        .all(sessionId) as Array<{
        session_id: string;
        field: string;
        value_nfc: string;
        value_key: string;
        updated_at: string;
      }>;
    }
    return this.db
      .prepare(`${select} ORDER BY session_id, field, value_key`)
      .all() as Array<{
      session_id: string;
      field: string;
      value_nfc: string;
      value_key: string;
      updated_at: string;
    }>;
  }

  /** Every indexed file inside a folder (and its children), used when an operation moves a whole artwork. */
  getFilesUnderFolder(folderPath: string): FileRecord[] {
    const prefix = folderPath.endsWith('/') ? folderPath : `${folderPath}/`;
    const rows = this.db
      .prepare('SELECT * FROM files WHERE canonical_nfc_path LIKE ? ORDER BY canonical_nfc_path ASC')
      .all(`${prefix}%`) as FileRow[];
    return rows.map(rowToFileRecord);
  }

  getAllArtworkRows(): ArtworkRow[] {
    return this.db.prepare('SELECT * FROM artworks ORDER BY title ASC').all() as ArtworkRow[];
  }

  getAllEventRows(): EventRow[] {
    return this.db
      .prepare('SELECT * FROM events ORDER BY year DESC, title ASC')
      .all() as EventRow[];
  }

  getEventById(eventId: string): EventRow | null {
    const row = this.db.prepare('SELECT * FROM events WHERE event_id = ?').get(eventId) as
      | EventRow
      | undefined;
    return row ?? null;
  }

  /**
   * Events whose current title/year/venue give this key (`deriveEventId`), permanent ids first. An
   * event without a year is also found by the key its photos give, which counts their year folder:
   * otherwise the next photo of the same show would start a second event.
   */
  findEventsByKey(key: string): EventRow[] {
    const givesKey = (row: EventRow): boolean => deriveEventId(row) === key;
    const photosGiveKey = (row: EventRow): boolean =>
      !row.year &&
      isPermanentEventId(row.event_id) &&
      trustedFiles(this.getFilesByEventId(row.event_id)).some(
        (file) => deriveFileEventKey(parseMetaSafe(file.metadataJson), file.relativeNfcPath) === key,
      );
    return this.getAllEventRows()
      .filter((row) => givesKey(row) || photosGiveKey(row))
      .sort(
        (a, b) =>
          Number(isPermanentEventId(b.event_id)) - Number(isPermanentEventId(a.event_id)) ||
          Number(givesKey(b)) - Number(givesKey(a)) ||
          (a.event_id < b.event_id ? -1 : 1),
      );
  }

  /** The event these files are linked to, or null. A permanent id wins over a title/year/venue key. */
  getEventIdForFiles(fileIds: readonly string[]): string | null {
    const ids = (
      this.db
        .prepare(
          `SELECT DISTINCT event_id AS k FROM file_events
           WHERE file_id IN (SELECT value FROM json_each(?)) ORDER BY event_id`,
        )
        .all(JSON.stringify(fileIds)) as Array<{ k: string }>
    ).map((row) => row.k);
    return ids.find((id) => isPermanentEventId(id)) ?? ids[0] ?? null;
  }

  /**
   * S5B-08 / S8: true when another event owns files in this folder or names it as its default
   * folder. Renaming a shared folder would strand the other event's files.
   */
  eventFolderHasOtherEvent(eventId: string, folderPath: string): boolean {
    const fileRow = this.db
      .prepare(
        `SELECT 1 AS hit
         FROM file_events fe
         JOIN files f ON f.file_id = fe.file_id
         WHERE fe.event_id <> ? AND f.logical_parent_dir_nfc = ?
         LIMIT 1`,
      )
      .get(eventId, folderPath) as { hit: number } | undefined;
    if (fileRow) return true;
    const eventRow = this.db
      .prepare(
        `SELECT 1 AS hit
         FROM events
         WHERE event_id <> ? AND default_folder_path = ?
         LIMIT 1`,
      )
      .get(eventId, folderPath) as { hit: number } | undefined;
    return Boolean(eventRow);
  }

  updateEventDefaultFolderPath(eventId: string, folderPath: string): void {
    this.db
      .prepare('UPDATE events SET default_folder_path = ? WHERE event_id = ?')
      .run(folderPath, eventId);
  }

  getAllArtworkEventLinks(): ArtworkEventRow[] {
    return this.db
      .prepare('SELECT artwork_inv_no, event_id FROM artwork_events')
      .all() as ArtworkEventRow[];
  }

  getAllFileEventLinks(): FileEventRow[] {
    return this.db.prepare('SELECT file_id, event_id FROM file_events').all() as FileEventRow[];
  }

  getAllFileArtworkLinks(): FileArtworkRow[] {
    return this.db
      .prepare('SELECT file_id, artwork_inv_no, shot_variant, is_primary FROM file_artworks')
      .all() as FileArtworkRow[];
  }

  getAllEventParticipants(): EventParticipantRow[] {
    return this.db
      .prepare('SELECT event_id, person_name, is_self FROM event_participants ORDER BY person_name ASC')
      .all() as EventParticipantRow[];
  }

  getEventParticipants(eventId: string): EventParticipantRow[] {
    return this.db
      .prepare(
        'SELECT event_id, person_name, is_self FROM event_participants WHERE event_id = ? ORDER BY person_name ASC',
      )
      .all(eventId) as EventParticipantRow[];
  }

  getArchiveSuggestionPool(): ArchiveFieldSuggestions {
    const addUnique = (map: Map<string, string>, val: string | null | undefined) => {
      if (!val) return;
      const clean = val.normalize('NFC').replace(/\s+/g, ' ').trim();
      if (!clean) return;
      const key = normalizeTitleQuery(clean);
      if (key && !map.has(key)) map.set(key, clean);
    };

    const people = new Map<string, string>();
    const venues = new Map<string, string>();
    const cities = new Map<string, string>();
    const countries = new Map<string, string>();
    const curators = new Map<string, string>();
    const photographers = new Map<string, string>();
    const credits = new Map<string, string>();
    const eventNames = new Map<string, string>();
    const mediums = new Map<string, string>();
    const artworkTypes = new Map<string, string>();
    const viewKinds = new Map<string, string>();
    const workTitles = new Map<string, string>();

    const artRows = this.db
      .prepare('SELECT title, creator, creators_json, medium, media_json, artwork_type, types_json FROM artworks')
      .all() as Array<{
      title: string | null;
      creator: string | null;
      creators_json: string | null;
      medium: string | null;
      media_json: string | null;
      artwork_type: string | null;
      types_json: string | null;
    }>;
    for (const a of artRows) {
      addUnique(workTitles, a.title);
      // D-106 / R-02: every creator of a work is a person; the mirror column is the fallback.
      for (const c of parseJsonStringArray(a.creators_json)) addUnique(people, c);
      addUnique(people, a.creator);
      const mediaList = parseJsonStringArray(a.media_json);
      if (mediaList.length > 0) {
        for (const m of mediaList) addUnique(mediums, m);
      } else {
        for (const m of parseMultiValueString(a.medium)) addUnique(mediums, m);
      }
      const typesList = parseJsonStringArray(a.types_json);
      if (typesList.length > 0) {
        for (const t of typesList) addUnique(artworkTypes, normalizeArtworkTypeValue(t));
      } else if (a.artwork_type) {
        addUnique(artworkTypes, normalizeArtworkTypeValue(a.artwork_type));
      }
    }

    const partRows = this.db
      .prepare('SELECT person_name FROM event_participants')
      .all() as Array<{ person_name: string }>;
    for (const p of partRows) {
      addUnique(people, p.person_name);
    }

    const eventRows = this.db
      .prepare('SELECT title, venue, city, country, curators_json, text_authors_json FROM events')
      .all() as Array<{
      title: string;
      venue: string | null;
      city: string | null;
      country: string | null;
      curators_json: string | null;
      text_authors_json: string | null;
    }>;
    for (const e of eventRows) {
      addUnique(eventNames, e.title);
      addUnique(venues, e.venue);
      addUnique(cities, e.city);
      addUnique(countries, e.country);
      for (const name of [
        ...parseJsonStringArray(e.curators_json),
        ...parseJsonStringArray(e.text_authors_json),
      ]) {
        addUnique(curators, name);
        addUnique(people, name);
      }
    }

    const fileMetaRows = this.db
      // The first spelling of a value wins, so conflict copies come last.
      .prepare(
        `SELECT metadata_json FROM files WHERE metadata_json IS NOT NULL
         ORDER BY asset_role = 'sync_conflict', canonical_nfc_path`,
      )
      .all() as Array<{ metadata_json: string }>;
    for (const row of fileMetaRows) {
      let meta: DualLayerMetadata;
      try {
        meta = JSON.parse(row.metadata_json) as DualLayerMetadata;
      } catch {
        continue;
      }
      for (const art of meta.artworks ?? []) {
        addUnique(workTitles, art.title);
        for (const c of resolveCreators(art)) addUnique(people, c);
        for (const m of resolveEntryMedia(art)) addUnique(mediums, m);
        for (const t of resolveEntryTypes(art)) addUnique(artworkTypes, t);
      }
      if (meta.assetType === 'view' && meta.shotVariant) {
        addUnique(viewKinds, meta.shotVariant);
      }
      for (const p of meta.eventParticipants ?? []) {
        addUnique(people, p.name);
      }
      addUnique(venues, meta.venue);
      addUnique(cities, meta.city);
      addUnique(countries, meta.country);
      for (const name of [
        ...personNames(meta.curator),
        ...personNames(meta.exhibitionTextAuthor),
      ]) {
        addUnique(curators, name);
        addUnique(people, name);
      }
      addUnique(curators, meta.pressReleaseAuthor);
      addUnique(people, meta.pressReleaseAuthor);
      addUnique(photographers, meta.photographer);
      addUnique(credits, meta.credit);
      addUnique(eventNames, meta.eventTitle);
    }

    // S5B-08 / S6: draft suggestions from paused sessions. Committed values were added first, so
    // they win; drafts only fill keys not already present. Unknown field names are ignored.
    const poolByField: Record<string, Map<string, string>> = {
      people,
      venues,
      cities,
      countries,
      curators,
      photographers,
      credits,
      eventNames,
      mediums,
      artworkTypes,
      viewKinds,
      workTitles,
      // Suggestion/vocabulary spellings used by the import drafts and `suggestField`.
      person: people,
      venue: venues,
      city: cities,
      country: countries,
      curator: curators,
      photographer: photographers,
      credit: credits,
      eventName: eventNames,
      event_name: eventNames,
      medium: mediums,
      artworkType: artworkTypes,
      artwork_type: artworkTypes,
      viewKind: viewKinds,
      view_kind: viewKinds,
      workTitle: workTitles,
      work_title: workTitles,
    };
    for (const row of this.getDraftSuggestionRows()) {
      const target = poolByField[row.field];
      if (!target) continue;
      addUnique(target, row.value_nfc);
    }

    const sortVals = (m: Map<string, string>) =>
      Array.from(m.values()).sort((a, b) => a.localeCompare(b));

    return {
      people: sortVals(people),
      venues: sortVals(venues),
      cities: sortVals(cities),
      countries: sortVals(countries),
      curators: sortVals(curators),
      photographers: sortVals(photographers),
      credits: sortVals(credits),
      eventNames: sortVals(eventNames),
      mediums: sortVals(mediums),
      artworkTypes: sortVals(artworkTypes),
      viewKinds: sortVals(viewKinds),
      workTitles: sortVals(workTitles),
    };
  }

  /**
   * Synchronizes scanned `files` rows AND derives `artworks`, `events`, `artwork_events`,
   * `file_events`, `artwork_references`, and `virtual_projects` inside ONE atomic WAL transaction
   * so links never drift from the indexed files.
   */
  private reattachReadOnlyMasters(
    records: FileRecord[],
    existingByPath: ReadonlyMap<string, FileRecord>,
    metadataByCanonicalPath?: Map<string, DualLayerMetadata>,
  ): FileRecord[] {
    const working = records.map((r) => ({ ...r }));

    // Phase A: detach read-only masters from filename-pattern grouping
    const readOnlyMasters = working
      .filter((rec) => isReadOnlyMasterExtension(rec.extension))
      .sort((a, b) => a.canonicalNfcPath.localeCompare(b.canonicalNfcPath));
    const byDirAndRel = new Map<string, FileRecord>();
    const byDirAndName = new Map<string, FileRecord>();
    const byDirAndNameLower = new Map<string, FileRecord>();

    for (const rec of readOnlyMasters) {
      const sepIdx = rec.shotKey.indexOf('::');
      const dirPrefix = sepIdx >= 0 ? rec.shotKey.slice(0, sepIdx) : '';
      rec.shotKey = `${dirPrefix}::readonly::${toNfc(rec.fileNameNfc).toLowerCase()}`;
      rec.imageRole = 'master';
      rec.metadataJson = null;

      const relFromLogical = toNfc(
        path.relative(rec.logicalParentDirNfc, rec.canonicalNfcPath).replace(/\\/g, '/'),
      );
      byDirAndRel.set(`${rec.logicalParentDirNfc}\0${relFromLogical}`, rec);
      byDirAndName.set(`${rec.logicalParentDirNfc}\0${toNfc(rec.fileNameNfc)}`, rec);
      byDirAndNameLower.set(`${rec.logicalParentDirNfc}\0${toNfc(rec.fileNameNfc).toLowerCase()}`, rec);
    }

    const effectiveMetaFor = (rec: FileRecord): DualLayerMetadata | null => {
      const fresh = metadataByCanonicalPath?.get(rec.canonicalNfcPath);
      if (fresh) return fresh;
      const prev = existingByPath.get(rec.canonicalNfcPath);
      if (
        prev &&
        prev.stSize === rec.stSize &&
        prev.stMtimeMs === rec.stMtimeMs &&
        (rec.headTailHash === null || prev.headTailHash === rec.headTailHash)
      ) {
        return parseMetaSafe(prev.metadataJson);
      }
      return parseMetaSafe(rec.metadataJson);
    };

    // Phase B: re-attach strictly via XMP-xmpMM:DerivedFromFilePath, never filename patterns
    const attachedShotKeyByMasterPath = new Map<string, string>();
    const metaByCanonPath = new Map<string, DualLayerMetadata | null>();

    // A conflict copy takes a read-only master only when no other file can.
    const recordByPath = new Map(working.map((rec) => [rec.canonicalNfcPath, rec]));
    const claimants = [
      ...working.filter((rec) => !isConflictCopy(rec)),
      ...working.filter((rec) => isConflictCopy(rec)),
    ];
    for (const rec of claimants) {
      if (isReadOnlyMasterExtension(rec.extension)) continue;
      const meta = effectiveMetaFor(rec);
      metaByCanonPath.set(rec.canonicalNfcPath, meta);
      const pointer = meta?.derivedFrom?.filePath?.trim();
      if (!pointer) continue;

      const normPointer = toNfc(pointer).replace(/\\/g, '/');
      const baseName = toNfc(path.posix.basename(normPointer));
      const master =
        byDirAndRel.get(`${rec.logicalParentDirNfc}\0${normPointer}`) ??
        byDirAndName.get(`${rec.logicalParentDirNfc}\0${baseName}`) ??
        byDirAndNameLower.get(`${rec.logicalParentDirNfc}\0${baseName.toLowerCase()}`);
      if (!master) continue;

      const prevShotKey = attachedShotKeyByMasterPath.get(master.canonicalNfcPath);
      if (
        isConflictCopy(rec) &&
        (prevShotKey || findConflictOriginal(rec, (p) => recordByPath.get(p)))
      ) {
        continue;
      }
      if (prevShotKey) {
        rec.shotKey = prevShotKey;
      } else {
        master.shotKey = rec.shotKey;
        attachedShotKeyByMasterPath.set(master.canonicalNfcPath, rec.shotKey);
      }
      master.assetRole = resolveEffectiveRole(master.assetRole, meta);
    }

    // Phase C: re-assign measured imageRole per final shotKey
    const byShotKey = new Map<string, FileRecord[]>();
    const workingByPath = new Map<string, FileRecord>();
    for (const rec of working) {
      workingByPath.set(rec.canonicalNfcPath, rec);
      const group = byShotKey.get(rec.shotKey);
      if (group) group.push(rec);
      else byShotKey.set(rec.shotKey, [rec]);
    }
    for (const group of byShotKey.values()) {
      const candidates = group.map((r) => {
        const resolvedMeta = metaByCanonPath.get(r.canonicalNfcPath);
        return {
          ...r,
          metadataJson: isReadOnlyMasterExtension(r.extension)
            ? null
            : resolvedMeta
              ? JSON.stringify(resolvedMeta)
              : r.metadataJson,
        };
      });
      const assigned = assignMeasuredStackRoles(candidates);
      for (const file of assigned.files) {
        const target = workingByPath.get(file.canonicalNfcPath);
        if (target) {
          target.imageRole = file.imageRole;
        }
      }
    }

    return working;
  }

  /**
   * Makes the index match a scan. `unreadableFolders` (canonical NFC paths) are the folders the scan had to
   * leave out: their rows stay as they are, and no other row is dropped either. A photo missing elsewhere
   * may have been moved into one of them, or the folder itself renamed, so "deleted" cannot be told yet.
   */
  syncScannedFiles(
    scanned: FileRecord[],
    metadataByCanonicalPath?: Map<string, DualLayerMetadata>,
    unreadableFolders: readonly string[] = [],
  ): void {
    const upsertStmt = this.db.prepare(`
      INSERT INTO files (
        file_id, raw_fs_path, canonical_nfc_path, relative_nfc_path,
        parent_dir_nfc, logical_parent_dir_nfc, file_name_nfc, extension,
        shot_key, asset_role, image_role, pixel_width, pixel_height,
        st_dev, st_ino, st_size, st_mtime_ms,
        is_dataless, image_data_hash, pdq, head_tail_hash, xmp_doc_id, xmp_instance_id, metadata_json, indexed_at
      ) VALUES (
        @fileId, @rawFsPath, @canonicalNfcPath, @relativeNfcPath,
        @parentDirNfc, @logicalParentDirNfc, @fileNameNfc, @extension,
        @shotKey, @assetRole, @imageRole, @pixelWidth, @pixelHeight,
        @stDev, @stIno, @stSize, @stMtimeMs,
        @isDataless, @imageDataHash, @pdq, @headTailHash, @xmpDocId, @xmpInstanceId, @metadataJson, @indexedAt
      )
      ON CONFLICT(canonical_nfc_path) DO UPDATE SET
        raw_fs_path = excluded.raw_fs_path,
        relative_nfc_path = excluded.relative_nfc_path,
        parent_dir_nfc = excluded.parent_dir_nfc,
        logical_parent_dir_nfc = excluded.logical_parent_dir_nfc,
        file_name_nfc = excluded.file_name_nfc,
        extension = excluded.extension,
        shot_key = excluded.shot_key,
        asset_role = excluded.asset_role,
        image_role = excluded.image_role,
        pixel_width = COALESCE(excluded.pixel_width, files.pixel_width),
        pixel_height = COALESCE(excluded.pixel_height, files.pixel_height),
        st_dev = excluded.st_dev,
        st_ino = excluded.st_ino,
        st_size = excluded.st_size,
        st_mtime_ms = excluded.st_mtime_ms,
        is_dataless = excluded.is_dataless,
        image_data_hash = COALESCE(excluded.image_data_hash, files.image_data_hash),
        pdq = CASE
          WHEN excluded.image_data_hash IS NULL OR files.image_data_hash IS excluded.image_data_hash
          THEN COALESCE(files.pdq, excluded.pdq)
          ELSE excluded.pdq
        END,
        head_tail_hash = COALESCE(excluded.head_tail_hash, files.head_tail_hash),
        indexed_at = excluded.indexed_at,
        metadata_json = CASE
          WHEN files.st_size = excluded.st_size
            AND files.st_mtime_ms = excluded.st_mtime_ms
            AND (excluded.head_tail_hash IS NULL OR files.head_tail_hash IS excluded.head_tail_hash)
          THEN COALESCE(excluded.metadata_json, files.metadata_json)
          ELSE excluded.metadata_json
        END,
        xmp_doc_id = CASE
          WHEN files.st_size = excluded.st_size
            AND files.st_mtime_ms = excluded.st_mtime_ms
            AND (excluded.head_tail_hash IS NULL OR files.head_tail_hash IS excluded.head_tail_hash)
          THEN COALESCE(excluded.xmp_doc_id, files.xmp_doc_id)
          ELSE excluded.xmp_doc_id
        END,
        xmp_instance_id = CASE
          WHEN files.st_size = excluded.st_size
            AND files.st_mtime_ms = excluded.st_mtime_ms
            AND (excluded.head_tail_hash IS NULL OR files.head_tail_hash IS excluded.head_tail_hash)
          THEN COALESCE(excluded.xmp_instance_id, files.xmp_instance_id)
          ELSE excluded.xmp_instance_id
        END
    `);

    const existingRecords = this.getAllFiles();
    const existingByPath = new Map(existingRecords.map((r) => [r.canonicalNfcPath, r]));
    // Taking part as if scanned unchanged keeps them grouped and ranked with the files that were read.
    const records = [
      ...scanned,
      ...existingRecords.filter((r) =>
        unreadableFolders.some((folder) => r.canonicalNfcPath.startsWith(`${folder}/`)),
      ),
    ];
    const workingRecords = this.reattachReadOnlyMasters(
      records,
      existingByPath,
      metadataByCanonicalPath,
    );
    const seenPaths = new Set(workingRecords.map((r) => r.canonicalNfcPath));
    const disappeared = existingRecords.filter((r) => !seenPaths.has(r.canonicalNfcPath));
    const reconciledOldIds = new Set<string>();

    const updateMovedStmt = this.db.prepare(`
      UPDATE files SET
        raw_fs_path = @rawFsPath,
        canonical_nfc_path = @canonicalNfcPath,
        relative_nfc_path = @relativeNfcPath,
        parent_dir_nfc = @parentDirNfc,
        logical_parent_dir_nfc = @logicalParentDirNfc,
        file_name_nfc = @fileNameNfc,
        extension = @extension,
        shot_key = @shotKey,
        asset_role = @assetRole,
        image_role = @imageRole,
        pixel_width = COALESCE(@pixelWidth, pixel_width),
        pixel_height = COALESCE(@pixelHeight, pixel_height),
        st_dev = @stDev,
        st_ino = @stIno,
        st_size = @stSize,
        st_mtime_ms = @stMtimeMs,
        is_dataless = @isDataless,
        image_data_hash = COALESCE(@imageDataHash, image_data_hash),
        pdq = CASE
          WHEN @imageDataHash IS NULL OR image_data_hash IS @imageDataHash
          THEN COALESCE(pdq, @pdq)
          ELSE @pdq
        END,
        head_tail_hash = COALESCE(@headTailHash, head_tail_hash),
        indexed_at = @indexedAt,
        metadata_json = CASE
          WHEN st_size = @stSize
            AND st_mtime_ms = @stMtimeMs
            AND (@headTailHash IS NULL OR head_tail_hash IS @headTailHash)
          THEN metadata_json
          ELSE @metadataJson
        END,
        xmp_doc_id = CASE
          WHEN st_size = @stSize
            AND st_mtime_ms = @stMtimeMs
            AND (@headTailHash IS NULL OR head_tail_hash IS @headTailHash)
          THEN xmp_doc_id
          ELSE @xmpDocId
        END,
        xmp_instance_id = CASE
          WHEN st_size = @stSize
            AND st_mtime_ms = @stMtimeMs
            AND (@headTailHash IS NULL OR head_tail_hash IS @headTailHash)
          THEN xmp_instance_id
          ELSE @xmpInstanceId
        END
      WHERE file_id = @oldFileId
    `);

    const updateMetadataByPathStmt = this.db.prepare(`
      UPDATE files
      SET metadata_json = ?, xmp_doc_id = ?, xmp_instance_id = ?
      WHERE canonical_nfc_path = ?
    `);

    const deleteFileByIdStmt = this.db.prepare(`DELETE FROM files WHERE file_id = ?`);
    const invNosForFileStmt = this.db.prepare(`
      SELECT DISTINCT artwork_inv_no AS k FROM file_artworks WHERE file_id = ?
      UNION
      SELECT DISTINCT artwork_inv_no AS k FROM artwork_references WHERE file_id = ?
    `);
    const eventIdsForFileStmt = this.db.prepare(
      `SELECT DISTINCT event_id AS k FROM file_events WHERE file_id = ?`,
    );

    /**
     * P-2 / P-12: content-keyed ids must stay UNIQUE across incremental scans and within each
     * batch. Pass 1 keeps existing ids for unchanged content at known paths and reserves them.
     * Pass 2 assigns ids to new or content-replaced rows, checking candidates against BOTH the
     * in-batch assigned set and rows already in the database so earlier-sorting copies can never
     * collide on the primary key.
     */
    const sameContentIdTaken = this.db.prepare(
      `SELECT 1 FROM files WHERE file_id = ? AND canonical_nfc_path <> ? LIMIT 1`,
    );
    const deCollideContentIds = (records: FileRecord[]): void => {
      const assignedIds = new Set<string>();
      const nextOrdinalByKey = new Map<string, number>();
      const deferred: FileRecord[] = [];

      // Pass 1: preserve existing file_id when content hash is unchanged at the same path.
      for (const rec of records) {
        const existing = existingByPath.get(rec.canonicalNfcPath);
        if (existing && (rec.imageDataHash === null || existing.imageDataHash === rec.imageDataHash)) {
          rec.fileId = existing.fileId;
          assignedIds.add(existing.fileId);
        } else {
          deferred.push(rec);
        }
      }

      // Pass 2: assign collision-free ids to new or replaced files.
      for (const rec of deferred) {
        if (!rec.imageDataHash) {
          assignedIds.add(rec.fileId);
          continue;
        }
        const hash = rec.imageDataHash;
        const conflictMarker = driveConflictMarker(rec.fileNameNfc);
        const ordinalKey = `${hash}${conflictMarker ?? ''}`;
        let fileId = rec.fileId;
        while (assignedIds.has(fileId) || sameContentIdTaken.get(fileId, rec.canonicalNfcPath)) {
          const next = (nextOrdinalByKey.get(ordinalKey) ?? 0) + 1;
          nextOrdinalByKey.set(ordinalKey, next);
          fileId = deriveFileId(hash, rec.canonicalNfcPath, next, conflictMarker);
        }
        rec.fileId = fileId;
        assignedIds.add(fileId);
      }
    };

    const runTx = this.db.transaction(() => {
      deCollideContentIds(workingRecords);
      const remainingDisappeared = [...disappeared];
      const upsertedFileIds: string[] = [];
      const prevMetadataById = new Map<string, string | null>(
        existingRecords.map((r) => [r.fileId, r.metadataJson]),
      );
      const extraInvNos: string[] = [];
      const extraEventIds: string[] = [];

      for (const rec of workingRecords) {
        const isReadOnlyMaster = isReadOnlyMasterExtension(rec.extension);
        const freshMeta = isReadOnlyMaster
          ? null
          : (metadataByCanonicalPath?.get(rec.canonicalNfcPath) ?? null);
        const freshMetaJson = isReadOnlyMaster
          ? null
          : freshMeta
            ? JSON.stringify(freshMeta)
            : rec.metadataJson;
        const freshDocId = isReadOnlyMaster
          ? null
          : freshMeta
            ? freshMeta.documentId
            : rec.xmpDocId;
        const freshInstanceId = isReadOnlyMaster
          ? null
          : freshMeta
            ? freshMeta.instanceId
            : rec.xmpInstanceId;

        if (!existingByPath.has(rec.canonicalNfcPath) && remainingDisappeared.length > 0) {
          const match = reconcileExternalMove(
            {
              stDev: rec.stDev,
              stIno: rec.stIno,
              xmpDocId: freshDocId ?? rec.xmpDocId,
              stSize: rec.stSize,
              headTailHash: rec.headTailHash,
              imageDataHash: rec.imageDataHash,
              fileName: rec.canonicalNfcPath.split('/').pop() ?? null,
            },
            remainingDisappeared,
          );
          if (match) {
            reconciledOldIds.add(match.record.fileId);
            const idx = remainingDisappeared.findIndex((d) => d.fileId === match.record.fileId);
            if (idx >= 0) remainingDisappeared.splice(idx, 1);
            const movedMeta = isReadOnlyMaster
              ? null
              : (freshMeta ?? parseMetaSafe(match.record.metadataJson));
            const effectiveMovedRole = resolveEffectiveRole(rec.assetRole, movedMeta);
            upsertedFileIds.push(match.record.fileId);
            updateMovedStmt.run({
              ...rec,
              assetRole: effectiveMovedRole,
              metadataJson: freshMetaJson,
              xmpDocId: freshDocId,
              xmpInstanceId: freshInstanceId,
              pixelWidth: rec.pixelWidth ?? null,
              pixelHeight: rec.pixelHeight ?? null,
              isDataless: rec.isDataless ? 1 : 0,
              imageDataHash: rec.imageDataHash ?? null,
              pdq: rec.pdq ?? null,
              oldFileId: match.record.fileId,
            });
            if (isReadOnlyMaster) {
              updateMetadataByPathStmt.run(null, null, null, rec.canonicalNfcPath);
            } else if (freshMeta) {
              updateMetadataByPathStmt.run(
                JSON.stringify(freshMeta),
                freshMeta.documentId,
                freshMeta.instanceId,
                rec.canonicalNfcPath,
              );
            }
            continue;
          }
        }

        const existing = existingByPath.get(rec.canonicalNfcPath);
        const contentHashChanged = Boolean(
          existing &&
            rec.imageDataHash !== null &&
            existing.imageDataHash !== rec.imageDataHash,
        );

        // A first successful hash over unchanged bytes only re-keys the row. The scanner emits no
        // metadata and the rescan does not re-read an unchanged file, so carry it over here.
        const rekeyed =
          contentHashChanged &&
          existing &&
          !isReadOnlyMaster &&
          !freshMeta &&
          existing.imageDataHash === null &&
          existing.stSize === rec.stSize &&
          existing.stMtimeMs === rec.stMtimeMs &&
          (rec.headTailHash === null || existing.headTailHash === rec.headTailHash)
            ? existing
            : null;

        if (contentHashChanged && existing) {
          // Capture derived keys BEFORE deleting so cascade deletes do not hide the old links
          // from the scoped rebuild.
          for (const row of invNosForFileStmt.all(existing.fileId, existing.fileId) as Array<{
            k: string;
          }>) {
            extraInvNos.push(row.k);
          }
          for (const row of eventIdsForFileStmt.all(existing.fileId) as Array<{ k: string }>) {
            extraEventIds.push(row.k);
          }
          deleteFileByIdStmt.run(existing.fileId);
          upsertedFileIds.push(existing.fileId);
        }

        const existingMeta = isReadOnlyMaster
          ? null
          : contentHashChanged
            ? parseMetaSafe(rec.metadataJson ?? rekeyed?.metadataJson)
            : parseMetaSafe(existing?.metadataJson);
        const effectiveRole = resolveEffectiveRole(rec.assetRole, freshMeta ?? existingMeta);
        upsertedFileIds.push(rec.fileId);
        upsertStmt.run({
          ...rec,
          pdq: contentHashChanged ? (rec.pdq ?? null) : rec.pdq,
          assetRole: effectiveRole,
          metadataJson: freshMetaJson ?? rekeyed?.metadataJson ?? null,
          xmpDocId: freshDocId ?? rekeyed?.xmpDocId ?? null,
          xmpInstanceId: freshInstanceId ?? rekeyed?.xmpInstanceId ?? null,
          pixelWidth: rec.pixelWidth ?? null,
          pixelHeight: rec.pixelHeight ?? null,
          isDataless: rec.isDataless ? 1 : 0,
        });
        if (isReadOnlyMaster) {
          updateMetadataByPathStmt.run(null, null, null, rec.canonicalNfcPath);
        } else if (freshMeta) {
          updateMetadataByPathStmt.run(
            JSON.stringify(freshMeta),
            freshMeta.documentId,
            freshMeta.instanceId,
            rec.canonicalNfcPath,
          );
        }
      }

      const disappearedIds = disappeared
        .filter(
          (oldRec) => unreadableFolders.length === 0 && !reconciledOldIds.has(oldRec.fileId),
        )
        .map((oldRec) => oldRec.fileId);
      for (const oldId of disappearedIds) {
        for (const row of invNosForFileStmt.all(oldId, oldId) as Array<{ k: string }>) {
          extraInvNos.push(row.k);
        }
        for (const row of eventIdsForFileStmt.all(oldId) as Array<{ k: string }>) {
          extraEventIds.push(row.k);
        }
        deleteFileByIdStmt.run(oldId);
      }
      // P-5 slice 2: the scan's neighbourhood — inserted/updated/deleted files and everything
      // sharing their artworks or events.
      this.rebuildDerivedIndexesInTx({
        changedFileIds: [...upsertedFileIds, ...disappearedIds],
        prevMetadataById,
        extraInvNos,
        extraEventIds,
        extraFolders: disappeared.map((oldRec) => oldRec.logicalParentDirNfc),
      });
    });

    runTx();
  }

  updateFileMetadata(
    fileId: string,
    meta: DualLayerMetadata,
    stat?: {
      stSize: number;
      stMtimeMs: number;
      stDev?: number;
      stIno?: number;
      headTailHash?: string | null;
    },
  ): void {
    const metadataJson = JSON.stringify(meta);
    const tx = this.db.transaction(() => {
      const prevMetadataById = new Map<string, string | null>([
        [fileId, this.getFileById(fileId)?.metadataJson ?? null],
      ]);
      if (stat) {
        this.db
          .prepare(
            `UPDATE files
             SET metadata_json = ?, xmp_doc_id = ?, xmp_instance_id = ?,
                 st_size = ?, st_mtime_ms = ?, st_dev = COALESCE(?, st_dev), st_ino = COALESCE(?, st_ino),
                 head_tail_hash = COALESCE(?, head_tail_hash)
             WHERE file_id = ?`,
          )
          .run(
            metadataJson,
            meta.documentId,
            meta.instanceId,
            stat.stSize,
            stat.stMtimeMs,
            stat.stDev ?? null,
            stat.stIno ?? null,
            stat.headTailHash ?? null,
            fileId,
          );
      } else {
        this.db
          .prepare(
            `UPDATE files
             SET metadata_json = ?, xmp_doc_id = ?, xmp_instance_id = ?
             WHERE file_id = ?`,
          )
          .run(metadataJson, meta.documentId, meta.instanceId, fileId);
      }
      this.rebuildDerivedIndexesInTx({ changedFileIds: [fileId], prevMetadataById });
    });
    tx();
  }

  updateFilesMetadataBatch(
    updates: Array<{
      fileId: string;
      meta: DualLayerMetadata;
      stat?: {
        stSize: number;
        stMtimeMs: number;
        stDev?: number;
        stIno?: number;
        headTailHash?: string | null;
      };
    }>,
  ): void {
    if (updates.length === 0) return;
    const stmtWithStat = this.db.prepare(
      `UPDATE files
       SET metadata_json = ?, xmp_doc_id = ?, xmp_instance_id = ?,
           asset_role = COALESCE(?, asset_role),
           st_size = ?, st_mtime_ms = ?, st_dev = COALESCE(?, st_dev), st_ino = COALESCE(?, st_ino),
           head_tail_hash = COALESCE(?, head_tail_hash)
       WHERE file_id = ?`,
    );
    const stmtNoStat = this.db.prepare(
      `UPDATE files
       SET metadata_json = ?, xmp_doc_id = ?, xmp_instance_id = ?,
           asset_role = COALESCE(?, asset_role)
       WHERE file_id = ?`,
    );

    const tx = this.db.transaction(() => {
      const prevById = new Map(updates.map((u) => [u.fileId, this.getFileById(u.fileId)]));
      const prevMetadataById = new Map<string, string | null>(
        updates.map((u) => [u.fileId, prevById.get(u.fileId)?.metadataJson ?? null]),
      );
      for (const u of updates) {
        const metadataJson = JSON.stringify(u.meta);
        // The role follows the saved type at once, as a rescan would conclude.
        const prev = prevById.get(u.fileId);
        const assetRole = prev ? resolveEffectiveRole(prev.assetRole, u.meta) : null;
        if (u.stat) {
          stmtWithStat.run(
            metadataJson,
            u.meta.documentId,
            u.meta.instanceId,
            assetRole,
            u.stat.stSize,
            u.stat.stMtimeMs,
            u.stat.stDev ?? null,
            u.stat.stIno ?? null,
            u.stat.headTailHash ?? null,
            u.fileId,
          );
        } else {
          stmtNoStat.run(
            metadataJson,
            u.meta.documentId,
            u.meta.instanceId,
            assetRole,
            u.fileId,
          );
        }
      }
      this.rebuildDerivedIndexesInTx({
        changedFileIds: updates.map((u) => u.fileId),
        prevMetadataById,
      });
    });
    tx();
  }

  /**
   * Rebuilds all derived relational tables (`artworks`, `events`, `artwork_events`,
   * `file_events`, `file_artworks`, `artwork_references`) purely from `files` inside
   * the caller's active SQLite WAL transaction.
   */
  /**
   * P-5 slice 2: what one mutation dirtied. The walker rebuilds only the neighbourhood of the
   * changed files — the artworks/events they touch plus every file sharing those keys — instead of
   * wiping and re-deriving the whole archive on every save. No scope keeps the full rebuild
   * (open, rescan, migrations).
   */
  private lastRebuildStats: RebuildStats | null = null;

    private rebuildDerivedIndexesInTx(scope?: {
    changedFileIds: readonly string[];
    /** Pre-update metadata of the changed files, for event-change detection (the update itself rewrites the rows). */
    prevMetadataById?: ReadonlyMap<string, string | null>;
    /** Derived artwork keys captured before an in-place content replacement cascade-deleted the old row. */
    extraInvNos?: readonly string[];
    /** Derived event keys captured before an in-place content replacement cascade-deleted the old row. */
    extraEventIds?: readonly string[];
    /** Folders a file was deleted or moved out of: the fallback ids of the works left there may change. */
    extraFolders?: readonly string[];
  }): RebuildStats {
    let artworkRowsWritten = 0;
    let eventRowsWritten = 0;

    const allFiles = this.getAllFiles();
    const allFilesById = new Map(allFiles.map((f) => [f.fileId, f]));
    const fallbackDiscriminators = buildFallbackArtworkDiscriminators(allFiles);
    const numberedArtworksBeside = createNumberedArtworkLookup(allFiles);

    // A photo without an EventID (read-only, cloud-only, added by hand) joins the one event with a
    // permanent id that has the same title/year/venue key, so it does not become a second event. Two
    // ids sharing a key settle nothing: such a photo keeps its key. Read from the files' own metadata,
    // never from `events`, so a scoped and a full rebuild agree.
    // Ids carried by conflict copies are kept apart: only another copy may join them.
    let permanentIdsByKey: Map<string, Set<string>> | null = null;
    let copiedIdsByKey: Map<string, Set<string>> | null = null;
    const permanentIdsForKey = (key: string, includeConflictCopies = false): string[] => {
      if (!permanentIdsByKey || !copiedIdsByKey) {
        permanentIdsByKey = new Map();
        copiedIdsByKey = new Map();
        for (const file of allFiles) {
          if (!file.metadataJson?.includes('"eventId"')) continue;
          let meta: DualLayerMetadata;
          try {
            meta = JSON.parse(file.metadataJson) as DualLayerMetadata;
          } catch {
            continue; // unreadable metadata names no event
          }
          const fileKey = deriveFileEventKey(meta, file.relativeNfcPath);
          if (fileKey === null || !isPermanentEventId(meta.eventId)) continue;
          const idsByKey = isConflictCopy(file) ? copiedIdsByKey : permanentIdsByKey;
          const known = idsByKey.get(fileKey);
          if (known) known.add(meta.eventId);
          else idsByKey.set(fileKey, new Set([meta.eventId]));
        }
      }
      const ids = new Set(permanentIdsByKey.get(key));
      if (includeConflictCopies) for (const id of copiedIdsByKey.get(key) ?? []) ids.add(id);
      return [...ids].sort();
    };
    const eventIdForKey = (key: string): string => {
      const ids = permanentIdsForKey(key);
      return ids.length === 1 ? ids[0] : key;
    };

    /** Conflict copies whose original is still beside them, by file id: they are linked where it is. */
    const originalByCopyId = new Map<string, FileRecord>();
    const fileByPath = new Map(allFiles.map((f) => [f.canonicalNfcPath, f]));
    for (const file of allFiles) {
      const original = findConflictOriginal(file, (p) => fileByPath.get(p));
      if (original) originalByCopyId.set(file.fileId, original);
    }

    const changedIds =
      scope && scope.changedFileIds.length > 0 ? [...new Set(scope.changedFileIds)] : [];
    if (changedIds.length > 0) {
      const changed = new Set(changedIds);
      for (const [copyId, original] of originalByCopyId) {
        if (changed.has(original.fileId) && !changed.has(copyId)) changedIds.push(copyId);
      }
    }
    const changedIdSet = changedIds.length > 0 ? new Set(changedIds) : null;
    const coversAllFiles =
      changedIdSet !== null && allFiles.every((f) => changedIdSet.has(f.fileId));
    const useScopedRebuild = changedIdSet !== null && !coversAllFiles;

    let files: FileRecord[];
    let scopedInvNos: ReadonlySet<string> | null = null;
    let scopedEventIds: ReadonlySet<string> | null = null;
    if (useScopedRebuild) {
      const changedIdsJson = JSON.stringify(changedIds);

      // Artworks the changed files USED to reference + ones their new metadata references.
      const oldInvNos = (
        this.db
          .prepare(
            `SELECT DISTINCT artwork_inv_no AS k FROM file_artworks WHERE file_id IN (SELECT value FROM json_each(?))
             UNION SELECT DISTINCT artwork_inv_no AS k FROM artwork_references WHERE file_id IN (SELECT value FROM json_each(?))`,
          )
          .all(changedIdsJson, changedIdsJson) as Array<{ k: string }>
      ).map((r) => r.k);
      const newInvNos: string[] = [];
      // A changed file can alter the identity of every unnumbered work beside it: its content may be the
      // folder's smallest fallback key, and its inventory number may adopt them.
      const touchedFolders = new Set<string>(scope?.extraFolders ?? []);
      for (const fid of changedIds) {
        const rec = allFilesById.get(fid);
        if (!rec) continue;
        touchedFolders.add(rec.logicalParentDirNfc);
        // An unnumbered file may join a numbered work already beside it: that row is rebuilt too.
        const pushNumberedBeside = (): void => {
          for (const cand of numberedArtworksBeside(fid)) newInvNos.push(cand.invNo);
        };
        if (!rec.metadataJson) {
          if (rec.assetRole === 'work_stack') pushNumberedBeside();
          continue;
        }
        try {
          const meta = JSON.parse(rec.metadataJson) as DualLayerMetadata;
          for (const art of meta.artworks) {
            const inv = art.invNo?.trim() ?? '';
            if (inv) newInvNos.push(inv);
            else pushNumberedBeside();
          }
        } catch {
          /* unreadable metadata contributes no keys */
        }
      }
      if (touchedFolders.size > 0) {
        const derivedInFolders = (
          this.db
            .prepare(
              `SELECT DISTINCT fa.artwork_inv_no AS k
               FROM file_artworks fa
               JOIN files f ON f.file_id = fa.file_id
               WHERE fa.artwork_inv_no LIKE 'DERIVED:%'
                 AND f.logical_parent_dir_nfc IN (SELECT value FROM json_each(?))`,
            )
            .all(JSON.stringify([...touchedFolders])) as Array<{ k: string }>
        ).map((r) => r.k);
        newInvNos.push(...derivedInFolders);
      }
      scopedInvNos = new Set([...oldInvNos, ...newInvNos, ...(scope?.extraInvNos ?? [])]);

      // Events are in scope only when a changed file's event contribution actually changed: the
      // event-deriving fields (title, year, venue, kind, dates, place, curator, participants,
      // text authors) differ from the pre-update metadata, or the file is gone (its contribution
      // must be re-derived from the survivors). A save that leaves every event-deriving field
      // untouched must NOT drag the event's whole neighbourhood into the rebuild.
      const parseMeta = (raw: string | null): DualLayerMetadata | null => {
        if (!raw) return null;
        try {
          return JSON.parse(raw) as DualLayerMetadata;
        } catch {
          return null;
        }
      };
      // Everything the event derivation reads off a file's metadata.
      const eventTuple = (m: DualLayerMetadata | null): string => {
        const fields = eventFieldsFingerprint(m);
        return fields ? `${m?.eventId ?? ''}|${fields}` : '';
      };
      const eventIdsFor = this.db.prepare(
        `SELECT e.event_id AS k, e.title AS t, e.year AS y, e.venue AS v
         FROM file_events fe JOIN events e ON e.event_id = fe.event_id
         WHERE fe.file_id = ?`,
      );
      const oldEventIds: string[] = [];
      const eventTitles: string[] = [];
      for (const fid of changedIds) {
        const rec = allFilesById.get(fid);
        if (!rec) {
          // Deleted file: its old event links need re-derivation from the survivors.
          for (const row of this.db
            .prepare('SELECT DISTINCT event_id AS k FROM file_events WHERE file_id = ?')
            .all(fid) as Array<{ k: string }>) {
            oldEventIds.push(row.k);
          }
          continue;
        }
        const prevMeta = parseMeta(scope?.prevMetadataById?.get(fid) ?? null);
        const nextMeta = parseMeta(rec.metadataJson);
        const prevTuple = eventTuple(prevMeta);
        const nextTuple = eventTuple(nextMeta);
        if (prevTuple === nextTuple && !isConflictCopy(rec)) continue;
        // The event the file was linked to until now, named in its metadata or guessed from its path,
        // must be recomputed without it.
        for (const l of eventIdsFor.all(fid) as Array<{ k: string }>) oldEventIds.push(l.k);
        for (const meta of [prevMeta, nextMeta]) {
          const key = deriveFileEventKey(meta, rec.relativeNfcPath) ?? guessEventFromPath(rec)?.key;
          if (!key) continue;
          oldEventIds.push(key, ...permanentIdsForKey(key, true));
          if (isPermanentEventId(meta?.eventId)) oldEventIds.push(meta.eventId);
        }
        if (nextMeta?.eventTitle?.trim()) eventTitles.push(nextMeta.eventTitle.trim());
      }
      const titleMatched = eventTitles.length
        ? (
            this.db
              .prepare(
                `SELECT DISTINCT event_id AS k FROM events WHERE title IN (SELECT value FROM json_each(?))`,
              )
              .all(JSON.stringify(eventTitles)) as Array<{ k: string }>
          ).map((r) => r.k)
        : [];
      scopedEventIds = new Set([...oldEventIds, ...titleMatched, ...(scope?.extraEventIds ?? [])]);

      // The neighbourhood: every file sharing an in-scope artwork or event, plus the changed files.
      // One flat compound SELECT — SQLite rejects parenthesized compound terms.
      const keySets: string[] = [];
      const keyParams: unknown[] = [];
      if (scopedInvNos.size > 0) {
        const invsJson = JSON.stringify([...scopedInvNos]);
        keySets.push(
          `SELECT DISTINCT file_id AS fid FROM file_artworks WHERE artwork_inv_no IN (SELECT value FROM json_each(?))`,
        );
        keyParams.push(invsJson);
        keySets.push(
          `SELECT DISTINCT file_id AS fid FROM artwork_references WHERE artwork_inv_no IN (SELECT value FROM json_each(?))`,
        );
        keyParams.push(invsJson);
      }
      if (scopedEventIds.size > 0) {
        keySets.push(
          `SELECT DISTINCT file_id AS fid FROM file_events WHERE event_id IN (SELECT value FROM json_each(?))`,
        );
        keyParams.push(JSON.stringify([...scopedEventIds]));
      }
      keySets.push(`SELECT value AS fid FROM json_each(?)`);
      keyParams.push(changedIdsJson);
      keySets.push(
        `SELECT DISTINCT f2.file_id AS fid FROM files f1 JOIN files f2 ON f2.shot_key = f1.shot_key WHERE f1.file_id IN (SELECT value FROM json_each(?))`,
      );
      keyParams.push(changedIdsJson);
      const neighbourhoodIds = (
        this.db
          .prepare(`SELECT DISTINCT fid FROM (${keySets.join(' UNION ')})`)
          .all(...keyParams) as Array<{ fid: string }>
      ).map((r) => r.fid);

      files = neighbourhoodIds
        .map((id) => allFilesById.get(id))
        .filter((f): f is FileRecord => Boolean(f));

      // Scoped deletes: the in-scope keys are rebuilt from the neighbourhood below.
      if (scopedInvNos.size > 0) {
        const invsJson = JSON.stringify([...scopedInvNos]);
        this.db
          .prepare(
            `DELETE FROM artwork_references WHERE artwork_inv_no IN (SELECT value FROM json_each(?))`,
          )
          .run(invsJson);
        this.db
          .prepare(
            `DELETE FROM file_artworks WHERE artwork_inv_no IN (SELECT value FROM json_each(?))`,
          )
          .run(invsJson);
        this.db
          .prepare(
            `DELETE FROM artwork_events WHERE artwork_inv_no IN (SELECT value FROM json_each(?))`,
          )
          .run(invsJson);
        this.db
          .prepare(`DELETE FROM artworks WHERE artwork_inv_no IN (SELECT value FROM json_each(?))`)
          .run(invsJson);
      }
      if (scopedEventIds.size > 0) {
        const evsJson = JSON.stringify([...scopedEventIds]);
        this.db
          .prepare(`DELETE FROM file_events WHERE event_id IN (SELECT value FROM json_each(?))`)
          .run(evsJson);
        this.db
          .prepare(
            `DELETE FROM event_participants WHERE event_id IN (SELECT value FROM json_each(?))`,
          )
          .run(evsJson);
        this.db
          .prepare(`DELETE FROM artwork_events WHERE event_id IN (SELECT value FROM json_each(?))`)
          .run(evsJson);
        this.db
          .prepare(`DELETE FROM events WHERE event_id IN (SELECT value FROM json_each(?))`)
          .run(evsJson);
      }
    } else {
      files = allFiles;
    }

    // Everybody an event's photos name in each role. A scoped rebuild may meet only some photos of an
    // event outside its scope, so both lists start from what the event's row already holds.
    const curatorsByEvent = new Map<string, string[]>();
    const textAuthorsByEvent = new Map<string, Map<string, string>>();
    const eventPeople = this.db.prepare(
      'SELECT curators_json, text_authors_json FROM events WHERE event_id = ?',
    );
    const indexedEventPeople = (eventId: string) =>
      eventPeople.get(eventId) as Pick<EventRow, 'curators_json' | 'text_authors_json'> | undefined;

    const insertArtwork = this.db.prepare(`
      INSERT INTO artworks (
        artwork_inv_no, title, title_key, title_secondary, title_secondary_lang,
        creator, creators_json, year, dimensions_raw,
        height_cm, width_cm, depth_cm, medium, media_json, medium_parts_json,
        artwork_type, types_json, copyright
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(artwork_inv_no) DO UPDATE SET
        title = excluded.title,
        title_key = excluded.title_key,
        title_secondary = excluded.title_secondary,
        title_secondary_lang = excluded.title_secondary_lang,
        creator = COALESCE(excluded.creator, artworks.creator),
        creators_json = COALESCE(excluded.creators_json, artworks.creators_json),
        year = COALESCE(excluded.year, artworks.year),
        dimensions_raw = COALESCE(excluded.dimensions_raw, artworks.dimensions_raw),
        height_cm = COALESCE(excluded.height_cm, artworks.height_cm),
        width_cm = COALESCE(excluded.width_cm, artworks.width_cm),
        depth_cm = COALESCE(excluded.depth_cm, artworks.depth_cm),
        medium = COALESCE(excluded.medium, artworks.medium),
        media_json = COALESCE(excluded.media_json, artworks.media_json),
        medium_parts_json = COALESCE(excluded.medium_parts_json, artworks.medium_parts_json),
        artwork_type = COALESCE(excluded.artwork_type, artworks.artwork_type),
        types_json = COALESCE(excluded.types_json, artworks.types_json),
        copyright = COALESCE(excluded.copyright, artworks.copyright)
    `);

    const insertRef = this.db.prepare(`
      INSERT OR REPLACE INTO artwork_references (artwork_inv_no, file_id, struct_index, ref_role)
      VALUES (?, ?, ?, ?)
    `);

    const insertEvent = this.db.prepare(`
      INSERT INTO events (
        event_id, title, kind, composition, year, opening_date, closing_date,
        venue, city, country, curators_json, default_folder_path
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(event_id) DO UPDATE SET
        confirmed = 1,
        title = excluded.title,
        kind = COALESCE(excluded.kind, events.kind),
        composition = COALESCE(excluded.composition, events.composition),
        year = COALESCE(excluded.year, events.year),
        opening_date = COALESCE(excluded.opening_date, events.opening_date),
        closing_date = COALESCE(excluded.closing_date, events.closing_date),
        venue = COALESCE(excluded.venue, events.venue),
        city = COALESCE(excluded.city, events.city),
        country = COALESCE(excluded.country, events.country),
        curators_json = COALESCE(excluded.curators_json, events.curators_json),
        default_folder_path = COALESCE(events.default_folder_path, excluded.default_folder_path)
    `);

    // A guess adds a missing event and may name its folder; it never changes what the photos say.
    const insertGuessedEvent = this.db.prepare(`
      INSERT INTO events (event_id, title, year, venue, default_folder_path, confirmed)
      VALUES (?, ?, ?, ?, ?, 0)
      ON CONFLICT(event_id) DO UPDATE SET
        default_folder_path = COALESCE(events.default_folder_path, excluded.default_folder_path)
    `);
    const eventExists = this.db.prepare('SELECT 1 FROM events WHERE event_id = ?');
    const artworkExists = this.db.prepare('SELECT 1 FROM artworks WHERE artwork_inv_no = ?');

    const insertArtworkEvent = this.db.prepare(`
      INSERT OR IGNORE INTO artwork_events (artwork_inv_no, event_id) VALUES (?, ?)
    `);

    const insertFileEvent = this.db.prepare(`
      INSERT OR IGNORE INTO file_events (file_id, event_id) VALUES (?, ?)
    `);

    const insertFileArtwork = this.db.prepare(`
      INSERT OR REPLACE INTO file_artworks (file_id, artwork_inv_no, shot_variant, is_primary)
      VALUES (?, ?, ?, ?)
    `);

    const insertEventParticipant = this.db.prepare(`
      INSERT INTO event_participants (event_id, person_name, is_self)
      VALUES (?, ?, ?)
      ON CONFLICT(event_id, person_name) DO UPDATE SET
        is_self = MAX(event_participants.is_self, excluded.is_self)
    `);

    // P-5 slice 2: the full wipe belongs to the full rebuild only; a scoped pass deletes exactly
    // the in-scope keys (done above) and rebuilds them from the neighbourhood.
    if (!scopedInvNos) {
      this.db.exec(`
        DELETE FROM artwork_references;
        DELETE FROM file_artworks;
        DELETE FROM artwork_events;
        DELETE FROM file_events;
        DELETE FROM event_participants;
        DELETE FROM artworks;
        DELETE FROM events;
      `);
    }

    /** `trusted: false` (a conflict copy) adds a missing work but never changes a known one. */
    const registerArtwork = (
      entry: ArtworkObjectEntry,
      fileId: string,
      trusted: boolean,
    ): string => {
      const invNo = resolveArtworkInvNo(
        entry,
        numberedArtworksBeside(fileId),
        fallbackDiscriminators.get(fileId),
      );
      if (!trusted && artworkExists.get(invNo)) return invNo;

      const parsedDims =
        entry.heightCm == null || entry.widthCm == null
          ? parseDimensionsFromRaw(entry.dimensionsRaw)
          : { heightCm: entry.heightCm, widthCm: entry.widthCm, depthCm: entry.depthCm ?? null };

      const mediumParts = resolveEntryMediumParts(entry);
      const renderedMedium = renderMediumParts(mediumParts) || null;
      const mediaList = renderedMedium ? [renderedMedium] : resolveEntryMedia(entry);
      const typesList = resolveEntryTypes(entry);

      const heightCm = entry.heightCm ?? parsedDims.heightCm;
      const widthCm = entry.widthCm ?? parsedDims.widthCm;
      // Depth is preserved for every artwork type (formatting only decides the string shape).
      const depthCm = entry.depthCm ?? parsedDims.depthCm;
      const dimensionsRaw =
        entry.dimensionsRaw ??
        (heightCm != null && widthCm != null
          ? formatDimensionsDisplay(heightCm, widthCm, depthCm)
          : null);

      const primaryMedium = renderedMedium ?? mediaList[0] ?? null;
      const mediaJson = mediaList.length > 0 ? JSON.stringify(mediaList) : null;
      const mediumPartsJson = serializeMediumParts(mediumParts);
      const primaryType = typesList[0] ?? null;
      const typesJson = typesList.length > 0 ? JSON.stringify(typesList) : null;
      const creatorsList = resolveCreators(entry);
      const creatorsJson = creatorsList.length > 0 ? JSON.stringify(creatorsList) : null;

      artworkRowsWritten += 1;
      insertArtwork.run(
        invNo,
        entry.title,
        canonicalNameKey(entry.title),
        entry.titleSecondary?.trim() || null,
        entry.titleSecondary?.trim()
          ? normalizeLanguageTagForXmp(entry.titleSecondaryLang)
          : null,
        creatorsList[0] ?? null,
        creatorsJson,
        entry.year ?? null,
        dimensionsRaw,
        heightCm,
        widthCm,
        depthCm,
        primaryMedium,
        mediaJson,
        mediumPartsJson,
        primaryType,
        typesJson,
        entry.copyright ?? null,
      );

      return invNo;
    };

    // A conflict copy has a shot of its own, shared at most with a camera original only it points to.
    const copyShotKeys = new Set(files.filter((f) => isConflictCopy(f)).map((f) => f.shotKey));
    const isTrusted = (file: FileRecord): boolean => !copyShotKeys.has(file.shotKey);

    /**
     * The event of a conflict copy without an original: one already known by its id or by its title,
     * year and venue; an event of its own only when there is none.
     */
    const eventIdForConflictCopy = (ownId: string | null, key: string): string => {
      const copiedIds = permanentIdsForKey(key, true);
      const known = [ownId, eventIdForKey(key), ...copiedIds].find(
        (id) => id !== null && eventExists.get(id),
      );
      return known ?? ownId ?? (copiedIds.length === 1 ? copiedIds[0] : key);
    };

    // Process tagged files first so explicit AOSourceInvNo & metadata take precedence over heuristics,
    // and conflict copies last, so they only add what no other file has said.
    const orderedFiles = [...files].sort((a, b) => {
      const trustDiff = Number(isTrusted(b)) - Number(isTrusted(a));
      if (trustDiff !== 0) return trustDiff;
      const aHasMeta = a.metadataJson ? 0 : 1;
      const bHasMeta = b.metadataJson ? 0 : 1;
      if (aHasMeta !== bHasMeta) return aHasMeta - bHasMeta;
      return a.canonicalNfcPath.localeCompare(b.canonicalNfcPath);
    });

    const derivedMetaByShotKey = new Map<string, DualLayerMetadata>();

    for (const file of orderedFiles) {
      const trusted = isTrusted(file);
      let meta = parseMetaSafe(file.metadataJson);
      if (meta && meta.derivedFrom?.filePath?.trim() && !derivedMetaByShotKey.has(file.shotKey)) {
        derivedMetaByShotKey.set(file.shotKey, meta);
      }
      if (!meta && isReadOnlyMasterExtension(file.extension)) {
        const linkedMeta = derivedMetaByShotKey.get(file.shotKey) ?? null;
        if (linkedMeta) {
          meta = linkedMeta;
        }
      }

      // A conflict copy that names a work or an event is linked where its original is, whatever it says.
      let source = file;
      const original = originalByCopyId.get(file.fileId);
      if (original && (meta?.eventTitle?.trim() || meta?.artworks.length)) {
        source = original;
        meta = parseMetaSafe(original.metadataJson);
      }

      const relDir = path.posix.dirname(source.relativeNfcPath.replace(/\\/g, '/'));
      const relFolder = relDir === '.' ? '' : relDir;
      const { baseStemNfc } = extractBaseStemNfc(source.fileNameNfc);
      const parsed = parseWorkInfoFromPath(baseStemNfc, relFolder);

      // 1. Event derivation (identity = the photo's EventID, else title + year + venue; never folder_path)
      let fileEventId: string | null = null;
      const eventKey = deriveFileEventKey(meta, source.relativeNfcPath);
      const guessed = eventKey === null ? guessEventFromPath(source) : null;
      if (eventKey !== null && meta) {
        const ownId = isPermanentEventId(meta.eventId) ? meta.eventId : null;
        fileEventId = trusted
          ? (ownId ?? eventIdForKey(eventKey))
          : eventIdForConflictCopy(ownId, eventKey);
      }
      if (fileEventId !== null && !trusted && eventExists.get(fileEventId)) {
        insertFileEvent.run(file.fileId, fileEventId);
      } else if (fileEventId !== null && meta?.eventTitle) {
        // An artwork's folder and year date the work; for an event known by its id they say nothing.
        const derivedYear =
          meta.assetType === 'artwork' &&
          isPermanentEventId(meta.eventId) &&
          !meta.eventYear?.trim()
            ? null
            : resolveEventYear(meta, source.relativeNfcPath);
        const eventCurators = personNames([
          ...(curatorsByEvent.get(fileEventId) ??
            parseJsonStringArray(indexedEventPeople(fileEventId)?.curators_json)),
          ...personNames(meta.curator).map((name) => name.replace(/\s+/g, ' ')),
        ]);
        curatorsByEvent.set(fileEventId, eventCurators);
        eventRowsWritten += 1;
        insertEvent.run(
          fileEventId,
          meta.eventTitle.trim(),
          meta.eventKind ?? null,
          meta.showKind ?? null,
          derivedYear,
          meta.openingDate ?? null,
          meta.closingDate ?? null,
          meta.venue ?? null,
          meta.city ?? null,
          meta.country ?? null,
          eventCurators.length > 0 ? JSON.stringify(eventCurators) : null,
          meta.assetType === 'view' ? source.logicalParentDirNfc : null,
        );
        insertFileEvent.run(file.fileId, fileEventId);
        if (meta.eventParticipants && meta.eventParticipants.length > 0) {
          for (const p of meta.eventParticipants) {
            const cleanName = p.name?.normalize('NFC').replace(/\s+/g, ' ').trim();
            if (!cleanName) continue;
            insertEventParticipant.run(fileEventId, cleanName, p.isSelf ? 1 : 0);
          }
        }
        for (const rawAuthor of [...personNames(meta.exhibitionTextAuthor), meta.pressReleaseAuthor]) {
          const cleanAuthor = rawAuthor?.normalize('NFC').replace(/\s+/g, ' ').trim();
          if (!cleanAuthor) continue;
          const authorKey = normalizeTitleQuery(cleanAuthor);
          if (!authorKey) continue;
          let map = textAuthorsByEvent.get(fileEventId);
          if (!map) {
            map = new Map(
              parseJsonStringArray(indexedEventPeople(fileEventId)?.text_authors_json).map(
                (name) => [normalizeTitleQuery(name), name],
              ),
            );
            textAuthorsByEvent.set(fileEventId, map);
          }
          if (!map.has(authorKey)) map.set(authorKey, cleanAuthor);
        }
      } else if (guessed) {
        fileEventId = eventIdForKey(guessed.key);
        eventRowsWritten += 1;
        insertGuessedEvent.run(
          fileEventId,
          guessed.title,
          guessed.year,
          guessed.venue,
          source.logicalParentDirNfc,
        );
        insertFileEvent.run(file.fileId, fileEventId);
      }

      // 2. Artwork derivation & many-to-many artwork_events + file_artworks links
      if (meta && meta.assetType !== 'other' && meta.artworks.length > 0) {
        const isView = meta.assetType === 'view';
        const shotVariant = normalizeShotVariant(
          isView ? 'view' : 'artwork',
          meta.shotVariant,
          parsed.shotVariant,
        );
        meta.artworks.forEach((art: ArtworkObjectEntry, idx: number) => {
          if ((!art.invNo || !art.invNo.trim()) && (!art.title || !art.title.trim())) return;
          const invNo = registerArtwork(art, source.fileId, trusted);
          insertRef.run(invNo, file.fileId, idx, isView ? 'visible_in_view' : 'primary');
          insertFileArtwork.run(file.fileId, invNo, shotVariant, isView ? 0 : 1);
          if (fileEventId) {
            insertArtworkEvent.run(invNo, fileEventId);
          }
        });
      } else if (source.assetRole === 'work_stack' && parsed.title) {
        const workYear = parsed.year ?? extractYearFromRelativePath(source.relativeNfcPath);
        const dims = parseDimensionsFromRaw(parsed.dimensionsRaw);
        const invNo = registerArtwork(
          {
            invNo: '',
            title: parsed.title,
            creator: null,
            year: workYear,
            medium: null,
            artworkType: null,
            heightCm: dims.heightCm,
            widthCm: dims.widthCm,
            depthCm: dims.depthCm,
            dimensionsRaw: parsed.dimensionsRaw,
            copyright: null,
          },
          source.fileId,
          trusted,
        );
        const shotVariant = normalizeShotVariant('artwork', null, parsed.shotVariant);
        insertRef.run(invNo, file.fileId, 0, 'primary');
        insertFileArtwork.run(file.fileId, invNo, shotVariant, 1);
        if (fileEventId) {
          insertArtworkEvent.run(invNo, fileEventId);
        }
      }
    }

    if (textAuthorsByEvent.size > 0) {
      const updateEventTextAuthors = this.db.prepare(
        'UPDATE events SET text_authors_json = ? WHERE event_id = ?',
      );
      for (const [evId, authorMap] of textAuthorsByEvent.entries()) {
        if (authorMap.size === 0) continue;
        updateEventTextAuthors.run(JSON.stringify(Array.from(authorMap.values())), evId);
      }
    }

    // Keep events.composition synced whenever event_participants rows exist;
    // legacy rows with stored composition and 0 participants remain untouched.
    if (scopedEventIds && scopedEventIds.size > 0) {
      this.db
        .prepare(
          `UPDATE events
           SET composition = CASE
             WHEN (SELECT COUNT(*) FROM event_participants ep WHERE ep.event_id = events.event_id) = 1 THEN 'duo'
             ELSE 'group'
           END
           WHERE EXISTS (SELECT 1 FROM event_participants ep WHERE ep.event_id = events.event_id)
             AND events.event_id IN (SELECT value FROM json_each(?))`,
        )
        .run(JSON.stringify([...scopedEventIds]));
    } else {
      this.db.exec(`
        UPDATE events
        SET composition = CASE
          WHEN (SELECT COUNT(*) FROM event_participants ep WHERE ep.event_id = events.event_id) = 1 THEN 'duo'
          ELSE 'group'
        END
        WHERE EXISTS (SELECT 1 FROM event_participants ep WHERE ep.event_id = events.event_id);
      `);
    }

    this.lastRebuildStats = {
      mode: useScopedRebuild ? 'scoped' : 'full',
      filesScanned: files.length,
      artworkRowsWritten,
      eventRowsWritten,
      // S5B-06: report-only detector, and only on the full pass. A scoped save never re-scans
      // the whole archive just to recount legacy folders.
      ...(useScopedRebuild
        ? {}
        : { legacyNameCollisions: this.findCollidingArtworkGroups().length }),
    };
    return this.lastRebuildStats;
  }

  rebuildDerivedIndexes(): RebuildStats {
    const tx = this.db.transaction(() => this.rebuildDerivedIndexesInTx());
    return tx();
  }

  /**
   * P-5 slice 2: a scoped rebuild for one mutation's neighbourhood. Must run inside the caller's
   * transaction (it shares the walker's prepared statements).
   */
  rebuildDerivedIndexesScoped(
    changedFileIds: readonly string[],
    prevMetadataById?: ReadonlyMap<string, string | null>,
  ): RebuildStats {
    return this.rebuildDerivedIndexesInTx({ changedFileIds, prevMetadataById });
  }

  /** P-5 slice 2: what the most recent derived-index rebuild (any kind) actually touched. */
  getLastRebuildStats(): RebuildStats | null {
    return this.lastRebuildStats;
  }

  linkArtworkToEvent(artworkInvNo: string, eventId: string): void {
    this.db
      .prepare('INSERT OR IGNORE INTO artwork_events (artwork_inv_no, event_id) VALUES (?, ?)')
      .run(artworkInvNo, eventId);
  }

  /**
   * P-23: `artwork_events` is derived strictly from embedded file metadata on rebuild, so a
   * cache-only delete would silently revert on the next rebuild or rescan. Refuse loudly until
   * a metadata-backed unlink flow exists.
   */
  unlinkArtworkFromEvent(_artworkInvNo: string, _eventId: string): boolean {
    throw new Error(
      'Unlinking an artwork from an event is not supported as an index-only operation: event links are derived from embedded file metadata and would revert on rebuild.',
    );
  }

  getReferencingFilesForArtwork(
    artworkInvNo: string,
  ): Array<{ file: FileRecord; structIndex: number; refRole: string }> {
    const rows = this.db
      .prepare(
        `SELECT f.*, r.struct_index, r.ref_role
         FROM artwork_references r
         JOIN files f ON f.file_id = r.file_id
         WHERE r.artwork_inv_no = ?
         ORDER BY f.canonical_nfc_path ASC`,
      )
      .all(artworkInvNo) as Array<FileRow & { struct_index: number; ref_role: string }>;

    return rows.map((row) => ({
      file: rowToFileRecord(row),
      structIndex: row.struct_index,
      refRole: row.ref_role,
    }));
  }

  /** Primary artwork references for a set of files — the typed rename subject's anchor (P-1 / R-01). */
  getPrimaryArtworkRefsForFiles(
    fileIds: readonly string[],
  ): Array<{ artworkInvNo: string; fileId: string }> {
    if (fileIds.length === 0) return [];
    const placeholders = fileIds.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT DISTINCT artwork_inv_no, file_id
         FROM artwork_references
         WHERE ref_role = 'primary' AND file_id IN (${placeholders})`,
      )
      .all(...fileIds) as Array<{ artwork_inv_no: string; file_id: string }>;
    return rows.map((r) => ({ artworkInvNo: r.artwork_inv_no, fileId: r.file_id }));
  }

  getArtworkRow(artworkInvNo: string): ArtworkRow | null {
    const row = this.db
      .prepare('SELECT * FROM artworks WHERE artwork_inv_no = ?')
      .get(artworkInvNo) as ArtworkRow | undefined;
    return row ?? null;
  }

  /** The artwork's rename-relevant facts, camelCase — the typed rename subject consumes them (P-1). */
  getArtworkRenameFacts(artworkInvNo: string): {
    title: string | null;
    year: string | null;
    heightCm: number | null;
    widthCm: number | null;
    depthCm: number | null;
  } | null {
    const row = this.getArtworkRow(artworkInvNo);
    if (!row) return null;
    return {
      title: row.title,
      year: row.year,
      heightCm: row.height_cm,
      widthCm: row.width_cm,
      depthCm: row.depth_cm,
    };
  }

  listIndexedArtworks(): ArtworkSummary[] {
    const rows = this.db
      .prepare(
        `SELECT a.*, COUNT(DISTINCT f.shot_key) AS stack_count,
                MIN(CASE WHEN r.ref_role = 'primary' THEN f.logical_parent_dir_nfc END) AS folder_path
         FROM artworks a
         LEFT JOIN artwork_references r ON r.artwork_inv_no = a.artwork_inv_no
         LEFT JOIN files f ON f.file_id = r.file_id
         GROUP BY a.artwork_inv_no
         ORDER BY a.title ASC`,
      )
      .all() as Array<ArtworkRow & { stack_count: number; folder_path: string | null }>;

    return rows.map((r) => {
      const jsonMedia = parseJsonStringArray(r.media_json);
      const media = jsonMedia.length > 0 ? jsonMedia : parseMultiValueString(r.medium);
      const storedParts = parseMediumPartsJson(r.medium_parts_json);
      const mediumParts =
        storedParts.length > 0 ? storedParts : resolveEntryMediumParts({ medium: r.medium, media });
      const jsonTypes = parseJsonStringArray(r.types_json);
      const artworkTypes =
        jsonTypes.length > 0
          ? jsonTypes.map((t) => normalizeArtworkTypeValue(t))
          : parseMultiValueString(r.artwork_type).map((t) => normalizeArtworkTypeValue(t));
      const creatorsList = parseJsonStringArray(r.creators_json ?? null);
      return {
        artworkInvNo: r.artwork_inv_no,
        title: r.title,
        ...(creatorsList.length > 0 ? { creators: creatorsList } : {}),
        creator: creatorsList[0] ?? r.creator,
        year: r.year,
        dimensionsRaw: r.dimensions_raw,
        heightCm: r.height_cm,
        widthCm: r.width_cm,
        depthCm: r.depth_cm,
        medium: media[0] ?? r.medium,
        media,
        mediumParts,
        artworkType: artworkTypes[0] ?? r.artwork_type,
        artworkTypes,
        copyright: r.copyright,
        stackCount: r.stack_count,
        folderPathNfc: r.folder_path,
      };
    });
  }

  listIndexedEvents(): EventSummary[] {
    const rows = this.db
      .prepare(
        `SELECT e.*,
                (SELECT COUNT(DISTINCT ae.artwork_inv_no) FROM artwork_events ae WHERE ae.event_id = e.event_id) AS artwork_count,
                (SELECT COUNT(DISTINCT f.shot_key) FROM file_events fe JOIN files f ON f.file_id = fe.file_id WHERE fe.event_id = e.event_id AND f.asset_role = 'exhibition_view') AS view_count,
                (SELECT COUNT(DISTINCT fe.file_id) FROM file_events fe WHERE fe.event_id = e.event_id) AS file_count,
                (SELECT COUNT(DISTINCT f.shot_key) FROM file_events fe JOIN files f ON f.file_id = fe.file_id WHERE fe.event_id = e.event_id) AS stack_count
         FROM events e
         ORDER BY e.year DESC, e.title ASC`,
      )
      .all() as Array<
      EventRow & {
        artwork_count: number;
        view_count: number;
        file_count: number;
        stack_count: number;
      }
    >;

    return rows.map((r) => {
      const textAuthors = parseJsonStringArray(r.text_authors_json);
      return {
        eventId: r.event_id,
        title: r.title,
        kind: (r.kind as EventKind | null) ?? null,
        composition: (r.composition as EventComposition | null) ?? null,
        year: r.year,
        openingDate: r.opening_date ?? null,
        closingDate: r.closing_date ?? null,
        venue: r.venue,
        city: r.city,
        country: r.country,
        ...(textAuthors.length > 0 ? { textAuthors } : {}),
        curators: parseJsonStringArray(r.curators_json),
        ...(r.confirmed === 0 ? { unconfirmed: true } : {}),
        defaultFolderPath: r.default_folder_path,
        artworkCount: r.artwork_count,
        viewCount: r.view_count,
        fileCount: r.file_count,
        stackCount: r.stack_count,
        previewFile: null,
      };
    });
  }
}
