import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PortfolioMaster } from '../../src/shared/ipc';
import { createFakeDom, type FakeDomElement } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const PROFILE = { displayName: 'TEKA', role: 'curator' as const };
const vaultState = (activeVaultId: string) => ({
  vaults: [
    { id: 'va', path: '/vaults/va', label: 'Vault A', artistName: null },
    { id: 'vb', path: '/vaults/vb', label: 'Vault B', artistName: null },
  ],
  activeVaultId,
  archives: [],
});
const identity = (root: string) => ({
  vaultRoot: root,
  hasVaultProfile: true,
  isEmptyVault: false,
  needsFirstRunIdentity: false,
  profile: PROFILE,
});
const summary = (root: string) => ({
  archiveRootNfc: root,
  archiveHash: root,
  totalFiles: 0,
  totalStacks: 0,
  unclassifiedCount: 0,
  cloudOnlyCount: 0,
  missingJpegCount: 0,
  years: [],
  mediums: [],
  eventKinds: [],
  artworkTypes: [],
  indexedAt: 1,
});
const link = (root: string) => ({ state: 'ok', path: root, found: [], scanProblem: null });
const master = (): PortfolioMaster => ({
  schema: 1,
  order: ['a'],
  excludedShots: [],
  excludedWorks: [],
  intro: { heading: '', body: '', contact: '' },
  settings: {},
});

const HEADING = 'portfolio-intro-heading';
const WARNING = 'Unsaved changes: your Portfolio introduction.';

describe('F-035: refused Portfolio introduction text is kept', () => {
  let server: ViteDevServer;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let App: React.FC<Record<string, unknown>>;
  let active: string;
  let masters: Record<string, PortfolioMaster>;
  let revision: number;
  let refuse: boolean;
  /** When set, each save waits here until it is released. */
  let held: Array<() => void> | null;
  let save: ReturnType<typeof vi.fn>;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    App = (
      (await server.ssrLoadModule('/src/renderer/App.tsx')) as {
        App: React.FC<Record<string, unknown>>;
      }
    ).App;
  });

  afterAll(async () => {
    await server?.close();
  });

  const record = () => ({
    data: structuredClone(masters[active]),
    readOnly: false,
    schema: 1,
    filePath: 'master.json',
    revision: `r${revision}`,
    created: false,
  });

  const load = () => ({
    ok: true,
    data: {
      master: record(),
      versions: [
        {
          data: {
            schema: 1,
            id: 'short',
            name: 'Short',
            selection: { mode: 'follow', ids: [] },
            hiddenShots: [],
            settings: {},
            slides: {},
            shots: {},
          },
          readOnly: false,
          schema: 1,
          filePath: 'short',
          revision: 'v',
          created: false,
        },
      ],
      corruptVersions: [],
      layouts: [],
      knownShotIds: [],
      snapshot: {
        schema: 1,
        artist: { name: '', bio: null, contact: null },
        projects: [],
        works: [
          {
            id: 'a',
            projectIds: [],
            title: 'Work a',
            creators: ['Marcel Broodthaers'],
            year: '1968',
            medium: null,
            dimensions: null,
            caption: null,
            description: null,
            shots: [{ id: 'sh_a', isCover: true, imageKey: 'img_a', order: null }],
          },
        ],
      },
    },
  });

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      },
    );
    dom = createFakeDom();
    const { document } = dom.win as unknown as { document: { documentElement: object } };
    Object.assign(document.documentElement, { dataset: {} });
    active = 'va';
    masters = { va: master(), vb: master() };
    revision = 1;
    refuse = false;
    held = null;
    const empty = async () => [];
    save = vi.fn(async (next: PortfolioMaster) => {
      const vault = active;
      const refused = refuse;
      if (held) await new Promise<void>((resolve) => held!.push(resolve));
      if (refused) return { ok: false, code: 'IO_ERROR', message: 'no' };
      masters[vault] = structuredClone(next);
      revision += 1;
      return { ok: true, data: { ...record(), data: structuredClone(next) } };
    });
    const api = {
      getUserProfile: async () => PROFILE,
      getArtistProfile: async () => ({
        artistName: '',
        defaultMedium: '',
        defaultMedia: [],
        defaultTypes: [],
        defaultCreditTemplate: '',
        defaultCopyright: '',
        defaultCity: '',
        defaultCountry: '',
      }),
      getAppSettings: async () => ({ gridColumns: 5, showStackIndicators: false }),
      getVaultState: async () => vaultState(active),
      getLastArchivePath: async () => null,
      getSummary: async () => summary(`/vaults/${active}`),
      getVaultLinkStatus: async () => link(`/vaults/${active}`),
      onVaultLinkStatus: () => () => undefined,
      onArchiveExternalChange: () => () => undefined,
      listDisagreements: empty,
      listPendingRecoveryTransactions: empty,
      listResumableImports: async () => ({ ok: true, data: [] }),
      getFolderTree: empty,
      listArtworks: empty,
      listEvents: empty,
      listVenues: empty,
      listPeople: empty,
      listStacks: empty,
      listEventDetail: async () => null,
      listArtworkDetail: async () => null,
      getMetadataHistoryStatus: async () => ({
        canUndo: false,
        canRedo: false,
        undoLabel: null,
        redoLabel: null,
        busy: false,
      }),
      suggestField: empty,
      switchVault: async (id: string) => {
        active = id;
        return {
          summary: summary(`/vaults/${id}`),
          state: vaultState(id),
          identityStatus: identity(`/vaults/${id}`),
        };
      },
      portfolioLoad: async () => load(),
      portfolioSaveMaster: save,
      portfolioPreview: async () => ({ ok: false, code: 'IO_ERROR', message: 'unused' }),
    };
    (dom.win as unknown as { teka: object }).teka = api;
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
    vi.unstubAllGlobals();
  });

  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 15))));
  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const all = (testId: string) => dom.container.querySelectorAll(`[data-testid="${testId}"]`);

  async function press(el: FakeDomElement | null | undefined): Promise<void> {
    expect(el).toBeTruthy();
    await act(async () => el!.click());
    await settle();
  }

  async function fire(events: string[], value?: string): Promise<void> {
    const el = find(HEADING)!;
    expect(el).toBeTruthy();
    await act(async () => {
      (dom.doc as { activeElement: unknown }).activeElement = el;
      if (value !== undefined) {
        Object.getOwnPropertyDescriptor(dom.FakeElement.prototype, 'value')?.set?.call(el, value);
      }
      for (const name of events) el.dispatchEvent(new dom.FakeEvent(name, { bubbles: true }));
    });
    await settle();
  }

  const type = (value: string) => fire(['focusin', 'input', 'keyup'], value);
  async function leave(): Promise<void> {
    await fire(['focusout']);
    (dom.doc as { activeElement: unknown }).activeElement = null;
  }
  const heading = () => (find(HEADING) as unknown as { value: string }).value;
  const release = async () => {
    await act(async () => held!.shift()!());
    await settle();
  };

  async function mount(): Promise<void> {
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(App, {
          initialState: {
            startup: 'app',
            summary: summary('/vaults/va'),
            vaultState: vaultState('va'),
            userProfile: PROFILE,
            vaultIdentityStatus: identity('/vaults/va'),
            stage: 'browse',
            vaultLink: link('/vaults/va'),
          },
        }),
      );
    });
    await settle();
    await openPortfolio();
  }

  const openPortfolio = () => press(find('topbar-mode-portfolio'));

  async function switchTo(vaultId: string): Promise<void> {
    await press(find('topbar-mode-browse'));
    await press(find('vault-switcher-trigger'));
    await press(all('vault-switcher-item').find((el) => el.getAttribute('data-vault-id') === vaultId));
    await openPortfolio();
  }

  /** Closes the window as Electron does; returns the warning, or null when it may close. */
  async function closeWindow(): Promise<string | null> {
    const event = new dom.FakeEvent('beforeunload', { cancelable: true }) as {
      defaultPrevented: boolean;
    };
    await act(async () => {
      dom.win.dispatchEvent(event);
    });
    await settle();
    return event.defaultPrevented ? find('vault-switch-history-notice')!.textContent : null;
  }

  async function refused(text: string): Promise<void> {
    refuse = true;
    await type(text);
    await leave();
    refuse = false;
  }

  it('keeps refused text after opening a version and returning', async () => {
    await mount();
    await refused('Autumn');
    await press(find('portfolio-tab-short'));
    expect(find(HEADING)).toBeNull();
    await press(find('portfolio-tab-master'));
    expect(heading()).toBe('Autumn');
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('keeps refused text after leaving Portfolio and returning', async () => {
    await mount();
    await refused('Autumn');
    await press(find('topbar-mode-browse'));
    await openPortfolio();
    expect(heading()).toBe('Autumn');
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('warns on close, keeps the text, and retries on leaving the field', async () => {
    await mount();
    await refused('Autumn');
    await press(find('topbar-mode-browse'));
    expect(await closeWindow()).toContain(WARNING);
    await openPortfolio();
    expect(heading()).toBe('Autumn');
    await fire(['focusin']);
    await leave();
    expect(masters.va.intro.heading).toBe('Autumn');
    expect(await closeWindow()).toBeNull();
  });

  it('does not warn for saved text or text typed back', async () => {
    await mount();
    await type('Autumn');
    await leave();
    expect(await closeWindow()).toBeNull();
    await refused('Spring');
    await type('Autumn');
    expect(await closeWindow()).toBeNull();
  });

  it('keeps text across a vault switch and never shows it in the other vault', async () => {
    await mount();
    await refused('Autumn');
    await switchTo('vb');
    expect(heading()).toBe('');
    await switchTo('va');
    expect(heading()).toBe('Autumn');
  });

  it('does not change the other vault when a save finishes after a switch', async () => {
    await mount();
    held = [];
    await type('Autumn');
    await leave();
    await switchTo('vb');
    await type('Spring');
    await release();
    expect(heading()).toBe('Spring');
    expect(await closeWindow()).toContain(WARNING);
  });

  it('keeps text typed while an earlier save is running', async () => {
    await mount();
    held = [];
    await type('Autumn');
    await leave();
    await type('Autumn 2');
    await release();
    expect(heading()).toBe('Autumn 2');
    expect(await closeWindow()).toContain(WARNING);
  });

  it('keeps text typed back to the old value while a save is running', async () => {
    await mount();
    held = [];
    await type('Autumn');
    await leave();
    await type('');
    await release();
    expect(heading()).toBe('');
    // Closing leaves the focused field first, which saves the typed text.
    expect(await closeWindow()).toContain(WARNING);
    await release();
    expect(masters.va.intro.heading).toBe('');
    expect(await closeWindow()).toBeNull();
  });

  it('warns on close before a running save finishes when the old text is typed back', async () => {
    await mount();
    held = [];
    await type('Autumn');
    await leave();
    await type('');
    expect(await closeWindow()).toContain(WARNING);
    await release();
    await release();
    expect(masters.va.intro.heading).toBe('');
    expect(await closeWindow()).toBeNull();
  });

  it('saves text put back and left while a save is running', async () => {
    await mount();
    held = [];
    await type('Autumn');
    await leave();
    await type('');
    await leave();
    await release();
    await release();
    expect(masters.va.intro.heading).toBe('');
    expect(heading()).toBe('');
    expect(await closeWindow()).toBeNull();
  });
});
