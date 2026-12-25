import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readJson, writeJsonAtomic } from '../../src/core/import-session/atomic-json';

describe('writeJsonAtomic', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTmpDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-atomic-json-'));
    tmpDirs.push(dir);
    return dir;
  }

  it('creates missing nested parent dirs lazily and skips redundant mkdirSync and readdirSync on subsequent writes', () => {
    const root = makeTmpDir();
    const target = path.join(root, 'nested', 'session', 'record.json');

    const mkdirSpy = vi.spyOn(fs, 'mkdirSync');
    const readdirSpy = vi.spyOn(fs, 'readdirSync');

    writeJsonAtomic(target, { step: 1, label: 'first' });

    expect(mkdirSpy).toHaveBeenCalledTimes(1);
    expect(readdirSpy).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(target, 'utf8')).toBe('{\n  "step": 1,\n  "label": "first"\n}\n');
    expect(readJson<{ step: number; label: string }>(target)).toEqual({
      step: 1,
      label: 'first',
    });

    mkdirSpy.mockClear();
    readdirSpy.mockClear();

    writeJsonAtomic(target, { step: 2, label: 'second' });
    writeJsonAtomic(target, { step: 3, label: 'third' });

    expect(mkdirSpy).not.toHaveBeenCalled();
    expect(readdirSpy).not.toHaveBeenCalled();
    expect(readJson<{ step: number; label: string }>(target)).toEqual({
      step: 3,
      label: 'third',
    });
  });

  it('sweeps pre-existing stale temp files on first write without touching unrelated files', () => {
    const dir = makeTmpDir();
    const target = path.join(dir, 'session.json');
    const staleOne = path.join(dir, 'session.json.tmp-stale-1');
    const staleTwo = path.join(dir, 'session.json.tmp-stale-2');
    const unrelatedTemp = path.join(dir, 'other.json.tmp-keep');
    const sibling = path.join(dir, 'import.json');

    fs.writeFileSync(staleOne, 'stale-1', 'utf8');
    fs.writeFileSync(staleTwo, 'stale-2', 'utf8');
    fs.writeFileSync(unrelatedTemp, 'keep', 'utf8');
    fs.writeFileSync(sibling, '{"ok":true}\n', 'utf8');

    writeJsonAtomic(target, { ok: true });

    expect(fs.readdirSync(dir).sort()).toEqual([
      'import.json',
      'other.json.tmp-keep',
      'session.json',
    ]);
    expect(readJson<{ ok: boolean }>(target)).toEqual({ ok: true });
  });

  it('removes its temp file and preserves the previous record on rename failure, then re-sweeps on next write', () => {
    const dir = makeTmpDir();
    const target = path.join(dir, 'session.json');

    writeJsonAtomic(target, { revision: 1 });
    expect(readJson<{ revision: number }>(target)).toEqual({ revision: 1 });

    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('simulated rename failure');
    });

    expect(() => writeJsonAtomic(target, { revision: 2 })).toThrow('simulated rename failure');
    expect(renameSpy).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(dir)).toEqual(['session.json']);
    expect(readJson<{ revision: number }>(target)).toEqual({ revision: 1 });

    const leftoverStale = path.join(dir, 'session.json.tmp-after-failure');
    fs.writeFileSync(leftoverStale, 'leftover', 'utf8');

    const readdirSpy = vi.spyOn(fs, 'readdirSync');
    writeJsonAtomic(target, { revision: 3 });

    expect(readdirSpy).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(leftoverStale)).toBe(false);
    expect(readJson<{ revision: number }>(target)).toEqual({ revision: 3 });
  });
});
