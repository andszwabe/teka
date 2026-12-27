import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACKUP_SUFFIX,
  LINK_SUFFIX,
  resolveSwapTarget,
  STAGED_SUFFIX,
  updateFiles,
  UpdateService,
  type AppImageAdapter,
  type UpdateServiceDeps,
} from '../../src/electron/update-service';
import type { UpdateState } from '../../src/shared/updates';

const OLD_NAME = 'TEKA-0.1.22-x86_64.AppImage';
const NEW_NAME = 'TEKA-0.2.0-x86_64.AppImage';
const SKIPPED = { installed: false, archiveClosed: false };
const FAILED = { installed: false, archiveClosed: true };
const INSTALLED = { installed: true, archiveClosed: true };

let root: string;
let dir: string;
let download: string;
let steps: string[];
let states: UpdateState[];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-quit-'));
  dir = path.join(root, 'apps');
  fs.mkdirSync(dir);
  download = path.join(root, NEW_NAME);
  fs.writeFileSync(download, 'new version');
  steps = [];
  states = [];
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

const inDir = (name: string): string => path.join(dir, name);
const read = (name: string): string => fs.readFileSync(inDir(name), 'utf8');
const listing = (): string[] => fs.readdirSync(dir).sort();

function fakeUpdater(patch: Partial<AppImageAdapter> = {}): AppImageAdapter {
  return {
    setFeedUrl: vi.fn(),
    checkForUpdates: vi.fn(async () => ({ version: '0.2.0' })),
    downloadUpdate: vi.fn(async () => download),
    quitAndInstall: vi.fn(() => {
      steps.push('quitAndInstall');
    }),
    ...patch,
  };
}

function makeService(
  patch: Partial<UpdateServiceDeps> = {},
  { name = OLD_NAME, updater = fakeUpdater() }: { name?: string; updater?: AppImageAdapter } = {},
): UpdateService {
  const appImage = inDir(name);
  if (!fs.existsSync(appImage)) fs.writeFileSync(appImage, 'old', { mode: 0o755 });
  return new UpdateService({
    platform: 'linux',
    arch: 'x64',
    isPackaged: true,
    appImage,
    appDir: '/tmp/.mount_TEKA',
    execPath: '/tmp/.mount_TEKA/teka',
    currentVersion: '0.1.22',
    updaterFactory: async () => updater,
    fetch: async () => {
      throw new Error('offline');
    },
    useGitHubReleaseLookup: false,
    sendState: (state) => states.push(state),
    closeArchive: async () => {
      steps.push('close');
    },
    setQuitting: (quitting) => steps.push(`quitting:${quitting}`),
    releaseInstanceLock: () => steps.push('releaseLock'),
    relaunch: () => steps.push('relaunch'),
    exit: () => steps.push('exit'),
    idleWaitMs: 20,
    ...patch,
  });
}

async function autoReady(
  patch?: Partial<UpdateServiceDeps>,
  options?: { name?: string; updater?: AppImageAdapter },
): Promise<UpdateService> {
  const service = makeService(patch, options);
  await service.runStartup({ check: true, auto: true });
  return service;
}

describe('staging', () => {
  it('stages an automatic download and only then installs on quit', async () => {
    const service = await autoReady();
    expect(service.getState()).toMatchObject({ phase: 'ready', installsOnQuit: true });
    expect(read(OLD_NAME + STAGED_SUFFIX)).toBe('new version');
    expect(fs.statSync(inDir(OLD_NAME + STAGED_SUFFIX)).mode & 0o777).toBe(0o755);
    expect(read(OLD_NAME)).toBe('old');
    expect(states.filter((s) => s.phase !== 'ready').some((s) => s.installsOnQuit)).toBe(false);
  });

  it('leaves a manual download to a manual restart while the setting is off', async () => {
    const service = makeService();
    await service.check();
    await service.download();
    expect(service.getState().phase).toBe('ready');
    expect(service.getState().installsOnQuit).toBeUndefined();
    expect(listing()).toEqual([OLD_NAME]);
    expect(await service.installOnQuit()).toEqual(SKIPPED);
  });

  it.each<[string, () => { patch?: Partial<UpdateServiceDeps>; updater?: AppImageAdapter }]>([
    ['the updater names no file', () => ({ updater: fakeUpdater({ downloadUpdate: async () => null }) })],
    [
      'the file is gone',
      () => ({ updater: fakeUpdater({ downloadUpdate: async () => path.join(root, 'gone') }) }),
    ],
    [
      'the file is empty',
      () => {
        fs.writeFileSync(download, '');
        return {};
      },
    ],
    [
      'the version is not x.y.z',
      () => ({
        updater: fakeUpdater({ checkForUpdates: async () => ({ version: '../../evil' }) }),
      }),
    ],
    [
      'the copy fails half way',
      () => ({
        patch: {
          files: {
            ...updateFiles,
            stage: async (_source, appImage) => {
              fs.writeFileSync(appImage + STAGED_SUFFIX, 'ne');
              throw new Error('ENOSPC');
            },
          },
        },
      }),
    ],
  ])('falls back to a manual restart, without an error, when %s', async (_label, setup) => {
    const { patch, updater } = setup();
    const service = await autoReady(patch, { updater });
    expect(service.getState().phase).toBe('ready');
    expect(service.getState().installsOnQuit).toBeUndefined();
    expect(states.some((s) => s.error)).toBe(false);
    expect(listing()).toEqual([OLD_NAME]);
    expect(await service.installOnQuit()).toEqual(SKIPPED);
  });

  // chmod does not stop root.
  it.skipIf(process.getuid?.() === 0)('falls back when the folder is not writable', async () => {
    const service = makeService();
    fs.chmodSync(dir, 0o555);
    try {
      await service.runStartup({ check: true, auto: true });
      expect(service.getState().phase).toBe('ready');
      expect(service.getState().installsOnQuit).toBeUndefined();
    } finally {
      fs.chmodSync(dir, 0o755);
    }
  });

  it('follows the setting while ready', async () => {
    const updater = fakeUpdater();
    const service = await autoReady(undefined, { updater });
    const off = await service.settingsChanged(false);
    expect(off.phase).toBe('ready');
    expect(off.installsOnQuit).toBeUndefined();
    expect(listing()).toEqual([OLD_NAME]);
    expect(await service.settingsChanged(true)).toMatchObject({
      phase: 'ready',
      installsOnQuit: true,
    });
    expect(read(OLD_NAME + STAGED_SUFFIX)).toBe('new version');
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it('stages an update downloaded by hand before the startup check ran', async () => {
    const updater = fakeUpdater();
    const service = makeService({}, { updater });
    await service.check();
    await service.download();
    expect(service.getState().installsOnQuit).toBeUndefined();
    await service.runStartup({ check: true, auto: true });
    expect(service.getState()).toMatchObject({ phase: 'ready', installsOnQuit: true });
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
  });

  it('settles on the last value when the setting is toggled quickly', async () => {
    const service = await autoReady();
    await Promise.all([false, true, false, true].map((auto) => service.settingsChanged(auto)));
    expect(service.getState().installsOnQuit).toBe(true);
    expect(read(OLD_NAME + STAGED_SUFFIX)).toBe('new version');
    await Promise.all([true, false].map((auto) => service.settingsChanged(auto)));
    expect(service.getState().installsOnQuit).toBeUndefined();
    expect(listing()).toEqual([OLD_NAME]);
  });

  it('does not stage when the setting is turned off during the download', async () => {
    let finish = (): void => undefined;
    const downloadUpdate = vi.fn(
      () => new Promise<string>((resolve) => (finish = () => resolve(download))),
    );
    const service = makeService({}, { updater: fakeUpdater({ downloadUpdate }) });
    const startup = service.runStartup({ check: true, auto: true });
    await vi.waitFor(() => expect(downloadUpdate).toHaveBeenCalled());
    await service.settingsChanged(false);
    finish();
    await startup;
    expect(service.getState().phase).toBe('ready');
    expect(service.getState().installsOnQuit).toBeUndefined();
    expect(listing()).toEqual([OLD_NAME]);
  });
});

describe('install on quit', () => {
  it('gives a versioned file its new name and leaves a link under the old one', async () => {
    const service = await autoReady({
      files: {
        ...updateFiles,
        backup: (appImage) => {
          steps.push('backup');
          return updateFiles.backup(appImage);
        },
        swap: (appImage, target) => {
          steps.push('swap');
          return updateFiles.swap(appImage, target);
        },
      },
    });
    expect(await service.installOnQuit()).toEqual(INSTALLED);
    // No relaunch, no exit: the caller goes on quitting.
    expect(steps).toEqual(['close', 'backup', 'swap', 'releaseLock']);
    expect(listing()).toEqual([OLD_NAME, NEW_NAME, NEW_NAME + BACKUP_SUFFIX].sort());
    expect(fs.lstatSync(inDir(NEW_NAME)).isFile()).toBe(true);
    expect(fs.statSync(inDir(NEW_NAME)).mode & 0o111).toBe(0o111);
    expect(fs.readlinkSync(inDir(OLD_NAME))).toBe(NEW_NAME);
    expect(read(OLD_NAME)).toBe('new version');
    expect(read(NEW_NAME + BACKUP_SUFFIX)).toBe('old');
    await expect(service.calls.run(() => 1)).rejects.toThrow('restarting');
    expect(await service.installOnQuit()).toEqual(SKIPPED);

    // The new version starts and drops the backup.
    await makeService({ currentVersion: '0.2.0' }, { name: NEW_NAME }).cleanupBackup();
    expect(listing()).toEqual([OLD_NAME, NEW_NAME].sort());
    expect(read(OLD_NAME)).toBe('new version');
  });

  it('replaces a custom file name directly and keeps a backup', async () => {
    const service = await autoReady({}, { name: 'teka.AppImage' });
    expect(await service.installOnQuit()).toEqual(INSTALLED);
    expect(listing()).toEqual(['teka.AppImage', `teka.AppImage${BACKUP_SUFFIX}`]);
    expect(fs.lstatSync(inDir('teka.AppImage')).isFile()).toBe(true);
    expect(read('teka.AppImage')).toBe('new version');
    expect(read(`teka.AppImage${BACKUP_SUFFIX}`)).toBe('old');
  });

  it('renames only a file that carries the running version', () => {
    const target = (name: string): string =>
      path.basename(resolveSwapTarget(`/apps/${name}`, '0.1.22', '0.2.0'));
    expect(target(OLD_NAME)).toBe(NEW_NAME);
    for (const name of ['TEKA-0.1.0-x86_64.AppImage', 'TEKA-0.1.22.AppImage', NEW_NAME, 'x']) {
      expect(target(name)).toBe(name);
    }
  });

  it('skips while busy and lets the caller quit', async () => {
    const service = await autoReady();
    let release = (): void => undefined;
    const call = service.calls.run(() => new Promise<void>((resolve) => (release = resolve)));
    expect(await service.installOnQuit()).toEqual(SKIPPED);
    expect(steps).toEqual([]);
    expect(read(OLD_NAME)).toBe('old');
    release();
    await call;
  });

  it('skips when the setting is turned off while waiting for a call', async () => {
    const service = await autoReady({ idleWaitMs: 1000 });
    let release = (): void => undefined;
    const call = service.calls.run(() => new Promise<void>((resolve) => (release = resolve)));
    const quit = service.installOnQuit();
    await service.settingsChanged(false);
    release();
    await call;
    expect(await quit).toEqual(SKIPPED);
    expect(read(OLD_NAME)).toBe('old');
  });

  it.each([
    ['missing', () => fs.rmSync(inDir(OLD_NAME + STAGED_SUFFIX))],
    ['truncated', () => fs.writeFileSync(inDir(OLD_NAME + STAGED_SUFFIX), 'n')],
  ])('skips when the staged file is %s', async (_label, damage) => {
    const service = await autoReady();
    damage();
    expect(await service.installOnQuit()).toEqual(SKIPPED);
    expect(steps).toEqual([]);
    expect(read(OLD_NAME)).toBe('old');
  });
});

describe('failure while installing on quit', () => {
  const reject = async (): Promise<never> => {
    throw new Error('EIO');
  };

  /** Lets every rename through except the one that starts from `suffix`. */
  function failRenameFrom(suffix: string): void {
    const rename = fsp.rename.bind(fsp);
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (String(from).endsWith(suffix)) throw new Error('EIO');
      await rename(from, to);
    });
  }

  function expectOldVersionAlone(name = OLD_NAME): void {
    expect(listing()).toEqual([name]);
    expect(fs.lstatSync(inDir(name)).isFile()).toBe(true);
    expect(fs.statSync(inDir(name)).mode & 0o111).toBe(0o111);
    expect(read(name)).toBe('old');
    expect(steps).not.toContain('relaunch');
    expect(steps).not.toContain('exit');
  }

  it.each<[string, () => Partial<UpdateServiceDeps>]>([
    ['closing the archive', () => ({ closeArchive: reject })],
    ['the backup', () => ({ files: { ...updateFiles, backup: reject } })],
    ['the swap', () => ({ files: { ...updateFiles, swap: reject } })],
  ])('keeps the old version when %s fails', async (_label, patch) => {
    const service = await autoReady(patch());
    expect(await service.installOnQuit()).toEqual(FAILED);
    expectOldVersionAlone();
  });

  it.each([
    ['moving the staged file', STAGED_SUFFIX],
    ['replacing the old path with the link', LINK_SUFFIX],
  ])('keeps the old version when %s fails', async (_label, suffix) => {
    const service = await autoReady();
    failRenameFrom(suffix);
    expect(await service.installOnQuit()).toEqual(FAILED);
    expectOldVersionAlone();
  });

  it('keeps the old version when the folder cannot hold links', async () => {
    const service = await autoReady();
    vi.spyOn(fsp, 'symlink').mockRejectedValue(new Error('EPERM'));
    expect(await service.installOnQuit()).toEqual(FAILED);
    expectOldVersionAlone();
  });

  it('keeps the old version when a custom name cannot be replaced', async () => {
    const service = await autoReady({}, { name: 'teka.AppImage' });
    failRenameFrom(STAGED_SUFFIX);
    expect(await service.installOnQuit()).toEqual(FAILED);
    expectOldVersionAlone('teka.AppImage');
  });

  it('puts the backup back when the swap damaged the old path', async () => {
    const service = await autoReady({
      files: {
        ...updateFiles,
        swap: async (appImage) => {
          fs.rmSync(appImage);
          throw new Error('EIO');
        },
      },
    });
    expect(await service.installOnQuit()).toEqual(FAILED);
    expectOldVersionAlone();
  });

  it('does not delete a file that already had the new name', async () => {
    const service = await autoReady();
    fs.writeFileSync(inDir(NEW_NAME), 'downloaded by hand');
    failRenameFrom(LINK_SUFFIX);
    expect(await service.installOnQuit()).toEqual(FAILED);
    expect(read(OLD_NAME)).toBe('old');
    expect(read(NEW_NAME)).toBe('new version');
  });

  it('survives a failing clean-up, backup move and lock release', async () => {
    const cleanup = await autoReady({
      files: { ...updateFiles, swap: reject, restore: reject, removeStaged: reject },
    });
    expect(await cleanup.installOnQuit()).toEqual(FAILED);
    expect(read(OLD_NAME)).toBe('old');

    const late = await autoReady({
      files: { ...updateFiles, move: reject },
      releaseInstanceLock: () => {
        throw new Error('gone');
      },
    });
    expect(await late.installOnQuit()).toEqual(INSTALLED);
    expect(read(OLD_NAME)).toBe('new version');
  });
});

describe('cleaning up staged files', () => {
  const litter = (): void => {
    fs.writeFileSync(inDir(OLD_NAME + STAGED_SUFFIX), 'partial');
    fs.symlinkSync(NEW_NAME, inDir(OLD_NAME + LINK_SUFFIX));
    fs.writeFileSync(inDir(OLD_NAME + BACKUP_SUFFIX), 'older');
  };

  it('removes leftovers on a healthy start', async () => {
    const service = makeService();
    litter();
    await service.cleanupBackup();
    expect(listing()).toEqual([OLD_NAME]);
    expect(read(OLD_NAME)).toBe('old');
  });

  it('keeps everything when the app itself is gone', async () => {
    const service = makeService();
    litter();
    fs.rmSync(inDir(OLD_NAME));
    await service.cleanupBackup();
    expect(listing()).toHaveLength(3);
  });

  it('clears the staged copy before a manual install', async () => {
    const quitAndInstall = vi.fn(() => {
      steps.push(`staged:${fs.existsSync(inDir(OLD_NAME + STAGED_SUFFIX))}`);
    });
    const service = await autoReady({}, { updater: fakeUpdater({ quitAndInstall }) });
    expect(await service.install()).toEqual({ ok: true });
    expect(steps).toEqual(['close', 'quitting:true', 'releaseLock', 'staged:false']);
    // The hand-over quits the app: nothing is left to install.
    expect(await service.installOnQuit()).toEqual(SKIPPED);
  });

  it('stays armed when a manual install is refused as busy', async () => {
    const service = await autoReady();
    let release = (): void => undefined;
    const call = service.calls.run(() => new Promise<void>((resolve) => (release = resolve)));
    expect(await service.install()).toEqual({ ok: false, reason: 'busy' });
    expect(service.getState()).toMatchObject({ phase: 'ready', installsOnQuit: true });
    release();
    await call;
    expect(await service.installOnQuit()).toEqual(INSTALLED);
  });
});

describe('macOS', () => {
  it('leaves installation on quit to Squirrel and never stages', async () => {
    const contents = path.join(root, 'TEKA.app', 'Contents');
    fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
    fs.mkdirSync(path.join(contents, 'Resources'), { recursive: true });
    fs.writeFileSync(path.join(contents, 'Resources', 'mac-updates-enabled'), '');
    const stage = vi.fn(updateFiles.stage);
    const service = await autoReady({
      platform: 'darwin',
      arch: 'arm64',
      appImage: undefined,
      appDir: undefined,
      execPath: path.join(contents, 'MacOS', 'TEKA'),
      files: { ...updateFiles, stage },
    });
    expect(service.getState()).toMatchObject({ phase: 'ready', installsOnQuit: true });
    expect(await service.settingsChanged(false)).toMatchObject({
      phase: 'ready',
      installsOnQuit: true,
    });
    expect(await service.installOnQuit()).toEqual(SKIPPED);
    expect(stage).not.toHaveBeenCalled();
    expect(steps).toEqual([]);
  });
});
