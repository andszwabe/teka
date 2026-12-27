import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACKUP_SUFFIX,
  updateFiles,
  UpdateService,
  type AppImageAdapter,
  type UpdateServiceDeps,
} from '../../src/electron/update-service';
import { RELEASES_API_URL, RELEASES_URL, type UpdateState } from '../../src/shared/updates';

let dir: string;
let appImage: string;
let steps: string[];
let states: UpdateState[];

beforeEach(() => {
  dir = fs.mkdtempSync('/tmp/teka-update-');
  appImage = path.join(dir, 'TEKA-x86_64.AppImage');
  fs.writeFileSync(appImage, 'old', { mode: 0o755 });
  steps = [];
  states = [];
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function fakeUpdater(patch: Partial<AppImageAdapter> = {}): AppImageAdapter {
  return {
    setFeedUrl: vi.fn(),
    checkForUpdates: vi.fn(async () => ({ version: '0.2.0' })),
    downloadUpdate: vi.fn(async (onProgress: (percent: number) => void) => {
      onProgress(50);
      return null;
    }),
    quitAndInstall: vi.fn(() => {
      steps.push('quitAndInstall');
    }),
    ...patch,
  };
}

/** The real file operations on the temporary folder, recorded in the order they run. */
const recordedFiles: typeof updateFiles = {
  ...updateFiles,
  isWritableDir: async (target) => {
    steps.push('writable');
    return updateFiles.isWritableDir(target);
  },
  backup: async (target) => {
    steps.push('backup');
    return updateFiles.backup(target);
  },
};

function makeService(
  updater: AppImageAdapter = fakeUpdater(),
  patch: Partial<UpdateServiceDeps> = {},
): UpdateService {
  return new UpdateService({
    platform: 'linux',
    arch: 'x64',
    isPackaged: true,
    appImage,
    appDir: path.dirname(appImage),
    execPath: appImage,
    currentVersion: '0.1.22',
    updaterFactory: async () => updater,
    fetch: async () => {
      throw new Error('offline');
    },
    // The feed the build was made with; the release-list lookup is tested on its own.
    useGitHubReleaseLookup: false,
    sendState: (state) => states.push(state),
    closeArchive: async () => {
      steps.push('close');
    },
    setQuitting: (quitting) => {
      steps.push(`quitting:${quitting}`);
    },
    releaseInstanceLock: () => {
      steps.push('releaseLock');
    },
    relaunch: (execPath) => {
      steps.push(`relaunch:${execPath}`);
    },
    exit: () => {
      steps.push('exit');
    },
    files: recordedFiles,
    idleWaitMs: 20,
    ...patch,
  });
}

async function readyService(
  updater?: AppImageAdapter,
  patch?: Partial<UpdateServiceDeps>,
): Promise<UpdateService> {
  const service = makeService(updater, patch);
  await service.check();
  await service.download();
  return service;
}

/** Holds one IPC call open until the returned function is called. */
function holdCall(service: UpdateService): () => Promise<void> {
  let release = (): void => undefined;
  const call = service.calls.run(() => new Promise<void>((resolve) => (release = resolve)));
  return async () => {
    release();
    await call;
  };
}

describe('startup', () => {
  const failing = async (): Promise<never> => {
    throw new Error('sha512 mismatch');
  };

  it.each([
    ['disabled', false, {}],
    ['unpackaged', true, { isPackaged: false }],
    ['unsupported', true, { appImage: undefined }],
  ])('does nothing when %s', async (_label, enabled, patch) => {
    const updater = fakeUpdater();
    await makeService(updater, patch).runStartup({ check: enabled, auto: enabled });
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(states).toEqual([]);
  });

  it('checks without downloading when only the check is on', async () => {
    const updater = fakeUpdater();
    const service = makeService(updater);
    await service.runStartup({ check: true, auto: false });
    expect(service.getState()).toMatchObject({ phase: 'available', version: '0.2.0' });
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
  });

  it('checks and downloads when automatic, even with the check off', async () => {
    const updater = fakeUpdater();
    const service = makeService(updater);
    await service.runStartup({ check: false, auto: true });
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(service.getState().phase).toBe('ready');
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('returns to available silently on a failed download, and the next start retries', async () => {
    const downloadUpdate = vi
      .fn<AppImageAdapter['downloadUpdate']>(async () => null)
      .mockImplementationOnce(failing);
    const updater = fakeUpdater({ downloadUpdate });
    const first = makeService(updater);
    await first.runStartup({ check: true, auto: true });
    expect(first.getState()).toMatchObject({ phase: 'available', version: '0.2.0' });
    expect(states.some((s) => s.phase === 'error' || s.error)).toBe(false);

    const next = makeService(updater);
    await next.runStartup({ check: true, auto: true });
    expect(next.getState().phase).toBe('ready');
    expect(downloadUpdate).toHaveBeenCalledTimes(2);
  });

  it('still reports a manual download that fails after an automatic one', async () => {
    const service = makeService(fakeUpdater({ downloadUpdate: failing }));
    await service.runStartup({ check: true, auto: true });
    await service.check();
    expect(await service.download()).toMatchObject({
      phase: 'error',
      error: "Couldn't download the update.",
    });
  });

  it('downloads an available update once the setting is turned on, only once', async () => {
    const updater = fakeUpdater();
    const service = makeService(updater);
    await service.check();
    expect((await service.settingsChanged(false)).phase).toBe('available');
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    await Promise.all([service.settingsChanged(true), service.settingsChanged(true)]);
    expect(service.getState().phase).toBe('ready');
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it('stays silent on failure, while a manual check says so', async () => {
    const service = makeService(
      fakeUpdater({
        checkForUpdates: async () => {
          throw new Error('offline');
        },
      }),
    );
    await service.runStartup({ check: true, auto: true });
    expect(service.getState()).toMatchObject({ phase: 'idle' });
    expect(service.getState().error).toBeUndefined();
    await service.check();
    expect(service.getState()).toMatchObject({
      phase: 'error',
      error: "Couldn't check for updates.",
    });
  });

  it('shares a running check and lets a manual request surface its failure', async () => {
    let fail = (): void => undefined;
    const checkForUpdates = vi.fn(
      () =>
        new Promise<null>((_resolve, reject) => {
          fail = () => reject(new Error('offline'));
        }),
    );
    const service = makeService(fakeUpdater({ checkForUpdates }));
    const startup = service.runStartup({ check: true, auto: true });
    const manual = service.check();
    await vi.waitFor(() => expect(checkForUpdates).toHaveBeenCalledTimes(1));
    fail();
    await startup;
    expect((await manual).phase).toBe('error');
  });
});

describe('check and download', () => {
  it('uses the release check on macOS without the update marker and never downloads',async () => {
    const service = makeService(fakeUpdater(), {
      platform: 'darwin',
      arch: 'arm64',
      appImage: undefined,
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => [{ tag_name: 'v0.2.0', assets: [{ name: 'TEKA-0.2.0-arm64.dmg' }] }],
      }),
    });
    await service.check();
    expect(service.getState()).toMatchObject({ mode: 'download-page', phase: 'available' });
    expect((await service.download()).phase).toBe('available');
    expect(await service.install()).toEqual({ ok: false, reason: 'not-ready' });
  });

  const page = `${RELEASES_URL}/tag/v0.2.0`;
  const dmg = `${RELEASES_URL}/download/v0.2.0/TEKA-0.2.0-arm64.dmg`;

  it.each<[string, string | undefined, string | undefined, string | undefined]>([
    ['the disk image', dmg, page, dmg],
    ['else the release page', undefined, page, page],
    ['else nothing', undefined, undefined, undefined],
  ])('offers %s to a download-page build', async (_label, asset, html, expected) => {
    const service = makeService(fakeUpdater(), {
      platform: 'darwin',
      arch: 'arm64',
      appImage: undefined,
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => [
          {
            tag_name: 'v0.2.0',
            html_url: html,
            assets: [{ name: 'TEKA-0.2.0-arm64.dmg', browser_download_url: asset }],
          },
        ],
      }),
    });
    expect((await service.check()).downloadUrl).toBe(expected);
  });

  it('reports progress and ends ready without installing', async () => {
    const updater = fakeUpdater();
    const service = await readyService(updater);
    expect(states.some((s) => s.phase === 'downloading' && s.percent === 50)).toBe(true);
    expect(service.getState().phase).toBe('ready');
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('reports a failed download', async () => {
    const service = await readyService(
      fakeUpdater({
        downloadUpdate: async () => {
          throw new Error('sha512 mismatch');
        },
      }),
    );
    expect(service.getState()).toMatchObject({
      phase: 'error',
      error: "Couldn't download the update.",
    });
  });
});

describe('release-list lookup', () => {
  const linuxRelease = (tag: string) => ({
    tag_name: tag,
    assets: [{ name: 'latest-linux.yml' }, { name: 'TEKA-x86_64.AppImage' }],
  });
  const listing = (releases: unknown) =>
    vi.fn<UpdateServiceDeps['fetch']>(async () => ({
      ok: true,
      status: 200,
      json: async () => releases,
    }));
  const lookup = (
    updater: AppImageAdapter,
    fetch: UpdateServiceDeps['fetch'] = listing([linuxRelease('v0.2.0')]),
  ): UpdateService => makeService(updater, { useGitHubReleaseLookup: true, fetch });

  it('points the updater at the chosen release before asking it', async () => {
    const calls: string[] = [];
    const updater = fakeUpdater({
      setFeedUrl: (url) => calls.push(url),
      checkForUpdates: async () => {
        calls.push('check');
        return { version: '0.2.0' };
      },
    });
    const service = lookup(updater);
    expect(await service.check()).toMatchObject({ phase: 'available', version: '0.2.0' });
    expect(calls).toEqual([`${RELEASES_URL}/download/v0.2.0/`, 'check']);
    expect(service.getState().downloadUrl).toBeUndefined();
    expect((await service.download()).phase).toBe('ready');
  });

  it('is up to date, without loading the updater, when no release fits', async () => {
    const updaterFactory = vi.fn(async () => fakeUpdater());
    const service = makeService(undefined, {
      useGitHubReleaseLookup: true,
      updaterFactory,
      fetch: listing([{ tag_name: 'v0.2.0', assets: [{ name: 'latest-mac.yml' }] }]),
    });
    expect((await service.check()).phase).toBe('up-to-date');
    expect(updaterFactory).not.toHaveBeenCalled();
  });

  it.each<[string, { version: string } | null]>([
    ['another version', { version: '0.3.0' }],
    ['no version', null],
  ])('refuses an updater that answers with %s', async (_label, answer) => {
    const updater = fakeUpdater({ checkForUpdates: vi.fn(async () => answer) });
    const service = lookup(updater);
    await service.runStartup({ check: true, auto: true });
    expect(service.getState()).toMatchObject({ phase: 'idle' });
    expect(service.getState().error).toBeUndefined();
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(await service.check()).toMatchObject({
      phase: 'error',
      error: "Couldn't check for updates.",
    });
    expect(states.some((s) => s.phase === 'available')).toBe(false);
  });

  it('fails silently at startup and aloud by hand when the lookup fails', async () => {
    const updater = fakeUpdater();
    const service = lookup(updater, async () => ({ ok: false, status: 403, json: async () => [] }));
    await service.runStartup({ check: true, auto: true });
    expect(service.getState()).toMatchObject({ phase: 'idle' });
    expect(service.getState().error).toBeUndefined();
    expect((await service.check()).phase).toBe('error');
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it("leaves a local build's check to its own feed", async () => {
    const updater = fakeUpdater();
    const fetch = listing([]);
    const service = makeService(updater, { useGitHubReleaseLookup: false, fetch });
    expect(await service.check()).toMatchObject({ phase: 'available', version: '0.2.0' });
    expect(fetch).not.toHaveBeenCalled();
    expect(updater.setFeedUrl).not.toHaveBeenCalled();
  });

  it.each([true, false])('asks the release list for the download page (%s)', async (flag) => {
    const updaterFactory = vi.fn(async () => fakeUpdater());
    const fetch = listing([
      linuxRelease('v0.3.0'),
      { tag_name: 'v0.2.0', assets: [{ name: 'TEKA-0.2.0-arm64.dmg' }] },
    ]);
    const service = makeService(undefined, {
      platform: 'darwin',
      arch: 'arm64',
      appImage: undefined,
      useGitHubReleaseLookup: flag,
      updaterFactory,
      fetch,
    });
    expect(await service.check()).toMatchObject({
      mode: 'download-page',
      phase: 'available',
      version: '0.2.0',
    });
    expect(fetch).toHaveBeenCalledWith(RELEASES_API_URL, expect.anything());
    expect(updaterFactory).not.toHaveBeenCalled();
  });
});

describe('install', () => {
  it('runs in the required order and ignores a second request', async () => {
    const service = await readyService(undefined, {});
    const waitForIdle = service.calls.waitForIdle.bind(service.calls);
    vi.spyOn(service.calls, 'waitForIdle').mockImplementation((ms) => {
      steps.push('idle');
      return waitForIdle(ms);
    });
    const [first, second] = await Promise.all([service.install(), service.install()]);
    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: false, reason: 'busy' });
    expect(steps).toEqual([
      'writable',
      'idle',
      'backup',
      'close',
      'quitting:true',
      'releaseLock',
      'quitAndInstall',
    ]);
    // The process is on its way out: still no second install.
    expect(await service.install()).toEqual({ ok: false, reason: 'busy' });
    await expect(service.calls.run(() => 1)).rejects.toThrow('restarting');
    expect(fs.readFileSync(`${appImage}${BACKUP_SUFFIX}`, 'utf8')).toBe('old');
  });

  it('waits for a call in flight that finishes in time', async () => {
    const service = await readyService(undefined, { idleWaitMs: 1000 });
    const release = holdCall(service);
    const install = service.install();
    await release();
    expect(await install).toEqual({ ok: true });
  });

  it('refuses while busy, with no side effects', async () => {
    const service = await readyService();
    const release = holdCall(service);
    expect(await service.install()).toEqual({ ok: false, reason: 'busy' });
    expect(steps).toEqual(['writable']);
    expect(service.getState().phase).toBe('ready');
    await expect(service.calls.run(() => 1)).resolves.toBe(1);
    await release();
    expect(await service.install()).toEqual({ ok: true });
  });

  it('refuses when the folder is not writable', async () => {
    const service = await readyService(undefined, {
      files: { ...recordedFiles, isWritableDir: async () => false },
    });
    expect(await service.install()).toEqual({ ok: false, reason: 'not-writable' });
    expect(steps).toEqual([]);
    expect(service.getState().phase).toBe('ready');
    expect(fs.existsSync(`${appImage}${BACKUP_SUFFIX}`)).toBe(false);
  });

  it('restores the previous AppImage and restarts it when the replacement fails', async () => {
    const service = await readyService(
      fakeUpdater({
        quitAndInstall: () => {
          fs.unlinkSync(appImage);
          throw new Error('mv failed');
        },
      }),
    );
    expect(await service.install()).toEqual({ ok: false, reason: 'error' });
    expect(fs.readFileSync(appImage, 'utf8')).toBe('old');
    expect(fs.existsSync(`${appImage}${BACKUP_SUFFIX}`)).toBe(false);
    expect(steps.slice(-4)).toEqual([
      'quitting:false',
      'releaseLock',
      `relaunch:${appImage}`,
      'exit',
    ]);
    expect(service.getState()).toMatchObject({
      phase: 'error',
      error: "Couldn't install the update.",
    });
  });

  it('moves the backup beside a renamed AppImage', async () => {
    const renamed = path.join(dir, 'TEKA-0.2.0.AppImage');
    const service = await readyService(
      fakeUpdater({
        quitAndInstall: (onFileRenamed) => {
          fs.unlinkSync(appImage);
          fs.writeFileSync(renamed, 'new');
          onFileRenamed(renamed);
        },
      }),
    );
    expect(await service.install()).toEqual({ ok: true });
    expect(fs.readFileSync(`${renamed}${BACKUP_SUFFIX}`, 'utf8')).toBe('old');
  });
});

describe('macOS in-place install', () => {
  function macPatch(): Partial<UpdateServiceDeps> {
    const contents = path.join(dir, 'TEKA.app', 'Contents');
    fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
    fs.mkdirSync(path.join(contents, 'Resources'), { recursive: true });
    fs.writeFileSync(path.join(contents, 'Resources', 'mac-updates-enabled'), '');
    return {
      platform: 'darwin',
      arch: 'arm64',
      appImage: undefined,
      appDir: undefined,
      execPath: path.join(contents, 'MacOS', 'TEKA'),
      relaunch: (execPath) => {
        steps.push(`relaunch:${execPath ?? 'self'}`);
      },
    };
  }

  it('hands over without any AppImage file work, once', async () => {
    const service = await readyService(undefined, macPatch());
    expect(service.getState()).toMatchObject({ mode: 'in-place', installsOnQuit: true });
    const [first, second] = await Promise.all([service.install(), service.install()]);
    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: false, reason: 'busy' });
    expect(steps).toEqual(['close', 'quitting:true', 'releaseLock', 'quitAndInstall']);
    await expect(service.calls.run(() => 1)).rejects.toThrow('restarting');
  });

  it('is never ready when the native download fails late', async () => {
    let fail = (): void => undefined;
    const downloadUpdate = vi.fn(
      () =>
        new Promise<null>((_resolve, reject) => {
          fail = () => reject(new Error('bad signature'));
        }),
    );
    const service = makeService(fakeUpdater({ downloadUpdate }), macPatch());
    await service.check();
    const download = service.download();
    await vi.waitFor(() => expect(downloadUpdate).toHaveBeenCalled());
    expect(await service.install()).toEqual({ ok: false, reason: 'not-ready' });
    fail();
    expect((await download).phase).toBe('error');
    expect(states.some((s) => s.phase === 'ready')).toBe(false);
  });

  it('relaunches once when Squirrel fails after the hand-over', async () => {
    let lateError: ((error: Error) => void) | undefined;
    const service = await readyService(
      fakeUpdater({
        quitAndInstall: (_onFileRenamed, onError) => {
          lateError = onError;
        },
      }),
      macPatch(),
    );
    expect(await service.install()).toEqual({ ok: true });
    steps = [];
    lateError?.(new Error('ShipIt failed'));
    lateError?.(new Error('again'));
    expect(steps).toEqual(['quitting:false', 'relaunch:self', 'exit']);
    expect(service.getState()).toMatchObject({
      phase: 'error',
      error: "Couldn't install the update.",
    });
    await expect(service.calls.run(() => 1)).resolves.toBe(1);
    expect(await service.install()).toEqual({ ok: false, reason: 'busy' });
  });

  it('reports a hand-over that throws and relaunches', async () => {
    const service = await readyService(
      fakeUpdater({
        quitAndInstall: () => {
          throw new Error('nope');
        },
      }),
      macPatch(),
    );
    expect(await service.install()).toEqual({ ok: false, reason: 'error' });
    expect(steps.slice(-3)).toEqual(['quitting:false', 'relaunch:self', 'exit']);
  });
});

describe('backup cleanup on a healthy start', () => {
  it('removes a leftover backup', async () => {
    fs.writeFileSync(`${appImage}${BACKUP_SUFFIX}`, 'older');
    await makeService().cleanupBackup();
    expect(fs.existsSync(`${appImage}${BACKUP_SUFFIX}`)).toBe(false);
    expect(fs.readFileSync(appImage, 'utf8')).toBe('old');
  });

  it('keeps the backup when it is the only copy', async () => {
    fs.renameSync(appImage, `${appImage}${BACKUP_SUFFIX}`);
    await makeService().cleanupBackup();
    expect(fs.existsSync(`${appImage}${BACKUP_SUFFIX}`)).toBe(true);
  });
});
