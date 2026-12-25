import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openSqliteConnection } from '../../src/core/db/sqlite-driver';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

describe('A-P0-1: every SQLite connection waits for a busy lock', () => {
  let tmpRoot = '';
  let dbPath = '';

  beforeEach(() => {
    tmpRoot = createTempDir('teka-busy-timeout-');
    dbPath = path.join(tmpRoot, 'index.sqlite');
  });

  afterEach(() => {
    cleanupTempDir(tmpRoot);
  });

  it('sets busy_timeout to 5000 ms', () => {
    const db = openSqliteConnection(dbPath);
    try {
      expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
    } finally {
      db.close();
    }
    expect(fs.existsSync(dbPath)).toBe(true);
  });
});
