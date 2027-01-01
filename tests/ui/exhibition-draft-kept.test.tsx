import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExhibitionDetails, ExhibitionView } from '../../src/shared/exhibitions';
import { createFakeDom, type FakeDomElement } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const PROFILE = { displayName: 'TEKA', role: 'curator' as const };
const ARCHIVE = {
  archiveId: 'arc-1',
  name: 'Marcel Broodthaers',
  vaultId: 'v9',
  path: '/vaults/linked',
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

describe('F-033: typed exhibition changes are kept', () => {
  let server: ViteDevServer;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let App: React.FC<Record<string, unknown>>;
  let describeUnsavedWork: (input: Record<string, unknown>) => string | null;
  let records: Map<string, ExhibitionView[]>;
  let active: string;
  let revision: number;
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
      describeUnsavedWork: (input: Record<string, unknown>) => string | null;
    };
    App = app.App;
    describeUnsavedWork = app.describeUnsavedWork;
  });

  afterAll(async () => {
    await server?.close();
  });

  const view = (eventId: string, details: ExhibitionDetails): ExhibitionView => ({
    record: { ...details, schemaVersion: 1, eventId },
    revision: `r${++revision}`,
    readOnly: false,
    attachmentStates: [],
    installationPhotos: [],
  });

  function put(vault: string, eventId: string, details: ExhibitionDetails): ExhibitionView {
    const saved = view(eventId, details);
    records.set(vault, [
      ...(records.get(vault) ?? []).filter((e) => e.record.eventId !== eventId),
      saved,
    ]);
    return saved;
  }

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
    records = new Map();
    revision = 0;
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
        return opened(`/vaults/${id}`, vaultState(id));
      },
      openLinkedArchive: async (id: string) => opened('/vaults/linked', vaultState(active, id)),
      listExhibitions: async () => ({
        ok: true,
        value: { exhibitions: records.get(active) ?? [], problems: [] },
      }),
      listExhibitionChoices: async () => ({
        ok: true,
        value: { events: [], shots: [], works: [], artists: [] },
      }),
      createExhibition: vi.fn(async (details: ExhibitionDetails) => {
        const saved = put(active, `ev_${revision}`, details);
        return { ok: true, value: { eventId: saved.record.eventId, revision: saved.revision } };
      }),
      saveExhibition: vi.fn(async (eventId: string, details: ExhibitionDetails) => {
        const saved = put(active, eventId, details);
        return { ok: true, value: { eventId, revision: saved.revision } };
      }),
      deleteExhibition: vi.fn(async (eventId: string) => {
        records.set(
          active,
          (records.get(active) ?? []).filter((e) => e.record.eventId !== eventId),
        );
        return { ok: true, value: { eventId } };
      }),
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

  const title = () => find('exhibition-title')?.value;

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
    await openExhibitions();
  }

  const openExhibitions = () => press(find('topbar-mode-exhibitions'));

  /** The vault switcher is in the Browse sidebar. */
  async function openSwitcher(): Promise<void> {
    await press(find('topbar-mode-browse'));
    await press(find('vault-switcher-trigger'));
  }

  async function switchTo(vaultId: string): Promise<void> {
    await openSwitcher();
    await press(all('vault-switcher-item').find((el) => el.getAttribute('data-vault-id') === vaultId));
    await openExhibitions();
  }

  async function submit(): Promise<void> {
    const form = dom.container.querySelector('form')!;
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
    await press(find('exhibition-new'));
    await type('exhibition-title', text);
  }

  it('keeps typing across a vault switch and never shows it in the other vault', async () => {
    await mount();
    await startTyping('Autumn');
    await type('exhibition-opens', '12/');

    await switchTo('vb');
    expect(find('exhibition-title')).toBeNull();
    await switchTo('va');

    expect(title()).toBe('Autumn');
    expect(find('exhibition-opens')!.value).toBe('12/');
  });

  it('keeps typing after opening a linked archive and returning', async () => {
    await mount();
    await startTyping('Autumn');

    await openSwitcher();
    await press(find('archive-switcher-item'));
    expect(find('topbar-mode-exhibitions')).toBeNull();
    await press(find('read-only-archive-back'));
    await openExhibitions();

    expect(title()).toBe('Autumn');
  });

  it('warns on close, names the exhibition, and keeps the text', async () => {
    await mount();
    await startTyping('Autumn');
    await press(find('topbar-mode-browse'));

    expect(await closeWindow()).toContain('the exhibition “Autumn”');
    await openExhibitions();
    expect(title()).toBe('Autumn');
  });

  it('warns about an untitled draft with only an incomplete date', async () => {
    await mount();
    await press(find('exhibition-new'));
    await type('exhibition-closes', '12/');

    expect(await closeWindow()).toContain('Unsaved changes: an exhibition.');
  });

  it('does not warn for an opened or just saved exhibition', async () => {
    await mount();
    await press(find('exhibition-new'));
    expect(await closeWindow()).toBeNull();

    await type('exhibition-title', 'Autumn');
    await submit();
    expect(title()).toBe('Autumn');
    expect(await closeWindow()).toBeNull();
    await press(find('exhibition-row'));
    expect(await closeWindow()).toBeNull();
  });

  it('does not put a save that finishes after a vault switch into the other vault', async () => {
    await mount();
    await startTyping('Autumn');
    let finish!: () => void;
    (api.createExhibition as ReturnType<typeof vi.fn>).mockImplementationOnce(
      (details: ExhibitionDetails) => {
        const saved = put('va', 'ev_late', details);
        return new Promise((resolve) => {
          finish = () =>
            resolve({ ok: true, value: { eventId: 'ev_late', revision: saved.revision } });
        });
      },
    );
    await submit();
    await switchTo('vb');
    await startTyping('Spring');
    await act(async () => finish());
    await settle();

    expect(title()).toBe('Spring');
    await switchTo('va');
    expect(title()).toBe('Autumn');
    const warning = await closeWindow();
    expect(warning).toContain('“Spring”');
    expect(warning).not.toContain('“Autumn”');

    // The draft is the saved record now: saving again does not create a second one.
    await submit();
    expect(api.createExhibition).toHaveBeenCalledTimes(1);
    expect(records.get('va')).toHaveLength(1);
  });

  it('keeps the draft after a refused save and drops it after delete', async () => {
    await mount();
    await startTyping('Autumn');
    (api.createExhibition as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => ({
      ok: false,
      message: 'Not saved.',
    }));
    await submit();
    expect(find('exhibition-message')!.textContent).toBe('Not saved.');
    expect(await closeWindow()).toContain('“Autumn”');

    await submit();
    await press(find('exhibition-delete'));
    await press(find('exhibition-delete'));
    expect(find('exhibition-title')).toBeNull();
    expect(await closeWindow()).toBeNull();
  });

  it('names untitled and titled exhibitions in plain words', () => {
    const none = {
      shotTitles: [],
      renamedTitles: [],
      batch: false,
      eventTitles: [],
      settings: false,
      venueNames: [],
      personNames: [],
      galleryPosition: false,
    };
    expect(describeUnsavedWork({ ...none, exhibitionTitles: [' ', 'Autumn'] })).toBe(
      'Unsaved changes: an exhibition, the exhibition “Autumn”.',
    );
  });
});
