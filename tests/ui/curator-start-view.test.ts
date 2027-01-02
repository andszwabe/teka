import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExhibitionView } from '../../src/shared/exhibitions';
import type { ArchiveSummary, UserRole, VaultState } from '../../src/shared/types';
import { createFakeDom } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const STATE: VaultState = {
  vaults: [{ id: 'v1', path: '/disk/studio', label: 'studio', artistName: null }],
  activeVaultId: 'v1',
  archives: [{ archiveId: 'a1', name: 'Marcel Broodthaers', vaultId: 'v2', path: '/disk/artist' }],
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
const EXHIBITION: ExhibitionView = {
  record: {
    schemaVersion: 1,
    eventId: 'ev_1',
    title: 'Décor',
    status: 'past',
    startDate: '1975-06-11',
    endDate: '',
    venue: 'Example Gallery',
    city: '',
    coCurators: [],
    text: '',
    artists: [],
    attachments: [],
  },
  revision: 'r1',
  readOnly: false,
  attachmentStates: [],
  installationPhotos: [],
};

type AppComponent = React.FC<Record<string, never>>;

describe('the curator start view', () => {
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
  const title = () => find('exhibition-title')?.value;

  async function click(testId: string): Promise<void> {
    const el = find(testId);
    expect(el, testId).not.toBeNull();
    await act(async () => el!.click());
    await settle();
  }

  async function type(testId: string, value: string): Promise<void> {
    const el = find(testId)!;
    await act(async () => {
      (dom.doc as { activeElement: unknown }).activeElement = el;
      el.dispatchEvent(new dom.FakeEvent('focusin', { bubbles: true }));
      Object.getOwnPropertyDescriptor(dom.FakeElement.prototype, 'value')?.set?.call(el, value);
      el.dispatchEvent(new dom.FakeEvent('input', { bubbles: true }));
      el.dispatchEvent(new dom.FakeEvent('change', { bubbles: true }));
      el.dispatchEvent(new dom.FakeEvent('keyup', { bubbles: true }));
    });
    await settle();
  }

  async function startApp(role: UserRole, exhibitions: ExhibitionView[] = []) {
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
      switchVault: async () => opened,
      openLinkedArchive: vi.fn(async () => ({
        ...opened,
        state: { ...STATE, viewingArchiveId: 'a1' },
      })),
      pickArchiveFolder: vi.fn(async () => null),
      listExhibitions: async () => ({ ok: true, value: { exhibitions, problems: [] } }),
      listExhibitionChoices: async () => ({
        ok: true,
        value: { artists: [], events: [], shots: [], works: [] },
      }),
      getGalleristInfo: async () => ({ ok: false, message: '' }),
      listVenueRecords: async () => ({ ok: false, message: '' }),
      listPersonRecords: async () => ({ ok: false, message: '' }),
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
    expect(title()).toBe('');
    await click('topbar-wordmark');
    expect(find('curator-start-view')).not.toBeNull();
  });

  it('opens the chosen exhibition', async () => {
    await startApp('curator', [EXHIBITION]);
    await click('curator-start-exhibition');
    expect(title()).toBe('Décor');
  });

  it('keeps unsaved typing when something else is chosen on the start view', async () => {
    await startApp('curator', [EXHIBITION]);
    await click('curator-start-add-exhibition');
    await type('exhibition-title', 'Autumn');

    await click('topbar-wordmark');
    await click('curator-start-exhibition');
    expect(title()).toBe('Autumn');

    await click('topbar-wordmark');
    await click('curator-start-add-exhibition');
    expect(title()).toBe('Autumn');
  });

  it('leaves the start view for Browse', async () => {
    await startApp('curator');
    await click('topbar-mode-browse');
    expect(find('curator-start-view')).toBeNull();
  });

  it('leaves the start view when an archive is opened, and returns with the vault', async () => {
    const teka = await startApp('curator');
    await click('curator-start-archive');
    expect(teka.openLinkedArchive).toHaveBeenCalledWith('a1');
    expect(find('curator-start-view')).toBeNull();
    expect(find('read-only-archive-banner')).not.toBeNull();
    await click('read-only-archive-back');
    expect(find('curator-start-view')).not.toBeNull();
  });

  it('is not shown to an artist, who starts on Browse', async () => {
    await startApp('artist');
    expect(find('curator-start-view')).toBeNull();
    expect(find('vault-switcher-trigger')).not.toBeNull();
    await click('topbar-wordmark');
    expect(find('curator-start-view')).toBeNull();
    expect(find('vault-switcher-trigger')).not.toBeNull();
  });

  it('is not shown to a gallerist, who starts on Gallery', async () => {
    await startApp('gallerist');
    expect(find('curator-start-view')).toBeNull();
    expect(find('gallery-view')).not.toBeNull();
    await click('topbar-wordmark');
    expect(find('curator-start-view')).toBeNull();
    expect(find('vault-switcher-trigger')).not.toBeNull();
  });
});
