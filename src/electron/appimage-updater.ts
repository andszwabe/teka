/** The only module that loads `electron-updater`, and only when an AppImage asks for it. */
import type { AppImageAdapter } from './update-service';

export async function createAppImageUpdater(): Promise<AppImageAdapter> {
  const loaded = await import('electron-updater');
  const module = (loaded as unknown as { default?: typeof loaded }).default ?? loaded;
  const updater = new module.AppImageUpdater();
  updater.logger = null;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.disableDifferentialDownload = true;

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
      const listener = (info: { percent: number }): void => onProgress(info.percent);
      updater.on('download-progress', listener);
      try {
        // Resolves only after electron-updater has checked the sha512 of the file.
        const [file] = await updater.downloadUpdate();
        return file ?? null;
      } finally {
        updater.removeListener('download-progress', listener);
      }
    },
    quitAndInstall(onFileRenamed) {
      // electron-updater reports install failures as an `error` event instead of throwing.
      const failures: Error[] = [];
      const onError = (error: Error): void => {
        failures.push(error);
      };
      updater.on('error', onError);
      updater.on('appimage-filename-updated', onFileRenamed);
      try {
        updater.quitAndInstall(false, true);
      } finally {
        updater.removeListener('error', onError);
        updater.removeListener('appimage-filename-updated', onFileRenamed);
      }
      if (failures.length > 0) throw failures[0];
    },
  };
}
