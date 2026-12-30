import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddVaultInput, ArchiveSummary, VaultFolderCheck, VaultState } from '../../src/shared/types';
import type { VaultLinkStatus } from '../../src/shared/vault-link';
import { createFakeDom } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const STATE: VaultState = {
  vaults: [{ id: 'v1', path: '/disk/studio', label: 'studio', artistName: null }],
  activeVaultId: 'v1',
};
const OK: VaultLinkStatus = { state: 'ok', path: '/disk/studio', found: [], scanProblem: null };
const GONE: VaultLinkStatus = { ...OK, state: 'unlinked', found: ['/disk/atelier'] };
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
const PENDING = {
  txId: 'tx-1',
  txType: 'rename',
  state: 'COMMITTING',
  opCount: 1,
  doneCount: 0,
  createdAt: 1,
  updatedAt: 1,
  errorMessage: null,
};

type AppComponent = React.FC<{ initialState?: object }>;

describe('the banner for a vault folder that went away', () => {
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
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
  });

  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 15))));

  async function click(testId: string): Promise<void> {
    const el = find(testId);
    expect(el, testId).not.toBeNull();
    await act(async () => el!.click());
    await settle();
  }

  async function startApp(
    status: VaultLinkStatus,
    options: { picked?: string; check?: VaultFolderCheck; pending?: object[] } = {},
  ) {
    const empty = async () => [];
    let listener: (next: VaultLinkStatus) => void = () => undefined;
    const teka = {
      getUserProfile: async () => ({ displayName: 'Marcel Broodthaers', role: 'curator' }),
      getAppSettings: async () => ({ gridColumns: 4 }),
      getVaultState: async () => STATE,
      getLastArchivePath: async () => null,
      listDisagreements: empty,
      listPendingRecoveryTransactions: async () => options.pending ?? [],
      getFolderTree: empty,
      listArtworks: empty,
      listEvents: empty,
      listVenues: empty,
      listPeople: empty,
      listStacks: empty,
      pickArchiveFolder: vi.fn(async () => options.picked ?? null),
      checkVaultFolder: vi.fn(async () => options.check ?? { status: 'moved', vault: STATE.vaults[0] }),
      addVault: vi.fn(async (_input: AddVaultInput) => Promise.reject(new Error('Drive went away'))),
      onVaultLinkStatus: (next: typeof listener) => {
        listener = next;
        return () => undefined;
      },
      getVaultLinkStatus: async () => status,
      checkVaultLink: vi.fn(async () => status),
      restoreVaultIdentity: vi.fn(async () => OK),
      keepVaultFolder: vi.fn(async () => OK),
    };
    (dom.win as unknown as { teka: object }).teka = teka;
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(App, { initialState: { startup: 'app', vaultState: STATE, vaultLink: OK } }),
      );
    });
    await settle();
    const emit = async (next: VaultLinkStatus) => {
      await act(async () => listener(next));
      await settle();
    };
    await emit(status);
    return { ...teka, emit };
  }

  it('is not there while the vault is', async () => {
    await startApp(OK);
    expect(find('vault-link-banner')).toBeNull();
  });

  it('says what happened and suggests the folder, but opens it only when clicked', async () => {
    const teka = await startApp(GONE);
    expect(find('vault-link-banner')!.textContent).toContain(
      'The vault folder was moved or renamed. Nothing was changed.',
    );
    expect(find('vault-link-use-found')!.textContent).toBe('Use “atelier”');
    expect(teka.addVault).not.toHaveBeenCalled();
    await click('vault-link-use-found');
    expect(teka.addVault).toHaveBeenCalledWith({
      path: '/disk/atelier',
      replaceExisting: false,
      requireVault: true,
      copy: 'use-this',
    });
    // Opening failed, so nothing is settled yet.
    expect(find('vault-link-banner')).not.toBeNull();
  });

  it('locates only this vault, not another one', async () => {
    const teka = await startApp(GONE, { picked: '/disk/photos', check: { status: 'new' } });
    await click('vault-link-locate');
    expect(teka.addVault).not.toHaveBeenCalled();
    expect(find('app-error-banner')!.textContent).toContain('not the vault “studio”');

    teka.checkVaultFolder.mockResolvedValue({ status: 'moved', vault: STATE.vaults[0] });
    await click('vault-link-locate');
    expect(teka.addVault.mock.calls[0][0]).toMatchObject({ path: '/disk/photos', requireVault: true });
  });

  it('blocks import and export, and offers them again when the folder is back', async () => {
    const teka = await startApp(GONE);
    await click('topbar-mode-ingest');
    expect(find('vault-switch-history-notice')!.textContent).toContain('Import is available again');
    expect(find('vault-link-banner')).not.toBeNull();
    await teka.emit(OK);
    expect(find('vault-link-banner')).toBeNull();

    (dom.win as unknown as { teka: object }).teka = {};
    const exportButton = (vaultLink: VaultLinkStatus): string =>
      renderToStaticMarkup(
        React.createElement(App, { initialState: { summary: SUMMARY, vaultState: STATE, vaultLink } }),
      ).match(/<button[^>]*topbar-export-btn[^>]*>/)![0];
    expect(exportButton(GONE)).toContain('disabled=""');
    expect(exportButton(OK)).not.toContain('disabled=""');
  });

  it('offers an interrupted write once the folder is back, not before', async () => {
    const teka = await startApp(GONE, { pending: [PENDING] });
    expect(dom.container.textContent).not.toContain('TEKA closed while saving');
    await teka.emit(OK);
    expect(dom.container.textContent).toContain('TEKA closed while saving');
    expect(dom.container.textContent).toContain('Finish saving (recommended)');
    expect(dom.container.textContent).toContain('Put everything back');
  });

  it('restores a lost identity, and lets the user choose between two folders', async () => {
    const teka = await startApp({ ...OK, state: 'identity-missing' });
    await click('vault-link-restore');
    expect(teka.restoreVaultIdentity).toHaveBeenCalledOnce();
    expect(find('vault-link-banner')).toBeNull();

    await teka.emit({ ...OK, state: 'two-folders', found: ['/disk/atelier'] });
    expect(find('vault-link-use-found')!.textContent).toBe('Use “atelier”');
    expect(find('vault-link-keep')!.textContent).toBe('Keep “studio”');
    await click('vault-link-keep');
    expect(teka.keepVaultFolder).toHaveBeenCalledOnce();
    expect(find('vault-link-banner')).toBeNull();
  });

  it('names a folder that could not be read without blocking anything', async () => {
    await startApp({ ...OK, scanProblem: 'The folder /disk/studio/2026 could not be read.' });
    expect(find('vault-link-banner')!.textContent).toBe(
      'The folder /disk/studio/2026 could not be read.',
    );
  });
});
