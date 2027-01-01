import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ARTIST_PORTRAIT_RELATIVE_PATH,
  emptyArtistInfo,
  type ArtistInfo,
  type ArtistInfoDocument,
} from '../../src/shared/artist-info';
import { createFakeDom, type FakeDomElement } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const PROFILE = { displayName: 'TEKA', role: 'curator' as const };
const ARCHIVE = { archiveId: 'arc-1', name: 'Example Gallery', vaultId: 'v9', path: '/vaults/linked' };
const ME = {
  personKey: 'marcel broodthaers',
  name: 'Marcel Broodthaers',
  roles: ['artist'],
  isSelf: true,
  artworkCount: 0,
  eventCount: 0,
  artworkInvNos: [],
  eventIds: [],
};
const vaultState = (activeVaultId: string, viewingArchiveId?: string) => ({
  vaults: [
    { id: 'va', path: '/vaults/va', label: 'Vault A', artistName: null },
    { id: 'vb', path: '/vaults/vb', label: 'Vault B', artistName: null },
  ],
  activeVaultId,
  archives: [ARCHIVE],
  ...(viewingArchiveId ? { viewingArchiveId } : {}),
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
const opened = (root: string, state: unknown) => ({
  summary: summary(root),
  state,
  identityStatus: identity(root),
});

describe('F-034: typed profile changes are kept and warned about', () => {
  let server: ViteDevServer;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let App: React.FC<Record<string, unknown>>;
  let docs: Record<string, ArtistInfoDocument>;
  let active: string;
  let api: Record<string, unknown>;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    const app = (await server.ssrLoadModule('/src/renderer/App.tsx')) as {
      App: React.FC<Record<string, unknown>>;
    };
    App = app.App;
  });

  afterAll(async () => {
    await server?.close();
  });

  const doc = (): ArtistInfoDocument => ({
    info: { ...emptyArtistInfo(), name: 'Marcel Broodthaers' },
    revision: 'r1',
    languages: ['en'],
    vaultBirthDate: null,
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
    docs = { va: doc(), vb: doc() };
    active = 'va';
    const empty = async () => [];
    api = {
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
      listPeople: async () => [ME],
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
      listPersonRecords: async () => ({ ok: true, value: { people: [], problems: [] } }),
      switchVault: async (id: string) => {
        active = id;
        return opened(`/vaults/${id}`, vaultState(id));
      },
      openLinkedArchive: async (id: string) => opened('/vaults/linked', vaultState(active, id)),
      getArtistInfo: async () => docs[active],
      saveArtistInfo: vi.fn(async (info: ArtistInfo) => {
        docs[active] = { ...docs[active], info, revision: `${docs[active].revision}+` };
        return docs[active];
      }),
      pickArtistPortraitFromDisk: async () => {
        docs[active] = {
          ...docs[active],
          info: {
            ...docs[active].info,
            portrait: { relativePath: ARTIST_PORTRAIT_RELATIVE_PATH, imageDataHash: 'jpeg-scan:abc' },
          },
          revision: 'r2',
          portraitAvailable: true,
        };
        return { ok: true, doc: docs[active] };
      },
      removeArtistPortrait: async () => {
        docs[active] = {
          ...docs[active],
          info: { ...docs[active].info, portrait: null },
          revision: 'r3',
          portraitAvailable: false,
        };
        return { ok: true, doc: docs[active] };
      },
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

  async function type(testId: string, value: string): Promise<void> {
    const el = find(testId)!;
    expect(el).toBeTruthy();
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

  async function openMe(): Promise<void> {
    // A curator's vault opens on their start view; the category tabs are in Browse.
    await press(find('topbar-mode-browse'));
    await press(find('view-tab-people'));
    if (!find('artist-profile')) await press(find('people-me')!.querySelector('button'));
  }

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
    await openMe();
  }

  async function openSwitcher(): Promise<void> {
    await press(find('topbar-mode-browse'));
    await press(find('vault-switcher-trigger'));
  }

  async function switchTo(vaultId: string): Promise<void> {
    await openSwitcher();
    await press(all('vault-switcher-item').find((el) => el.getAttribute('data-vault-id') === vaultId));
    await openMe();
  }

  async function submit(): Promise<void> {
    const form = find('artist-profile')!.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new dom.FakeEvent('submit', { bubbles: true, cancelable: true }));
    });
    await settle();
  }

  /** Closes the window as Electron does; returns the warning, or null when it may close. */
  async function closeWindow(): Promise<string | null> {
    const event = new dom.FakeEvent('beforeunload', { cancelable: true }) as {
      defaultPrevented: boolean;
    };
    await act(async () => {
      dom.win.dispatchEvent(event);
    });
    return event.defaultPrevented ? find('vault-switch-history-notice')!.textContent : null;
  }

  async function startTyping(text: string): Promise<void> {
    await press(find('me-edit'));
    await type('me-city', text);
  }

  const city = () => find('me-city')?.value;
  const WARNING = 'Unsaved changes: your profile in Me.';

  it('warns on close, names the profile, and keeps the text', async () => {
    await mount();
    await startTyping('Brussels');

    expect(await closeWindow()).toContain(WARNING);
    expect(city()).toBe('Brussels');
    await press(find('view-tab-events'));
    expect(await closeWindow()).toContain(WARNING);
    await openMe();
    expect(city()).toBe('Brussels');
  });

  it('does not warn for an opened, reverted, saved or cancelled form', async () => {
    await mount();
    await press(find('me-edit'));
    expect(await closeWindow()).toBeNull();

    await type('me-shortBio-en', 'A poet.');
    await type('me-shortBio-en', '');
    expect(await closeWindow()).toBeNull();

    await type('me-city', 'Brussels');
    await submit();
    expect(find('me-save')).toBeNull();
    expect(await closeWindow()).toBeNull();

    await startTyping('Antwerp');
    await press(find('me-cancel'));
    expect(await closeWindow()).toBeNull();
  });

  it('does not count a portrait change, and keeps typed text through one', async () => {
    await mount();
    await press(find('me-edit'));
    await press(find('me-choose-portrait'));
    expect(await closeWindow()).toBeNull();
    await press(find('me-remove-portrait'));
    expect(await closeWindow()).toBeNull();

    await type('me-city', 'Brussels');
    await press(find('me-choose-portrait'));
    expect(city()).toBe('Brussels');
    await submit();
    expect(api.saveArtistInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        city: 'Brussels',
        portrait: expect.objectContaining({ imageDataHash: 'jpeg-scan:abc' }),
      }),
      'r2',
      'va',
    );
    expect(await closeWindow()).toBeNull();
  });

  it('keeps an unfinished birth date and counts it as unsaved', async () => {
    await mount();
    await press(find('me-edit'));
    await type('me-birth-date', '12/');

    await press(find('view-tab-events'));
    expect(await closeWindow()).toContain(WARNING);
    await openMe();
    expect(find('me-birth-date')!.value).toBe('12/');
  });

  it('keeps typing per vault and never shows it in another vault or archive', async () => {
    await mount();
    await startTyping('Brussels');

    await switchTo('vb');
    expect(find('me-city')).toBeNull();
    expect(await closeWindow()).toContain(WARNING);
    await switchTo('va');
    expect(city()).toBe('Brussels');

    await openSwitcher();
    await press(find('archive-switcher-item'));
    await openMe();
    expect(find('me-city')).toBeNull();
    await press(find('read-only-archive-back'));
    await openMe();
    expect(city()).toBe('Brussels');
  });

  it('keeps the text after a refused save and still counts it as unsaved', async () => {
    await mount();
    await startTyping('Brussels');
    (api.saveArtistInfo as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      throw new Error('Not saved.');
    });
    await submit();

    expect(find('artist-profile')!.textContent).toContain('Not saved.');
    expect(city()).toBe('Brussels');
    expect(await closeWindow()).toContain(WARNING);
  });
});
