import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TekaApi } from '../../src/shared/ipc';

declare const window: { teka: TekaApi };

const electronMock = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  return {
    app: {
      isPackaged: false,
      getAppPath: () => process.cwd(),
      getSystemLocale: () => 'en-US',
    },
    ipcMain: {
      handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
        handlers.set(channel, fn);
      },
    },
    ipcRenderer: {
      invoke: vi.fn(async (channel: string, ...args: unknown[]) => {
        const handler = handlers.get(channel);
        if (!handler) throw new Error(`No IPC handler registered for channel: ${channel}`);
        return await handler({}, ...args);
      }),
      on: () => {},
      removeListener: () => {},
    },
    contextBridge: {
      exposeInMainWorld: (key: string, api: unknown) => {
        const globalWithWindow = globalThis as unknown as { window?: Record<string, unknown> };
        globalWithWindow.window ??= {};
        globalWithWindow.window[key] = api;
      },
    },
    shell: {
      openPath: vi.fn(async () => ''),
    },
  };
});

vi.mock('electron', () => electronMock);

import type { ArchiveService } from '../../src/core/archive-service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { websiteKitPath } from '../../src/core/website/write';
import { registerWebsiteIpcHandlers } from '../../src/electron/website/ipc';
import { WebsiteService } from '../../src/electron/website/service';
import '../../src/electron/preload';
import type {
  ArtworkSummary,
  DualLayerMetadata,
  FileRecord,
  ImageStack,
} from '../../src/shared/types';

let tmp: string;
let vault: string;
let source: string;
let openVaultRoot: string | null;
let openFolderSpy: ReturnType<typeof vi.fn<(folderPath: string) => Promise<string>>>;

function artwork(n: number): ArtworkSummary {
  return {
    artworkInvNo: `INV-${String(n).padStart(4, '0')}`,
    title: `Example work ${n}`,
    creator: 'Marcel Broodthaers',
    year: '1968',
    dimensionsRaw: '40 x 30 cm',
    heightCm: null,
    widthCm: null,
    depthCm: null,
    medium: 'Oil on canvas',
    copyright: null,
    stackCount: 1,
    folderPathNfc: null,
  };
}

function stack(n: number, file: Partial<FileRecord> = {}): ImageStack {
  const record = {
    fileId: `f${n}`,
    shotKey: `shot-${n}`,
    rawFsPath: source,
    canonicalNfcPath: source,
    relativeNfcPath: 'photo_web.jpg',
    parentDirNfc: vault,
    logicalParentDirNfc: vault,
    fileNameNfc: 'photo_web.jpg',
    extension: '.jpg',
    assetRole: 'work_stack',
    imageRole: 'web',
    mediaFamily: 'raster',
    pixelWidth: 64,
    pixelHeight: 48,
    stSize: 100,
    stMtimeMs: 1,
    isDataless: false,
    imageDataHash: `hash-${n}`,
    headTailHash: null,
    xmpDocId: null,
    stackOrder: null,
    metadataJson: null,
    ...file,
  } as FileRecord;
  return {
    shotKey: record.shotKey,
    baseName: 'photo',
    logicalParentDirNfc: vault,
    assetRole: 'work_stack',
    files: [record],
    parsed: {},
    metadata: {
      destinations: ['website'],
      artworks: [{ invNo: artwork(n).artworkInvNo }],
    } as unknown as DualLayerMetadata,
  } as unknown as ImageStack;
}

function makeArchive(artworks: ArtworkSummary[], stacks: ImageStack[]): ArchiveService {
  const platform = createDefaultPlatformAdapter({
    cacheBaseDirOverride: path.join(tmp, 'cache'),
    configBaseDirOverride: path.join(tmp, 'config'),
  });
  return {
    getOpenVaultRoot: () => openVaultRoot,
    getPlatform: () => platform,
    assertVaultWritable: async () => undefined,
    getExifTool: () => undefined,
    listArtworks: () => artworks,
    listEvents: () => [],
    listStacks: () => stacks,
    getArtistProfile: () => ({ artistName: 'Marcel Broodthaers' }),
    getUserProfile: () => ({ displayName: 'Marcel Broodthaers' }),
  } as unknown as ArchiveService;
}

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-website-ipc-'));
  vault = path.join(tmp, 'vault');
  fs.mkdirSync(vault);
  openVaultRoot = vault;
  source = path.join(vault, 'photo_web.jpg');
  await sharp({
    create: { width: 64, height: 48, channels: 3, background: { r: 80, g: 80, b: 80 } },
  })
    .jpeg()
    .toFile(source);
  electronMock.ipcRenderer.invoke.mockClear();
  openFolderSpy = vi.fn(async () => '');
  registerWebsiteIpcHandlers(
    new WebsiteService(makeArchive([artwork(1)], [stack(1)])),
    undefined,
    { openFolder: openFolderSpy },
  );
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('website kit IPC', () => {
  it('exports to <vault>/_exports/website without returning any filesystem path', async () => {
    const reply = await window.teka.websiteExportKit();
    expect(reply).toEqual({
      ok: true,
      data: { workCount: 1, imageCount: 1 },
    });
    expect(reply.ok && 'path' in reply.data).toBe(false);
    expect(fs.existsSync(path.join(websiteKitPath(vault), 'catalogue.json'))).toBe(true);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith('teka:websiteExportKit');
  });

  it('previews without writing, then compares with the last exported kit', async () => {
    const first = await window.teka.websitePreviewKit();
    expect(first.ok && first.data).toMatchObject({
      workCount: 1,
      imageCount: 1,
      works: [{ name: 'Example work 1', imageCount: 1 }],
      comparison: { status: 'none' },
    });
    expect(fs.existsSync(path.join(vault, '_exports'))).toBe(false);

    const exported = await window.teka.websiteExportKit();
    expect(exported).toEqual({ ok: true, data: { workCount: 1, imageCount: 1 } });

    const again = await window.teka.websitePreviewKit();
    expect(again.ok && again.data.comparison).toMatchObject({
      status: 'compared',
      changes: { added: [], removed: [], changed: [], events: [] },
    });

    await expect(
      electronMock.ipcRenderer.invoke('teka:websitePreviewKit', tmp),
    ).rejects.toThrow(/takes no arguments/);

    openVaultRoot = null;
    const closed = await window.teka.websitePreviewKit();
    expect(!closed.ok && closed.message).toContain('Open a vault first');
  });

  it('rejects any destination path or extra argument sent directly to IPC', async () => {
    const outside = path.join(tmp, 'outside-target');
    await expect(
      electronMock.ipcRenderer.invoke('teka:websiteExportKit', outside),
    ).rejects.toThrow(/takes no arguments/);
    await expect(
      electronMock.ipcRenderer.invoke('teka:websiteExportKit', { outputPath: outside }),
    ).rejects.toThrow(/takes no arguments/);
    expect(fs.existsSync(outside)).toBe(false);
    expect(fs.existsSync(websiteKitPath(vault))).toBe(false);

    await expect(
      electronMock.ipcRenderer.invoke('teka:websiteShowExportedFolder', outside),
    ).rejects.toThrow(/takes no arguments/);
    expect(openFolderSpy).not.toHaveBeenCalled();
  });

  it('drops any forced extra argument at the preload boundary', async () => {
    const outside = path.join(tmp, 'outside-preload');
    const reply = await (
      window.teka.websiteExportKit as unknown as (dest: string) => Promise<unknown>
    )(outside);
    expect(reply).toEqual({
      ok: true,
      data: { workCount: 1, imageCount: 1 },
    });
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith('teka:websiteExportKit');
    expect(fs.existsSync(outside)).toBe(false);
    expect(fs.existsSync(websiteKitPath(vault))).toBe(true);
  });

  it('opens only the ordinary <vault>/_exports/website folder and never leaks raw OS errors', async () => {
    // Missing folder before export.
    const missing = await window.teka.websiteShowExportedFolder();
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.code).toBe('NOT_FOUND');
      expect(missing.message).toContain('could not find the website kit folder');
    }
    expect(openFolderSpy).not.toHaveBeenCalled();

    // After export, opens the exact kit directory.
    await window.teka.websiteExportKit();
    const shown = await window.teka.websiteShowExportedFolder();
    expect(shown).toEqual({ ok: true, data: { shown: true } });
    expect(openFolderSpy).toHaveBeenCalledWith(websiteKitPath(vault));

    // Raw OS error is hidden behind a plain-English message.
    openFolderSpy.mockResolvedValueOnce(`ENOENT: /secret/internal/${tmp}`);
    const openFail = await window.teka.websiteShowExportedFolder();
    expect(openFail.ok).toBe(false);
    if (!openFail.ok) {
      expect(openFail.code).toBe('OPEN_FAILED');
      expect(openFail.message).not.toContain(tmp);
      expect(openFail.message).not.toContain('ENOENT');
    }

    // Symlinked folder is refused.
    fs.rmSync(websiteKitPath(vault), { recursive: true, force: true });
    const target = path.join(tmp, 'elsewhere');
    fs.mkdirSync(target);
    fs.symlinkSync(target, websiteKitPath(vault));
    const symlinked = await window.teka.websiteShowExportedFolder();
    expect(symlinked.ok).toBe(false);
    if (!symlinked.ok) {
      expect(symlinked.code).toBe('NOT_FOUND');
      expect(symlinked.message).toContain('not an ordinary folder');
    }
  });

  it('maps WebsiteExportError and unexpected errors safely and preserves the previous kit', async () => {
    await window.teka.websiteExportKit();
    const beforeCatalogue = fs.readFileSync(
      path.join(websiteKitPath(vault), 'catalogue.json'),
      'utf8',
    );

    registerWebsiteIpcHandlers(
      new WebsiteService(makeArchive([artwork(1)], [stack(1, { isDataless: true })])),
      undefined,
      { openFolder: openFolderSpy },
    );
    const cloudFail = await window.teka.websiteExportKit();
    expect(cloudFail.ok).toBe(false);
    if (!cloudFail.ok) {
      expect(cloudFail.code).toBe('EXPORT_FAILED');
      expect(cloudFail.message).toContain('stored in the cloud');
    }
    expect(
      fs.readFileSync(path.join(websiteKitPath(vault), 'catalogue.json'), 'utf8'),
    ).toBe(beforeCatalogue);

    // Unexpected internal error message never leaks to the renderer.
    registerWebsiteIpcHandlers(
      {
        export: async () => {
          throw new Error(`INTERNAL_CANARY ${tmp}`);
        },
        resolveExistingKitFolder: () => websiteKitPath(vault),
      } as unknown as WebsiteService,
      undefined,
      { openFolder: openFolderSpy },
    );
    const unexpected = await window.teka.websiteExportKit();
    expect(unexpected.ok).toBe(false);
    if (!unexpected.ok) {
      expect(unexpected.code).toBe('EXPORT_FAILED');
      expect(unexpected.message).not.toContain('INTERNAL_CANARY');
      expect(unexpected.message).not.toContain(tmp);
      expect(unexpected.message).toContain('previous export is unchanged');
    }
  });

  it('returns plain-English errors cleanly when no vault is open', async () => {
    openVaultRoot = null;
    const exported = await window.teka.websiteExportKit();
    expect(exported.ok).toBe(false);
    if (!exported.ok) {
      expect(exported.message).toContain('Open a vault first');
    }
    const opened = await window.teka.websiteShowExportedFolder();
    expect(opened.ok).toBe(false);
    if (!opened.ok) {
      expect(opened.message).toContain('Open a vault first');
    }
    expect(openFolderSpy).not.toHaveBeenCalled();
  });
});
