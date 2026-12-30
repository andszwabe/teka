import { ipcMain } from 'electron';
import type {
  CreateVersionInput,
  SaveOptions,
} from '../../core/portfolio/store';
import type { Master, Version, VersionId } from '../../core/portfolio/types';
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
      requireNonEmptyString(input.versionId, 'input.versionId');
      return portfolioService.exportPdf(input);
    },
  );

  handleSafe(
    'teka:portfolioShowExportedPdf',
    async (_e, filePath: string) =>
      portfolioService.showExportedPdf(requireNonEmptyString(filePath, 'filePath')),
  );
}
