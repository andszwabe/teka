import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArchiveWatcher } from '../../src/core/watcher/archive-watcher';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

/**
 * A-P2-6. When the OS cannot watch this many paths the watcher stops and nothing tells the artist: external changes
 * quietly stop appearing and the archive looks up to date. The flag alone was dead code — no caller read it — so the
 * reason it carries is what the top bar now shows.
 */
describe('watcher reports why it stopped', () => {
  let tmpRoot: string;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-watch-');
  });

  afterAll(() => {
    cleanupTempDir(tmpRoot);
  });

  it('reports a healthy watch on a real folder', () => {
    const watcher = new ArchiveWatcher(10);
    watcher.start(tmpRoot, () => undefined);
    expect(watcher.isWatchLimitReached()).toBe(false);
    expect(watcher.getWatchLimitReason()).toBe(null);
    watcher.stop();
  });

  it('reports degraded with a reason when watching cannot start', () => {
    const watcher = new ArchiveWatcher(10);
    watcher.start(path.join(tmpRoot, 'does-not-exist'), () => undefined);
    expect(watcher.isWatchLimitReached()).toBe(true);
    expect(watcher.getWatchLimitReason()).toBe('start-failed');
    watcher.stop();
  });

  it('clears the state when a new watch starts', () => {
    const watcher = new ArchiveWatcher(10);
    watcher.start(path.join(tmpRoot, 'still-missing'), () => undefined);
    expect(watcher.isWatchLimitReached()).toBe(true);
    const real = path.join(tmpRoot, 'real');
    fs.mkdirSync(real, { recursive: true });
    watcher.start(real, () => undefined);
    expect(watcher.isWatchLimitReached()).toBe(false);
    expect(watcher.getWatchLimitReason()).toBe(null);
    watcher.stop();
  });
});

describe('when the watcher reports', () => {
  let emit: (name: string) => void;
  let watcher: ArchiveWatcher;
  let reports: Array<{ at: number; paths: readonly string[] | null | undefined }>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(fs, 'watch').mockImplementation(((
      _root: string,
      _options: object,
      listener: (event: string, name: string) => void,
    ) => {
      emit = (name) => listener('change', name);
      return { on: () => undefined, close: () => undefined };
    }) as unknown as typeof fs.watch);
    reports = [];
    watcher = new ArchiveWatcher();
    const start = performance.now();
    watcher.start('/vault', (paths) => reports.push({ at: performance.now() - start, paths }));
  });

  afterEach(() => {
    watcher.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('once, after a quiet period', () => {
    emit('a.jpg');
    vi.advanceTimersByTime(500);
    emit('b.jpg');
    vi.advanceTimersByTime(749);
    expect(reports).toEqual([]);
    vi.advanceTimersByTime(10_000);
    expect(reports).toEqual([{ at: 1250, paths: ['/vault/a.jpg', '/vault/b.jpg'] }]);
  });

  it('at the latest 5 s after the first change while changes keep coming, and loses none', () => {
    for (let i = 0; i < 60; i += 1) {
      emit(`${i}.jpg`);
      vi.advanceTimersByTime(200);
    }
    vi.advanceTimersByTime(1000);
    expect(reports.length).toBe(3);
    expect(reports[0].at).toBe(5000);
    expect(reports[1].at - reports[0].at).toBeLessThanOrEqual(5200);
    expect(new Set(reports.flatMap((report) => report.paths ?? [])).size).toBe(60);
  });

  it('nothing that was pending when it stopped', () => {
    emit('a.jpg');
    watcher.stop();
    vi.advanceTimersByTime(10_000);
    expect(reports).toEqual([]);
  });
});
