import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddVaultInput, VaultFolderCheck, VaultState } from '../../src/shared/types';
import { createFakeDom } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const STATE: VaultState = {
  vaults: [
    { id: 'gone', path: '/disk/studio', label: 'studio', artistName: null, missing: true },
    { id: 'there', path: '/home/me/other', label: 'other', artistName: null },
  ],
  activeVaultId: 'gone',
};

interface AppModule {
  App: React.FC;
  resolveStartupPhase: (lastArchivePath: string | null, vaultState: VaultState) => string;
  relocationNotice: (res: object) => string | null;
}

/** D-164: a vault that is not at its folder is asked about; nothing changes until the user answers. */
describe('locating a missing vault', () => {
  let server: ViteDevServer;
  let appMod: AppModule;
  let LeftSidebar: React.FC<Record<string, unknown>>;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as AppModule;
    LeftSidebar = (
      (await server.ssrLoadModule('/src/renderer/components/LeftSidebar.tsx')) as unknown as {
        LeftSidebar: React.FC<Record<string, unknown>>;
      }
    ).LeftSidebar;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
    // App writes the theme to <html data-theme>, which the minimal DOM does not model.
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

  async function render(element: React.ReactElement): Promise<void> {
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(element);
    });
    await settle();
  }

  /** The real App, started with a dead last vault. Opening always fails, so the screen stays. */
  async function startApp(options: { found?: string[]; picked?: string; check?: VaultFolderCheck } = {}) {
    const empty = async () => [];
    const teka = {
      getUserProfile: async () => ({ displayName: 'Marcel Broodthaers', role: 'curator' }),
      getAppSettings: async () => ({ gridColumns: 4 }),
      getVaultState: async () => STATE,
      getLastArchivePath: async () => null,
      listDisagreements: empty,
      listPendingRecoveryTransactions: empty,
      getFolderTree: empty,
      listArtworks: empty,
      listEvents: empty,
      listVenues: empty,
      listPeople: empty,
      listStacks: empty,
      findVault: vi.fn(async () => options.found ?? []),
      pickArchiveFolder: vi.fn(async () => options.picked ?? null),
      checkVaultFolder: vi.fn(async () => options.check ?? { status: 'moved', vault: STATE.vaults[0] }),
      addVault: vi.fn(async (_input: AddVaultInput) => Promise.reject(new Error('Drive went away'))),
      switchVault: vi.fn(async (_id: string) => Promise.reject(new Error('Drive went away'))),
    };
    (dom.win as unknown as { teka: object }).teka = teka;
    await render(React.createElement(appMod.App));
    return teka;
  }

  it('is what a dead last path leads to, instead of an error or an empty app', async () => {
    const teka = await startApp();
    expect(find('locate-vault')!.textContent).toContain('studio');
    expect(find('locate-vault-path')!.textContent).toBe('/disk/studio');
    expect(find('locate-vault-error')).toBeNull();
    expect(find('locate-vault-found')).toBeNull();
    expect(find('topbar-shell')).toBeNull();
    expect(find('locate-vault-open-another')).not.toBeNull();
    expect(teka.addVault).not.toHaveBeenCalled();
    expect(teka.switchVault).not.toHaveBeenCalled();
  });

  it('opens the folder the user points at only as a vault, and stays when that fails', async () => {
    const teka = await startApp({ picked: '/disk/atelier' });
    await click('locate-vault-locate');
    expect(teka.addVault).toHaveBeenCalledWith({
      path: '/disk/atelier',
      replaceExisting: false,
      requireVault: true,
    });
    expect(find('locate-vault')).not.toBeNull();
    expect(find('locate-vault-error')!.textContent).toContain('Drive went away');
  });

  it('opens nothing when the user points at a folder without a vault, or at none', async () => {
    const teka = await startApp({ picked: '/disk/photos', check: { status: 'not-a-vault' } });
    await click('locate-vault-locate');
    expect(find('locate-vault-error')!.textContent).toContain('not a TEKA vault');
    teka.pickArchiveFolder.mockResolvedValue(null);
    await click('locate-vault-open-another');
    expect(teka.addVault).not.toHaveBeenCalled();
  });

  it('asks before it makes a vault of an ordinary folder', async () => {
    const teka = await startApp({ picked: '/disk/photos', check: { status: 'not-a-vault' } });
    await click('locate-vault-open-another');
    expect(find('new-vault-dialog')!.textContent).toContain('This isn’t a TEKA vault yet. Start one here?');
    expect(find('new-vault-dialog')!.textContent).toContain('/disk/photos');
    expect(teka.addVault).not.toHaveBeenCalled();

    // Another folder is picked and asked about in its turn; without one, nothing happens.
    teka.pickArchiveFolder.mockResolvedValueOnce('/disk/other');
    await click('new-vault-choose');
    expect(find('new-vault-dialog')!.textContent).toContain('/disk/other');
    teka.pickArchiveFolder.mockResolvedValueOnce(null);
    await click('new-vault-choose');
    expect(find('new-vault-dialog')).toBeNull();
    expect(teka.addVault).not.toHaveBeenCalled();

    await click('locate-vault-open-another');
    await click('new-vault-create');
    expect(find('new-vault-dialog')).toBeNull();
    expect(teka.addVault).toHaveBeenCalledExactlyOnceWith({
      path: '/disk/photos',
      replaceExisting: false,
    });
  });

  it('offers a folder it found, but opens it only when clicked', async () => {
    const teka = await startApp({ found: ['/disk/atelier'] });
    expect(teka.findVault).toHaveBeenCalledWith('gone');
    expect(find('locate-vault-found')!.textContent).toContain('/disk/atelier');
    expect(teka.addVault).not.toHaveBeenCalled();
    await click('locate-vault-found');
    expect(teka.addVault.mock.calls[0][0]).toMatchObject({ path: '/disk/atelier' });
  });

  it('offers the other vaults that are there, and a new one', async () => {
    const teka = await startApp();
    await click('locate-vault-listed');
    expect(teka.switchVault).toHaveBeenCalledWith('there');
    await click('locate-vault-create');
    expect(find('onboarding')).not.toBeNull();
    expect(find('locate-vault')).toBeNull();
  });

  it('comes back from the questions for a new vault, still offering what it found', async () => {
    const teka = await startApp({ found: ['/disk/atelier'] });
    await click('locate-vault-create');
    await click('onboarding-new-user');
    await click('onboarding-back');
    expect(find('onboarding')).toBeNull();
    expect(find('locate-vault')!.textContent).toContain('studio');
    expect(find('locate-vault-path')!.textContent).toBe('/disk/studio');
    expect(find('locate-vault-found')!.textContent).toContain('/disk/atelier');
    expect(teka.findVault).toHaveBeenCalledTimes(2);
    expect(teka.addVault).not.toHaveBeenCalled();
  });

  it.each([
    ['vault-copy-use', 'use-this'],
    ['vault-copy-separate', 'separate'],
  ])('asks what a copy is: %s', async (button, copy) => {
    const teka = await startApp({
      picked: '/disk/copy',
      check: { status: 'copy', vault: STATE.vaults[1] },
    });
    await click('locate-vault-open-another');
    expect(find('vault-copy-dialog')!.textContent).toContain('/disk/copy');
    await click('vault-copy-cancel');
    expect(find('vault-copy-dialog')).toBeNull();
    expect(teka.addVault).not.toHaveBeenCalled();

    await click('locate-vault-open-another');
    await click(button);
    expect(teka.addVault.mock.calls[0][0]).toMatchObject({ path: '/disk/copy', copy });
  });

  it('is only for a missing active vault', () => {
    const { resolveStartupPhase } = appMod;
    expect(resolveStartupPhase(null, STATE)).toBe('locate');
    expect(resolveStartupPhase(null, { ...STATE, activeVaultId: 'there' })).toBe('app');
    expect(resolveStartupPhase('/home/me/other', STATE)).toBe('app');
  });

  it('says where the vault is now, and when its undo history had to go', () => {
    const vault = { ...STATE.vaults[0], path: '/disk/atelier' };
    const from = '/disk/studio';
    expect(appMod.relocationNotice({ vault })).toBeNull();
    const kept = appMod.relocationNotice({ vault, relocated: { from, historyCleared: false } });
    expect(kept).toContain('/disk/atelier');
    expect(kept).not.toContain('Undo');
    expect(appMod.relocationNotice({ vault, relocated: { from, historyCleared: true } })).toContain(
      'Undo history was cleared',
    );
  });

  it('shows a missing vault in the switcher with Locate and a confirmed Remove', async () => {
    const onLocateVault = vi.fn();
    const onRemoveVault = vi.fn();
    const onSwitchVault = vi.fn();
    const onShowVaults = vi.fn();
    const noop = () => {};
    await render(
      React.createElement(LeftSidebar, {
        summary: null,
        viewMode: 'artworks',
        onViewModeChange: noop,
        folderTree: [],
        selectedFolderNfc: null,
        onSelectFolder: noop,
        selectedYear: null,
        onSelectYear: noop,
        artworks: [],
        selectedArtworkInvNo: null,
        onSelectArtwork: noop,
        events: [],
        selectedEventId: null,
        onSelectEvent: noop,
        venues: [],
        people: [],
        selectedPersonKey: null,
        onSelectPerson: noop,
        vaultState: { ...STATE, activeVaultId: 'there' },
        userRole: 'curator',
        onSwitchVault,
        onAddVault: noop,
        onLocateVault,
        onRemoveVault,
        onShowVaults,
      }),
    );
    await click('vault-switcher-trigger');
    expect(onShowVaults).toHaveBeenCalledTimes(1);
    expect(find('vault-switcher-missing')!.textContent).toContain('Missing');
    await click('vault-switcher-locate');
    expect(onLocateVault).toHaveBeenCalledTimes(1);

    await click('vault-switcher-trigger');
    await click('vault-switcher-remove');
    expect(onRemoveVault).not.toHaveBeenCalled();
    expect(find('vault-switcher-remove')!.textContent).toBe('Remove from the list?');
    await click('vault-switcher-remove');
    expect(onRemoveVault).toHaveBeenCalledWith('gone');
    expect(onSwitchVault).not.toHaveBeenCalled();
  });
});
