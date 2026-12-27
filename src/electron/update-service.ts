/**
 * Owner of the update state. Electron and the updater arrive as injected dependencies, so the
 * check, download and install order can be driven without a window or an AppImage.
 */
import { accessSync, constants, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { checkLatestRelease, type ReleaseFetch } from '../core/updates/release-check';
import {
  isUpdatePhaseBusy,
  parseVersion,
  updateReducer,
  type UpdateAction,
  type UpdateInstallResult,
  type UpdateMode,
  type UpdateState,
} from '../shared/updates';

export interface AppImageAdapter {
  /** The newer version, or null when this one is current. */
  checkForUpdates(): Promise<{ version: string } | null>;
  /** Points the next check and download at the files of one release. */
  setFeedUrl(feedUrl: string): void;
  /** The verified file, or null where the platform keeps it to itself (macOS). */
  downloadUpdate(onProgress: (percent: number) => void): Promise<string | null>;
  /**
   * Replaces the app, starts it and quits. Throws when the replacement fails; macOS can also
   * report a failure later through `onError`.
   */
  quitAndInstall(
    onFileRenamed: (newPath: string) => void,
    onError?: (error: Error) => void,
  ): void;
}

export const BACKUP_SUFFIX = '.teka-backup';
export const STAGED_SUFFIX = '.teka-staged';
export const LINK_SUFFIX = '.teka-link';
const IDLE_WAIT_MS = 2000;

const CHECK_FAILED = "Couldn't check for updates.";
const DOWNLOAD_FAILED = "Couldn't download the update.";
const INSTALL_FAILED = "Couldn't install the update.";
const NOT_WRITABLE = "TEKA can't write to the folder that holds the app.";
const BUSY = 'TEKA is busy. Try again when the current task finishes.';

/**
 * Counts IPC calls in flight. Imports run inside their IPC call, so an idle tracker also means
 * no import is writing to the archive.
 */
export class CallTracker {
  private active = 0;
  private blocked = false;
  private readonly idleListeners = new Set<() => void>();

  async run<T>(call: () => Promise<T> | T): Promise<T> {
    if (this.blocked) throw new Error('TEKA is restarting to update.');
    this.active += 1;
    try {
      return await call();
    } finally {
      this.active -= 1;
      if (this.active === 0) {
        for (const listener of [...this.idleListeners]) listener();
      }
    }
  }

  setBlocked(blocked: boolean): void {
    this.blocked = blocked;
  }

  waitForIdle(timeoutMs: number): Promise<boolean> {
    if (this.active === 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      const finish = (idle: boolean): void => {
        clearTimeout(timer);
        this.idleListeners.delete(onIdle);
        resolve(idle);
      };
      const onIdle = (): void => finish(true);
      const timer = setTimeout(() => finish(false), timeoutMs);
      this.idleListeners.add(onIdle);
    });
  }
}

async function isUsableApp(file: string): Promise<boolean> {
  const stat = await fs.stat(file).catch(() => null);
  return stat !== null && stat.isFile() && stat.size > 0;
}

/**
 * Where the new version goes. A file still carrying our versioned release name takes the new
 * version's name; any other name is the user's own and stays.
 */
export function resolveSwapTarget(appImage: string, current: string, next: string): string {
  if (path.basename(appImage) !== `TEKA-${current}-x86_64.AppImage`) return appImage;
  return path.join(path.dirname(appImage), `TEKA-${next}-x86_64.AppImage`);
}

/** File operations around the replacement of the running AppImage. */
export const updateFiles = {
  async isWritableDir(dir: string): Promise<boolean> {
    try {
      await fs.access(dir, fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  },
  async backup(appImage: string): Promise<string> {
    const backupPath = `${appImage}${BACKUP_SUFFIX}`;
    await fs.rm(backupPath, { force: true });
    try {
      await fs.link(appImage, backupPath);
    } catch {
      await fs.copyFile(appImage, backupPath);
      await fs.chmod(backupPath, 0o755);
    }
    return backupPath;
  },
  async move(from: string, to: string): Promise<void> {
    await fs.rename(from, to);
  },
  async restore(backupPath: string, appImage: string): Promise<void> {
    await fs.rename(backupPath, appImage);
    // Renaming a hard link onto itself does nothing and leaves both names.
    await fs.rm(backupPath, { force: true });
  },
  /** Removes a leftover backup, but never the only copy of the app. */
  async removeBackup(appImage: string): Promise<void> {
    if (!(await isUsableApp(appImage))) return;
    await fs.rm(`${appImage}${BACKUP_SUFFIX}`, { force: true });
  },
  /** Copies a verified download beside the app, so the later swap is a rename. Returns its size. */
  async stage(source: string, appImage: string): Promise<number> {
    if (!(await fs.lstat(appImage)).isFile()) throw new Error('The app is not a regular file');
    const { size } = await fs.stat(source);
    const stagedPath = `${appImage}${STAGED_SUFFIX}`;
    await fs.rm(stagedPath, { force: true });
    await fs.copyFile(source, stagedPath, constants.COPYFILE_EXCL);
    await fs.chmod(stagedPath, 0o755);
    // On disk before anything is renamed: a power cut must not leave an empty app.
    const handle = await fs.open(stagedPath, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (size === 0 || !(await updateFiles.isStaged(appImage, size))) {
      throw new Error('The staged copy is incomplete');
    }
    return size;
  },
  async isStaged(appImage: string, size: number): Promise<boolean> {
    const stat = await fs.lstat(`${appImage}${STAGED_SUFFIX}`).catch(() => null);
    return stat !== null && stat.isFile() && stat.size === size;
  },
  /** Removes staged and half-made files, but only beside a usable app. */
  async removeStaged(appImage: string): Promise<void> {
    if (!(await isUsableApp(appImage))) return;
    await fs.rm(`${appImage}${STAGED_SUFFIX}`, { force: true });
    await fs.rm(`${appImage}${LINK_SUFFIX}`, { force: true });
  },
  /**
   * Puts the staged file in place. The last rename is the only step that touches `appImage`, so
   * that path opens either the old or the new version at every instant.
   */
  async swap(appImage: string, target: string): Promise<void> {
    const stagedPath = `${appImage}${STAGED_SUFFIX}`;
    if (target === appImage) {
      await fs.rename(stagedPath, appImage);
      return;
    }
    const linkPath = `${appImage}${LINK_SUFFIX}`;
    const targetExisted = await fs.lstat(target).then(
      () => true,
      () => false,
    );
    let moved = false;
    try {
      await fs.rm(linkPath, { force: true });
      await fs.symlink(path.basename(target), linkPath);
      await fs.rename(stagedPath, target);
      moved = true;
      await fs.rename(linkPath, appImage);
    } catch (error) {
      await fs.rm(linkPath, { force: true }).catch(() => undefined);
      // A file that was there before is the user's: it now holds the same release, so it stays.
      if (moved && !targetExisted) await fs.rm(target, { force: true }).catch(() => undefined);
      throw error;
    }
  },
};

export interface UpdateServiceDeps {
  platform: NodeJS.Platform;
  arch: string;
  isPackaged: boolean;
  appImage?: string;
  appDir?: string;
  execPath?: string;
  currentVersion: string;
  updaterFactory: () => Promise<AppImageAdapter>;
  fetch: ReleaseFetch;
  /**
   * True for builds with a GitHub feed: the release for this computer is picked from the release
   * list. False leaves in-place checks to the feed the build was made with (local verifiers).
   */
  useGitHubReleaseLookup: boolean;
  sendState: (state: UpdateState) => void;
  closeArchive: () => Promise<void>;
  setQuitting: (quitting: boolean) => void;
  releaseInstanceLock: () => void;
  /** macOS relaunches its own bundle and passes no path. */
  relaunch: (execPath?: string) => void;
  exit: () => void;
  files?: typeof updateFiles;
  idleWaitMs?: number;
  now?: () => Date;
}

/**
 * Squirrel replaces the bundle where it lies, so it must be a signed release (the marker) in a
 * writable place: not a translocated copy and not a mounted disk image.
 */
function canReplaceMacBundle(execPath: string): boolean {
  const bundle = path.resolve(execPath, '../../..');
  if (path.dirname(execPath) !== path.join(bundle, 'Contents', 'MacOS')) return false;
  if (bundle.includes('/AppTranslocation/') || bundle.startsWith('/Volumes/')) return false;
  if (!existsSync(path.join(bundle, 'Contents', 'Resources', 'mac-updates-enabled'))) return false;
  try {
    accessSync(bundle, constants.W_OK);
    accessSync(path.dirname(bundle), constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveUpdateMode(options: {
  platform: NodeJS.Platform;
  arch?: string;
  isPackaged: boolean;
  appImage?: string;
  appDir?: string;
  execPath?: string;
}): UpdateMode {
  if (!options.isPackaged) return 'unsupported';
  if (
    options.platform === 'linux' &&
    options.appImage &&
    options.appDir &&
    options.execPath &&
    options.execPath.startsWith(options.appDir + '/')
  ) {
    return 'in-place';
  }
  if (options.platform === 'darwin') {
    return options.arch === 'arm64' && options.execPath && canReplaceMacBundle(options.execPath)
      ? 'in-place'
      : 'download-page';
  }
  return 'unsupported';
}

export class UpdateService {
  readonly calls = new CallTracker();
  private state: UpdateState;
  private readonly files: typeof updateFiles;
  private updater: Promise<AppImageAdapter> | null = null;
  private pendingCheck: Promise<UpdateState> | null = null;
  private manualCheck = false;
  private installing = false;
  /** The last known value of the automatic installation setting. */
  private autoInstall = false;
  private downloadedFile: string | null = null;
  /** Size of the complete staged copy, or null while there is none. */
  private stagedSize: number | null = null;
  private staging: Promise<void> = Promise.resolve();

  constructor(private readonly deps: UpdateServiceDeps) {
    this.files = deps.files ?? updateFiles;
    const mode = resolveUpdateMode(deps);
    this.state = {
      currentVersion: deps.currentVersion,
      mode,
      phase: 'idle',
      ...(mode === 'in-place' && deps.platform === 'darwin' ? { installsOnQuit: true } : {}),
    };
  }

  getState(): UpdateState {
    return { ...this.state };
  }

  /** A check nobody asked for (`manual: false`) fails silently. */
  check(options: { manual: boolean } = { manual: true }): Promise<UpdateState> {
    if (this.pendingCheck) {
      this.manualCheck ||= options.manual;
      return this.pendingCheck;
    }
    const { mode, phase } = this.state;
    if (mode === 'unsupported' || isUpdatePhaseBusy(phase) || phase === 'ready' || this.installing) {
      return Promise.resolve(this.getState());
    }
    this.manualCheck = options.manual;
    this.pendingCheck = this.runCheck().finally(() => {
      this.pendingCheck = null;
    });
    return this.pendingCheck;
  }

  /** `auto` checks even when `check` is off: there is nothing to download without it. */
  async runStartup({ check, auto }: { check: boolean; auto: boolean }): Promise<void> {
    this.autoInstall = auto;
    // Downloaded by hand before this ran: only the setting is left to apply.
    if (this.state.phase === 'ready') await this.settingsChanged(auto);
    if (!this.deps.isPackaged || this.state.phase !== 'idle' || (!check && !auto)) return;
    await this.check({ manual: false });
    if (auto) await this.download({ automatic: true });
  }

  /**
   * Turning the setting off keeps a running download and a ready update, but on Linux an ordinary
   * quit no longer installs it. A macOS update handed to Squirrel cannot be taken back.
   */
  async settingsChanged(auto: boolean): Promise<UpdateState> {
    this.autoInstall = auto;
    if (auto && this.state.phase === 'available') return this.download({ automatic: true });
    if (this.state.phase === 'ready' && this.deps.platform === 'linux') {
      if (!auto) this.setInstallsOnQuit(false);
      await this.syncStaged();
      this.setInstallsOnQuit(this.canInstallOnQuit());
    }
    return this.getState();
  }

  /** A download nobody asked for (`automatic: true`) fails silently. */
  async download(options: { automatic?: boolean } = {}): Promise<UpdateState> {
    if (this.state.mode !== 'in-place' || this.state.phase !== 'available' || this.installing) {
      return this.getState();
    }
    this.downloadedFile = null;
    this.dispatch({ type: 'download-start' });
    try {
      const updater = await this.loadUpdater();
      this.downloadedFile = await updater.downloadUpdate((percent) =>
        this.dispatch({ type: 'download-progress', percent }),
      );
      await this.syncStaged();
      this.dispatch({ type: 'download-done' });
      if (this.deps.platform === 'linux') this.setInstallsOnQuit(this.canInstallOnQuit());
    } catch {
      this.dispatch(
        options.automatic
          ? { type: 'download-abandoned' }
          : { type: 'error', message: DOWNLOAD_FAILED },
      );
    }
    return this.getState();
  }

  async install(): Promise<UpdateInstallResult> {
    if (this.installing) return { ok: false, reason: 'busy' };
    const { appImage, platform } = this.deps;
    const mac = platform === 'darwin';
    if (this.state.mode !== 'in-place' || this.state.phase !== 'ready' || (!mac && !appImage)) {
      return { ok: false, reason: 'not-ready' };
    }
    this.installing = true;
    let result: UpdateInstallResult | undefined;
    try {
      result = mac ? await this.runMacInstall() : await this.runInstall(appImage as string);
      return result;
    } finally {
      // After a successful hand-over the process is on its way out: no second install.
      if (!result?.ok) this.installing = false;
    }
  }

  /**
   * Linux only: puts a staged update in place while the app quits, without starting it again.
   * Never throws; whatever fails, the app stays launchable and the quit goes on. The caller closes
   * the archive unless `archiveClosed` says it was done here.
   */
  async installOnQuit(): Promise<{ installed: boolean; archiveClosed: boolean }> {
    const { appImage, platform, currentVersion } = this.deps;
    const { mode, version } = this.state;
    const skipped = { installed: false, archiveClosed: false };
    if (platform !== 'linux' || mode !== 'in-place' || !appImage || !version) return skipped;
    if (this.installing || !this.canInstallOnQuit()) return skipped;
    this.installing = true;
    if (!(await this.calls.waitForIdle(this.deps.idleWaitMs ?? IDLE_WAIT_MS))) return skipped;
    this.calls.setBlocked(true);
    // The setting may have been turned off, or the file removed, in the meantime.
    const size = this.stagedSize;
    if (!this.canInstallOnQuit() || size === null) return skipped;
    if (!(await this.files.isStaged(appImage, size).catch(() => false))) return skipped;

    let backupPath: string | null = null;
    try {
      await this.deps.closeArchive();
      backupPath = await this.files.backup(appImage);
      const target = resolveSwapTarget(appImage, currentVersion, version);
      await this.files.swap(appImage, target);
      if (target !== appImage) {
        // The new version looks for the backup beside itself.
        await this.files.move(backupPath, `${target}${BACKUP_SUFFIX}`).catch(() => undefined);
      }
    } catch {
      if (backupPath) await this.files.restore(backupPath, appImage).catch(() => undefined);
      await this.files.removeStaged(appImage).catch(() => undefined);
      return { installed: false, archiveClosed: true };
    }
    try {
      this.deps.releaseInstanceLock();
    } catch {
      // The lock goes away with the process.
    }
    return { installed: true, archiveClosed: true };
  }

  /** Linux only. Call once the app has started properly: the previous version is not needed. */
  async cleanupBackup(): Promise<void> {
    const { platform, appImage } = this.deps;
    if (platform !== 'linux' || this.state.mode !== 'in-place' || !appImage) return;
    try {
      await this.files.removeBackup(appImage);
    } catch {
      // A leftover backup is harmless; the next start tries again.
    }
    await this.syncStaged();
  }

  private canInstallOnQuit(): boolean {
    return this.state.phase === 'ready' && this.autoInstall && this.stagedSize !== null;
  }

  private setInstallsOnQuit(enabled: boolean): void {
    if (Boolean(this.state.installsOnQuit) === enabled) return;
    this.dispatch({ type: 'install-on-quit', enabled });
  }

  /** Makes the staged file match the setting, one pass at a time. Never rejects. */
  private syncStaged(): Promise<void> {
    this.staging = this.staging.then(() => this.runSyncStaged()).catch(() => undefined);
    return this.staging;
  }

  private async runSyncStaged(): Promise<void> {
    const { platform, appImage } = this.deps;
    if (platform !== 'linux' || this.state.mode !== 'in-place' || !appImage) return;
    const source = this.downloadedFile;
    // The version becomes part of a file name, so it has to be a plain x.y.z.
    const wanted = (): boolean =>
      this.autoInstall && !this.installing && parseVersion(this.state.version ?? '') !== null;
    if (source && wanted()) {
      if (this.stagedSize !== null) return;
      const size = await this.files.stage(source, appImage).catch(() => null);
      if (size !== null && wanted()) {
        this.stagedSize = size;
        return;
      }
    }
    this.stagedSize = null;
    await this.files.removeStaged(appImage);
  }

  private dispatch(action: UpdateAction): void {
    this.state = updateReducer(this.state, action);
    this.deps.sendState(this.getState());
  }

  private loadUpdater(): Promise<AppImageAdapter> {
    this.updater ??= this.deps.updaterFactory().catch((error: unknown) => {
      this.updater = null;
      throw error;
    });
    return this.updater;
  }

  private async runCheck(): Promise<UpdateState> {
    this.dispatch({ type: 'start-check' });
    try {
      const release = await this.findUpdate();
      const checkedAt = (this.deps.now?.() ?? new Date()).toISOString();
      // Only a download-page build sends the user anywhere.
      const downloadUrl =
        this.state.mode === 'download-page'
          ? (release?.downloadUrl ?? release?.htmlUrl)
          : undefined;
      this.dispatch(
        release
          ? { type: 'available', version: release.version, checkedAt, downloadUrl }
          : { type: 'up-to-date', checkedAt },
      );
    } catch {
      this.dispatch(
        this.manualCheck ? { type: 'error', message: CHECK_FAILED } : { type: 'check-abandoned' },
      );
    }
    return this.getState();
  }

  private async findUpdate(): Promise<{
    version: string;
    downloadUrl?: string;
    htmlUrl?: string;
  } | null> {
    const { mode } = this.state;
    if (mode === 'in-place' && !this.deps.useGitHubReleaseLookup) {
      return (await this.loadUpdater()).checkForUpdates();
    }
    const candidate = await checkLatestRelease({
      fetch: this.deps.fetch,
      currentVersion: this.deps.currentVersion,
      arch: this.deps.arch,
      platform: this.deps.platform,
      mode: mode === 'in-place' ? 'in-place' : 'download-page',
    });
    if (!candidate || mode !== 'in-place') return candidate;
    if (!candidate.feedUrl) throw new Error('The release has no update feed');
    const updater = await this.loadUpdater();
    updater.setFeedUrl(candidate.feedUrl);
    const offered = await updater.checkForUpdates();
    // The release's manifest must agree with its tag: never offer a different version.
    if (offered?.version !== candidate.version) {
      throw new Error('The update feed does not match the release');
    }
    return offered;
  }

  private refuse(reason: 'busy' | 'not-writable' | 'error', message: string): UpdateInstallResult {
    this.dispatch({ type: 'install-refused', message });
    return { ok: false, reason };
  }

  private async runInstall(appImage: string): Promise<UpdateInstallResult> {
    if (!(await this.files.isWritableDir(path.dirname(appImage)))) {
      return this.refuse('not-writable', NOT_WRITABLE);
    }
    if (!(await this.calls.waitForIdle(this.deps.idleWaitMs ?? IDLE_WAIT_MS))) {
      return this.refuse('busy', BUSY);
    }
    this.calls.setBlocked(true);
    // electron-updater installs from its own download, so the staged copy goes.
    this.setInstallsOnQuit(false);
    this.dispatch({ type: 'install-start' });
    await this.syncStaged();

    let updater: AppImageAdapter;
    let backupPath: string;
    try {
      updater = await this.loadUpdater();
      backupPath = await this.files.backup(appImage);
    } catch {
      this.calls.setBlocked(false);
      return this.refuse('error', INSTALL_FAILED);
    }

    const renames: string[] = [];
    try {
      await this.deps.closeArchive();
      this.deps.setQuitting(true);
      this.deps.releaseInstanceLock();
      updater.quitAndInstall((newPath) => renames.push(newPath));
    } catch {
      await this.recover(appImage, backupPath);
      return { ok: false, reason: 'error' };
    }
    // A versioned file name changes with the update; the new app looks for the backup beside itself.
    const renamed = renames.at(-1);
    if (renamed) {
      await this.files.move(backupPath, `${renamed}${BACKUP_SUFFIX}`).catch(() => undefined);
    }
    return { ok: true };
  }

  /** Squirrel keeps the previous bundle safe itself: no backup or restore here. */
  private async runMacInstall(): Promise<UpdateInstallResult> {
    if (!(await this.calls.waitForIdle(this.deps.idleWaitMs ?? IDLE_WAIT_MS))) {
      return this.refuse('busy', BUSY);
    }
    this.calls.setBlocked(true);
    this.dispatch({ type: 'install-start' });

    let updater: AppImageAdapter;
    try {
      updater = await this.loadUpdater();
    } catch {
      this.calls.setBlocked(false);
      return this.refuse('error', INSTALL_FAILED);
    }

    let failed = false;
    // The archive is closed by now, so the only safe way on is a fresh process.
    const fail = (): void => {
      if (failed) return;
      failed = true;
      this.dispatch({ type: 'error', message: INSTALL_FAILED });
      this.deps.setQuitting(false);
      this.calls.setBlocked(false);
      this.deps.relaunch();
      this.deps.exit();
    };
    try {
      await this.deps.closeArchive();
      this.deps.setQuitting(true);
      this.deps.releaseInstanceLock();
      updater.quitAndInstall(() => undefined, fail);
    } catch {
      fail();
    }
    return failed ? { ok: false, reason: 'error' } : { ok: true };
  }

  /** The archive is already closed here, so the only safe way on is a fresh process. */
  private async recover(appImage: string, backupPath: string): Promise<void> {
    let execPath = appImage;
    try {
      await this.files.restore(backupPath, appImage);
    } catch {
      execPath = backupPath;
    }
    this.dispatch({ type: 'error', message: INSTALL_FAILED });
    this.deps.setQuitting(false);
    this.deps.releaseInstanceLock();
    this.deps.relaunch(execPath);
    this.deps.exit();
  }
}
