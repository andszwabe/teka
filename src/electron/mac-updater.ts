/**
 * The macOS counterpart of `appimage-updater.ts`: `electron-updater` downloads the zip, Squirrel.Mac
 * validates its signature and installs it. Loaded only on macOS.
 */
import type { AppImageAdapter } from './update-service';

/** Longest silence tolerated while downloading or while Squirrel validates. */
const DOWNLOAD_TIMEOUT_MS = 120_000;

// Matches `EventEmitter`, whose listeners each take their own event's arguments.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Listener = (...args: any[]) => void;

interface Emitter {
  on(event: string, listener: Listener): unknown;
  removeListener(event: string, listener: Listener): unknown;
}

export interface MacUpdaterLike extends Emitter {
  logger: unknown;
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  disableDifferentialDownload: boolean;
  setFeedURL(options: { provider: 'generic'; url: string }): void;
  checkForUpdates(): Promise<{
    isUpdateAvailable: boolean;
    updateInfo: { version: string };
  } | null>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(): void;
}

/**
 * `nativeUpdater` is Electron's `autoUpdater`. Its `update-downloaded` is the only proof that
 * Squirrel accepted the update: the event of the same name on `updater` fires before that.
 */
export function createMacAdapter(
  updater: MacUpdaterLike,
  nativeUpdater: Emitter,
  { timeoutMs = DOWNLOAD_TIMEOUT_MS }: { timeoutMs?: number } = {},
): AppImageAdapter {
  updater.logger = null;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = true;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.disableDifferentialDownload = true;

  // An `error` event nobody listens to would crash the main process.
  const ignore = (): void => undefined;
  updater.on('error', ignore);
  nativeUpdater.on('error', ignore);

  return {
    setFeedUrl(feedUrl) {
      updater.setFeedURL({ provider: 'generic', url: feedUrl });
    },
    async checkForUpdates() {
      const result = await updater.checkForUpdates();
      if (!result) throw new Error('The updater is not active in this build');
      return result.isUpdateAvailable ? { version: result.updateInfo.version } : null;
    },
    async downloadUpdate(onProgress) {
      let timer: NodeJS.Timeout | undefined;
      let downloaded = (): void => undefined;
      let failed: (error: Error) => void = ignore;
      const outcome = new Promise<void>((resolve, reject) => {
        downloaded = resolve;
        failed = reject;
      });
      const restartTimeout = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => failed(new Error('The update download timed out')), timeoutMs);
      };
      const onDownloaded = (): void => downloaded();
      const onError = (error: Error): void => failed(error);
      const onProgressEvent = (info: { percent: number }): void => {
        restartTimeout();
        onProgress(info.percent);
      };
      nativeUpdater.on('update-downloaded', onDownloaded);
      nativeUpdater.on('error', onError);
      updater.on('error', onError);
      updater.on('download-progress', onProgressEvent);
      try {
        restartTimeout();
        updater.downloadUpdate().catch(onError);
        await outcome;
        // Squirrel owns the staged bundle.
        return null;
      } finally {
        clearTimeout(timer);
        nativeUpdater.removeListener('update-downloaded', onDownloaded);
        nativeUpdater.removeListener('error', onError);
        updater.removeListener('error', onError);
        updater.removeListener('download-progress', onProgressEvent);
      }
    },
    quitAndInstall(_onFileRenamed, onError) {
      // Stays attached: Squirrel can fail well after this call returns.
      const listener = (error: Error): void => onError?.(error);
      nativeUpdater.on('error', listener);
      try {
        updater.quitAndInstall();
      } catch (error) {
        nativeUpdater.removeListener('error', listener);
        throw error;
      }
    },
  };
}

export async function createMacUpdater(): Promise<AppImageAdapter> {
  const loaded = await import('electron-updater');
  const module = (loaded as unknown as { default?: typeof loaded }).default ?? loaded;
  const electron = await import('electron');
  const { autoUpdater } =
    (electron as unknown as { default?: typeof electron }).default ?? electron;
  return createMacAdapter(
    new module.MacUpdater() as unknown as MacUpdaterLike,
    autoUpdater as unknown as Emitter,
  );
}
