import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CacheDb } from '../../src/core/db/database';
import { resolveArchiveCachePaths } from '../../src/core/db/paths';
import { SCHEMA_VERSION } from '../../src/core/db/schema';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

/**
 * S5B-08 / S6: schema 17 adds the disposable `draft_suggestions` table and the suggestion pool
 * unions committed archive values with paused-session drafts, deduplicated by NFC + normalized key.
 */

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) cleanupTempDir(dir);
});

function makePaths(prefix: string) {
  const root = createTempDir(prefix);
  tempDirs.push(root);
  const archiveDir = path.join(root, 'archive');
  const cacheDir = path.join(root, 'cache');
  fs.mkdirSync(archiveDir, { recursive: true });
  const paths = resolveArchiveCachePaths(cacheDir, archiveDir);
  fs.mkdirSync(paths.archiveCacheDir, { recursive: true });
  return paths;
}

describe('S5B-08 / S6: draft_suggestions schema and suggestion pool', () => {
  it('a fresh database reports the current schema_version and has draft_suggestions', () => {
    const paths = makePaths('teka-draft-fresh-');
    const db = new CacheDb(paths.dbPath, paths.archiveCacheDir);
    try {
      expect(db.getMeta('schema_version')).toBe(String(SCHEMA_VERSION));
      expect(db.getDiagnostics().tables).toContain('draft_suggestions');
      const columns = (
        db.db.prepare('PRAGMA table_info(draft_suggestions)').all() as Array<{ name: string }>
      ).map((c) => c.name);
      expect(columns).toEqual(['session_id', 'field', 'value_key', 'value_nfc', 'updated_at']);
    } finally {
      db.close();
    }
  });

  it('replaceDraftSuggestions twice for one session replaces rows without duplicates or stale keys', () => {
    const paths = makePaths('teka-draft-replace-');
    const db = new CacheDb(paths.dbPath, paths.archiveCacheDir);
    try {
      db.replaceDraftSuggestions('session-a', [
        { field: 'venues', value: '  Galeria   A ' },
        { field: 'venues', value: 'galeria a' },
        { field: 'venues', value: '   ' },
        { field: 'people', value: 'Anna Nowak' },
      ]);
      const first = db.getDraftSuggestionRows('session-a');
      expect(first).toHaveLength(2);
      expect(first.map((r) => `${r.field}:${r.value_nfc}:${r.value_key}`)).toEqual([
        'people:Anna Nowak:anna nowak',
        'venues:Galeria A:galeria a',
      ]);
      for (const row of first) {
        expect(Number.isNaN(Date.parse(row.updated_at))).toBe(false);
      }

      db.replaceDraftSuggestions('session-a', [
        { field: 'venues', value: 'Galeria B' },
      ]);
      const second = db.getDraftSuggestionRows('session-a');
      expect(second).toHaveLength(1);
      expect(second[0]).toMatchObject({
        session_id: 'session-a',
        field: 'venues',
        value_nfc: 'Galeria B',
        value_key: 'galeria b',
      });
      expect(db.getDraftSuggestionRows().map((r) => r.value_nfc)).toEqual(['Galeria B']);
    } finally {
      db.close();
    }
  });

  it('keeps two sessions separate; deleting one leaves the other; clearing empties all', () => {
    const paths = makePaths('teka-draft-sessions-');
    const db = new CacheDb(paths.dbPath, paths.archiveCacheDir);
    try {
      db.replaceDraftSuggestions('session-a', [
        { field: 'venues', value: 'Galeria A' },
        { field: 'cities', value: 'Warszawa' },
      ]);
      db.replaceDraftSuggestions('session-b', [
        { field: 'venues', value: 'Galeria B' },
        { field: 'people', value: 'Zofia Lis' },
      ]);

      expect(db.getDraftSuggestionRows()).toHaveLength(4);
      expect(db.getDraftSuggestionRows('session-a')).toHaveLength(2);
      expect(db.getDraftSuggestionRows('session-b')).toHaveLength(2);

      db.deleteDraftSuggestions('session-a');
      expect(db.getDraftSuggestionRows('session-a')).toEqual([]);
      expect(db.getDraftSuggestionRows('session-b')).toHaveLength(2);
      expect(db.getDraftSuggestionRows().map((r) => r.session_id)).toEqual([
        'session-b',
        'session-b',
      ]);

      db.clearDraftSuggestions();
      expect(db.getDraftSuggestionRows()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('the pool unions drafts: committed wins, cross-session duplicates collapse, unknown fields are ignored', () => {
    const paths = makePaths('teka-draft-pool-');
    const db = new CacheDb(paths.dbPath, paths.archiveCacheDir);
    try {
      db.db
        .prepare(
          `INSERT INTO artworks (artwork_inv_no, title, title_key, creator, year)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run('TK-26-POOL', 'Committed Work', 'committed-work', 'Marcel Broodthaers', '2026');
      db.db
        .prepare(
          `INSERT INTO events (event_id, title, venue, city, country, curators_json)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'committed-show',
          'Committed Show',
          'Galeria Turnau',
          'Warszawa',
          'Polska',
          JSON.stringify(['Marek Nowak', 'Zofia Lis']),
        );

      db.replaceDraftSuggestions('draft-1', [
        // Same normalized key as the committed venue: committed value must win.
        { field: 'venues', value: 'galeria  turnau' },
        // Distinct draft venue; session 2 repeats it with different spacing/case.
        { field: 'venues', value: 'Galeria Draft' },
        // NFC composed; session 2 uses NFD-decomposed + lower case + extra spaces.
        { field: 'people', value: 'J\u00f3zef Kowalski' },
        { field: 'workTitles', value: 'Draft Work' },
        { field: 'cities', value: 'Kraków' },
        { field: 'countries', value: 'Polska' },
        { field: 'curators', value: 'Ewa Kowal' },
        { field: 'photographers', value: 'Jan Kowalski' },
        { field: 'credits', value: 'Fot. Jan Kowalski' },
        { field: 'eventNames', value: 'Draft Show' },
        { field: 'mediums', value: 'oil on canvas' },
        { field: 'artworkTypes', value: 'Painting' },
        { field: 'viewKinds', value: 'install' },
        { field: 'not_a_pool_field', value: 'Ignored Value' },
      ]);
      db.replaceDraftSuggestions('draft-2', [
        { field: 'venues', value: '  GALERIA   DRAFT ' },
        { field: 'people', value: '  jo\u0301zef   kowalski ' },
        { field: 'work_title', value: 'Alias Work' },
      ]);

      const pool = db.getArchiveSuggestionPool();

      // Committed value wins over the identical draft value.
      expect(pool.venues).toEqual(['Galeria Draft', 'Galeria Turnau']);
      // Drafts from two sessions differing only by case/spacing/NFC collapse to one entry.
      expect(pool.people).toEqual([
        'J\u00f3zef Kowalski',
        'Marcel Broodthaers',
        'Marek Nowak',
        'Zofia Lis',
      ]);
      expect(pool.cities).toEqual(['Kraków', 'Warszawa']);
      expect(pool.countries).toEqual(['Polska']);
      expect(pool.curators).toEqual(['Ewa Kowal', 'Marek Nowak', 'Zofia Lis']);
      expect(pool.photographers).toEqual(['Jan Kowalski']);
      expect(pool.credits).toEqual(['Fot. Jan Kowalski']);
      expect(pool.eventNames).toEqual(['Committed Show', 'Draft Show']);
      expect(pool.mediums).toEqual(['oil on canvas']);
      expect(pool.artworkTypes).toEqual(['Painting']);
      expect(pool.viewKinds).toEqual(['install']);
      expect(pool.workTitles).toEqual(['Alias Work', 'Committed Work', 'Draft Work']);
      expect(JSON.stringify(pool)).not.toContain('Ignored Value');
    } finally {
      db.close();
    }
  });
});
