import { BrowserWindow, dialog, ipcMain } from 'electron';
import type {
  CreateVersionInput,
  SaveOptions,
} from '../../core/portfolio/store';
import type { LayoutRole, Master, Version, VersionId } from '../../core/portfolio/types';
import type { PortfolioCustomizeLayoutInput } from '../../shared/ipc';
import type { CallTracker } from '../update-service';
import type {
  PortfolioExportPdfInput,
  PortfolioPreviewInput,
  PortfolioService,
} from './service';

function requireNonEmptyString(val: unknown, label: string): string {
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new Error(`Invalid IPC argument: ${label} must be a non-empty string`);
  }
  return val;
}

const VALID_LAYOUT_ROLES = new Set<LayoutRole>(['opener', 'pair', 'wide']);

function requireLayoutRole(val: unknown, label: string): LayoutRole {
  if (typeof val !== 'string' || !VALID_LAYOUT_ROLES.has(val as LayoutRole)) {
    throw new Error(`Invalid IPC argument: ${label} must be "opener", "pair", or "wide"`);
  }
  return val as LayoutRole;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function parseSaveOptions(raw: unknown): SaveOptions {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) {
    throw new Error('Invalid IPC argument: save options must be an object');
  }
  if (raw.expectedRevision !== undefined && typeof raw.expectedRevision !== 'string') {
    throw new Error('Invalid IPC argument: expectedRevision must be a string');
  }
  return {
    ...(raw.expectedRevision !== undefined ? { expectedRevision: raw.expectedRevision } : {}),
  };
}

/**
 * Registers all `teka:portfolio*` IPC handlers with the main-process `CallTracker`.
 * Handlers use `handleSafe(...)` literally so `tests/architecture/ipc-channel-parity.test.ts`
 * verifies full preload/main parity.
 */
export function registerPortfolioIpcHandlers(
  portfolioService: PortfolioService,
  tracker?: CallTracker,
): void {
  const handleSafe = <TArgs extends unknown[], TResult>(
    channel: string,
    fn: (event: Electron.IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> | TResult,
  ): void => {
    ipcMain.handle(channel, async (event, ...args) => {
      try {
        const call = () => fn(event, ...(args as TArgs));
        return await (tracker ? tracker.run(call) : call());
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(msg, { cause: err });
      }
    });
  };

  handleSafe('teka:portfolioLoad', async () => portfolioService.load());

  handleSafe(
    'teka:portfolioSaveMaster',
    async (_e, master: Master, options?: unknown) =>
      portfolioService.saveMaster(master, parseSaveOptions(options)),
  );

  handleSafe(
    'teka:portfolioSaveVersion',
    async (_e, version: Version, options?: unknown) =>
      portfolioService.saveVersion(version, parseSaveOptions(options)),
  );

  handleSafe(
    'teka:portfolioCreateVersion',
    async (_e, input: CreateVersionInput) => {
      if (!isPlainObject(input)) {
        throw new Error('Invalid IPC argument: input must be an object');
      }
      requireNonEmptyString(input.name, 'input.name');
      return portfolioService.createVersion(input);
    },
  );

  handleSafe(
    'teka:portfolioDuplicateVersion',
    async (_e, sourceVersionId: VersionId, newName: string, newId?: VersionId) =>
      portfolioService.duplicateVersion(
        requireNonEmptyString(sourceVersionId, 'sourceVersionId'),
        requireNonEmptyString(newName, 'newName'),
        newId !== undefined ? requireNonEmptyString(newId, 'newId') : undefined,
      ),
  );

  handleSafe(
    'teka:portfolioDeleteVersion',
    async (_e, versionId: VersionId) =>
      portfolioService.deleteVersion(requireNonEmptyString(versionId, 'versionId')),
  );

  handleSafe(
    'teka:portfolioPreview',
    async (_e, input?: PortfolioPreviewInput) => {
      if (input !== undefined && input !== null && !isPlainObject(input)) {
        throw new Error('Invalid IPC argument: preview input must be an object');
      }
      return portfolioService.preview(input ?? {});
    },
  );

  handleSafe(
    'teka:portfolioExportPdf',
    async (_e, input: PortfolioExportPdfInput) => {
      if (!isPlainObject(input)) {
        throw new Error('Invalid IPC argument: export input must be an object');
      }
      // Only the version id crosses over: the window never chooses where or what is written.
      return portfolioService.exportPdf({
        versionId: requireNonEmptyString(input.versionId, 'input.versionId'),
      });
    },
  );

  handleSafe(
    'teka:portfolioShowExportedPdf',
    async (_e, filePath: string) =>
      portfolioService.showExportedPdf(requireNonEmptyString(filePath, 'filePath')),
  );

  handleSafe('teka:portfolioListLayouts', async () => portfolioService.listLayouts());

  handleSafe('teka:portfolioListComputerFonts', async () => portfolioService.listComputerFonts());

  handleSafe('teka:portfolioAddComputerFont', async (_e, family: string) =>
    portfolioService.addComputerFont(requireNonEmptyString(family, 'family')),
  );

  // The window never names a file: the person picks it in the system's own dialog.
  handleSafe('teka:portfolioAddFontFiles', async (event) => {
    const options: Electron.OpenDialogOptions = {
      title: 'Choose a font file',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Font files', extensions: ['ttf', 'otf', 'woff2'] }],
    };
    const win = BrowserWindow.fromWebContents(event.sender);
    const picked = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (picked.canceled || picked.filePaths.length === 0) return { ok: true, data: null };
    return portfolioService.addFontFiles(picked.filePaths);
  });

  handleSafe('teka:portfolioRemoveFont', async (_e, fontId: string) =>
    portfolioService.removeFont(requireNonEmptyString(fontId, 'fontId')),
  );

  handleSafe(
    'teka:portfolioCustomizeLayout',
    async (_e, input: unknown) => {
      if (!isPlainObject(input)) {
        throw new Error('Invalid IPC argument: input must be an object');
      }
      const parsed: PortfolioCustomizeLayoutInput = {
        sourceRole: requireLayoutRole(input.sourceRole, 'input.sourceRole'),
        newId: requireNonEmptyString(input.newId, 'input.newId'),
      };
      if (input.sourceLayoutId !== undefined) {
        parsed.sourceLayoutId = requireNonEmptyString(input.sourceLayoutId, 'input.sourceLayoutId');
      }
      if (input.newName !== undefined) {
        if (typeof input.newName !== 'string') {
          throw new Error('Invalid IPC argument: input.newName must be a string');
        }
        parsed.newName = input.newName;
      }
      return portfolioService.customizeLayout(parsed);
    },
  );

  handleSafe(
    'teka:portfolioShowLayoutFolder',
    async (_e, layoutId: string) =>
      portfolioService.showLayoutFolder(requireNonEmptyString(layoutId, 'layoutId')),
  );
}
