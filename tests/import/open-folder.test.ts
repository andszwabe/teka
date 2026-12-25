import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openableFolder } from '../../src/core/import-session/open-folder';

describe('openableFolder', () => {
  const tmpDirs: string[] = [];

  function tempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-open-folder-'));
    tmpDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('accepts a real directory and echoes its path', () => {
    const dir = tempDir();
    const reply = openableFolder(dir);
    expect(reply).toEqual({ ok: true, fsPath: dir });
  });

  it('refuses a path that does not exist, naming it', () => {
    const dir = tempDir();
    const missing = path.join(dir, 'not-there');
    const reply = openableFolder(missing);
    expect(reply.ok).toBe(false);
    if (reply.ok) return;
    expect(reply.code).toBe('FOLDER_ABSENT');
    expect(reply.message).toContain(missing);
  });

  it('refuses a plain file', () => {
    const dir = tempDir();
    const file = path.join(dir, 'notes.txt');
    fs.writeFileSync(file, 'not a folder\n');
    const reply = openableFolder(file);
    expect(reply.ok).toBe(false);
    if (reply.ok) return;
    expect(reply.code).toBe('FOLDER_ABSENT');
    expect(reply.message).toContain('not a folder');
  });
});
