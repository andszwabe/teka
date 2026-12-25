import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
