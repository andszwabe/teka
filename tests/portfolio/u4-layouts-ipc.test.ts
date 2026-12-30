import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
      invoke: async (channel: string, ...args: unknown[]) => {
        const handler = handlers.get(channel);
        if (!handler) throw new Error(`No IPC handler registered for channel: ${channel}`);
        return await handler({}, ...args);
      },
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
    dialog: {},
    shell: {
      showItemInFolder: vi.fn(),
    },
    protocol: {
      registerSchemesAsPrivileged: vi.fn(),
      handle: vi.fn(),
    },
    BrowserWindow: class {},
    session: {
      fromPartition: vi.fn(),
    },
  };
});

vi.mock('electron', () => electronMock);

import type { ArchiveService } from '../../src/core/archive-service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { Snapshot } from '../../src/core/portfolio';
import {
  PortfolioImageRegistry,
  PortfolioService,
  registerPortfolioIpcHandlers,
  type PortfolioElectronRenderer,
} from '../../src/electron/portfolio';
import '../../src/electron/preload';
import { createPortfolioFixtureSnapshot } from '../fixtures/portfolio';

describe('U4 custom Layouts IPC, validation, fallback, and app-update survival', () => {
  let tmpRoot: string;
  let vaultRoot: string;
  let cacheDir: string;
  let dataDir: string;
  let snapshot: Snapshot;
  let showSpy: ReturnType<typeof vi.fn<(filePath: string) => void>>;
  let fakeArchiveService: ArchiveService;
  let fakeRenderer: PortfolioElectronRenderer;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-u4-layouts-'));
    vaultRoot = path.join(tmpRoot, 'vault');
    cacheDir = path.join(tmpRoot, 'cache');
    dataDir = path.join(tmpRoot, 'data');
    fs.mkdirSync(vaultRoot, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: dataDir,
    });
    fakeArchiveService = {
      getOpenVaultRoot: () => vaultRoot,
      getPlatform: () => platform,
      assertVaultWritable: async () => undefined,
      getExifTool: () => undefined,
    } as unknown as ArchiveService;

    snapshot = createPortfolioFixtureSnapshot();
    showSpy = vi.fn<(filePath: string) => void>();
    fakeRenderer = {
      measureOverflow: async () => [],
      renderPdf: async () => Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'ascii'),
      getBlockedRequests: () => [],
      dispose: async () => undefined,
    };

    const service = new PortfolioService(fakeArchiveService, {
      imageRegistry: new PortfolioImageRegistry(),
      showItemInFolder: showSpy,
      snapshotOverride: () => snapshot,
      rendererFactory: () => fakeRenderer,
    });
    registerPortfolioIpcHandlers(service);
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('lists built-in Layouts with role expectations, customises copies, and reveals folders', async () => {
    const initial = await window.teka.portfolioListLayouts();
    expect(initial.ok).toBe(true);
    if (!initial.ok) return;

    expect(initial.data.map((l) => l.id)).toEqual(['opener', 'pair', 'wide']);
    expect(initial.data.find((l) => l.id === 'opener')?.images).toEqual({ min: 0, max: 1 });
    expect(initial.data.find((l) => l.id === 'pair')?.images).toEqual({ min: 2, max: 2 });
    expect(initial.data.find((l) => l.id === 'wide')?.images).toEqual({ min: 1, max: 1 });
    expect(initial.data.every((l) => l.builtIn && l.valid && (l.textTiers?.length ?? 0) > 0)).toBe(
      true,
    );

    const created = await window.teka.portfolioCustomizeLayout({
      sourceRole: 'wide',
      newId: 'gallery-wide',
      newName: 'Example Gallery Wide',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    expect(created.data.layout.id).toBe('gallery-wide');
    expect(created.data.layout.name).toBe('Example Gallery Wide');
    expect(created.data.layout.role).toBe('wide');
    expect(created.data.layout.builtIn).toBe(false);
    expect(created.data.layout.valid).toBe(true);
    expect(created.data.layouts.map((l) => l.id)).toEqual([
      'opener',
      'pair',
      'wide',
      'gallery-wide',
    ]);

    const layoutDir = path.join(vaultRoot, '.teka', 'layouts', 'gallery-wide');
    for (const fileName of ['layout.json', 'template.liquid', 'style.css', 'README.md']) {
      expect(fs.existsSync(path.join(layoutDir, fileName))).toBe(true);
    }

    // Customise a copy from an existing valid custom Layout.
    const copiedFromCustom = await window.teka.portfolioCustomizeLayout({
      sourceRole: 'wide',
      sourceLayoutId: 'gallery-wide',
      newId: 'gallery-wide-v2',
      newName: 'Example Gallery Wide 2',
    });
    expect(copiedFromCustom.ok).toBe(true);
    if (!copiedFromCustom.ok) return;
    expect(copiedFromCustom.data.layout.id).toBe('gallery-wide-v2');
    expect(copiedFromCustom.data.layout.name).toBe('Example Gallery Wide 2');
    expect(copiedFromCustom.data.layout.valid).toBe(true);

    // Show folder reveals the custom Layout directory inside the vault.
    const shown = await window.teka.portfolioShowLayoutFolder('gallery-wide');
    expect(shown.ok).toBe(true);
    expect(showSpy).toHaveBeenCalledWith(layoutDir);
  });

  it('rejects invalid, reserved, duplicate, and traversal Layout IPC arguments', async () => {
    await expect(
      window.teka.portfolioCustomizeLayout({
        sourceRole: 'invalid' as 'wide',
        newId: 'bad-role',
      }),
    ).rejects.toThrow(/sourceRole/);

    await expect(
      window.teka.portfolioCustomizeLayout(null as unknown as { sourceRole: 'wide'; newId: string }),
    ).rejects.toThrow(/object/);

    const traversal = await window.teka.portfolioCustomizeLayout({
      sourceRole: 'opener',
      newId: '../escape',
    });
    expect(traversal.ok).toBe(false);
    if (!traversal.ok) expect(traversal.code).toBe('VALIDATION_ERROR');

    const badName = await window.teka.portfolioCustomizeLayout({
      sourceRole: 'opener',
      newId: 'Bad Name',
    });
    expect(badName.ok).toBe(false);
    if (!badName.ok) expect(badName.code).toBe('VALIDATION_ERROR');

    const reserved = await window.teka.portfolioCustomizeLayout({
      sourceRole: 'opener',
      newId: 'opener',
    });
    expect(reserved.ok).toBe(false);
    if (!reserved.ok) expect(reserved.code).toBe('VALIDATION_ERROR');

    expect(
      (
        await window.teka.portfolioCustomizeLayout({
          sourceRole: 'pair',
          newId: 'dup-pair',
        })
      ).ok,
    ).toBe(true);
    const duplicate = await window.teka.portfolioCustomizeLayout({
      sourceRole: 'pair',
      newId: 'dup-pair',
    });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.code).toBe('VALIDATION_ERROR');

    const showBuiltIn = await window.teka.portfolioShowLayoutFolder('opener');
    expect(showBuiltIn.ok).toBe(false);
    if (!showBuiltIn.ok) expect(showBuiltIn.code).toBe('INVALID_PATH');

    const showTraversal = await window.teka.portfolioShowLayoutFolder('../portfolios');
    expect(showTraversal.ok).toBe(false);
    if (!showTraversal.ok) expect(showTraversal.code).toBe('INVALID_PATH');

    const showMissing = await window.teka.portfolioShowLayoutFolder('does-not-exist');
    expect(showMissing.ok).toBe(false);
    if (!showMissing.ok) expect(showMissing.code).toBe('INVALID_PATH');
    expect(showSpy).not.toHaveBeenCalled();
  });

  it('falls back visibly with layout name and validation reason when a custom Layout is broken', async () => {
    const created = await window.teka.portfolioCustomizeLayout({
      sourceRole: 'wide',
      newId: 'broken-wide',
      newName: 'Broken Wide',
    });
    expect(created.ok).toBe(true);

    // Assign custom layout to the version's wide role.
    const loaded = await window.teka.portfolioLoad();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const version = loaded.data.versions[0].data;
    const saved = await window.teka.portfolioSaveVersion(
      {
        ...version,
        settings: { ...version.settings, layouts: { wide: 'broken-wide' } },
      },
      { expectedRevision: loaded.data.versions[0].revision },
    );
    expect(saved.ok).toBe(true);

    // Corrupt template with disallowed <script>.
    const layoutDir = path.join(vaultRoot, '.teka', 'layouts', 'broken-wide');
    fs.writeFileSync(
      path.join(layoutDir, 'template.liquid'),
      '<div class="bad"><script>alert(1)</script></div>',
      'utf8',
    );

    const reloaded = await window.teka.portfolioListLayouts();
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) return;
    const brokenEntry = reloaded.data.find((l) => l.id === 'broken-wide');
    expect(brokenEntry).toBeDefined();
    expect(brokenEntry?.valid).toBe(false);
    expect(brokenEntry?.role).toBe('wide');
    expect(brokenEntry?.name).toBe('Broken Wide');
    expect(brokenEntry?.issues?.length ?? 0).toBeGreaterThan(0);

    // Preview succeeds without crashing and names both the failed layout and why.
    const preview = await window.teka.portfolioPreview({ versionId: version.id });
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    const fallbackWarnings = preview.data.warnings.filter((w) => w.kind === 'layout-fallback');
    expect(fallbackWarnings.length).toBeGreaterThan(0);
    expect(fallbackWarnings[0].message).toContain('Broken Wide');
    expect(fallbackWarnings[0].message).toContain('broken-wide');
    expect(fallbackWarnings[0].message.toLowerCase()).toContain('script');
    expect(fallbackWarnings[0].message).toContain('One wide photo');

    // PDF export also succeeds without crashing and preserves the enriched fallback warning.
    const exported = await window.teka.portfolioExportPdf({
      versionId: version.id,
      exportName: 'Fallback Test',
    });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const pdfWarnings = exported.data.warnings.filter((w) => w.kind === 'layout-fallback');
    expect(pdfWarnings.length).toBeGreaterThan(0);
    expect(pdfWarnings[0].message).toContain('Broken Wide');
    expect(pdfWarnings[0].message).toContain('broken-wide');

    // Corrupt layout.json itself and verify it still never crashes.
    fs.writeFileSync(path.join(layoutDir, 'layout.json'), '{not-valid-json', 'utf8');
    const badJsonList = await window.teka.portfolioListLayouts();
    expect(badJsonList.ok).toBe(true);
    if (!badJsonList.ok) return;
    const badJsonEntry = badJsonList.data.find((l) => l.id === 'broken-wide');
    expect(badJsonEntry?.valid).toBe(false);
    expect(badJsonEntry?.summary).toContain('not valid JSON');
  });

  it('preserves custom Layout files across simulated app updates and rescans', async () => {
    const created = await window.teka.portfolioCustomizeLayout({
      sourceRole: 'opener',
      newId: 'kept-opener',
      newName: 'Kept Opener',
    });
    expect(created.ok).toBe(true);

    const customDir = path.join(vaultRoot, '.teka', 'layouts', 'kept-opener');
    const customTemplatePath = path.join(customDir, 'template.liquid');
    const originalContent = fs.readFileSync(customTemplatePath, 'utf8');
    const editedContent = `${originalContent}\n<!-- custom marker kept across updates -->\n`;
    fs.writeFileSync(customTemplatePath, editedContent, 'utf8');

    // Simulate a newer app bundle with a different built-in layouts directory.
    const updatedBuiltIns = path.join(tmpRoot, 'updated-app-layouts');
    fs.cpSync(path.resolve(process.cwd(), 'resources', 'layouts'), updatedBuiltIns, {
      recursive: true,
    });
    const openerPath = path.join(updatedBuiltIns, 'opener', 'template.liquid');
    fs.writeFileSync(openerPath, `${fs.readFileSync(openerPath, 'utf8')}\n<!-- app v2 -->\n`, 'utf8');

    const updatedService = new PortfolioService(fakeArchiveService, {
      imageRegistry: new PortfolioImageRegistry(),
      builtInLayoutsDir: updatedBuiltIns,
      showItemInFolder: showSpy,
      snapshotOverride: () => snapshot,
      rendererFactory: () => fakeRenderer,
    });
    registerPortfolioIpcHandlers(updatedService);

    const loaded = await window.teka.portfolioLoad();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const kept = loaded.data.layouts.find((l) => l.id === 'kept-opener');
    expect(kept?.valid).toBe(true);
    expect(fs.readFileSync(customTemplatePath, 'utf8')).toBe(editedContent);
  });
});
