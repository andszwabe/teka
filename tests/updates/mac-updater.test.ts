import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createMacAdapter, type MacUpdaterLike } from '../../src/electron/mac-updater';

function setup(timeoutMs = 1000) {
  const native = new EventEmitter();
  const updater = Object.assign(new EventEmitter(), {
    logger: console as unknown,
    autoDownload: true,
    autoInstallOnAppQuit: false,
    allowPrerelease: true,
    allowDowngrade: true,
    disableDifferentialDownload: false,
    checkForUpdates: vi.fn(async () => ({
      isUpdateAvailable: true,
      updateInfo: { version: '0.2.0' },
    })),
    downloadUpdate: vi.fn((): Promise<unknown> => Promise.resolve([])),
    quitAndInstall: vi.fn(),
    setFeedURL: vi.fn(),
  }) satisfies MacUpdaterLike;
  const adapter = createMacAdapter(updater, native, { timeoutMs });
  const listeners = (): number[] => [
    native.listenerCount('update-downloaded'),
    native.listenerCount('error'),
    updater.listenerCount('error'),
    updater.listenerCount('download-progress'),
  ];
  return { native, updater, adapter, listeners };
}

describe('mac updater adapter', () => {
  it('configures a full download that also installs on quit', async () => {
    const { updater, adapter } = setup();
    expect(updater).toMatchObject({
      logger: null,
      autoDownload: false,
      autoInstallOnAppQuit: true,
      allowPrerelease: false,
      allowDowngrade: false,
      disableDifferentialDownload: true,
    });
    await expect(adapter.checkForUpdates()).resolves.toEqual({ version: '0.2.0' });
  });

  it('reads one release through a generic feed', () => {
    const { updater, adapter } = setup();
    const url = 'https://example.invalid/releases/download/v0.2.0/';
    adapter.setFeedUrl(url);
    expect(updater.setFeedURL).toHaveBeenCalledExactlyOnceWith({ provider: 'generic', url });
  });

  it('resolves only on the native update-downloaded event', async () => {
    const { native, updater, adapter, listeners } = setup();
    const before = listeners();
    let done = false;
    const progress: number[] = [];
    const result = adapter.downloadUpdate((percent) => progress.push(percent));
    const download = result.then(() => (done = true));
    updater.emit('download-progress', { percent: 40 });
    updater.emit('update-downloaded', {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(done).toBe(false);
    native.emit('update-downloaded');
    await download;
    await expect(result).resolves.toBeNull();
    expect(progress).toEqual([40]);
    expect(listeners()).toEqual(before);
  });

  it.each(['native error', 'download rejection', 'timeout'])('rejects on %s', async (cause) => {
    const { native, updater, adapter, listeners } = setup(20);
    const before = listeners();
    if (cause === 'download rejection') {
      updater.downloadUpdate.mockImplementation(() => Promise.reject(new Error('sha512')));
    }
    const download = adapter.downloadUpdate(() => undefined);
    if (cause === 'native error') native.emit('error', new Error('signature'));
    await expect(download).rejects.toThrow();
    expect(listeners()).toEqual(before);
    expect(() => native.emit('error', new Error('later'))).not.toThrow();
  });

  it('passes a late native install error to the caller', () => {
    const { native, updater, adapter } = setup();
    const onError = vi.fn();
    adapter.quitAndInstall(() => undefined, onError);
    expect(updater.quitAndInstall).toHaveBeenCalledOnce();
    const error = new Error('ShipIt');
    native.emit('error', error);
    expect(onError).toHaveBeenCalledWith(error);
  });
});
