import { spawn } from 'node:child_process';
import path from 'node:path';
import { app, BrowserWindow, dialog } from 'electron';
import { ArchiveService } from '../core/archive-service';
import { setAppVersion } from '../core/app-version';
import { registerIpcHandlers } from './ipc-handlers';
import { runPdfLayoutInWorker, runPdfPicturesInWorker } from './pdf-pictures-runner';
import { ocrBundleDir } from '../core/documents/ocr/ocr';
import {
  registerPortfolioProtocolHandler,
  registerThumbProtocolHandler,
  registerThumbSchemePrivilege,
} from './protocol';
import { PortfolioImageRegistry } from './portfolio/images';
import { PortfolioService } from './portfolio/service';
import { WebsiteService } from './website/service';
import { createAppImageUpdater } from './appimage-updater';
import { usesGitHubFeed } from './update-feed';
import { UpdateService } from './update-service';

registerThumbSchemePrivilege();

// Chromium's GPU path is what fills the terminal with red on machines that cannot bring up acceleration — the Sandy
// Bridge iGPU in some laptops and Wayland sessions where ozone/Wayland and Vulkan disagree. The UI is a 2D image browser and
// renders correctly through the software fallback, so drop the two pieces that only produce noise:
//   * Vulkan: GPU init fails on that hardware and Chromium retries it on every launch;
//   * the shader disk cache: its "Persistent cache error: 1" line follows the same failure, and the cache buys nothing
//     for a window that draws no shaders of its own.
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
  const disabledFeatures = app.commandLine.getSwitchValue('disable-features');
  const extraDisabled = ['Vulkan', 'VaapiVideoDecodeLinuxGL', 'AcceleratedVideoDecodeLinuxGL'];
  app.commandLine.appendSwitch(
    'disable-features',
    disabledFeatures ? `${disabledFeatures},${extraDisabled.join(',')}` : extraDisabled.join(','),
  );

  // Wayland sessions should be driven natively rather than through Xwayland: Xwayland adds a translation layer that
  // floods stderr with GTK criticals and costs a compositing step on every frame.
  if (process.env.WAYLAND_DISPLAY && !app.commandLine.hasSwitch('ozone-platform')) {
    app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
  }

  // TEKA displays still images only; disabling Chromium's accelerated video decode/encode stops the GPU process from
  // calling libva vaInitialize() and probing unsupported VA-API drivers (e.g. iHD_drv_video.so on Sandy Bridge).
  app.commandLine.appendSwitch('disable-accelerated-video-decode');
  app.commandLine.appendSwitch('disable-accelerated-video-encode');

  // Best-effort libva quiet flag for any post-JS child process; note that Electron forks the Linux zygote before JS
  // executes, so the GPU process does not inherit process.env mutations made here (the switches above handle it).
  process.env.LIBVA_MESSAGING_LEVEL ??= '0';
  // X11 asks the server for vsync parameters the compositor does not expose; each failed probe is an ERROR line.
  app.commandLine.appendSwitch('disable-gpu-vsync');

  // Packaged builds log only fatal messages. Chromium routes every GLib critical (g_object_ref/unref on a finalized
  // GTK object, X11 vsync probing) through its own logger at ERROR level; none of those lines are actionable for a
  // user launching the app, and they bury the ones that are. Development runs keep the full log.
  if (app.isPackaged && !app.commandLine.hasSwitch('log-level')) {
    app.commandLine.appendSwitch('log-level', '3');
  }
}

setAppVersion(app.getVersion());
const archiveService = new ArchiveService();
archiveService.pdfPictureRunner = runPdfPicturesInWorker;
archiveService.pdfLayoutRunner = async (data, scans, pictureReadings) =>
  (await runPdfLayoutInWorker(data, scans, pictureReadings)).report;
// TEKA's own Tesseract: packed beside the app, or in the repository during development.
archiveService.ocrBundleDir = ocrBundleDir(
  app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'),
);
const portfolioImageRegistry = new PortfolioImageRegistry();
const portfolioService = new PortfolioService(archiveService, {
  imageRegistry: portfolioImageRegistry,
});
const websiteService = new WebsiteService(archiveService);
let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
let quitPending = false;
/** A quit is waiting for the window to close, which the user can still refuse. */
let quitAfterClose = false;
let updateService: UpdateService | null = null;
const STARTUP_UPDATE_CHECK_DELAY_MS = 10_000;

// D-105: one process per archive, ever. Two TEKA instances would write the same archive — and race the same Google
// Drive sync client over it — with no cross-process lock to protect either. A second launch hands its arguments to the
// running instance and quits.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    title: 'TEKA',
    backgroundColor: '#F7F7F7',
    webPreferences: {
      preload: path.join(app.getAppPath(), 'out/preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    // Resolved from the app root, not from __dirname: the main bundle is code-split into out/main/chunks/, so
    // __dirname no longer sits where it did when everything was one file.
    void win.loadFile(path.join(app.getAppPath(), 'out/renderer/index.html'));
  }

  // The page holds the window back only while it has unsaved edits (App.tsx, `beforeunload`).
  win.webContents.on('will-prevent-unload', (event) => {
    // The archive is closed by now, so there is nothing to go back to; the update asked before it began.
    if (isQuitting) {
      event.preventDefault();
      return;
    }
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      message: 'Unsaved changes',
      detail: 'Some of your changes are not saved yet. If you discard them, they are lost.',
      buttons: ['Keep editing', 'Discard'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (choice === 1) {
      // For this event, preventing the default lets the window close.
      event.preventDefault();
      return;
    }
    quitAfterClose = false;
    quitPending = false;
  });

  win.on('closed', () => {
    mainWindow = null;
    if (quitAfterClose) {
      quitAfterClose = false;
      void finishQuit();
    }
  });

  return win;
}

function createUpdateService(): UpdateService {
  return new UpdateService({
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    appImage: process.env.APPIMAGE,
    appDir: process.env.APPDIR,
    execPath: process.execPath,
    currentVersion: app.getVersion(),
    updaterFactory: async () =>
      process.platform === 'darwin'
        ? (await import('./mac-updater')).createMacUpdater()
        : createAppImageUpdater(),
    fetch: (url, init) => fetch(url, init),
    useGitHubReleaseLookup:
      app.isPackaged && usesGitHubFeed(path.join(process.resourcesPath, 'app-update.yml')),
    sendState: (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('teka:updateState', state);
      }
    },
    closeArchive: () => archiveService.close(),
    setQuitting: (quitting) => {
      isQuitting = quitting;
    },
    releaseInstanceLock: () => app.releaseSingleInstanceLock(),
    relaunch: (execPath) => {
      if (process.platform === 'darwin') {
        app.relaunch();
        return;
      }
      // app.relaunch() would point into the AppImage mount, which goes away with this process.
      if (!execPath) return;
      const child = spawn(execPath, [], { detached: true, stdio: 'ignore' });
      child.on('error', (err) => console.warn('[TEKA] Could not restart:', err));
      child.unref();
    },
    exit: () => app.exit(0),
  });
}

/** Once, for the first window: drop the previous version's backup, then look for a newer one. */
function scheduleUpdateStartup(win: BrowserWindow, updateService: UpdateService): void {
  win.webContents.once('did-finish-load', () => {
    void updateService.cleanupBackup();
    setTimeout(() => {
      const { checkForUpdatesOnStartup, installUpdatesAutomatically } =
        archiveService.getAppSettings();
      void updateService.runStartup({
        check: checkForUpdatesOnStartup !== false,
        auto: installUpdatesAutomatically === true,
      });
    }, STARTUP_UPDATE_CHECK_DELAY_MS);
  });
}

app.whenReady().then(() => {
  registerThumbProtocolHandler(archiveService);
  registerPortfolioProtocolHandler(portfolioImageRegistry);
  updateService = createUpdateService();
  registerIpcHandlers(archiveService, () => mainWindow, updateService, portfolioService, websiteService);
  archiveService.setExternalChangeListener(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('teka:archiveExternalChange');
    }
  });
  archiveService.setVaultLinkListener((status) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('teka:vaultLinkStatus', status);
    }
  });
  // Folders are renamed in the file manager, so coming back to the window is when to look.
  app.on('browser-window-focus', () => {
    void archiveService.checkVaultLink().catch((err: unknown) => {
      console.warn('[TEKA] Could not check the vault folder:', err);
    });
  });
  mainWindow = createWindow();
  scheduleUpdateStartup(mainWindow, updateService);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

async function finishQuit(): Promise<void> {
  try {
    // Installing closes the archive itself, before it touches the app.
    const result = await updateService?.installOnQuit();
    if (!result?.archiveClosed) await archiveService.close();
  } catch (err) {
    console.warn('[TEKA] Could not close cleanly:', err);
  } finally {
    isQuitting = true;
    app.quit();
  }
}

app.on('before-quit', (event) => {
  if (isQuitting) return;
  event.preventDefault();
  // A second quit must not end the process while the archive closes or the app is being replaced.
  if (quitPending) return;
  quitPending = true;
  if (mainWindow && !mainWindow.isDestroyed()) {
    // The window goes first: it may ask about unsaved edits, and the archive must still be open if the user stays.
    quitAfterClose = true;
    mainWindow.close();
    return;
  }
  void finishQuit();
});
