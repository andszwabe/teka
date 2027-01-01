import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PortfolioVersion } from '../../src/shared/ipc';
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
const version = (id: string, name: string): PortfolioVersion => ({
  schema: 1,
  id,
  name,
  selection: { mode: 'follow', ids: [] },
  hiddenShots: [],
  settings: {},
  slides: {},
  shots: {},
});

const NAME = 'portfolio-version-name';
const WARNING = 'Unsaved changes: a new name for the version “Short”.';

describe('F-036: a refused Portfolio version name is kept', () => {
  let server: ViteDevServer;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let App: React.FC<Record<string, unknown>>;
  let active: string;
  let versions: Record<string, PortfolioVersion[]>;
  let revision: number;
  let refuse: boolean;
  /** When set, each save waits here until it is released. */
  let held: Array<() => void> | null;
  let save: ReturnType<typeof vi.fn>;
  let create: ReturnType<typeof vi.fn>;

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

  const record = (data: PortfolioVersion) => ({
    data: structuredClone(data),
    readOnly: false,
    schema: 1,
    filePath: data.id,
    revision: `r${revision}`,
    created: false,
  });

  const load = () => ({
    ok: true,
    data: {
      master: {
        data: {
          schema: 1,
          order: ['a'],
          excludedShots: [],
          excludedWorks: [],
          intro: { heading: '', body: '', contact: '' },
          settings: {},
        },
        readOnly: false,
        schema: 1,
        filePath: 'master.json',
        revision: 'm',
        created: false,
      },
      versions: versions[active].map(record),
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

  /** One slide, so the strip has something to select. */
  const preview = () => ({
    ok: true,
    data: {
      html: '<html></html>',
      format: '16:9',
      deck: {
        slides: [
          {
            id: 's1',
            kind: 'intro',
            images: [],
            text: {},
            theme: { background: '#FFFFFF', foreground: '#111111', format: '16:9' },
          },
        ],
      },
      warnings: [],
      missingImages: [],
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
    const both = () => [version('short', 'Short'), version('long', 'Long')];
    versions = { va: both(), vb: both() };
    revision = 1;
    refuse = false;
    held = null;
    const empty = async () => [];
    save = vi.fn(async (next: PortfolioVersion) => {
      const vault = active;
      const refused = refuse;
      if (held) await new Promise<void>((resolve) => held!.push(resolve));
      if (refused) return { ok: false, code: 'IO_ERROR', message: 'no' };
      versions[vault] = versions[vault].map((v) => (v.id === next.id ? structuredClone(next) : v));
      revision += 1;
      return { ok: true, data: record(next) };
    });
    create = vi.fn(async ({ name }: { name: string }) => {
      if (held) await new Promise<void>((resolve) => held!.push(resolve));
      const made = version('made', name);
      versions[active] = [...versions[active], made];
      return { ok: true, data: record(made) };
    });
    const api = {
      portfolioCreateVersion: create,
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
      portfolioSaveVersion: save,
      portfolioDeleteVersion: async (id: string) => {
        versions[active] = versions[active].filter((v) => v.id !== id);
        return { ok: true, data: {} };
      },
      portfolioPreview: async () => preview(),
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

  async function fire(events: string[], value?: string, key?: string): Promise<void> {
    const el = find(NAME)!;
    expect(el).toBeTruthy();
    await act(async () => {
      (dom.doc as { activeElement: unknown }).activeElement = el;
      if (value !== undefined) {
        Object.getOwnPropertyDescriptor(dom.FakeElement.prototype, 'value')?.set?.call(el, value);
      }
      for (const name of events) {
        el.dispatchEvent(new dom.FakeEvent(name, { bubbles: true, ...(key ? { key } : {}) }));
      }
    });
    await settle();
  }

  const type = (value: string) => fire(['focusin', 'input', 'keyup'], value);
  async function leave(): Promise<void> {
    await fire(['focusout']);
    (dom.doc as { activeElement: unknown }).activeElement = null;
  }
  const shown = () => (find(NAME) as unknown as { value: string }).value;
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
    await press(find('portfolio-tab-short'));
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

  it('keeps a refused name after selecting a slide and returning to Version', async () => {
    await mount();
    await refused('Autumn');
    await press(find('portfolio-slide-1'));
    expect(find(NAME)).toBeNull();
    await press(find('portfolio-level-version'));
    expect(shown()).toBe('Autumn');
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('keeps a refused name across tabs and never shows it in another version', async () => {
    await mount();
    await refused('Autumn');
    await press(find('portfolio-tab-long'));
    expect(shown()).toBe('Long');
    await press(find('portfolio-tab-master'));
    await press(find('portfolio-tab-short'));
    expect(shown()).toBe('Autumn');
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('keeps a refused name after leaving Portfolio and returning', async () => {
    await mount();
    await refused('Autumn');
    await press(find('topbar-mode-browse'));
    await openPortfolio();
    expect(shown()).toBe('Autumn');
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('warns on close, keeps the name, and retries on leaving the field', async () => {
    await mount();
    await refused('Autumn');
    await press(find('topbar-mode-browse'));
    expect(await closeWindow()).toContain(WARNING);
    await openPortfolio();
    expect(shown()).toBe('Autumn');
    await fire(['focusin']);
    await leave();
    expect(versions.va[0].name).toBe('Autumn');
    expect(shown()).toBe('Autumn');
    expect(await closeWindow()).toBeNull();
  });

  it('does not warn for a saved, cancelled, empty or unchanged name', async () => {
    await mount();
    await type('Short');
    expect(await closeWindow()).toBeNull();
    await refused('Spring');
    await fire(['focusin', 'keydown'], undefined, 'Escape');
    expect(shown()).toBe('Short');
    expect(await closeWindow()).toBeNull();
    await refused('Spring');
    await type('');
    await leave();
    expect(shown()).toBe('Short');
    expect(await closeWindow()).toBeNull();
    await refused('Spring');
    await type('Short');
    await leave();
    expect(await closeWindow()).toBeNull();
    await type('Autumn');
    await leave();
    expect(await closeWindow()).toBeNull();
  });

  it('still saves a typed name when a shortcut changes the tab', async () => {
    await mount();
    await type('Autumn');
    await act(async () => {
      dom.win.dispatchEvent(
        new dom.FakeEvent('keydown', { bubbles: true, cancelable: true, key: 'Tab', ctrlKey: true } as {
          key: string;
        }),
      );
    });
    await settle();
    expect(versions.va[0].name).toBe('Autumn');
    expect(await closeWindow()).toBeNull();
  });

  it('drops the name when the version is deleted', async () => {
    await mount();
    await refused('Autumn');
    await press(find('portfolio-version-delete'));
    await press(find('portfolio-delete-confirm'));
    expect(await closeWindow()).toBeNull();
  });

  it('keeps the name across a vault switch and never shows it in the other vault', async () => {
    await mount();
    await refused('Autumn');
    await switchTo('vb');
    await press(find('portfolio-tab-short'));
    expect(shown()).toBe('Short');
    await switchTo('va');
    await press(find('portfolio-tab-short'));
    expect(shown()).toBe('Autumn');
  });

  it('keeps a name typed while an earlier save is running', async () => {
    await mount();
    held = [];
    await type('Autumn');
    await leave();
    await type('Autumn 2');
    await release();
    expect(shown()).toBe('Autumn 2');
    expect(await closeWindow()).toContain('a new name for the version “Autumn”');
  });

  it('saves the old name typed back while a save is running', async () => {
    await mount();
    held = [];
    await type('Autumn');
    await leave();
    await type('Short');
    await leave();
    await release();
    expect(shown()).toBe('Short');
    await release();
    expect(versions.va[0].name).toBe('Short');
    expect(await closeWindow()).toBeNull();
  });

  const typedName = () =>
    (find('portfolio-new-name') as unknown as { value: string } | null)?.value;

  async function openNewName(text: string): Promise<void> {
    await press(find('portfolio-new-version'));
    const el = find('portfolio-new-name')!;
    await act(async () => {
      (dom.doc as { activeElement: unknown }).activeElement = el;
      Object.getOwnPropertyDescriptor(dom.FakeElement.prototype, 'value')?.set?.call(el, text);
      for (const event of ['focusin', 'input', 'keyup']) {
        el.dispatchEvent(new dom.FakeEvent(event, { bubbles: true }));
      }
    });
    await settle();
  }

  for (const [how, fail] of [
    ['been refused', async () => ({ ok: false, code: 'IO_ERROR', message: 'no' })],
    ['failed', async () => Promise.reject(new Error('no'))],
  ] as const) {
    it(`F-037: keeps the typed name when creating a version has ${how}`, async () => {
      await mount();
      create.mockImplementationOnce(fail);
      await openNewName('Autumn');
      await press(find('portfolio-new-create'));
      expect(typedName()).toBe('Autumn');
      expect(find('portfolio-notice')?.textContent).toBeTruthy();

      await press(find('portfolio-new-create'));
      expect(find('portfolio-new-name')).toBeNull();
      expect(find('portfolio-tab-made')?.getAttribute('aria-selected')).toBe('true');
      expect(find('portfolio-notice')).toBeNull();
      expect(create).toHaveBeenCalledTimes(2);
    });
  }

  it('F-037: makes one version when Create and Enter are pressed again while it runs', async () => {
    await mount();
    held = [];
    await openNewName('Autumn');
    const button = find('portfolio-new-create')!;
    const form = (button as unknown as { parentNode: FakeDomElement }).parentNode;
    const enter = () =>
      form.dispatchEvent(new dom.FakeEvent('submit', { bubbles: true, cancelable: true }));
    await act(async () => {
      button.click();
      button.click();
      enter();
    });
    await settle();
    await act(async () => void enter());
    expect(typedName()).toBe('Autumn');

    await release();
    // A second request would still be waiting its turn behind the first one.
    while (held.length) await release();
    expect(create).toHaveBeenCalledTimes(1);
    expect(find('portfolio-new-name')).toBeNull();
    expect(versions.va.filter((v) => v.name === 'Autumn')).toHaveLength(1);
  });
});
