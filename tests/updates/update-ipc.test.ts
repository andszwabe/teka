import { describe, expect, it, vi } from 'vitest';
import type { TekaApi } from '../../src/shared/ipc';
import { RELEASES_URL, type UpdateState } from '../../src/shared/updates';

declare const window: { teka: TekaApi };

const electronMock = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const listeners = new Map<string, (event: unknown, payload: unknown) => void>();
  return {
    handlers,
    listeners,
    ipcMain: {
      handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
        handlers.set(channel, fn);
      },
    },
    ipcRenderer: {
      invoke: async (channel: string, ...args: unknown[]) => {
        const handler = handlers.get(channel);
        if (!handler) throw new Error(`No IPC handler registered for channel: ${channel}`);
        return await handler({}, ...args);
      },
      on: (channel: string, fn: (event: unknown, payload: unknown) => void) => {
        listeners.set(channel, fn);
      },
      removeListener: (channel: string) => {
        listeners.delete(channel);
      },
    },
    contextBridge: {
      exposeInMainWorld: (key: string, api: unknown) => {
        const globals = globalThis as unknown as { window?: Record<string, unknown> };
        globals.window ??= {};
        globals.window[key] = api;
      },
    },
    shell: { openExternal: vi.fn(async () => undefined) },
  };
});

vi.mock('electron', () => ({
  app: { getSystemLocale: () => 'en-US' },
  ipcMain: electronMock.ipcMain,
  ipcRenderer: electronMock.ipcRenderer,
  contextBridge: electronMock.contextBridge,
  shell: electronMock.shell,
  dialog: {},
}));

import type { ArchiveService } from '../../src/core/archive-service';
import { registerIpcHandlers } from '../../src/electron/ipc-handlers';
import '../../src/electron/preload';
import { UpdateService } from '../../src/electron/update-service';

const UPDATE_CHANNELS = [
  'teka:getUpdateState',
  'teka:checkForUpdates',
  'teka:downloadUpdate',
  'teka:installUpdate',
  'teka:openReleasesPage',
];

function register(): { service: UpdateService; finishSummary: () => void } {
  electronMock.handlers.clear();
  let finishSummary = (): void => undefined;
  const archive = {
    saveAppSettings: (settings: unknown) => settings,
    getSummary: () => new Promise((resolve) => (finishSummary = () => resolve({}))),
  } as unknown as ArchiveService;
  const service = new UpdateService({
    platform: 'linux',
    arch: 'x64',
    isPackaged: false,
    currentVersion: '0.1.22',
    updaterFactory: async () => {
      throw new Error('unused');
    },
    fetch: async () => {
      throw new Error('unused');
    },
    useGitHubReleaseLookup: false,
    sendState: () => undefined,
    closeArchive: async () => undefined,
    setQuitting: () => undefined,
    releaseInstanceLock: () => undefined,
    relaunch: () => undefined,
    exit: () => undefined,
  });
  registerIpcHandlers(archive, () => null, service);
  return { service, finishSummary: () => finishSummary() };
}

describe('update IPC', () => {
  it('registers the update channels only when a service is given', () => {
    register();
    expect(UPDATE_CHANNELS.every((c) => electronMock.handlers.has(c))).toBe(true);
    electronMock.handlers.clear();
    registerIpcHandlers({} as ArchiveService, () => null);
    expect(UPDATE_CHANNELS.some((c) => electronMock.handlers.has(c))).toBe(false);
  });

  it('answers from main state through the preload', async () => {
    register();
    const state = { currentVersion: '0.1.22', mode: 'unsupported', phase: 'idle' };
    await expect(window.teka.getUpdateState()).resolves.toEqual(state);
    await expect(window.teka.checkForUpdates()).resolves.toEqual(state);
    await expect(window.teka.downloadUpdate()).resolves.toEqual(state);
    await expect(window.teka.installUpdate()).resolves.toEqual({ ok: false, reason: 'not-ready' });
  });

  it('opens the releases page without an address, and a release address as given', async () => {
    register();
    electronMock.shell.openExternal.mockClear();
    await window.teka.openReleasesPage();
    const dmg = `${RELEASES_URL}/download/v0.2.0/TEKA-0.2.0-arm64.dmg`;
    await window.teka.openReleasesPage(dmg);
    expect(electronMock.shell.openExternal.mock.calls).toEqual([[RELEASES_URL], [dmg]]);
  });

  it.each([
    'file:///etc/passwd',
    'https://example.com/andszwabe/teka/releases/tag/v0.2.0',
    'https://github.com.example.com/andszwabe/teka/releases/tag/v0.2.0',
    `${RELEASES_URL.replace('https:', 'http:')}/tag/v0.2.0`,
    `${RELEASES_URL}-other/tag/v0.2.0`,
    `${RELEASES_URL}/../../other`,
    `${RELEASES_URL}/%2e%2e/%2e%2e/other`,
    'not a url',
    null,
    { href: `${RELEASES_URL}/tag/v0.2.0` },
  ])('opens nothing for %j', async (url) => {
    register();
    electronMock.shell.openExternal.mockClear();
    await electronMock.ipcRenderer.invoke('teka:openReleasesPage', url);
    expect(electronMock.shell.openExternal).not.toHaveBeenCalled();
  });

  it('counts other calls in flight, but not update calls', async () => {
    const { service, finishSummary } = register();
    await window.teka.getUpdateState();
    await expect(service.calls.waitForIdle(5)).resolves.toBe(true);
    const summary = window.teka.getSummary();
    await expect(service.calls.waitForIdle(5)).resolves.toBe(false);
    finishSummary();
    await summary;
    await expect(service.calls.waitForIdle(5)).resolves.toBe(true);
    service.calls.setBlocked(true);
    await expect(window.teka.getSummary()).rejects.toThrow('restarting');
    await expect(window.teka.getUpdateState()).resolves.toMatchObject({ phase: 'idle' });
  });

  it('tells the service about automatic installation when settings are saved', async () => {
    const { service } = register();
    const changed = vi
      .spyOn(service, 'settingsChanged')
      // Never settles: the save must answer without waiting for a download.
      .mockImplementation(() => new Promise<UpdateState>(() => undefined));
    const save = (patch: Record<string, unknown>) =>
      electronMock.ipcRenderer.invoke('teka:saveAppSettings', patch);

    await save({ installUpdatesAutomatically: true });
    await save({ installUpdatesAutomatically: false });
    await save({});
    expect(changed.mock.calls).toEqual([[true], [false], [false]]);
  });

  it('subscribes to state events and unsubscribes', () => {
    const listener = vi.fn();
    const stop = window.teka.onUpdateState(listener);
    const state: UpdateState = { currentVersion: '0.1.22', mode: 'in-place', phase: 'ready' };
    electronMock.listeners.get('teka:updateState')?.({}, state);
    expect(listener).toHaveBeenCalledWith(state);
    stop();
    expect(electronMock.listeners.has('teka:updateState')).toBe(false);
  });
});
