import path from 'node:path';
import type { ArchiveFieldSuggestions } from '../../shared/types';
import { IMPORT_CONTEXT_FILE, type ImportContext } from '../../shared/import-context';
import { normalizeTitleQuery } from '../../shared/title-matcher';
import type { CacheDb } from '../db/database';
import { readJson } from './atomic-json';
import { scanSessionRecords } from './service';
import type { ImportStage, SessionRecord } from './types';

/**
 * S5B-08 / S7: the paused drafts still worth suggesting. `committed` is already indexed from the
 * vault's files and `abandoned` was discarded by the artist, so neither contributes.
 */
export const ACTIVE_DRAFT_STAGES: ReadonlySet<ImportStage> = new Set<ImportStage>([
  'type',
  'context',
  'source',
  'raws',
  'summary',
  'copy',
  'classify',
  'describe',
  'review',
  'commit',
  'awaiting-edits',
]);

export type DraftSuggestionField = keyof ArchiveFieldSuggestions;

/** One normalized draft value, before `replaceDraftSuggestions` gives it a key and timestamp. */
export interface DraftSuggestion {
  field: DraftSuggestionField;
  value: string;
}

/**
 * Pure mapping from a session record + its `import.json` context to draft suggestions. Only the
 * fields in the S5B-08 mapping table; arrays are flattened, values NFC-normalized with collapsed
 * whitespace, and duplicates within a field collapse by `normalizeTitleQuery`.
 */
export function extractDraftSuggestions(
  record: SessionRecord,
  context: ImportContext | null,
): DraftSuggestion[] {
  const rows: DraftSuggestion[] = [];
  const seen = new Set<string>();

  const add = (field: DraftSuggestionField, raw: unknown): void => {
    if (raw === null || raw === undefined) return;
    const values = Array.isArray(raw) ? raw : [raw];
    for (const item of values) {
      if (typeof item !== 'string') continue;
      const value = item.normalize('NFC').replace(/\s+/g, ' ').trim();
      if (!value) continue;
      const valueKey = normalizeTitleQuery(value);
      if (!valueKey) continue;
      const dedupeKey = `${field}\0${valueKey}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      rows.push({ field, value });
    }
  };

  if (context) {
    add('people', context.withArtists);
    add('people', context.artistName);
    add('venues', context.venue);
    add('venues', context.hostGalleries);
    add('cities', context.city);
    add('countries', context.country);
    add('curators', context.curator);
    add('curators', context.exhibitionTextAuthor);
    add('photographers', context.photographer);
    add('credits', context.credit);
    add('eventNames', context.eventName);
    add('mediums', context.defaultMedium);
  }

  const shots = record.shots ?? {};
  for (const shot of Object.values(shots)) {
    const describe = (shot?.describe ?? {}) as Record<string, unknown>;
    add('venues', describe.venue);
    add('curators', describe.curator);
    add('credits', describe.credit);
    add('eventNames', describe.eventName);
    add('mediums', describe.medium);
    add('artworkTypes', describe.artworkType);
    add('viewKinds', describe.viewKind);
    add('workTitles', describe.workTitle);
  }

  return rows;
}

function readImportContext(sessionDir: string): ImportContext | null {
  try {
    const value = readJson<unknown>(path.join(sessionDir, IMPORT_CONTEXT_FILE));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as ImportContext;
  } catch {
    // A missing or unparseable import.json is null; the record still yields its shot drafts.
    return null;
  }
}

/**
 * Clear-and-rebuild every paused session's disposable draft suggestions in one transaction.
 * Returns the number of active sessions synced.
 */
export function syncDraftSuggestions(importsRoot: string, db: CacheDb): number {
  const { records } = scanSessionRecords(importsRoot);
  const pending: Array<{ sessionId: string; rows: DraftSuggestion[] }> = [];

  for (const entry of records) {
    const value = entry.value;
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const candidate = value as Partial<SessionRecord>;
    if (candidate.schemaVersion !== 2) continue;
    if (typeof candidate.id !== 'string' || !candidate.id) continue;
    if (
      typeof candidate.stage !== 'string' ||
      !ACTIVE_DRAFT_STAGES.has(candidate.stage as ImportStage)
    ) {
      continue;
    }
    const record = candidate as SessionRecord;
    const sessionDir = path.join(
      importsRoot,
      typeof record.folderName === 'string' && record.folderName
        ? record.folderName
        : path.basename(path.dirname(entry.filePath)),
    );
    pending.push({
      sessionId: record.id,
      rows: extractDraftSuggestions(record, readImportContext(sessionDir)),
    });
  }

  const rebuild = db.db.transaction(() => {
    db.clearDraftSuggestions();
    for (const item of pending) {
      db.replaceDraftSuggestions(item.sessionId, item.rows);
    }
  });
  rebuild();

  return pending.length;
}
