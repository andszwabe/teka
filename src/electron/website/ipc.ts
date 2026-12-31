import { ipcMain, shell } from 'electron';
import { WebsiteExportError } from '../../core/website/write';
import type {
  WebsiteExportKitResult,
  WebsiteKitSummary,
  WebsiteReply,
} from '../../shared/ipc';
import type { CallTracker } from '../update-service';
import type { WebsiteService } from './service';

const EXPORT_FAILED_MESSAGE =
  'TEKA could not create the website files. Your previous export is unchanged. Check that the vault folder is available, then try again.';
const PREVIEW_FAILED_MESSAGE =
  'TEKA could not check what would be exported, so nothing was written. Check that the vault folder is available, then try again.';
const OPEN_FAILED_MESSAGE =
  'TEKA could not open the website kit folder. Check that the vault folder is available, then try again.';

export interface WebsiteIpcOptions {
  openFolder?: (folderPath: string) => Promise<string>;
}

function assertNoArguments(args: unknown[], channel: string): void {
  if (args.some((arg) => arg !== undefined)) {
    throw new Error(`Invalid IPC argument: ${channel} takes no arguments`);
  }
}

/**
 * Registers zero-argument `teka:website*` IPC handlers with the main-process `CallTracker`.
 * Handlers use `handleSafe(...)` literally so `tests/architecture/ipc-channel-parity.test.ts`
 * verifies full preload/main parity.
 */
export function registerWebsiteIpcHandlers(
  websiteService: WebsiteService,
  tracker?: CallTracker,
  options?: WebsiteIpcOptions,
): void {
  const openFolder = options?.openFolder ?? ((dirPath: string) => shell.openPath(dirPath));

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

  handleSafe(
    'teka:websitePreviewKit',
    async (_e, ...args: unknown[]): Promise<WebsiteReply<WebsiteKitSummary>> => {
      assertNoArguments(args, 'teka:websitePreviewKit');
      try {
        return { ok: true, data: await websiteService.preview() };
      } catch (err) {
        if (err instanceof WebsiteExportError) {
          return { ok: false, code: 'EXPORT_FAILED', message: err.message };
        }
        console.warn('[TEKA] Website preview IPC failed:', err);
        return { ok: false, code: 'EXPORT_FAILED', message: PREVIEW_FAILED_MESSAGE };
      }
    },
  );

  handleSafe(
    'teka:websiteExportKit',
    async (_e, ...args: unknown[]): Promise<WebsiteReply<WebsiteExportKitResult>> => {
      assertNoArguments(args, 'teka:websiteExportKit');
      try {
        const result = await websiteService.export();
        return {
          ok: true,
          data: {
            workCount: result.workCount,
            imageCount: result.imageCount,
          },
        };
      } catch (err) {
        if (err instanceof WebsiteExportError) {
          return { ok: false, code: 'EXPORT_FAILED', message: err.message };
        }
        console.warn('[TEKA] Website export IPC failed:', err);
        return { ok: false, code: 'EXPORT_FAILED', message: EXPORT_FAILED_MESSAGE };
      }
    },
  );

  handleSafe(
    'teka:websiteShowExportedFolder',
    async (_e, ...args: unknown[]): Promise<WebsiteReply<{ shown: boolean }>> => {
      assertNoArguments(args, 'teka:websiteShowExportedFolder');
      try {
        const dir = websiteService.resolveExistingKitFolder();
        const openError = await openFolder(dir);
        if (openError) {
          console.warn('[TEKA] Could not open website kit folder:', openError);
          return { ok: false, code: 'OPEN_FAILED', message: OPEN_FAILED_MESSAGE };
        }
        return { ok: true, data: { shown: true } };
      } catch (err) {
        if (err instanceof WebsiteExportError) {
          return { ok: false, code: 'NOT_FOUND', message: err.message };
        }
        console.warn('[TEKA] Could not open website kit folder:', err);
        return { ok: false, code: 'OPEN_FAILED', message: OPEN_FAILED_MESSAGE };
      }
    },
  );
}
