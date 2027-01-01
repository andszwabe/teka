import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArchiveSummary, UserRole, VaultState } from '../../src/shared/types';
import { createFakeDom } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const STATE: VaultState = {
  vaults: [{ id: 'v1', path: '/disk/studio', label: 'studio', artistName: null }],
  activeVaultId: 'v1',
  archives: [
    { archiveId: 'a1', name: 'Marcel Broodthaers', vaultId: 'v2', path: '/disk/artist' },
  ],
};
const SUMMARY: ArchiveSummary = {
  archiveRootNfc: '/disk/studio',
  archiveHash: 'v1',
  totalFiles: 0,
  totalStacks: 0,
  unclassifiedCount: 0,
  cloudOnlyCount: 0,
  missingJpegCount: 0,
  years: [],
  mediums: [],
  eventKinds: [],
  indexedAt: 1_700_000_000_000,
};

type AppComponent = React.FC<Record<string, never>>;

describe('the start view', () => {
  let server: ViteDevServer;
  let App: AppComponent;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    ({ App } = (await server.ssrLoadModule('/src/renderer/App.tsx')) as { App: AppComponent });
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
    const { document } = dom.win as unknown as { document: { documentElement: object } };
    Object.assign(document.documentElement, { dataset: {} });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
    vi.unstubAllGlobals();
  });

  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 15))));

  async function click(testId: string): Promise<void> {
    const el = find(testId);
    expect(el, testId).not.toBeNull();
    await act(async () => el!.click());
    await settle();
  }

  async function startApp(role: UserRole) {
    const empty = async () => [];
    const profile = { displayName: 'Marcel Broodthaers', role };
    const opened = {
      summary: SUMMARY,
      state: STATE,
      vault: STATE.vaults[0],
      identityStatus: { needsFirstRunIdentity: false, profile },
    };
    const teka = {
      getUserProfile: async () => profile,
      getAppSettings: async () => ({ gridColumns: 4 }),
      getVaultState: async () => STATE,
      getLastArchivePath: async () => '/disk/studio',
      addVault: async () => opened,
      openLinkedArchive: vi.fn(async () => ({
        ...opened,
        state: { ...STATE, viewingArchiveId: 'a1' },
      })),
      pickArchiveFolder: vi.fn(async () => null),
      listExhibitions: vi.fn(async () => ({
        ok: true,
        value: { exhibitions: [], problems: [] },
      })),
      listExhibitionChoices: async () => ({
        ok: true,
        value: { artists: [], events: [], shots: [], works: [] },
      }),
      listDisagreements: empty,
      listResumableImports: async () => ({ ok: true, data: [] }),
      listPendingRecoveryTransactions: empty,
      getFolderTree: empty,
      listArtworks: empty,
      listEvents: empty,
      listVenues: empty,
      listPeople: empty,
      listStacks: empty,
    };
    (dom.win as unknown as { teka: object }).teka = teka;
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(React.createElement(App, {}));
    });
    await settle();
    await settle();
    return teka;
  }

  it('opens a curator’s vault on Artist archives and My exhibitions', async () => {
    const teka = await startApp('curator');
    const view = find('curator-start-view');
    expect(view).not.toBeNull();
    expect(view!.textContent).toContain('Artist archives');
    expect(view!.textContent).toContain('My exhibitions');
    expect(view!.textContent).toContain('No exhibitions yet.');
    expect(find('curator-start-archive')!.textContent).toBe('Marcel Broodthaers');
    await click('curator-start-add-archive');
    expect(teka.pickArchiveFolder).toHaveBeenCalledOnce();
  });

  it('starts a new exhibition, and Home comes back', async () => {
    await startApp('curator');
    await click('curator-start-add-exhibition');
    expect(find('curator-start-view')).toBeNull();
    expect(find('exhibitions-view')!.querySelector('form')).not.toBeNull();
    await click('topbar-wordmark');
    expect(find('curator-start-view')).not.toBeNull();
  });

  it('leaves the start view when an archive is opened', async () => {
    const teka = await startApp('curator');
    await click('curator-start-archive');
    expect(teka.openLinkedArchive).toHaveBeenCalledWith('a1');
    expect(find('curator-start-view')).toBeNull();
    expect(find('read-only-archive-banner')).not.toBeNull();
  });

  it.each<UserRole>(['artist', 'gallerist'])('is not shown to the %s', async (role) => {
    await startApp(role);
    expect(find('curator-start-view')).toBeNull();
    await click('topbar-wordmark');
    expect(find('curator-start-view')).toBeNull();
  });
});
