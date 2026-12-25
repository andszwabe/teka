import path from 'node:path';
import { openSqliteConnection } from '../../db/sqlite-driver';
import { hexToPdq, pdqToHex } from '../../provenance/pdq';

/**
 * Disposable, validity-keyed cache for ingest-tier PDQ measurements. A changed `(size, mtimeMs)`
 * is a miss, so a re-saved file is re-measured instead of trusted. Nothing here is a source of
 * truth: deleting the database is always safe, and hashing a whole archive to answer one question
 * stays forbidden.
 */

export interface PdqCacheEntry {
  pdq: Uint8Array;
  quality: number;
  width: number | null;
  height: number | null;
}

export interface PdqCache {
  get(fsPath: string, size: number, mtimeMs: number): PdqCacheEntry | null;
  set(fsPath: string, size: number, mtimeMs: number, entry: PdqCacheEntry): void;
  close(): void;
}

export function openPdqCache(cacheDir: string): PdqCache {
  const dbPath = path.join(cacheDir, 'pdq-cache.sqlite');
  const db = openSqliteConnection(dbPath);

  db.exec(`
    CREATE TABLE IF NOT EXISTS pdq_entries (
      fs_path TEXT NOT NULL,
      size INTEGER NOT NULL,
      mtime_ms REAL NOT NULL,
      pdq_hex TEXT NOT NULL,
      quality INTEGER NOT NULL,
      width INTEGER,
      height INTEGER,
      PRIMARY KEY (fs_path, size, mtime_ms)
    );
  `);

  const select = db.prepare<[string, number, number], {
    pdq_hex: string;
    quality: number;
    width: number | null;
    height: number | null;
  }>(
    'SELECT pdq_hex, quality, width, height FROM pdq_entries WHERE fs_path = ? AND size = ? AND mtime_ms = ?',
  );

  const upsert = db.prepare(
    `INSERT INTO pdq_entries (fs_path, size, mtime_ms, pdq_hex, quality, width, height)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (fs_path, size, mtime_ms) DO UPDATE SET
       pdq_hex = excluded.pdq_hex,
       quality = excluded.quality,
       width = excluded.width,
       height = excluded.height`,
  );

  const cache: PdqCache = {
    get(fsPath, size, mtimeMs) {
      const row = select.get(fsPath, size, mtimeMs);
      if (!row) return null;
      try {
        return {
          pdq: hexToPdq(row.pdq_hex),
          quality: row.quality,
          width: row.width,
          height: row.height,
        };
      } catch {
        return null;
      }
    },
    set(fsPath, size, mtimeMs, entry) {
      upsert.run(
        fsPath,
        size,
        mtimeMs,
        pdqToHex(entry.pdq),
        entry.quality,
        entry.width,
        entry.height,
      );
    },
    close() {
      db.close();
    },
  };

  return cache;
}
