import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDom, type FakeDomElement } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

type AnyComponent = React.FC<Record<string, unknown>>;

interface KeyInit {
  ctrlKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

const SHOT_KEY = '/vaults/a/2026/26_alpha/26_alpha';

const FILE = {
  fileId: 'file-alpha',
  shotKey: SHOT_KEY,
  rawFsPath: `${SHOT_KEY}_master.jpg`,
  canonicalNfcPath: `${SHOT_KEY}_master.jpg`,
  relativeNfcPath: '2026/26_alpha/26_alpha_master.jpg',
  fileNameNfc: '26_alpha_master.jpg',
  extension: '.jpg',
  assetRole: 'work_stack',
  imageRole: 'master',
  pixelWidth: 800,
  pixelHeight: 600,
  stSize: 2048,
  stMtimeMs: 1_700_000_000_000,
  isDataless: false,
  headTailHash: 'ht-alpha',
};

const SHOT = {
  shotKey: SHOT_KEY,
  baseName: '26_alpha',
  displayTitle: 'Original',
  relativeFolderNfc: '2026/26_alpha',
  logicalParentDirNfc: '/vaults/a/2026/26_alpha',
  assetRole: 'work_stack',
  year: '2026',
  files: [FILE],
  previewFile: FILE,
  hasMaster: true,
  hasJpeg: true,
  hasRaw: false,
  hasCloudOnlyFiles: false,
  totalSizeBytes: 2048,
  latestMtimeMs: 1_700_000_000_000,
  metadata: {
    assetType: 'artwork',
    shotVariant: 'wall',
    artworks: [
      {
        invNo: 'TK-26-ALPHA',
        title: 'Original',
        creator: 'Marcel Broodthaers',
        creators: ['Marcel Broodthaers'],
        year: '2026',
        medium: 'Ink on paper',
        heightCm: 40,
        widthCm: 30,
        depthCm: null,
        dimensionsRaw: '40 × 30 cm',
        copyright: null,
      },
    ],
    destinations: [],
  },
  parsed: {
    year: '2026',
    baseName: '26_alpha',
    shotVariant: 'wall',
    imageVariant: null,
    dimensionsRaw: '40 × 30 cm',
    venue: null,
  },
};

describe('the large photo and the event page (D3)', () => {
  let server: ViteDevServer;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let App: AnyComponent;
  let LoupeOverlay: AnyComponent;
  let GalleryGrid: AnyComponent;
  let EventPanel: AnyComponent;
  let DraftStore: new () => object;
  let useArrowCards: (options: Record<string, unknown>) => void;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    const load = async <T>(file: string): Promise<T> =>
      (await server.ssrLoadModule(`/src/renderer/${file}`)) as T;
    ({ App } = await load<{ App: AnyComponent }>('App.tsx'));
    ({ LoupeOverlay } = await load<{ LoupeOverlay: AnyComponent }>('components/LoupeOverlay.tsx'));
    ({ GalleryGrid } = await load<{ GalleryGrid: AnyComponent }>('components/GalleryGrid.tsx'));
    ({ EventPanel } = await load<{ EventPanel: AnyComponent }>('components/EventPanel.tsx'));
    ({ DraftStore } = await load<{ DraftStore: new () => object }>('lib/draft-store.ts'));
    ({ useArrowCards } = await load<{ useArrowCards: typeof useArrowCards }>('lib/arrow-cards.ts'));
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
    const { document } = dom.win as unknown as { document: { documentElement: object } };
    Object.assign(document.documentElement, { dataset: {} });
    // The photo grid's virtual list takes its timers from the window.
    Object.assign(dom.win, { setTimeout, clearTimeout });
    // It also needs a width to lay photos out, and App asks the focused element for its ancestors.
    Object.assign(dom.FakeElement.prototype, { clientWidth: 800, closest: () => null });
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

  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const doc = () => dom.doc as { activeElement: FakeDomElement; body: FakeDomElement };
  const focused = () => doc().activeElement;
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 15))));

  async function mount(component: AnyComponent, props: Record<string, unknown>): Promise<void> {
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(React.createElement(component, props));
    });
    await settle();
  }

  async function press(key: string, held: KeyInit = {}): Promise<void> {
    const event = new dom.FakeEvent('keydown', { bubbles: true, cancelable: true, key });
    Object.assign(event, {
      ctrlKey: false,
      shiftKey: false,
      metaKey: false,
      altKey: false,
      ...held,
    });
    await act(async () => {
      focused().dispatchEvent(event);
    });
    await settle();
  }

  async function click(testId: string): Promise<void> {
    const el = find(testId);
    expect(el, testId).not.toBeNull();
    await act(async () => el!.click());
    await settle();
  }

  async function type(testId: string, text: string): Promise<void> {
    const input = find(testId)!;
    expect(input, testId).not.toBeNull();
    const setValue = Object.getOwnPropertyDescriptor(dom.FakeElement.prototype, 'value')!.set!;
    await act(async () => {
      input.focus();
      setValue.call(input, text);
      for (const name of ['input', 'keyup']) {
        input.dispatchEvent(new dom.FakeEvent(name, { bubbles: true }));
      }
    });
  }

  /** A button, a text field and one card, with the arrow-card keys of the artwork and event pages. */
  const Page: AnyComponent = ({ onOpenLoupe }) => {
    const containerRef = React.useRef<HTMLDivElement | null>(null);
    useArrowCards({ containerRef, focusedShotKey: 'a', onOpenLoupe });
    return React.createElement(
      'div',
      { ref: containerRef },
      React.createElement('button', { 'data-testid': 'plain-button' }),
      React.createElement('input', { 'data-testid': 'text-field' }),
      React.createElement('div', { tabIndex: 0, 'data-arrow-card': 'true', 'data-shot-key': 'a' }),
    );
  };

  it('F shows the focused photo large, also from a button, but not while typing', async () => {
    const onOpenLoupe = vi.fn();
    await mount(Page, { onOpenLoupe });

    for (const held of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }]) {
      await press('f', held);
    }
    await act(async () => find('text-field')!.focus());
    await press('f');
    expect(onOpenLoupe).not.toHaveBeenCalled();

    await act(async () => find('plain-button')!.focus());
    await press(' ');
    expect(onOpenLoupe).not.toHaveBeenCalled();
    await press('f');
    expect(onOpenLoupe).toHaveBeenCalledExactlyOnceWith('a');
  });

  it('F works in the photo grid as Space does', async () => {
    const onOpenLoupe = vi.fn();
    const onFocusStack = vi.fn();
    await mount(GalleryGrid, {
      stacks: [SHOT],
      focusedShotKey: SHOT_KEY,
      selectedShotKeys: [],
      onSelectStack: vi.fn(),
      onFocusStack,
      onToggleSelectStack: vi.fn(),
      onOpenLoupe,
      headingTitle: 'Vault',
      headingSubtitle: '',
      gridColumns: 4,
      onAdjustGridColumns: vi.fn(),
    });
    await press('f', { ctrlKey: true });
    expect(onOpenLoupe).not.toHaveBeenCalled();
    await press('f');
    expect(onOpenLoupe).toHaveBeenCalledExactlyOnceWith(SHOT_KEY);
  });

  it('the large photo takes the keyboard, closes on F and gives the focus back', async () => {
    const onClose = vi.fn();
    const Host: AnyComponent = ({ open }) =>
      React.createElement(
        'div',
        null,
        React.createElement('button', { 'data-testid': 'opener' }),
        open
          ? React.createElement(LoupeOverlay, {
              stacks: [SHOT],
              activeShotKey: SHOT_KEY,
              onChangeStack: vi.fn(),
              onClose,
            })
          : null,
      );
    await mount(Host, { open: false });
    await act(async () => find('opener')!.focus());
    await act(async () => root!.render(React.createElement(Host, { open: true })));
    expect(focused().getAttribute('data-testid')).toBe('loupe-overlay');
    await press('f');
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => root!.render(React.createElement(Host, { open: false })));
    expect(focused().getAttribute('data-testid')).toBe('opener');
  });

  const VAULT = {
    vaults: [{ id: 'a', path: '/vaults/a', label: 'a', artistName: null }],
    activeVaultId: 'a',
  };
  const SUMMARY = {
    archiveRootNfc: '/vaults/a',
    archiveHash: 'a',
    totalFiles: 1,
    totalStacks: 1,
    unclassifiedCount: 0,
    cloudOnlyCount: 0,
    missingJpegCount: 0,
    years: [],
    mediums: [],
    eventKinds: [],
  };

  async function mountApp(
    initialState: Record<string, unknown>,
    teka: Record<string, unknown> = {},
  ): Promise<void> {
    const empty = async () => [];
    (dom.win as unknown as { teka: object }).teka = {
      getUserProfile: async () => ({ displayName: 'Marcel Broodthaers', role: 'curator' }),
      getAppSettings: async () => ({ gridColumns: 4 }),
      getVaultState: async () => VAULT,
      getLastArchivePath: async () => null,
      listResumableImports: async () => ({ ok: true, data: [] }),
      getSummary: async () => SUMMARY,
      getFolderTree: empty,
      listArtworks: empty,
      listEvents: empty,
      listVenues: empty,
      listPeople: empty,
      listStacks: async () => [SHOT],
      listDisagreements: empty,
      listPendingRecoveryTransactions: empty,
      ...teka,
    };
    await mount(App, {
      initialState: {
        startup: 'app',
        summary: SUMMARY,
        vaultState: VAULT,
        stacks: [SHOT],
        ...initialState,
      },
    });
  }

  it('the details panel has a button for the large photo', async () => {
    // The People view has no photo grid, which the minimal DOM cannot lay out.
    await mountApp({ viewMode: 'people', focusedShotKey: SHOT_KEY });
    const button = find('details-show-large-photo')!;
    expect(button.textContent).toBe('Show large');
    await act(async () => button.focus());
    await click('details-show-large-photo');
    expect(find('loupe-overlay')).not.toBeNull();
    await press('Escape');
    expect(find('loupe-overlay')).toBeNull();
    expect(focused().getAttribute('data-testid')).toBe('details-show-large-photo');
  });

  const eventFields = (title: string) => ({
    title,
    kind: 'gallery',
    year: '2026',
    yearFromFolder: false,
    openingDate: '',
    closingDate: '',
    venue: 'Example Gallery',
    city: '',
    country: '',
    curators: [],
    textAuthors: [],
  });

  const eventDetail = (eventId: string) => ({
    event: {
      eventId,
      title: 'Quiet Room',
      year: '2026',
      curators: [],
      composition: null,
      shotCount: 1,
      artworkCount: 0,
      viewCount: 1,
      textCount: 0,
      previewFile: null,
    },
    views: [SHOT],
    artworks: [],
    texts: [],
  });

  it('Undo and Redo follow the newest id of a guessed event', async () => {
    // The vault knows the event under exactly one id at a time.
    let current = 'guess-1';
    const permanent = ['ev-a', 'ev-b'];
    let saved = '';
    let done: 'nothing' | 'saved' | 'undone' = 'nothing';
    const command = {
      txId: 'tx',
      sequence: 1,
      label: 'Event',
      timestamp: '2026-12-30T12:00:00.000Z',
      fileCount: 1,
    };
    const step = (next: typeof done, id: () => string) =>
      vi.fn(async () => {
        done = next;
        current = id();
        return { ok: true, code: 'DONE', data: { txId: 'tx', updatedFiles: 1, fileOpsReversed: 1 } };
      });
    const undoMetadataSave = step('undone', () => 'guess-1');
    const redoMetadataSave = step('saved', () => saved);
    const listEventDetail = vi.fn(async (id: string) => (id === current ? eventDetail(id) : null));
    await mountApp(
      { viewMode: 'artworks' },
      {
        listEventDetail,
        listEvents: async () => [eventDetail(current).event],
        getEventFields: async (id: string) => (id === current ? eventFields('Quiet Room') : null),
        correctEvent: async () => {
          saved = permanent.shift()!;
          current = saved;
          done = 'saved';
          return { ok: true, eventId: saved, updatedFiles: 1 };
        },
        getMetadataHistoryStatus: async () => ({
          historySessionId: 'session',
          canUndo: done === 'saved',
          canRedo: done === 'undone',
          undoCommand: done === 'saved' ? command : null,
          redoCommand: done === 'undone' ? command : null,
          blockedReason: null,
        }),
        undoMetadataSave,
        redoMetadataSave,
      },
    );
    await click('view-tab-events');
    await click('event-row');
    await click('event-edit');

    const save = async (title: string) => {
      await type('event-edit-title', title);
      await click('event-panel-save-btn');
      await act(async () => find('event-panel')!.focus());
    };
    const history = async (shiftKey = false) => {
      await act(async () => doc().body.focus());
      await press('z', { ctrlKey: true, shiftKey });
    };

    await save('Loud Room');
    await history();
    await save('Louder Room');
    await history();
    expect(current).toBe('guess-1');
    await history(true);
    expect(redoMetadataSave).toHaveBeenCalledTimes(1);
    expect(listEventDetail.mock.calls.at(-1)).toEqual(['ev-b']);
    expect(find('event-panel')).not.toBeNull();
    expect(find('event-detail-view')).not.toBeNull();
  });

  it('a photo with unsaved text blocks saving its event, and is named', async () => {
    const correctEvent = vi.fn();
    await mountApp(
      { viewMode: 'artworks' },
      {
        listEvents: async () => [eventDetail('ev-1').event],
        listEventDetail: async () => eventDetail('ev-1'),
        getEventFields: async () => eventFields('Quiet Room'),
        correctEvent,
      },
    );
    await click('view-tab-events');
    await click('event-row');
    await click('stack-card');
    await type('details-title-input', 'Typed, not saved');
    await click('details-back-to-event');
    await type('event-edit-title', 'Loud Room');
    await click('event-panel-save-btn');

    expect(correctEvent).not.toHaveBeenCalled();
    expect(find('event-edit-problem')!.textContent).toContain(
      'Save or discard your changes to “Original” before saving the event.',
    );
  });

  it('after Ctrl+S the event form gives the focus back to the field', async () => {
    let finish: (reply: unknown) => void = () => undefined;
    const onSave = vi.fn(() => new Promise((resolve) => (finish = resolve)));
    (dom.win as unknown as { teka: object }).teka = {
      getEventFields: async () => eventFields('Quiet Room'),
    };
    await mount(EventPanel, {
      eventId: 'ev-1',
      drafts: new DraftStore(),
      draftKey: 'a:ev-1',
      onSave,
      dateFormat: 'YYYY-MM-DD',
    });
    await type('event-edit-venue', 'Other Gallery');
    await press('s', { ctrlKey: true });
    expect(onSave).toHaveBeenCalledTimes(1);
    // A browser drops the focus from a field that is turned off.
    await act(async () => doc().body.focus());
    await act(async () => finish({ ok: true, eventId: 'ev-1', updatedFiles: 1 }));
    await settle();
    expect(focused().getAttribute('data-testid')).toBe('event-edit-venue');
  });
});
