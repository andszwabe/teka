import path from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AppStage } from '../../src/shared/types';

interface ExternalChangeQueue {
  notify: () => void;
  setStage: (nextStage: AppStage) => void;
  clear: () => void;
  hasPending: () => boolean;
}

interface AppModule {
  createExternalChangeQueue: (
    initialStage: AppStage,
    onRescan: () => void | Promise<void>,
  ) => ExternalChangeQueue;
}

const REPO_ROOT = path.resolve(__dirname, '..', '..');

describe('archive external-change queue during ingest (D-13)', () => {
  let server: ViteDevServer;
  let appMod: AppModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as AppModule;
  });

  afterAll(async () => {
    await server?.close();
  });

  it('rescans immediately when in browse or describe', () => {
    const onRescan = vi.fn();
    const queue = appMod.createExternalChangeQueue('browse', onRescan);

    queue.notify();
    expect(onRescan).toHaveBeenCalledTimes(1);
    expect(queue.hasPending()).toBe(false);

    queue.setStage('describe');
    queue.notify();
    expect(onRescan).toHaveBeenCalledTimes(2);
    expect(queue.hasPending()).toBe(false);
  });

  it('queues notifications during ingest and coalesces them into one replay on return to browse', () => {
    const onRescan = vi.fn();
    const queue = appMod.createExternalChangeQueue('ingest', onRescan);

    queue.notify();
    queue.notify();
    queue.notify();
    expect(onRescan).not.toHaveBeenCalled();
    expect(queue.hasPending()).toBe(true);

    queue.setStage('browse');
    expect(onRescan).toHaveBeenCalledTimes(1);
    expect(queue.hasPending()).toBe(false);

    // Changing stage again without new notifications does not replay twice.
    queue.setStage('describe');
    expect(onRescan).toHaveBeenCalledTimes(1);
  });

  it('replays a queued notification when transitioning from ingest to describe', () => {
    const onRescan = vi.fn();
    const queue = appMod.createExternalChangeQueue('browse', onRescan);

    queue.setStage('ingest');
    queue.notify();
    expect(onRescan).not.toHaveBeenCalled();
    expect(queue.hasPending()).toBe(true);

    queue.setStage('describe');
    expect(onRescan).toHaveBeenCalledTimes(1);
    expect(queue.hasPending()).toBe(false);
  });

  it('does not rescan when leaving ingest with nothing queued', () => {
    const onRescan = vi.fn();
    const queue = appMod.createExternalChangeQueue('ingest', onRescan);

    queue.setStage('browse');
    expect(onRescan).not.toHaveBeenCalled();
    expect(queue.hasPending()).toBe(false);
  });

  it('clear() drops pending notifications so stale vault rescans do not replay', () => {
    const onRescan = vi.fn();
    const queue = appMod.createExternalChangeQueue('ingest', onRescan);

    queue.notify();
    expect(queue.hasPending()).toBe(true);

    queue.clear();
    expect(queue.hasPending()).toBe(false);

    queue.setStage('browse');
    expect(onRescan).not.toHaveBeenCalled();
  });

  // How App wires this queue (notify, stage changes, clear on vault switch) is checked on the mounted
  // App in settings-surface.test.ts, which owns the DOM harness.
});
