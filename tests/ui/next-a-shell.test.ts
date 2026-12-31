import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { partitionIndexedFilesByReachability } from '../../src/core/db/queries';
import { NavigationHistory } from '../../src/core/history/navigation';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { resolveOpenableVaultFolder } from '../../src/core/vault/paths';
import type { MetadataHistoryStatus, NavigationLocation } from '../../src/shared/history';
import type {
  ArchiveSummary,
  ArtworkSummary,
  EventDetail,
  EventSummary,
  FileRecord,
  ImageStack,
  PersonSummary,
  VenueSummary,
  VaultState,
} from '../../src/shared/types';
import { createFakeDom } from '../fixtures/fake-dom';
import { makeJpegBuffer } from '../fixtures/helpers';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeFileRecord(overrides: Partial<FileRecord> & { fileId: string; shotKey: string }): FileRecord {
  const fileNameNfc = overrides.fileNameNfc ?? `${path.basename(overrides.shotKey)}.jpg`;
  const parentDirNfc = overrides.parentDirNfc ?? '/vault/misc';
  return {
    rawFsPath: `${parentDirNfc}/${fileNameNfc}`,
    canonicalNfcPath: `${parentDirNfc}/${fileNameNfc}`,
    relativeNfcPath: `${parentDirNfc.replace('/vault/', '')}/${fileNameNfc}`,
    parentDirNfc,
    logicalParentDirNfc: parentDirNfc,
    fileNameNfc,
    extension: path.extname(fileNameNfc),
    assetRole: 'other',
    imageRole: 'other',
    stDev: 1,
    stIno: 1,
    stSize: 1024,
    stMtimeMs: 1_700_000_000_000,
    isDataless: false,
    imageDataHash: `hash-${overrides.fileId}`,
    pdq: null,
    headTailHash: null,
    xmpDocId: null,
    xmpInstanceId: null,
    metadataJson: null,
    indexedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeStack(
  shotKey: string,
  displayTitle: string,
  files: FileRecord[],
  overrides: Partial<ImageStack> = {},
): ImageStack {
  const primary = files[0];
  return {
    shotKey,
    baseName: path.basename(shotKey),
    displayTitle,
    logicalParentDirNfc: primary.logicalParentDirNfc,
    relativeFolderNfc: primary.logicalParentDirNfc.replace(/^\/vault\/?/, ''),
    year: '2026',
    assetRole: primary.assetRole,
    files,
    previewFile: primary.imageRole === 'web' || primary.imageRole === 'master' ? primary : null,
    hasJpeg: files.some((f) => f.extension === '.jpg'),
    hasMaster: files.some((f) => f.imageRole === 'master'),
    hasRaw: files.some((f) => f.imageRole === 'raw'),
    hasCloudOnlyFiles: files.some((f) => f.isDataless),
    totalSizeBytes: files.reduce((acc, f) => acc + f.stSize, 0),
    latestMtimeMs: 1_700_000_000_000,
    parsed: { year: '2026', title: displayTitle, dimensionsRaw: null, shotVariant: null, venue: null },
    metadata: null,
    ...overrides,
  };
}

function makeSummary(overrides: Partial<ArchiveSummary> = {}): ArchiveSummary {
  return {
    archiveRootNfc: '/vault',
    archiveHash: 'hash-next-a',
    totalFiles: 5,
    totalStacks: 3,
    unclassifiedCount: 0,
    cloudOnlyCount: 0,
    missingJpegCount: 0,
    needsDetailsCount: 1,
    otherFilesCount: 2,
    years: ['2026', '2025'],
    mediums: ['oil on canvas'],
    eventKinds: ['gallery'],
    artworkTypes: ['painting'],
    indexedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeLocation(overrides: Partial<NavigationLocation> = {}): NavigationLocation {
  return {
    stage: 'browse',
    viewMode: 'artworks',
    selection: {
      folderPathNfc: null,
      artworkInvNo: null,
      eventId: null,
      venueKey: null,
      personKey: null,
      shotKeys: [],
      loupeShotKey: null,
    },
    filters: {
      search: '',
      year: null,
      assetRole: 'all',
      missingJpegOnly: false,
      cloudOnly: false,
      artwork: {},
      event: {},
      venue: {},
      person: {},
    },
    ...overrides,
  };
}

describe('NEXT-A — Vault recents & openable vault folder guard', () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-next-a-vaults-'));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('keeps 3 opened vaults remembered across restarts (even when replaceExisting: true) and never duplicates on reopen', async () => {
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const vaultA = path.join(tmpRoot, 'vault-a');
    const vaultB = path.join(tmpRoot, 'vault-b');
    const vaultC = path.join(tmpRoot, 'vault-c');
    for (const dir of [vaultA, vaultB, vaultC]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'sample.jpg'), await makeJpegBuffer(40, 30));
    }

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc1 = new ArchiveService(platform);
    try {
      const a = await svc1.addVault({ path: vaultA });
      const b = await svc1.addVault({ path: vaultB, replaceExisting: true });
      const c = await svc1.addVault({ path: vaultC, replaceExisting: true });
      expect(c.state.vaults.map((v) => v.id)).toEqual([a.vault.id, b.vault.id, c.vault.id]);

      // Reopening an existing listed vault opens it without duplicating
      const reopened = await svc1.addVault({ path: vaultA });
      expect(reopened.state.vaults).toHaveLength(3);
      expect(reopened.state.activeVaultId).toBe(a.vault.id);
    } finally {
      await svc1.close();
    }

    // Fresh service simulates app restart reading local preferences
    const svc2 = new ArchiveService(platform);
    try {
      const state = svc2.getVaultState();
      expect(state.vaults).toHaveLength(3);
      expect(state.vaults.map((v) => v.path)).toEqual([vaultA, vaultB, vaultC]);
    } finally {
      await svc2.close();
    }
  });

  it('resolveOpenableVaultFolder allows vault root and subfolders, refuses outside, missing, traversal, and symlink escapes', () => {
    const vault = path.join(tmpRoot, 'vault');
    const sub = path.join(vault, '2026', 'misc');
    const outside = path.join(tmpRoot, 'vault-sibling');
    const escapeLink = path.join(vault, 'escape');
    const filePath = path.join(sub, 'note.txt');

    fs.mkdirSync(sub, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(filePath, 'hello');
    fs.symlinkSync(outside, escapeLink, 'dir');

    expect(resolveOpenableVaultFolder(vault, vault)).toEqual({
      ok: true,
      fsPath: fs.realpathSync(vault),
    });
    expect(resolveOpenableVaultFolder(vault, sub)).toEqual({
      ok: true,
      fsPath: fs.realpathSync(sub),
    });
    expect(resolveOpenableVaultFolder(vault, '2026/misc')).toEqual({
      ok: true,
      fsPath: fs.realpathSync(sub),
    });
    expect(resolveOpenableVaultFolder(vault, outside).ok).toBe(false);
    expect(resolveOpenableVaultFolder(vault, path.join(vault, '..', 'vault-sibling')).ok).toBe(false);
    expect(resolveOpenableVaultFolder(vault, path.join(vault, 'does-not-exist')).ok).toBe(false);
    expect(resolveOpenableVaultFolder(vault, filePath).ok).toBe(false);
    expect(resolveOpenableVaultFolder(vault, escapeLink).ok).toBe(false);
  });
});

describe('NEXT-A — Other files remainder partition invariant', () => {
  it('partitions artworks + events + other = all indexed files with zero extension filtering', () => {
    const fArtMaster = makeFileRecord({
      fileId: 'art-m',
      shotKey: '/vault/2026/w1/w1_crop',
      parentDirNfc: '/vault/2026/w1',
      fileNameNfc: 'w1_crop.tif',
      assetRole: 'work_stack',
      imageRole: 'master',
    });
    const fArtWeb = makeFileRecord({
      fileId: 'art-w',
      shotKey: '/vault/2026/w1/w1_crop',
      parentDirNfc: '/vault/2026/w1',
      fileNameNfc: 'w1_crop.jpg',
      assetRole: 'work_stack',
      imageRole: 'web',
    });
    const fEventView = makeFileRecord({
      fileId: 'ev-v',
      shotKey: '/vault/2026/ev1/view_01',
      parentDirNfc: '/vault/2026/ev1',
      fileNameNfc: 'view_01.jpg',
      assetRole: 'exhibition_view',
      imageRole: 'web',
    });
    const fEventText = makeFileRecord({
      fileId: 'ev-txt',
      shotKey: '/vault/2026/ev1/press',
      parentDirNfc: '/vault/2026/ev1',
      fileNameNfc: 'press.txt',
      assetRole: 'accompanying_text',
      imageRole: 'other',
    });
    const fOtherTyped = makeFileRecord({
      fileId: 'oth-photo',
      shotKey: '/vault/misc/ref',
      parentDirNfc: '/vault/misc',
      fileNameNfc: 'ref.jpg',
      assetRole: 'other',
      imageRole: 'web',
    });
    const fUnclassified = makeFileRecord({
      fileId: 'unclass',
      shotKey: '/vault/misc/unknown',
      parentDirNfc: '/vault/misc',
      fileNameNfc: 'unknown.jpg',
      assetRole: 'unclassified_media',
      imageRole: 'web',
    });
    const fLooseText = makeFileRecord({
      fileId: 'loose-txt',
      shotKey: '/vault/notes/bio',
      parentDirNfc: '/vault/notes',
      fileNameNfc: 'bio.md',
      assetRole: 'accompanying_text',
      imageRole: 'other',
    });
    const fConflict = makeFileRecord({
      fileId: 'conflict',
      shotKey: '/vault/misc/copy',
      parentDirNfc: '/vault/misc',
      fileNameNfc: 'shot (1).jpg',
      assetRole: 'sync_conflict',
      imageRole: 'web',
    });
    const fPdf = makeFileRecord({
      fileId: 'loose-pdf',
      shotKey: '/vault/notes/catalogue',
      parentDirNfc: '/vault/notes',
      fileNameNfc: 'catalogue.pdf',
      assetRole: 'accompanying_text',
      imageRole: 'other',
    });

    const files = [
      fArtMaster,
      fArtWeb,
      fEventView,
      fEventText,
      fOtherTyped,
      fUnclassified,
      fLooseText,
      fConflict,
      fPdf,
    ];
    const stacks = [
      makeStack(fArtMaster.shotKey, 'Work 1', [fArtMaster, fArtWeb]),
      makeStack(fEventView.shotKey, 'View 1', [fEventView]),
      makeStack(fEventText.shotKey, 'Press', [fEventText]),
      makeStack(fOtherTyped.shotKey, 'Ref', [fOtherTyped]),
      makeStack(fUnclassified.shotKey, 'Unknown', [fUnclassified]),
      makeStack(fLooseText.shotKey, 'Bio', [fLooseText]),
      makeStack(fConflict.shotKey, 'Copy', [fConflict]),
      makeStack(fPdf.shotKey, 'Catalogue', [fPdf]),
    ];

    const partition = partitionIndexedFilesByReachability({
      artworkRows: [{ artwork_inv_no: 'TK-26-0001' } as never],
      eventRows: [{ event_id: 'ev-1', default_folder_path: '/vault/2026/ev1' } as never],
      files,
      stacks,
      fileArtworks: [
        { file_id: 'art-m', artwork_inv_no: 'TK-26-0001', shot_variant: 'crop', is_primary: 1 },
      ],
      fileEvents: [{ file_id: 'ev-v', event_id: 'ev-1' }],
    });

    const union = new Set([
      ...partition.artworkFileIds,
      ...partition.eventFileIds,
      ...partition.otherFileIds,
    ]);
    expect(union).toEqual(new Set(files.map((f) => f.fileId)));
    for (const id of partition.otherFileIds) {
      expect(partition.artworkFileIds.has(id)).toBe(false);
      expect(partition.eventFileIds.has(id)).toBe(false);
    }
    expect([...partition.otherFileIds].sort()).toEqual([
      'conflict',
      'loose-pdf',
      'loose-txt',
      'oth-photo',
      'unclass',
    ]);
    expect(partition.otherStacks.map((s) => s.displayTitle)).toEqual([
      'Ref',
      'Unknown',
      'Bio',
      'Copy',
      'Catalogue',
    ]);
  });

  it('normalizes saved legacy folders locations to artworks in NavigationHistory', () => {
    const nav = new NavigationHistory();
    const legacy = makeLocation({
      viewMode: 'folders' as unknown as NavigationLocation['viewMode'],
      selection: {
        ...makeLocation().selection,
        folderPathNfc: '/vault/2026/old-folder',
      },
    });
    nav.reset(legacy);
    expect(nav.status().present?.viewMode).toBe('artworks');
    expect(nav.status().present?.selection.folderPathNfc).toBeNull();
  });
});

describe('NEXT-A — UI components & shell behavior', () => {
  let server: ViteDevServer;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let appMod: {
    App: React.FC<Record<string, unknown>>;
    normalizeNavigationLocation: (loc: NavigationLocation) => NavigationLocation;
    resolveGlobalCategoryTabShortcut: (input: {
      activeMode: string;
      viewMode: NavigationLocation['viewMode'];
      key: string;
      modifiers: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean };
      modalOpen: boolean;
    }) => { mode: 'browse'; viewMode: string } | null;
  };
  let leftSidebarMod: { LeftSidebar: React.FC<Record<string, unknown>> };
  let otherFilesMod: { OtherFilesView: React.FC<Record<string, unknown>> };
  let topBarMod: { TopBar: React.FC<Record<string, unknown>> };
  let shortcutsMod: { SHORTCUT_GROUPS: ReadonlyArray<{ title: string; keys: ReadonlyArray<readonly [string, string]> }> };
  let detailsMod: { DetailsPanel: React.FC<Record<string, unknown>> };
  let venuesMod: { VenuesView: React.FC<Record<string, unknown>> };
  let peopleMod: { PeopleView: React.FC<Record<string, unknown>> };
  let eventsMod: { EventsView: React.FC<Record<string, unknown>> };
  let artworksMod: { ArtworksView: React.FC<Record<string, unknown>> };
  let galleryMod: { GalleryGrid: React.FC<Record<string, unknown>> };

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as typeof appMod;
    leftSidebarMod = (await server.ssrLoadModule(
      '/src/renderer/components/LeftSidebar.tsx',
    )) as unknown as typeof leftSidebarMod;
    otherFilesMod = (await server.ssrLoadModule(
      '/src/renderer/components/OtherFilesView.tsx',
    )) as unknown as typeof otherFilesMod;
    topBarMod = (await server.ssrLoadModule(
      '/src/renderer/components/TopBar.tsx',
    )) as unknown as typeof topBarMod;
    shortcutsMod = (await server.ssrLoadModule(
      '/src/renderer/components/ShortcutsDialog.tsx',
    )) as unknown as typeof shortcutsMod;
    detailsMod = (await server.ssrLoadModule(
      '/src/renderer/components/DetailsPanel.tsx',
    )) as unknown as typeof detailsMod;
    venuesMod = (await server.ssrLoadModule(
      '/src/renderer/components/VenuesView.tsx',
    )) as unknown as typeof venuesMod;
    peopleMod = (await server.ssrLoadModule(
      '/src/renderer/components/PeopleView.tsx',
    )) as unknown as typeof peopleMod;
    eventsMod = (await server.ssrLoadModule(
      '/src/renderer/components/EventsView.tsx',
    )) as unknown as typeof eventsMod;
    artworksMod = (await server.ssrLoadModule(
      '/src/renderer/components/ArtworksView.tsx',
    )) as unknown as typeof artworksMod;
    galleryMod = (await server.ssrLoadModule(
      '/src/renderer/components/GalleryGrid.tsx',
    )) as unknown as typeof galleryMod;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
    (dom.win as unknown as { teka: object }).teka = {};
    const doc = dom.doc as { documentElement?: { dataset?: Record<string, string> } };
    if (!doc.documentElement) doc.documentElement = { dataset: {} };
    else if (!doc.documentElement.dataset) doc.documentElement.dataset = {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    vi.unstubAllGlobals();
    dom.cleanup();
  });

  it('keeps Ctrl+Tab free in Browse, cycles forward with Ctrl+Shift+Tab, and updates ShortcutsDialog', () => {
    expect(
      appMod.resolveGlobalCategoryTabShortcut({
        activeMode: 'browse',
        viewMode: 'artworks',
        key: 'Tab',
        modifiers: { altKey: false, ctrlKey: true, metaKey: false, shiftKey: false },
        modalOpen: false,
      }),
    ).toBeNull();
    expect(
      appMod.resolveGlobalCategoryTabShortcut({
        activeMode: 'browse',
        viewMode: 'artworks',
        key: 'Tab',
        modifiers: { altKey: false, ctrlKey: true, metaKey: false, shiftKey: true },
        modalOpen: false,
      }),
    ).toEqual({ mode: 'browse', viewMode: 'events' });
    expect(
      appMod.resolveGlobalCategoryTabShortcut({
        activeMode: 'browse',
        viewMode: 'people',
        key: 'Tab',
        modifiers: { altKey: false, ctrlKey: true, metaKey: false, shiftKey: true },
        modalOpen: false,
      }),
    ).toEqual({ mode: 'browse', viewMode: 'artworks' });

    const browseGroup = shortcutsMod.SHORTCUT_GROUPS.find((g) => g.title === 'Browse');
    expect(browseGroup?.keys.some(([k]) => k === 'Ctrl + Shift + Tab')).toBe(true);
    expect(browseGroup?.keys.some(([k]) => k.includes('Ctrl + Tab'))).toBe(false);
  });

  it('maps legacy folders locations to artworks in normalizeNavigationLocation', () => {
    const normalized = appMod.normalizeNavigationLocation(
      makeLocation({
        viewMode: 'folders' as unknown as NavigationLocation['viewMode'],
        selection: { ...makeLocation().selection, folderPathNfc: '/vault/2026/a' },
      }),
    );
    expect(normalized.viewMode).toBe('artworks');
    expect(normalized.selection.folderPathNfc).toBeNull();
  });

  it('renders OtherFilesView states: loading, grouped list with Show in file manager, empty, Drive-only, and error', () => {
    const baseProps = {
      stacks: [],
      loading: false,
      error: null,
      selectedShotKeys: [],
      onSelectStack: () => {},
      onOpenLoupe: () => {},
      onShowInFileManager: () => {},
      gridColumns: 4,
      onAdjustGridColumns: () => {},
    };

    const loadingHtml = renderToStaticMarkup(
      React.createElement(otherFilesMod.OtherFilesView, { ...baseProps, loading: true }),
    );
    expect(loadingHtml).toContain('data-testid="other-files-loading"');

    const errorHtml = renderToStaticMarkup(
      React.createElement(otherFilesMod.OtherFilesView, {
        ...baseProps,
        error: 'Could not read folder.',
        onRetry: () => {},
      }),
    );
    expect(errorHtml).toContain('data-testid="other-files-error"');
    expect(errorHtml).toContain('Could not read folder.');
    expect(errorHtml).toContain('Try again');

    const emptyHtml = renderToStaticMarkup(
      React.createElement(otherFilesMod.OtherFilesView, { ...baseProps }),
    );
    expect(emptyHtml).toContain('data-testid="other-files-empty"');
    expect(emptyHtml).toContain('Every file belongs to an artwork or event');

    const localFile = makeFileRecord({
      fileId: 'f-1',
      shotKey: '/vault/notes/bio',
      parentDirNfc: '/vault/notes',
      fileNameNfc: 'bio.md',
      assetRole: 'accompanying_text',
      imageRole: 'other',
    });
    const cloudFile = makeFileRecord({
      fileId: 'f-2',
      shotKey: '/vault/misc/ref',
      parentDirNfc: '/vault/misc',
      fileNameNfc: 'ref.jpg',
      assetRole: 'other',
      imageRole: 'web',
      isDataless: true,
    });
    const listHtml = renderToStaticMarkup(
      React.createElement(otherFilesMod.OtherFilesView, {
        ...baseProps,
        stacks: [
          makeStack(localFile.shotKey, 'Bio', [localFile]),
          makeStack(cloudFile.shotKey, 'Ref', [cloudFile]),
        ],
      }),
    );
    expect(listHtml).toContain('data-testid="other-files-cloud-notice"');
    expect(listHtml).toContain('data-testid="other-files-folder-group"');
    expect(listHtml).toContain('data-testid="other-files-show-in-file-manager"');
    expect(listHtml).toContain('Show in file manager');
    expect(listHtml).toContain('misc');
    expect(listHtml).toContain('notes');
  });

  it('pins Other files (N) in LeftSidebar on every Browse tab when N>0, hides when N=0, and shows vault paths', () => {
    const vaultState: VaultState = {
      vaults: [
        { id: 'v1', path: '/home/artist/studio-a', label: 'Studio A', artistName: null },
        { id: 'v2', path: '/home/artist/studio-b', label: 'Studio B', artistName: null },
      ],
      activeVaultId: 'v1',
    };
    const base = {
      viewMode: 'artworks',
      onViewModeChange: () => {},
      selectedYear: null,
      onSelectYear: () => {},
      artworks: [],
      selectedArtworkInvNo: null,
      onSelectArtwork: () => {},
      events: [],
      selectedEventId: null,
      onSelectEvent: () => {},
      vaultState,
      userRole: 'artist',
      onSwitchVault: () => {},
      onAddVault: () => {},
    };

    for (const viewMode of ['artworks', 'events', 'venues', 'people', 'details_missing', 'other_files']) {
      const htmlWith = renderToStaticMarkup(
        React.createElement(leftSidebarMod.LeftSidebar, {
          ...base,
          viewMode,
          summary: makeSummary({ otherFilesCount: 4 }),
        }),
      );
      expect(htmlWith).toContain('data-testid="sidebar-other-files"');
      expect(htmlWith).toContain('Other files (4)');
      expect(htmlWith).not.toContain('data-testid="view-tab-folders"');

      const htmlWithout = renderToStaticMarkup(
        React.createElement(leftSidebarMod.LeftSidebar, {
          ...base,
          viewMode,
          summary: makeSummary({ otherFilesCount: 0 }),
        }),
      );
      expect(htmlWithout).not.toContain('data-testid="sidebar-other-files"');
    }
  });

  it('shows vault.path in the opened LeftSidebar vault switcher and supports folding the single Artworks year tree', async () => {
    const works: ArtworkSummary[] = [
      {
        artworkInvNo: 'w-2026-1',
        title: 'Blue Field',
        creator: 'Marcel Broodthaers',
        year: '2026',
        dimensionsRaw: '100 × 80 cm',
        heightCm: 100,
        widthCm: 80,
        depthCm: null,
        medium: 'oil',
        copyright: null,
        stackCount: 2,
        folderPathNfc: '/vault/2026/blue-field',
        thumbnailFile: null,
        thumbnailVariant: null,
      },
    ];
    const vaultState: VaultState = {
      vaults: [{ id: 'v1', path: '/home/artist/studio-a', label: 'Studio A', artistName: null }],
      activeVaultId: 'v1',
    };
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(leftSidebarMod.LeftSidebar, {
          summary: makeSummary(),
          viewMode: 'artworks',
          onViewModeChange: () => {},
          selectedYear: null,
          onSelectYear: () => {},
          artworks: works,
          selectedArtworkInvNo: null,
          onSelectArtwork: () => {},
          events: [],
          selectedEventId: null,
          onSelectEvent: () => {},
          vaultState,
          userRole: 'artist',
          onSwitchVault: () => {},
          onAddVault: () => {},
        }),
      );
    });

    // Unified foldable year tree: no duplicate Years list, no year repeated under artwork title
    expect(dom.container.querySelector('[data-testid="artworks-year-tree"]')).not.toBeNull();
    expect(dom.container.querySelector('[data-testid="artwork-year-children"]')).not.toBeNull();
    expect(dom.container.querySelector('[data-testid="artwork-tree-guide-v"]')).not.toBeNull();
    expect(dom.container.querySelector('[data-testid="artwork-tree-guide-h"]')).not.toBeNull();
    const rowText = dom.container.querySelector('[data-testid="sidebar-artwork-row"]')!.textContent;
    expect(rowText).toContain('Blue Field');
    expect(rowText).not.toContain('2026');

    // Folding collapses children
    const toggle = dom.container.querySelector('[data-testid="artwork-year-toggle"]')!;
    await act(async () => {
      toggle.click();
    });
    expect(dom.container.querySelector('[data-testid="artwork-year-children"]')).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    // Vault switcher displays path
    await act(async () => {
      dom.container.querySelector('[data-testid="vault-switcher-trigger"]')!.click();
    });
    expect(dom.container.querySelector('[data-testid="vault-switcher-path"]')!.textContent).toBe(
      '/home/artist/studio-a',
    );
  });

  it('omits the right panel and Vault Overview in default Browse, renders Undo/Redo refusal banner when none', async () => {
    const htmlDefault = renderToStaticMarkup(
      React.createElement(appMod.App, {
        initialState: {
          startup: 'app',
          summary: makeSummary(),
          vaultState: {
            vaults: [{ id: 'v1', path: '/vault', label: 'Studio A', artistName: null }],
            activeVaultId: 'v1',
          },
          userProfile: { displayName: 'Marcel Broodthaers', role: 'artist' },
          vaultIdentityStatus: {
            vaultRoot: '/vault',
            hasVaultProfile: true,
            isEmptyVault: false,
            needsFirstRunIdentity: false,
            profile: { displayName: 'Marcel Broodthaers', role: 'artist' },
          },
          stage: 'browse',
          viewMode: 'artworks',
        },
      }),
    );
    expect(htmlDefault).not.toContain('data-testid="details-panel"');
    expect(htmlDefault).not.toContain('data-testid="event-panel"');
    expect(htmlDefault).not.toContain('Vault Overview');

    const detailsEmptyHtml = renderToStaticMarkup(
      React.createElement(detailsMod.DetailsPanel, {
        summary: makeSummary(),
        selectedStacks: [],
        allArtworks: [],
        onSaveStackMetadata: async () => {},
        onBatchSaveMetadata: async () => {},
      }),
    );
    expect(detailsEmptyHtml).not.toContain('Vault Overview');
    expect(detailsEmptyHtml).toContain('data-testid="details-empty-prompt"');

    // TopBar shows compact Undo/Redo only when provided
    const topBarNoHistory = renderToStaticMarkup(
      React.createElement(topBarMod.TopBar, {
        stage: 'browse',
        viewMode: 'artworks',
        summary: makeSummary(),
        search: '',
        artworkFilter: {},
        eventFilter: {},
        year: null,
        assetRole: 'all',
        missingJpegOnly: false,
        cloudOnly: false,
        theme: 'light',
        loading: false,
        onStageChange: () => {},
        onSearchChange: () => {},
        onArtworkFilterChange: () => {},
        onEventFilterChange: () => {},
        onYearChange: () => {},
        onAssetRoleChange: () => {},
        onToggleMissingJpeg: () => {},
        onToggleCloudOnly: () => {},
        onRescan: () => {},
        onToggleTheme: () => {},
        undoRedo: null,
      }),
    );
    expect(topBarNoHistory).not.toContain('data-testid="topbar-undo-btn"');

    const topBarWithHistory = renderToStaticMarkup(
      React.createElement(topBarMod.TopBar, {
        stage: 'browse',
        viewMode: 'artworks',
        summary: makeSummary(),
        search: '',
        artworkFilter: {},
        eventFilter: {},
        year: null,
        assetRole: 'all',
        missingJpegOnly: false,
        cloudOnly: false,
        theme: 'light',
        loading: false,
        onStageChange: () => {},
        onSearchChange: () => {},
        onArtworkFilterChange: () => {},
        onEventFilterChange: () => {},
        onYearChange: () => {},
        onAssetRoleChange: () => {},
        onToggleMissingJpeg: () => {},
        onToggleCloudOnly: () => {},
        onRescan: () => {},
        onToggleTheme: () => {},
        undoRedo: {
          canUndo: true,
          canRedo: false,
          undoLabel: 'Undo: Save Blue Field',
          redoLabel: null,
          busy: false,
          onUndo: () => {},
          onRedo: () => {},
        },
      }),
    );
    expect(topBarWithHistory).toContain('data-testid="topbar-undo-btn"');
    expect(topBarWithHistory).toContain('data-testid="topbar-redo-btn"');

    // Refusal banner appears in App when rightPanel === 'none' and Undo is refused via Ctrl+Z
    const status: MetadataHistoryStatus = {
      historySessionId: 's1',
      canUndo: true,
      canRedo: false,
      undoLabel: 'Undo: Save Blue Field',
      redoLabel: null,
      undoCommand: null,
      redoCommand: null,
      undoDepth: 1,
      redoDepth: 0,
      undoFileOps: 0,
      blockedReason: null,
      blockedMessage: null,
      nextSteps: null,
    };
    const undoMetadataSave = vi.fn(async () => ({
      ok: false as const,
      code: 'HISTORY_CONFLICT' as const,
      message: 'This file changed outside TEKA.',
      nextSteps: 'Skip this change or check the file.',
    }));
    (dom.win as unknown as { teka: Record<string, unknown> }).teka = {
      getUserProfile: async () => ({ displayName: 'Marcel Broodthaers', role: 'artist' }),
      getVaultState: async () => ({
        vaults: [{ id: 'v1', path: '/vault', label: 'Studio A', artistName: null }],
        activeVaultId: 'v1',
      }),
      getAppSettings: async () => ({ theme: 'light', gridColumns: 4, dateFormat: 'system' }),
      listArtworks: async () => [],
      listEvents: async () => [],
      listVenues: async () => [],
      listPeople: async () => [],
      listStacks: async () => [],
      listResumableImports: async () => ({ schemaVersion: 2, ok: true, data: [] }),
      listDisagreements: async () => [],
      getMetadataHistoryStatus: async () => status,
      undoMetadataSave,
      getUpdateState: async () => ({ phase: 'idle' }),
      onUpdateState: () => () => {},
      onVaultLinkStatus: () => () => {},
      onArchiveExternalChange: () => () => {},
    };
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(appMod.App, {
          initialState: {
            startup: 'app',
            summary: makeSummary(),
            vaultState: {
              vaults: [{ id: 'v1', path: '/vault', label: 'Studio A', artistName: null }],
              activeVaultId: 'v1',
            },
            userProfile: { displayName: 'Marcel Broodthaers', role: 'artist' },
            vaultIdentityStatus: {
              vaultRoot: '/vault',
              hasVaultProfile: true,
              isEmptyVault: false,
              needsFirstRunIdentity: false,
              profile: { displayName: 'Marcel Broodthaers', role: 'artist' },
            },
            stage: 'browse',
            viewMode: 'artworks',
          },
        }),
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      dom.win.dispatchEvent(
        new dom.FakeEvent('keydown', { key: 'z', ctrlKey: true, cancelable: true } as {
          key: string;
          cancelable: boolean;
        }),
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(undoMetadataSave).toHaveBeenCalledTimes(1);
    expect(dom.container.querySelector('[data-testid="app-history-notice"]')).not.toBeNull();
    expect(dom.container.textContent).toContain('This file changed outside TEKA.');
  });

  it('removes duplicated UI information across Venues, People, Events detail, Artworks cards, and GalleryGrid', () => {
    const venue: VenueSummary = {
      venueKey: 'v:example',
      name: 'Example Gallery',
      city: 'Brussels',
      country: 'Belgium',
      years: ['2026'],
      eventCount: 2,
      artworkCount: 4,
      events: [],
    };
    const venueDetailHtml = renderToStaticMarkup(
      React.createElement(venuesMod.VenuesView, {
        venues: [venue],
        selectedVenueKey: venue.venueKey,
        onSelectVenue: () => {},
        onOpenEvent: () => {},
        headingTitle: 'Venues',
        headingSubtitle: '',
      }),
    );
    expect(venueDetailHtml).not.toContain('1 venue');
    expect(venueDetailHtml).not.toContain('data-testid="venue-row"');
    expect(venueDetailHtml.match(/Example Gallery/g)?.length).toBe(1);

    const person: PersonSummary = {
      personKey: 'p:marcel',
      name: 'Marcel Broodthaers',
      roles: ['artist'],
      isSelf: true,
      artworkCount: 2,
      eventCount: 1,
      artworkInvNos: [],
      eventIds: [],
    };
    const personDetailHtml = renderToStaticMarkup(
      React.createElement(peopleMod.PeopleView, {
        people: [person],
        artworks: [],
        events: [],
        selectedPersonKey: person.personKey,
        onSelectPerson: () => {},
        onOpenArtwork: () => {},
        onOpenEvent: () => {},
        headingTitle: 'People',
        headingSubtitle: '',
      }),
    );
    expect(personDetailHtml).not.toContain('1 person');
    expect(personDetailHtml).not.toContain('data-testid="person-row"');
    expect(personDetailHtml.match(/Marcel Broodthaers/g)?.length).toBe(1);

    const ev: EventSummary = {
      eventId: 'ev-1',
      title: 'Winter Show',
      kind: 'gallery',
      composition: 'solo',
      year: '2026',
      openingDate: '2026-01-10',
      closingDate: '2026-02-10',
      venue: 'Example Gallery',
      city: 'Brussels',
      country: 'Belgium',
      curators: ['Jane Doe'],
      defaultFolderPath: '/vault/2026/ev-1',
      artworkCount: 1,
      viewCount: 0,
      fileCount: 1,
      stackCount: 1,
      previewFile: null,
    };
    const eventDetail: EventDetail = { event: ev, views: [], artworks: [], texts: [] };
    const eventDetailHtml = renderToStaticMarkup(
      React.createElement(eventsMod.EventsView, {
        events: [ev],
        detail: eventDetail,
        selectedShotKeys: [],
        onSelectEvent: () => {},
        onOpenArtwork: () => {},
        onSelectStack: () => {},
        onOpenLoupe: () => {},
        headingTitle: 'Events',
        headingSubtitle: '',
      }),
    );
    expect(eventDetailHtml).not.toContain('Example Gallery');
    expect(eventDetailHtml).not.toContain('Jane Doe');
    expect(eventDetailHtml).not.toContain('data-testid="event-detail-dates"');

    const artwork: ArtworkSummary = {
      artworkInvNo: 'w-1',
      title: 'Eagle Study',
      creator: 'Marcel Broodthaers',
      year: '2026',
      dimensionsRaw: '50 × 60 cm',
      heightCm: 50,
      widthCm: 60,
      depthCm: null,
      medium: 'oil on canvas',
      copyright: null,
      stackCount: 1,
      folderPathNfc: '/vault/2026/eagle',
      thumbnailFile: null,
      thumbnailVariant: null,
    };
    const artworksHtml = renderToStaticMarkup(
      React.createElement(artworksMod.ArtworksView, {
        artworks: [artwork],
        detail: null,
        selectedShotKeys: [],
        onSelectArtwork: () => {},
        onOpenEvent: () => {},
        onSelectStack: () => {},
        onOpenLoupe: () => {},
        gridColumns: 4,
        onAdjustGridColumns: () => {},
        headingTitle: 'Artworks',
        headingSubtitle: '',
      }),
    );
    const cardHtml =
      artworksHtml.match(/<button[^>]*data-testid="artwork-card"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '';
    expect(cardHtml).not.toContain('2026');
    expect(cardHtml).toContain('50 × 60 cm');

    const galleryHtml = renderToStaticMarkup(
      React.createElement(galleryMod.GalleryGrid, {
        stacks: [],
        selectedShotKeys: [],
        onSelectStack: () => {},
        onOpenLoupe: () => {},
        headingTitle: 'Details missing',
        headingSubtitle: '',
        gridColumns: 4,
        onAdjustGridColumns: () => {},
      }),
    );
    expect(galleryHtml).not.toContain('<p class="text-[12px] mt-0.5 mb-0 truncate"');
  });
});
