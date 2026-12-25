import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

/**
 * Resolves the right native binding for better-sqlite3 so the same repository works
 * seamlessly under both plain Node (Vitest) and Electron (desktop runtime) without
 * requiring manual rebuild ping-pong.
 */
function resolveNativeBindingPath(): string | undefined {
  const isElectron = Boolean(process.versions.electron);
  const candidates: string[] = [];

  // Walk upward from cwd to locate node_modules/.teka-native
  const bases = [process.cwd(), path.resolve(__dirname, '..', '..', '..')];
  for (const base of bases) {
    const cacheDir = path.join(base, 'node_modules', '.teka-native');
    if (isElectron) {
      candidates.push(path.join(cacheDir, 'better_sqlite3-electron.node'));
    } else {
      candidates.push(
        path.join(cacheDir, `better_sqlite3-node-abi${process.versions.modules}.node`),
      );
    }
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export function openSqliteConnection(dbPath: string): Database.Database {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const nativeBinding = resolveNativeBindingPath();
  const db = nativeBinding ? new Database(dbPath, { nativeBinding }) : new Database(dbPath);
  try {
    db.pragma('journal_mode = WAL');
    // `synchronous=FULL` stays: RT-06 measured its p95 (2.15 ms) below NORMAL's tail (14.7 ms).
    db.pragma('synchronous = FULL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
  } catch (err) {
    db.close(); // a damaged file fails here; it must not stay open while it is set aside
    throw err;
  }
  return db;
}

/** The database file itself is damaged. A busy, full or unreachable disk is not damage. */
export class DamagedDatabaseError extends Error {}

/**
 * Opens a database, proves its pages are readable and runs `prepare` on it. Damage found on the way
 * is reported as {@link DamagedDatabaseError}, with the connection already closed.
 */
export function openCheckedConnection(
  dbPath: string,
  prepare: (db: Database.Database) => void,
): Database.Database {
  let db: Database.Database | null = null;
  try {
    db = openSqliteConnection(dbPath);
    const check = db.pragma('quick_check(1)', { simple: true });
    if (check !== 'ok') throw new DamagedDatabaseError(`${dbPath}: ${String(check)}`);
    prepare(db);
    return db;
  } catch (err) {
    db?.close();
    const code = String((err as { code?: unknown }).code ?? '');
    if (code.startsWith('SQLITE_CORRUPT') || code === 'SQLITE_NOTADB') {
      throw new DamagedDatabaseError(`${dbPath}: ${(err as Error).message}`, { cause: err });
    }
    throw err;
  }
}

/** Why a database was set aside. `interrupted` is an old index that records an unfinished write. */
export type SetAsideLabel = 'corrupt' | 'old' | 'interrupted';

/**
 * Renames a closed database to `<name>-<label>-<timestamp>` beside itself; nothing is deleted. The
 * WAL files move first: one left behind would be replayed into the new database.
 */
export function setAsideDatabase(dbPath: string, label: SetAsideLabel): string {
  const stem = `${dbPath}-${label}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  let asidePath = stem;
  for (let n = 2; fs.existsSync(asidePath); n += 1) asidePath = `${stem}-${n}`;
  for (const suffix of ['-wal', '-shm', '']) {
    if (fs.existsSync(`${dbPath}${suffix}`)) {
      fs.renameSync(`${dbPath}${suffix}`, `${asidePath}${suffix}`);
    }
  }
  return asidePath;
}
