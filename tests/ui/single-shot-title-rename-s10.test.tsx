import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import sharp from 'sharp';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { buildDualLayerWritePlan } from '../../src/core/metadata/write-plan';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { MetadataHistoryResult, MetadataSaveCommandInput } from '../../src/shared/history';

type MetadataSaveCommandResult = MetadataHistoryResult<{ txId: string; updatedFiles: number }>;
import type {
  ArchiveSummary,
  ArtworkObjectEntry,
  DualLayerMetadata,
  FileRecord,
  ImageStack,
} from '../../src/shared/types';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface DetailsPanelModule {
  DetailsPanel: React.FC<{
    summary: ArchiveSummary | null;
    selectedStacks: ImageStack[];
    allArtworks: [];
    onSaveStackMetadata: (shotKey: string, metadata: DualLayerMetadata) => Promise<void>;
    onBatchSaveMetadata: (shotKeys: string[], patch: unknown) => Promise<void>;
  }>;
  MetadataHistoryContext: React.Context<Record<string, unknown> | null>;
  EMPTY_METADATA_HISTORY_STATUS: Record<string, unknown>;
  buildSingleSaveCommandInput: (
    shotKey: string,
    draft: DualLayerMetadata,
    propagate: boolean,
    renames?: 'apply' | 'preview',
  ) => MetadataSaveCommandInput;
}

function createMinimalDom() {
  class FakeDomEvent {
    readonly type: string;
    readonly bubbles: boolean;
    readonly cancelable: boolean;
    target: unknown = null;
    currentTarget: unknown = null;
    defaultPrevented = false;
    _stopped = false;
    _immediateStopped = false;

    constructor(type: string, init: { bubbles?: boolean; cancelable?: boolean } = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
    }

    preventDefault(): void {
      if (this.cancelable) this.defaultPrevented = true;
    }

    stopPropagation(): void {
      this._stopped = true;
    }

    stopImmediatePropagation(): void {
      this._stopped = true;
      this._immediateStopped = true;
    }
  }

  class FakeDomTarget {
    private readonly _listeners = new Map<
      string,
      Array<{ fn: (ev: FakeDomEvent) => void; capture: boolean }>
    >();

    addEventListener(
      type: string,
      fn: (ev: FakeDomEvent) => void,
      options?: boolean | { capture?: boolean },
    ): void {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const list = this._listeners.get(type) ?? [];
      list.push({ fn, capture });
      this._listeners.set(type, list);
    }

    removeEventListener(
      type: string,
      fn: (ev: FakeDomEvent) => void,
      options?: boolean | { capture?: boolean },
    ): void {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const list = this._listeners.get(type);
      if (!list) return;
      this._listeners.set(
        type,
        list.filter((entry) => entry.fn !== fn || entry.capture !== capture),
      );
    }

    _listenersFor(type: string, capture: boolean): Array<(ev: FakeDomEvent) => void> {
      return (this._listeners.get(type) ?? [])
        .filter((entry) => entry.capture === capture)
        .map((entry) => entry.fn);
    }

    dispatchEvent(event: FakeDomEvent): boolean {
      if (!event.target) event.target = this;
      const pathList: FakeDomTarget[] = [];
      const g = globalThis as unknown as { document?: FakeDomDocument; window?: FakeDomWindow };
      const pushAncestors = (start: FakeDomTarget): void => {
        let cur: FakeDomTarget | null = start;
        while (cur) {
          pathList.unshift(cur);
          if (cur instanceof FakeDomNode) {
            cur = cur.parentNode ?? (cur === g.document ? (g.window ?? null) : null);
          } else {
            cur = null;
          }
        }
      };
      pushAncestors(this);
      for (const node of pathList) {
        if (event._stopped) break;
        event.currentTarget = node;
        for (const fn of node._listenersFor(event.type, true)) {
          fn.call(node, event);
          if (event._immediateStopped) break;
        }
      }
      for (const node of [...pathList].reverse()) {
        if (event._stopped) break;
        event.currentTarget = node;
        for (const fn of node._listenersFor(event.type, false)) {
          fn.call(node, event);
        }
        if (!event.bubbles) break;
      }
      return !event.defaultPrevented;
    }
  }

  class FakeDomNode extends FakeDomTarget {
    readonly nodeType: number;
    readonly nodeName: string;
    ownerDocument: FakeDomDocument | null;
    parentNode: FakeDomNode | null = null;
    childNodes: FakeDomNode[] = [];
    nodeValue: string | null = null;

    constructor(nodeType: number, nodeName: string, ownerDocument: FakeDomDocument | null) {
      super();
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.ownerDocument = ownerDocument;
    }

    get firstChild(): FakeDomNode | null {
      return this.childNodes[0] ?? null;
    }

    get nextSibling(): FakeDomNode | null {
      if (!this.parentNode) return null;
      const i = this.parentNode.childNodes.indexOf(this);
      return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
    }

    appendChild(child: FakeDomNode): FakeDomNode {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }

    insertBefore(child: FakeDomNode, before: FakeDomNode | null): FakeDomNode {
      if (!before) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = this.childNodes.indexOf(before);
      child.parentNode = this;
      if (idx < 0) this.childNodes.push(child);
      else this.childNodes.splice(idx, 0, child);
      return child;
    }

    removeChild(child: FakeDomNode): FakeDomNode {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    contains(node: FakeDomNode | null): boolean {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    get textContent(): string {
      if (this.nodeType === 3) return this.nodeValue ?? '';
      return this.childNodes.map((c) => c.textContent).join('');
    }

    set textContent(v: string) {
      if (this.nodeType === 3) {
        this.nodeValue = String(v);
        return;
      }
      for (const c of this.childNodes) c.parentNode = null;
      this.childNodes = [];
      if (v !== '' && this.ownerDocument) {
        this.appendChild(this.ownerDocument.createTextNode(String(v)));
      }
    }
  }

  const matchesSimpleSelector = (el: FakeDomElement, selector: string): boolean => {
    const attrMatch = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/);
    if (attrMatch) return el.getAttribute(attrMatch[1]) === attrMatch[2];
    return el.tagName.toLowerCase() === selector.toLowerCase();
  };

  class FakeDomElement extends FakeDomNode {
    readonly tagName: string;
    readonly namespaceURI = 'http://www.w3.org/1999/xhtml';
    private readonly _attrs = new Map<string, string>();
    private _value = '';
    readonly style: Record<string, string> & {
      setProperty: (k: string, v: string) => void;
      removeProperty: (k: string) => void;
    };
    defaultValue = '';
    checked = false;
    defaultChecked = false;
    disabled = false;
    readOnly = false;
    selected = false;
    multiple = false;
    type = '';
    tabIndex = 0;

    constructor(tag: string, ownerDocument: FakeDomDocument) {
      super(1, tag.toUpperCase(), ownerDocument);
      this.tagName = tag.toUpperCase();
      if (this.tagName === 'INPUT') this.type = 'text';
      const styleObj: Record<string, string> & {
        setProperty: (k: string, v: string) => void;
        removeProperty: (k: string) => void;
      } = Object.assign(Object.create(null) as Record<string, string>, {
        setProperty: (k: string, v: string) => {
          styleObj[k] = v;
        },
        removeProperty: (k: string) => {
          delete styleObj[k];
        },
      });
      this.style = styleObj;
    }

    get value(): string {
      return this._value;
    }

    set value(v: string) {
      this._value = String(v);
    }

    setAttribute(name: string, value: string): void {
      const str = String(value);
      const key = name.toLowerCase();
      this._attrs.set(key, str);
      if (key === 'value') this._value = str;
      if (key === 'type') this.type = str;
    }

    getAttribute(name: string): string | null {
      return this._attrs.get(name.toLowerCase()) ?? null;
    }

    removeAttribute(name: string): void {
      this._attrs.delete(name.toLowerCase());
    }

    get className(): string {
      return this.getAttribute('class') ?? '';
    }

    set className(v: string) {
      this.setAttribute('class', v);
    }

    get children(): FakeDomElement[] {
      return this.childNodes.filter(
        (child): child is FakeDomElement => child instanceof FakeDomElement,
      );
    }

    focus(): void {
      if (!this.ownerDocument || this.ownerDocument.activeElement === this) return;
      const prev = this.ownerDocument.activeElement;
      this.ownerDocument.activeElement = this;
      if (prev && prev !== this.ownerDocument.body) {
        prev.dispatchEvent(new FakeDomEvent('focusout', { bubbles: true }));
      }
      this.dispatchEvent(new FakeDomEvent('focusin', { bubbles: true }));
    }

    blur(): void {
      if (this.ownerDocument && this.ownerDocument.activeElement === this) {
        this.ownerDocument.activeElement = this.ownerDocument.body;
        this.dispatchEvent(new FakeDomEvent('focusout', { bubbles: true }));
      }
    }

    select(): void {}
    attachEvent(): void {}
    detachEvent(): void {}

    querySelectorAll(selector: string): FakeDomElement[] {
      const out: FakeDomElement[] = [];
      const visit = (node: FakeDomNode): void => {
        for (const child of node.childNodes) {
          if (child instanceof FakeDomElement) {
            if (matchesSimpleSelector(child, selector)) out.push(child);
            visit(child);
          }
        }
      };
      visit(this);
      return out;
    }

    querySelector(selector: string): FakeDomElement | null {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  class FakeDomIFrameElement extends FakeDomElement {}

  class FakeDomDocument extends FakeDomNode {
    readonly documentElement: FakeDomElement;
    readonly body: FakeDomElement;
    activeElement: FakeDomElement;
    defaultView: FakeDomWindow | null = null;
    oninput: unknown = null;

    constructor() {
      super(9, '#document', null);
      this.ownerDocument = this;
      this.documentElement = new FakeDomElement('html', this);
      this.body = new FakeDomElement('body', this);
      this.documentElement.appendChild(this.body);
      this.appendChild(this.documentElement);
      this.activeElement = this.body;
    }

    createElement(tag: string): FakeDomElement {
      return new FakeDomElement(tag, this);
    }

    createElementNS(_ns: string, tag: string): FakeDomElement {
      return new FakeDomElement(tag, this);
    }

    createTextNode(text: string): FakeDomNode {
      const node = new FakeDomNode(3, '#text', this);
      node.nodeValue = String(text);
      return node;
    }

    createComment(text: string): FakeDomNode {
      const node = new FakeDomNode(8, '#comment', this);
      node.nodeValue = String(text);
      return node;
    }

    createDocumentFragment(): FakeDomNode {
      return new FakeDomNode(11, '#document-fragment', this);
    }
  }

  class FakeResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }

  class FakeDomWindow extends FakeDomTarget {
    readonly document: FakeDomDocument;
    readonly window: FakeDomWindow;
    readonly Node = FakeDomNode;
    readonly Element = FakeDomElement;
    readonly HTMLElement = FakeDomElement;
    readonly HTMLInputElement = FakeDomElement;
    readonly HTMLButtonElement = FakeDomElement;
    readonly HTMLIFrameElement = FakeDomIFrameElement;
    readonly Event = FakeDomEvent;
    readonly MouseEvent = FakeDomEvent;
    readonly ResizeObserver = FakeResizeObserver;
    teka: Record<string, unknown> = {};

    setTimeout(fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) {
      return globalThis.setTimeout(fn, ms, ...args);
    }

    clearTimeout(id?: ReturnType<typeof globalThis.setTimeout>) {
      return globalThis.clearTimeout(id);
    }

    getSelection() {
      return {
        rangeCount: 0,
        removeAllRanges: () => {},
        toString: () => '',
        anchorNode: null,
        anchorOffset: 0,
        focusNode: null,
        focusOffset: 0,
      };
    }

    matchMedia() {
      return { matches: false, addEventListener: () => {}, removeEventListener: () => {} };
    }

    constructor(document: FakeDomDocument) {
      super();
      this.document = document;
      this.window = this;
      document.defaultView = this;
    }
  }

  const doc = new FakeDomDocument();
  const win = new FakeDomWindow(doc);
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const g = globalThis as unknown as Record<string, unknown>;
  const keys = [
    'window',
    'document',
    'Node',
    'Element',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLButtonElement',
    'HTMLIFrameElement',
    'Event',
    'ResizeObserver',
    'IS_REACT_ACT_ENVIRONMENT',
  ] as const;
  const saved = new Map<string, { had: boolean; value: unknown }>();
  for (const key of keys) {
    saved.set(key, { had: Object.prototype.hasOwnProperty.call(g, key), value: g[key] });
  }
  g.window = win;
  g.document = doc;
  g.Node = FakeDomNode;
  g.Element = FakeDomElement;
  g.HTMLElement = FakeDomElement;
  g.HTMLInputElement = FakeDomElement;
  g.HTMLButtonElement = FakeDomElement;
  g.HTMLIFrameElement = FakeDomIFrameElement;
  g.Event = FakeDomEvent;
  g.ResizeObserver = FakeResizeObserver;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  const nativeValueSetter = Object.getOwnPropertyDescriptor(FakeDomElement.prototype, 'value')?.set;

  return {
    win,
    container,
    setInputValue(el: FakeDomElement, value: string): void {
      doc.activeElement = el;
      nativeValueSetter?.call(el, value);
      el.dispatchEvent(new FakeDomEvent('input', { bubbles: true }));
      el.dispatchEvent(new FakeDomEvent('keyup', { bubbles: true }));
    },
    click(el: FakeDomElement): void {
      el.dispatchEvent(new FakeDomEvent('click', { bubbles: true, cancelable: true }));
    },
    submitForm(el: FakeDomElement): void {
      el.dispatchEvent(new FakeDomEvent('submit', { bubbles: true, cancelable: true }));
    },
    cleanup(): void {
      for (const key of keys) {
        const entry = saved.get(key);
        if (entry?.had) g[key] = entry.value;
        else delete g[key];
      }
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function makeSummary(): ArchiveSummary {
  return {
    archiveRootNfc: '/vault',
    archiveHash: 'hash-s10',
    totalFiles: 1,
    totalStacks: 1,
    unclassifiedCount: 0,
    cloudOnlyCount: 0,
    missingJpegCount: 0,
    years: ['2026'],
    yearCounts: { '2026': 1 },
    mediums: [],
    artworkTypes: [],
    eventKinds: [],
    eventCompositions: [],
    venues: [],
    cities: [],
    countries: [],
    artworkCount: 1,
    eventCount: 0,
    indexedAt: 1_700_000_000_000,
  };
}

const emptySuggestions = {
  people: [],
  venues: [],
  cities: [],
  countries: [],
  curators: [],
  photographers: [],
  credits: [],
  eventNames: [],
  mediums: [],
  artworkTypes: [],
  viewKinds: [],
};

function makeArtworkEntry(overrides: Partial<ArtworkObjectEntry> = {}): ArtworkObjectEntry {
  return {
    invNo: 'TK-26-S10',
    title: 'Old Title',
    creator: 'Marcel Broodthaers',
    creators: ['Marcel Broodthaers'],
    year: '2026',
    medium: 'oil on canvas',
    heightCm: 40,
    widthCm: 30,
    depthCm: null,
    dimensionsRaw: '40 × 30 cm',
    copyright: null,
    ...overrides,
  };
}

function makeArtworkStack(overrides: {
  fileId?: string;
  title?: string;
  invNo?: string;
  assetType?: 'artwork' | 'view';
} = {}): ImageStack {
  const fileId = overrides.fileId ?? 'file-s10-1';
  const title = overrides.title ?? 'Old Title';
  const invNo = overrides.invNo ?? 'TK-26-S10';
  const assetType = overrides.assetType ?? 'artwork';
  const shotKey = '/vault/2026/26_old-title_40x30cm/26_old-title_40x30cm_web_wall';
  const file: FileRecord = {
    fileId,
    rawFsPath: `${shotKey}.jpg`,
    canonicalNfcPath: `${shotKey}.jpg`,
    relativeNfcPath: '2026/26_old-title_40x30cm/26_old-title_40x30cm_web_wall.jpg',
    parentDirNfc: '/vault/2026/26_old-title_40x30cm',
    logicalParentDirNfc: '/vault/2026/26_old-title_40x30cm',
    fileNameNfc: '26_old-title_40x30cm_web_wall.jpg',
    extension: '.jpg',
    shotKey,
    assetRole: assetType === 'view' ? 'exhibition_view' : 'work_stack',
    imageRole: 'web',
    mediaFamily: 'raster',
    pixelWidth: 800,
    pixelHeight: 600,
    stDev: 1,
    stIno: 1,
    stSize: 1024,
    stMtimeMs: 1_700_000_000_000,
    isDataless: false,
    imageDataHash: 'hash-s10',
    pdq: null,
    headTailHash: 'ht-s10',
    xmpDocId: null,
    xmpInstanceId: null,
    stackOrder: 1,
    metadataJson: null,
    indexedAt: 1_700_000_000_000,
  };
  const metadata: DualLayerMetadata = {
    assetType,
    shotVariant: assetType === 'view' ? 'Installation view' : 'wall',
    artworks: assetType === 'view' ? [] : [makeArtworkEntry({ invNo, title })],
    eventTitle: assetType === 'view' ? 'Example Show' : null,
    venue: null,
    city: null,
    country: null,
    curator: null,
    photographer: null,
    credit: null,
    copyright: null,
    destinations: [],
    autoGeneratedJpeg: false,
    captionExtra: null,
    documentId: null,
    instanceId: null,
  };
  return {
    shotKey,
    baseName: '26_old-title_40x30cm_web_wall',
    displayTitle: title,
    logicalParentDirNfc: '/vault/2026/26_old-title_40x30cm',
    relativeFolderNfc: '2026/26_old-title_40x30cm',
    year: '2026',
    assetRole: assetType === 'view' ? 'exhibition_view' : 'work_stack',
    files: [file],
    previewFile: file,
    metadata,
    hasJpeg: true,
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    totalSizeBytes: 1024,
    latestMtimeMs: 1_700_000_000_000,
    parsed: {
      year: '2026',
      title,
      dimensionsRaw: '40 × 30 cm',
      shotVariant: assetType === 'view' ? 'install' : 'wall',
      venue: null,
    },
  };
}

describe('S-10: title edit on a self-contained artwork triggers folder/file rename confirmation', () => {
  let vite: ViteDevServer;
  let detailsMod: DetailsPanelModule;
  let exiftool: PersistentExifToolEngine;

  beforeAll(async () => {
    vite = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    detailsMod = (await vite.ssrLoadModule(
      '/src/renderer/components/DetailsPanel.tsx',
    )) as unknown as DetailsPanelModule;
    exiftool = new PersistentExifToolEngine({ maxWorkers: 1 });
  }, 30_000);

  afterAll(async () => {
    await exiftool.close();
    await vite.close();
  });

  function mountPanel(
    dom: ReturnType<typeof createMinimalDom>,
    stack: ImageStack,
    onSaveMetadataCommand: (input: MetadataSaveCommandInput) => Promise<MetadataSaveCommandResult>,
  ): Root {
    const root = createRoot(dom.container as unknown as Element);
    root.render(
      React.createElement(
        detailsMod.MetadataHistoryContext.Provider,
        {
          value: {
            status: detailsMod.EMPTY_METADATA_HISTORY_STATUS,
            busy: false,
            refusal: null,
            dirtyDraftNotice: null,
            rehydrateSeq: 0,
            onDismissRefusal: () => {},
            onDismissDirtyNotice: () => {},
            onDirtyChange: () => {},
            onSaveMetadataCommand,
            onUndoMetadataSave: async () => null,
            onRedoMetadataSave: async () => null,
            onRetireMetadataHistoryCommand: async () => null,
          },
        },
        React.createElement(detailsMod.DetailsPanel, {
          summary: makeSummary(),
          selectedStacks: [stack],
          allArtworks: [],
          onSaveStackMetadata: async () => {},
          onBatchSaveMetadata: async () => {},
        }),
      ),
    );
    return root;
  }

  it('sends propagate on a self-contained artwork save, shows rename confirmation, and applies on confirm', async () => {
    const dom = createMinimalDom();
    const stack = makeArtworkStack();
    const onSaveMetadataCommand = vi.fn(
      async (input: MetadataSaveCommandInput): Promise<MetadataSaveCommandResult> => {
        if (input.renames === 'preview') {
          return {
            ok: false,
            code: 'RENAME_CONFIRMATION_REQUIRED',
            message: 'Rename confirmation required.',
            nextSteps: 'Confirm to rename the folder and files.',
            renamePreview: {
              currentFolder: '26_old-title_40x30cm',
              folderName: '26_new-title_40x30cm',
              folderCount: 1,
              fileCount: 1,
            },
          };
        }
        return { ok: true, data: { txId: 'tx-s10', updatedFiles: 1 } };
      },
    );

    dom.win.teka = {
      getIngestDefaults: async () => null,
      getArtistProfile: async () => null,
      getUserProfile: async () => null,
      getArchiveFieldSuggestions: async () => emptySuggestions,
      getVaultLanguages: async () => ({ mainLanguage: 'en', secondLanguage: null }),
      inspectStackColorProfile: async () => null,
      checkStackExternalConflict: async () => ({ hasConflict: false, files: [] }),
      previewArtworkPropagation: async () => ({
        artworkInvNo: 'TK-26-S10',
        referencingFiles: [
          {
            fileId: stack.files[0].fileId,
            fileNameNfc: stack.files[0].fileNameNfc,
            relativeNfcPath: stack.files[0].relativeNfcPath,
            refRole: 'primary',
            isDataless: false,
          },
        ],
        hasDatalessReferences: false,
      }),
    };

    let root: Root | null = null;
    try {
      await act(async () => {
        root = mountPanel(dom, stack, onSaveMetadataCommand);
      });
      await flushMicrotasks();

      const titleInput = dom.container.querySelector('[data-testid="details-title-input"]');
      expect(titleInput).not.toBeNull();
      await act(async () => {
        titleInput!.focus();
        dom.setInputValue(titleInput!, 'New Title');
      });

      const form = dom.container.querySelector('form');
      expect(form).not.toBeNull();
      await act(async () => {
        dom.submitForm(form!);
      });
      await flushMicrotasks();

      expect(onSaveMetadataCommand).toHaveBeenCalledTimes(1);
      expect(onSaveMetadataCommand).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          renames: 'preview',
          propagate: expect.objectContaining({
            artworkInvNo: 'TK-26-S10',
            updatedArtwork: expect.objectContaining({
              invNo: 'TK-26-S10',
              title: 'New Title',
            }),
          }),
        }),
      );

      const confirmBtn = dom.container.querySelector('[data-testid="save-rename-confirm"]');
      expect(confirmBtn).not.toBeNull();
      await act(async () => {
        dom.click(confirmBtn!);
      });
      await flushMicrotasks();

      expect(onSaveMetadataCommand).toHaveBeenCalledTimes(2);
      expect(onSaveMetadataCommand).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          renames: 'apply',
          propagate: expect.objectContaining({
            artworkInvNo: 'TK-26-S10',
            updatedArtwork: expect.objectContaining({
              invNo: 'TK-26-S10',
              title: 'New Title',
            }),
          }),
        }),
      );
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      dom.cleanup();
    }
  });

  it('still opens the propagation dialog when external references exist', async () => {
    const dom = createMinimalDom();
    const stack = makeArtworkStack();
    const onSaveMetadataCommand = vi.fn(
      async (): Promise<MetadataSaveCommandResult> => ({
        ok: true,
        data: { txId: 'tx-ext', updatedFiles: 2 },
      }),
    );

    dom.win.teka = {
      getIngestDefaults: async () => null,
      getArtistProfile: async () => null,
      getUserProfile: async () => null,
      getArchiveFieldSuggestions: async () => emptySuggestions,
      getVaultLanguages: async () => ({ mainLanguage: 'en', secondLanguage: null }),
      inspectStackColorProfile: async () => null,
      checkStackExternalConflict: async () => ({ hasConflict: false, files: [] }),
      previewArtworkPropagation: async () => ({
        artworkInvNo: 'TK-26-S10',
        referencingFiles: [
          {
            fileId: stack.files[0].fileId,
            fileNameNfc: stack.files[0].fileNameNfc,
            relativeNfcPath: stack.files[0].relativeNfcPath,
            refRole: 'primary',
            isDataless: false,
          },
          {
            fileId: 'external-view-file',
            fileNameNfc: 'show_view_01.jpg',
            relativeNfcPath: '2026/show/show_view_01.jpg',
            refRole: 'visible_in_view',
            isDataless: false,
          },
        ],
        hasDatalessReferences: false,
      }),
    };

    let root: Root | null = null;
    try {
      await act(async () => {
        root = mountPanel(dom, stack, onSaveMetadataCommand);
      });
      await flushMicrotasks();

      const titleInput = dom.container.querySelector('[data-testid="details-title-input"]');
      await act(async () => {
        titleInput!.focus();
        dom.setInputValue(titleInput!, 'New Title');
      });

      const form = dom.container.querySelector('form');
      await act(async () => {
        dom.submitForm(form!);
      });
      await flushMicrotasks();

      expect(onSaveMetadataCommand).not.toHaveBeenCalled();
      expect(dom.container.querySelector('[data-testid="propagation-preview-prompt"]')).not.toBeNull();
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      dom.cleanup();
    }
  });

  it('omits propagate when saving an exhibition view stack', async () => {
    const dom = createMinimalDom();
    const viewStack = makeArtworkStack({ assetType: 'view' });
    const onSaveMetadataCommand = vi.fn(
      async (): Promise<MetadataSaveCommandResult> => ({
        ok: true,
        data: { txId: 'tx-view', updatedFiles: 1 },
      }),
    );

    dom.win.teka = {
      getIngestDefaults: async () => null,
      getArtistProfile: async () => null,
      getUserProfile: async () => null,
      getArchiveFieldSuggestions: async () => emptySuggestions,
      getVaultLanguages: async () => ({ mainLanguage: 'en', secondLanguage: null }),
      inspectStackColorProfile: async () => null,
      checkStackExternalConflict: async () => ({ hasConflict: false, files: [] }),
    };

    let root: Root | null = null;
    try {
      await act(async () => {
        root = mountPanel(dom, viewStack, onSaveMetadataCommand);
      });
      await flushMicrotasks();

      const form = dom.container.querySelector('form');
      await act(async () => {
        dom.submitForm(form!);
      });
      await flushMicrotasks();

      expect(onSaveMetadataCommand).toHaveBeenCalledTimes(1);
      expect(onSaveMetadataCommand).toHaveBeenCalledWith(
        expect.not.objectContaining({ propagate: expect.anything() }),
      );
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      dom.cleanup();
    }
  });

  it('end-to-end: renames folder and file on disk when ArchiveService saves a self-contained artwork with propagate=true', async () => {
    const tmpRoot = createTempDir('teka-s10-e2e-');
    const archiveDir = path.join(tmpRoot, 'archive');
    const cacheDir = path.join(tmpRoot, 'cache');
    const oldFolder = path.join(archiveDir, '2026', 'old-title_40x30cm');
    fs.mkdirSync(oldFolder, { recursive: true });

    const rawJpg = path.join(tmpRoot, 'seed.jpg');
    await sharp({
      create: { width: 120, height: 90, channels: 3, background: { r: 80, g: 110, b: 140 } },
    })
      .jpeg()
      .toFile(rawJpg);

    const oldMeta: DualLayerMetadata = {
      assetType: 'artwork',
      shotVariant: 'wall',
      artworks: [makeArtworkEntry({ invNo: 'TK-26-S10', title: 'Old Title' })],
      eventTitle: null,
      venue: null,
      city: null,
      country: null,
      curator: null,
      photographer: null,
      credit: null,
      copyright: null,
      destinations: [],
      autoGeneratedJpeg: false,
      captionExtra: null,
      documentId: null,
      instanceId: null,
    };

    const oldFile = path.join(oldFolder, 'old-title_40x30cm_web_wall.jpg');
    const plan = buildDualLayerWritePlan(oldMeta);
    await exiftool.writeMetadataToStaging(rawJpg, oldFile, plan.args, plan.jsonPayload, {
      stampIptcDigest: true,
    });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: path.join(tmpRoot, 'config'),
    });
    const service = new ArchiveService(platform, exiftool);
    try {
      await service.openArchive(archiveDir);
      const stack = service.listStacks().find((s) => s.files.some((f) => f.rawFsPath === oldFile));
      expect(stack).toBeDefined();

      const editedMeta: DualLayerMetadata = {
        ...oldMeta,
        artworks: [makeArtworkEntry({ invNo: 'TK-26-S10', title: 'New Title' })],
      };

      const preview = await service.saveMetadataCommand(
        detailsMod.buildSingleSaveCommandInput(stack!.shotKey, editedMeta, true, 'preview'),
      );
      expect(preview.ok).toBe(false);
      if (preview.ok) throw new Error('expected rename confirmation');
      expect(preview.code).toBe('RENAME_CONFIRMATION_REQUIRED');
      expect(preview.renamePreview?.folderName).toBe('new-title_40x30cm');

      const apply = await service.saveMetadataCommand(
        detailsMod.buildSingleSaveCommandInput(stack!.shotKey, editedMeta, true, 'apply'),
      );
      expect(apply.ok).toBe(true);

      const newFolder = path.join(archiveDir, '2026', 'new-title_40x30cm');
      const newFile = path.join(newFolder, 'new-title_40x30cm_web_wall.jpg');
      expect(fs.existsSync(newFolder)).toBe(true);
      expect(fs.existsSync(newFile)).toBe(true);
      expect(fs.existsSync(oldFolder)).toBe(false);
    } finally {
      await service.close();
      cleanupTempDir(tmpRoot);
    }
  });
});
