import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TekaApi } from '../../src/shared/ipc';
import type { DisagreementFilter, RecordDisagreement } from '../../src/shared/types';

declare const window: { teka: TekaApi };

const electronMock = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();

  return {
    handlers,
    ipcMain: {
      handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
        handlers.set(channel, fn);
      },
    },
    ipcRenderer: {
      invoke: async (channel: string, ...args: unknown[]) => {
        const handler = handlers.get(channel);
        if (!handler) {
          throw new Error(`No IPC handler registered for channel: ${channel}`);
        }
        return await handler({}, ...args);
      },
      on: () => {},
      removeListener: () => {},
    },
    contextBridge: {
      exposeInMainWorld: (key: string, api: unknown) => {
        const globalWithWindow = globalThis as unknown as {
          window?: Record<string, unknown>;
        };
        globalWithWindow.window ??= {};
        globalWithWindow.window[key] = api;
      },
    },
    dialog: {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => ({ canceled: true, filePath: '' }),
    },
    shell: {
      openPath: async () => '',
      showItemInFolder: () => {},
    },
  };
});

vi.mock('electron', () => ({
  ipcMain: electronMock.ipcMain,
  ipcRenderer: electronMock.ipcRenderer,
  contextBridge: electronMock.contextBridge,
  dialog: electronMock.dialog,
  shell: electronMock.shell,
}));

import type { ArchiveService } from '../../src/core/archive-service';
import { registerIpcHandlers } from '../../src/electron/ipc-handlers';
import '../../src/electron/preload';

const SAMPLE_DISAGREEMENTS: RecordDisagreement[] = [
  {
    entityType: 'artwork',
    entityId: 'TK-26-0001',
    field: 'year',
    values: [
      { value: '2025', files: ['work_web_crop.jpg'] },
      { value: '2026', files: ['work_web_wall.jpg'] },
    ],
  },
];

describe('listDisagreements IPC & preload contract', () => {
  const listDisagreements = vi.fn((_filter?: DisagreementFilter) => SAMPLE_DISAGREEMENTS);

  beforeEach(() => {
    electronMock.handlers.clear();
    listDisagreements.mockClear();
    const fakeService = {
      listDisagreements,
    } as unknown as ArchiveService;
    registerIpcHandlers(fakeService, () => null);
  });

  it('forwards optional filter through preload to teka:listDisagreements and returns the list', async () => {
    expect(await window.teka.listDisagreements()).toEqual(SAMPLE_DISAGREEMENTS);
    expect(listDisagreements).toHaveBeenCalledWith(undefined);

    const filter: DisagreementFilter = { entityType: 'artwork', entityId: 'TK-26-0001' };
    expect(await window.teka.listDisagreements(filter)).toEqual(SAMPLE_DISAGREEMENTS);
    expect(listDisagreements).toHaveBeenLastCalledWith(filter);
  });

  it('rejects malformed filter arguments', async () => {
    await expect(
      window.teka.listDisagreements('bad' as unknown as DisagreementFilter),
    ).rejects.toThrow(/filter must be an object/i);
    await expect(
      window.teka.listDisagreements({ entityType: 'folder' } as unknown as DisagreementFilter),
    ).rejects.toThrow(/entityType/i);
    await expect(
      window.teka.listDisagreements({ entityId: 42 } as unknown as DisagreementFilter),
    ).rejects.toThrow(/entityId/i);
  });
});
