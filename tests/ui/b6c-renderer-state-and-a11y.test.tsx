import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TitleCandidate } from '../../src/shared/title-matcher';
import type {
  ArchiveSummary,
  AssetRole,
  ArtworkObjectEntry,
  BatchIngestDefaults,
  DualLayerMetadata,
  ExternalConflictFileBaseline,
  FileRecord,
  ImageRole,
  ImageStack as ImageStackModel,
  IngestCard,
} from '../../src/shared/types';
import type { CardDraft } from '../../src/shared/ingest-draft';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface DetailsPanelModule {
  DetailsPanel: React.FC<{
    summary: ArchiveSummary | null;
    selectedStacks: ImageStackModel[];
    allArtworks: [];
    onSaveStackMetadata: (shotKey: string, metadata: DualLayerMetadata) => Promise<void>;
    onBatchSaveMetadata: (shotKeys: string[], patch: unknown) => Promise<void>;
    onRescan?: () => Promise<void>;
    onRefresh?: () => Promise<void>;
  }>;
  MetadataHistoryContext: React.Context<Record<string, unknown> | null>;
  EMPTY_METADATA_HISTORY_STATUS: Record<string, unknown>;
  captureExternalFileBaseline: (stack: ImageStackModel) => ExternalConflictFileBaseline[];
  detectLoadedDraftExternalChange: (
    baseline: readonly ExternalConflictFileBaseline[],
    stack: ImageStackModel,
  ) => string[];
}

interface DescribeStageModule {
  DescribeStage: React.FC<Record<string, unknown>>;
  removeVisibleArtworkByChipIndex: (
    visibleArtworkInvNos: readonly string[],
    visibleChips: ReadonlyArray<{ key?: string }>,
    chipIndex: number,
  ) => { removedInvNo: string | null; nextInvNos: string[] };
}

interface ImageStackModule {
  ImageStack: React.FC<{
    stack: ImageStackModel;
    selected: boolean;
    focused?: boolean;
    onSelect: (e: React.MouseEvent) => void;
    onToggleSelect?: () => void;
    onOpenLoupe: () => void;
  }>;
}

interface SmartComboboxModule {
  SmartCombobox: React.FC<{
    mode: 'single' | 'chips';
    value?: string;
    onChange?: (val: string, meta?: { fromSuggestion?: boolean }) => void;
    onSelectOption?: (opt: { value: string; label?: string }) => void;
    loadOptions?: (query: string) => Promise<Array<{ value: string; label?: string }>>;
    inputTestId?: string;
    listTestId?: string;
    itemTestId?: string;
  }>;
}

interface KeyboardFocusModule {
  commitFocusedField: () => void;
  isInteractiveKeyboardTarget: (target: unknown) => boolean;
  shouldGalleryGridHandleKeyEvent: (
    event: {
      target?: unknown;
      metaKey?: boolean;
      ctrlKey?: boolean;
      altKey?: boolean;
    },
    doc?: { querySelector?: (selector: string) => unknown } | null,
  ) => boolean;
}

interface GalleryGridModule {
  GalleryGrid: React.FC<{
    stacks: ImageStackModel[];
    focusedShotKey?: string | null;
    selectedShotKeys: string[];
    onSelectStack: (shotKey: string) => void;
    onFocusStack?: (shotKey: string) => void;
    onOpenLoupe: (shotKey: string) => void;
    headingTitle: string;
    headingSubtitle: string;
    gridColumns: number;
    onAdjustGridColumns: (delta: number) => void;
  }>;
}

function createMinimalDom() {
  class FakeDomEvent {
    readonly type: string;
    readonly bubbles: boolean;
    readonly cancelable: boolean;
    readonly key: string;
    readonly shiftKey: boolean;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    readonly altKey: boolean;
    target: unknown = null;
    currentTarget: unknown = null;
    defaultPrevented = false;
    _stopped = false;
    _immediateStopped = false;

    constructor(
      type: string,
      init: {
        bubbles?: boolean;
        cancelable?: boolean;
        key?: string;
        shiftKey?: boolean;
        ctrlKey?: boolean;
        metaKey?: boolean;
        altKey?: boolean;
      } = {},
    ) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.key = init.key ?? '';
      this.shiftKey = Boolean(init.shiftKey);
      this.ctrlKey = Boolean(init.ctrlKey);
      this.metaKey = Boolean(init.metaKey);
      this.altKey = Boolean(init.altKey);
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

  type Listener = { fn: (ev: FakeDomEvent) => void; capture: boolean };

  class FakeDomTarget {
    private readonly _listeners = new Map<string, Listener[]>();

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

  function matchesSimpleSelector(el: FakeDomElement, selector: string): boolean {
    const trimmed = selector.trim();
    if (!trimmed) return false;
    if (trimmed.includes(',')) {
      return trimmed.split(',').some((part) => matchesSimpleSelector(el, part));
    }
    if (trimmed === 'a[href]') {
      return el.tagName === 'A' && Boolean(el.getAttribute('href'));
    }
    const attrMatch = trimmed.match(/^\[([^=\]]+)="([^"]*)"\]$/);
    if (attrMatch) {
      return el.getAttribute(attrMatch[1]) === attrMatch[2];
    }
    const attrPresent = trimmed.match(/^\[([^=\]]+)\]$/);
    if (attrPresent) {
      return el.getAttribute(attrPresent[1]) !== null;
    }
    return el.tagName.toLowerCase() === trimmed.toLowerCase();
  }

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
    selectionStart = 0;
    selectionEnd = 0;
    clientWidth = 960;
    clientHeight = 720;
    scrollTop = 0;
    scrollHeight = 720;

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
      if (key === 'disabled') this.disabled = true;
    }

    getAttribute(name: string): string | null {
      return this._attrs.get(name.toLowerCase()) ?? null;
    }

    removeAttribute(name: string): void {
      const key = name.toLowerCase();
      this._attrs.delete(key);
      if (key === 'disabled') this.disabled = false;
    }

    getAttributeNames(): string[] {
      return [...this._attrs.keys()];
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

    getBoundingClientRect() {
      return { x: 0, y: 0, top: 0, left: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight };
    }

    closest(selector: string): FakeDomElement | null {
      const findClosest = (start: FakeDomNode | null): FakeDomElement | null => {
        let cur = start;
        while (cur) {
          if (cur instanceof FakeDomElement && matchesSimpleSelector(cur, selector)) {
            return cur;
          }
          cur = cur.parentNode;
        }
        return null;
      };
      return findClosest(this);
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

    querySelectorAll(selector: string): FakeDomElement[] {
      return this.documentElement.querySelectorAll(selector);
    }

    querySelector(selector: string): FakeDomElement | null {
      return this.documentElement.querySelector(selector);
    }
  }

  class FakeResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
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
    readonly KeyboardEvent = FakeDomEvent;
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

  const setInputValue = (el: FakeDomElement, value: string): void => {
    doc.activeElement = el;
    nativeValueSetter?.call(el, value);
    el.dispatchEvent(new FakeDomEvent('input', { bubbles: true }));
    el.dispatchEvent(new FakeDomEvent('keyup', { bubbles: true }));
  };

  const click = (el: FakeDomElement): void => {
    el.dispatchEvent(new FakeDomEvent('click', { bubbles: true, cancelable: true }));
  };

  const keyDown = (
    el: FakeDomTarget,
    key: string,
    opts: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {},
  ): FakeDomEvent => {
    const ev = new FakeDomEvent('keydown', { bubbles: true, cancelable: true, key, ...opts });
    el.dispatchEvent(ev);
    return ev;
  };

  const submitForm = (form: FakeDomElement): void => {
    form.dispatchEvent(new FakeDomEvent('submit', { bubbles: true, cancelable: true }));
  };

  const cleanup = (): void => {
    for (const key of keys) {
      const entry = saved.get(key);
      if (entry?.had) g[key] = entry.value;
      else delete g[key];
    }
  };

  return { doc, win, container, FakeDomEvent, setInputValue, click, keyDown, submitForm, cleanup };
}

function makeSummary(hash = 'hash-b6c'): ArchiveSummary {
  return {
    archiveRootNfc: '/vault',
    archiveHash: hash,
    totalFiles: 2,
    totalStacks: 2,
    unclassifiedCount: 0,
    cloudOnlyCount: 0,
    missingJpegCount: 0,
    years: ['2026'],
    mediums: [],
    eventKinds: [],
    indexedAt: 1_700_000_000_000,
  };
}

function makeFileRecord(overrides: Partial<FileRecord> = {}): FileRecord {
  const fileId = overrides.fileId ?? 'file-a-master';
  const shotKey = overrides.shotKey ?? '/vault/2026/26_alpha/26_alpha_master';
  const extension = overrides.extension ?? '.tif';
  const fileNameNfc = overrides.fileNameNfc ?? `26_alpha_master${extension}`;
  return {
    fileId,
    rawFsPath: overrides.rawFsPath ?? `/vault/2026/26_alpha/${fileNameNfc}`,
    canonicalNfcPath: overrides.canonicalNfcPath ?? `/vault/2026/26_alpha/${fileNameNfc}`,
    relativeNfcPath: overrides.relativeNfcPath ?? `2026/26_alpha/${fileNameNfc}`,
    parentDirNfc: overrides.parentDirNfc ?? '/vault/2026/26_alpha',
    logicalParentDirNfc: overrides.logicalParentDirNfc ?? '/vault/2026/26_alpha',
    fileNameNfc,
    extension,
    shotKey,
    assetRole: overrides.assetRole ?? ('work_stack' as AssetRole),
    imageRole: overrides.imageRole ?? ('master' as ImageRole),
    pixelWidth: overrides.pixelWidth ?? 4000,
    pixelHeight: overrides.pixelHeight ?? 3000,
    stDev: 1,
    stIno: 1,
    stSize: overrides.stSize ?? 4096,
    stMtimeMs: overrides.stMtimeMs ?? 1_700_000_000_000,
    isDataless: overrides.isDataless ?? false,
    imageDataHash: null,
    pdq: null,
    headTailHash: overrides.headTailHash ?? 'hash-a',
    metadataJson: null,
    xmpDocId: null,
    xmpInstanceId: null,
    contentVerdict: 'verified',
    verdictReason: null,
    artworkInvNo: 'TK-26-ALPHA',
    year: '2026',
    shotVariant: 'wall',
    imageVariant: null,
    metadata: null,
    parsed: {
      year: '2026',
      baseName: '26_alpha',
      shotVariant: 'wall',
      imageVariant: null,
      dimensionsRaw: '80 × 100 cm',
      venue: null,
      sequenceNum: null,
      role: 'work_stack',
      isMaster: true,
      isWeb: false,
      isRaw: false,
      isSidecar: false,
      isConflict: false,
      isMalformed: false,
    },
    indexedAt: 1_700_000_000_000,
  } as unknown as FileRecord;
}

function makeStack(params: {
  shotKey: string;
  invNo: string;
  title: string;
  credit?: string | null;
  files?: FileRecord[];
}): ImageStackModel {
  const files =
    params.files ??
    [
      makeFileRecord({
        fileId: `${params.invNo}-master`,
        shotKey: params.shotKey,
        fileNameNfc: `${params.invNo}_master.jpg`,
        extension: '.jpg',
        imageRole: 'master',
        stMtimeMs: 1_700_000_000_000,
        stSize: 2048,
        headTailHash: `ht-${params.invNo}`,
      }),
    ];
  const metadata: DualLayerMetadata = {
    assetType: 'artwork',
    shotVariant: 'wall',
    artworks: [
      {
        invNo: params.invNo,
        title: params.title,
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
    eventTitle: null,
    venue: null,
    city: null,
    country: null,
    curator: null,
    photographer: null,
    credit: params.credit ?? null,
    copyright: null,
    destinations: [],
    autoGeneratedJpeg: false,
    captionExtra: null,
    documentId: null,
    instanceId: null,
  };
  return {
    shotKey: params.shotKey,
    baseName: params.invNo,
    displayTitle: params.title,
    relativeFolderNfc: `2026/${params.invNo}`,
    parentDirNfc: `/vault/2026/${params.invNo}`,
    logicalParentDirNfc: `/vault/2026/${params.invNo}`,
    assetRole: 'work_stack',
    year: '2026',
    files,
    previewFile: files[0] ?? null,
    hasMaster: true,
    hasJpeg: true,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    needsJpeg: false,
    totalSizeBytes: files.reduce((sum, f) => sum + f.stSize, 0),
    latestMtimeMs: Math.max(...files.map((f) => f.stMtimeMs)),
    metadata,
    parsed: {
      year: '2026',
      baseName: params.invNo,
      shotVariant: 'wall',
      imageVariant: null,
      dimensionsRaw: '40 × 30 cm',
      venue: null,
      sequenceNum: null,
      role: 'work_stack',
      isMaster: true,
      isWeb: true,
      isRaw: false,
      isSidecar: false,
      isConflict: false,
      isMalformed: false,
    },
  } as unknown as ImageStackModel;
}

function makeThreeFileShot(): ImageStackModel {
  const shotKey = '/vault/2026/26_cover/26_cover';
  const master = makeFileRecord({
    fileId: 'file-master',
    shotKey,
    fileNameNfc: '26_cover_master.tif',
    extension: '.tif',
    imageRole: 'master',
  });
  const web = makeFileRecord({
    fileId: 'file-web',
    shotKey,
    fileNameNfc: '26_cover_web.jpg',
    extension: '.jpg',
    imageRole: 'web',
  });
  const third = makeFileRecord({
    fileId: 'file-detail',
    shotKey,
    fileNameNfc: '26_cover_detail.jpg',
    extension: '.jpg',
    imageRole: 'web',
  });
  return makeStack({
    shotKey,
    invNo: 'TK-26-COVER',
    title: 'Cover Test',
    files: [master, web, third],
  });
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('B6c renderer state and accessibility regressions', () => {
  let vite: ViteDevServer;
  let detailsMod: DetailsPanelModule;
  let describeStageMod: DescribeStageModule;
  let imageStackMod: ImageStackModule;
  let comboboxMod: SmartComboboxModule;
  let keyboardFocusMod: KeyboardFocusModule;
  let galleryGridMod: GalleryGridModule;

  beforeAll(async () => {
    vite = await createServer({
      root: REPO_ROOT,
      configFile: path.join(REPO_ROOT, 'electron.vite.config.ts'),
      logLevel: 'silent',
      server: { middlewareMode: true },
      appType: 'custom',
    });
    detailsMod = (await vite.ssrLoadModule(
      '/src/renderer/components/DetailsPanel.tsx',
    )) as unknown as DetailsPanelModule;
    describeStageMod = (await vite.ssrLoadModule(
      '/src/renderer/components/ingest/DescribeStage.tsx',
    )) as unknown as DescribeStageModule;
    imageStackMod = (await vite.ssrLoadModule(
      '/src/renderer/components/ImageStack.tsx',
    )) as unknown as ImageStackModule;
    comboboxMod = (await vite.ssrLoadModule(
      '/src/renderer/components/SmartCombobox.tsx',
    )) as unknown as SmartComboboxModule;
    keyboardFocusMod = (await vite.ssrLoadModule(
      '/src/renderer/lib/keyboard-focus.ts',
    )) as unknown as KeyboardFocusModule;
    galleryGridMod = (await vite.ssrLoadModule(
      '/src/renderer/components/GalleryGrid.tsx',
    )) as unknown as GalleryGridModule;
  });

  afterAll(async () => {
    await vite.close();
  });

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

  it('P-35: keeps unsaved DetailsPanel edits per shot across selection changes and clears on discard', async () => {
    const dom = createMinimalDom();
    dom.win.teka = {
      getIngestDefaults: async () => null,
      getArtistProfile: async () => null,
      getUserProfile: async () => null,
      getArchiveFieldSuggestions: async () => emptySuggestions,
      getVaultLanguages: async () => ({ mainLanguage: 'en', secondLanguage: null }),
      inspectStackColorProfile: async () => null,
      checkStackExternalConflict: async () => ({ hasConflict: false, files: [] }),
    };

    const shotA = makeStack({ shotKey: 'shot-a', invNo: 'TK-26-A', title: 'Original A' });
    const shotB = makeStack({ shotKey: 'shot-b', invNo: 'TK-26-B', title: 'Original B' });
    const summary = makeSummary();
    let root: Root | null = null;
    try {
      root = createRoot(dom.container as unknown as Element);
      const render = async (selected: ImageStackModel, dirtyNotice: string | null = null) => {
        await act(async () => {
          root!.render(
            React.createElement(
              detailsMod.MetadataHistoryContext.Provider,
              {
                value: {
                  status: detailsMod.EMPTY_METADATA_HISTORY_STATUS,
                  busy: false,
                  refusal: null,
                  dirtyDraftNotice: dirtyNotice,
                  rehydrateSeq: 0,
                  onDismissRefusal: () => {},
                  onDismissDirtyNotice: () => {},
                  onDirtyChange: () => {},
                  onSaveMetadataCommand: async () => ({ ok: true, data: { txId: 'tx-1', updatedFiles: 1 } }),
                  onUndoMetadataSave: async () => null,
                  onRedoMetadataSave: async () => null,
                  onRetireMetadataHistoryCommand: async () => null,
                },
              },
              React.createElement(detailsMod.DetailsPanel, {
                summary,
                selectedStacks: [selected],
                allArtworks: [],
                onSaveStackMetadata: async () => {},
                onBatchSaveMetadata: async () => {},
              }),
            ),
          );
        });
      };

      await render(shotA);
      const titleInputA = dom.container.querySelector('[data-testid="details-title-input"]');
      expect(titleInputA?.value).toBe('Original A');

      await act(async () => {
        titleInputA!.focus();
        dom.setInputValue(titleInputA!, 'Edited A');
      });
      expect(dom.container.querySelector('[data-testid="details-title-input"]')?.value).toBe('Edited A');

      // Switch to shot B -> shows shot B's own title.
      await render(shotB);
      expect(dom.container.querySelector('[data-testid="details-title-input"]')?.value).toBe('Original B');

      // Switch back to shot A -> unsaved edit is still intact!
      await render(shotA);
      expect(dom.container.querySelector('[data-testid="details-title-input"]')?.value).toBe('Edited A');

      // Discard removes the stashed draft so a later switch back shows the saved title.
      await render(shotA, 'Save or discard your changes before undoing.');
      const discardBtn = dom.container.querySelector('[data-testid="details-discard-draft-btn"]');
      expect(discardBtn).not.toBeNull();
      await act(async () => {
        dom.click(discardBtn!);
      });
      expect(dom.container.querySelector('[data-testid="details-title-input"]')?.value).toBe('Original A');

      await render(shotB);
      await render(shotA);
      expect(dom.container.querySelector('[data-testid="details-title-input"]')?.value).toBe('Original A');
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      dom.cleanup();
    }
  });

  it('91 s1: a changed year reads "Not saved yet", Ctrl+S presses Save, and Discard changes takes it back', async () => {
    const dom = createMinimalDom();
    dom.win.teka = {
      getIngestDefaults: async () => null,
      getArtistProfile: async () => null,
      getUserProfile: async () => null,
      getArchiveFieldSuggestions: async () => emptySuggestions,
      getVaultLanguages: async () => ({ mainLanguage: 'en', secondLanguage: null }),
      inspectStackColorProfile: async () => null,
    };
    const shot = makeStack({ shotKey: 'shot-s1', invNo: 'TK-26-S1', title: 'Saved title' });
    let root: Root | null = null;
    try {
      root = createRoot(dom.container as unknown as Element);
      await act(async () => {
        root!.render(
          React.createElement(detailsMod.DetailsPanel, {
            summary: makeSummary(),
            selectedStacks: [shot],
            allArtworks: [],
            onSaveStackMetadata: async () => {},
            onBatchSaveMetadata: async () => {},
          }),
        );
      });
      const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
      const savedYear = find('details-year-input')!.value;
      expect(find('details-unsaved')).toBeNull();

      await act(async () => {
        find('details-year-input')!.focus();
        dom.setInputValue(find('details-year-input')!, '1968');
      });
      expect(find('details-unsaved')).not.toBeNull();

      // The stand-in DOM has no click(), which is what the shortcut calls on the button.
      const pressed = vi.fn();
      Object.assign(find('details-save-btn')!, { click: pressed });
      await act(async () => {
        dom.keyDown(find('details-year-input')!, 's', { ctrlKey: true });
      });
      expect(pressed).toHaveBeenCalledTimes(1);

      await act(async () => {
        dom.click(find('details-unsaved-discard-btn')!);
      });
      expect(find('details-year-input')!.value).toBe(savedYear);
      expect(find('details-unsaved')).toBeNull();
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      dom.cleanup();
    }
  });

  it('P-36: detects external change during a dirty edit even after watcher rescan aligns index and disk', async () => {
    const dom = createMinimalDom();
    const checkConflict = vi.fn(async () => ({ hasConflict: false, files: [] }));
    const onSave = vi.fn(async () => {});
    dom.win.teka = {
      getIngestDefaults: async () => null,
      getArtistProfile: async () => null,
      getUserProfile: async () => null,
      getArchiveFieldSuggestions: async () => emptySuggestions,
      getVaultLanguages: async () => ({ mainLanguage: 'en', secondLanguage: null }),
      inspectStackColorProfile: async () => null,
      checkStackExternalConflict: checkConflict,
    };

    const initialFile = makeFileRecord({
      fileId: 'file-p36',
      shotKey: 'shot-p36',
      fileNameNfc: 'p36_master.jpg',
      extension: '.jpg',
      imageRole: 'master',
      stMtimeMs: 1_700_000_000_000,
      stSize: 2048,
      headTailHash: 'ht-old',
    });
    const shotInitial = makeStack({
      shotKey: 'shot-p36',
      invNo: 'TK-26-P36',
      title: 'Initial Title',
      credit: 'Old Credit',
      files: [initialFile],
    });
    const shotAfterRescan = makeStack({
      shotKey: 'shot-p36',
      invNo: 'TK-26-P36',
      title: 'Initial Title',
      credit: 'Lightroom Credit',
      files: [
        {
          ...initialFile,
          stMtimeMs: 1_700_000_010_000,
          stSize: 2111,
          headTailHash: 'ht-new',
        },
      ],
    });

    const summary = makeSummary();
    let root: Root | null = null;
    try {
      root = createRoot(dom.container as unknown as Element);
      await act(async () => {
        root!.render(
          React.createElement(detailsMod.DetailsPanel, {
            summary,
            selectedStacks: [shotInitial],
            allArtworks: [],
            onSaveStackMetadata: onSave,
            onBatchSaveMetadata: async () => {},
          }),
        );
      });

      const titleInput = dom.container.querySelector('[data-testid="details-title-input"]');
      await act(async () => {
        titleInput!.focus();
        dom.setInputValue(titleInput!, 'TEKA Edited Title');
      });

      // Watcher rescans after Lightroom modified the credit on disk.
      await act(async () => {
        root!.render(
          React.createElement(detailsMod.DetailsPanel, {
            summary,
            selectedStacks: [shotAfterRescan],
            allArtworks: [],
            onSaveStackMetadata: onSave,
            onBatchSaveMetadata: async () => {},
          }),
        );
      });

      expect(dom.container.querySelector('[data-testid="external-dirty-notice"]')).not.toBeNull();
      expect(dom.container.querySelector('[data-testid="details-title-input"]')?.value).toBe(
        'TEKA Edited Title',
      );

      // Saving must pass the loaded baseline to IPC and block even if index==disk reports no conflict.
      const form = dom.container.querySelector('form');
      expect(form).not.toBeNull();
      await act(async () => {
        dom.submitForm(form!);
      });
      await flushMicrotasks();

      expect(checkConflict).toHaveBeenCalledWith('shot-p36', [
        expect.objectContaining({
          fileId: 'file-p36',
          stMtimeMs: 1_700_000_000_000,
          stSize: 2048,
          headTailHash: 'ht-old',
        }),
      ]);
      expect(dom.container.querySelector('[data-testid="external-conflict-prompt"]')).not.toBeNull();
      expect(onSave).not.toHaveBeenCalled();
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      dom.cleanup();
    }
  });

  describe('B9 draft baselines around saves and late defaults', () => {
    const makeShot = (key: string, title: string, revision = 0): ImageStackModel =>
      makeStack({
        shotKey: key,
        invNo: `TK-26-${key}`,
        title,
        files: [
          makeFileRecord({
            fileId: `file-${key}`,
            shotKey: key,
            fileNameNfc: `${key}_master.jpg`,
            extension: '.jpg',
            imageRole: 'master',
            stMtimeMs: 1_700_000_000_000 + revision * 1000,
            stSize: 2048 + revision,
            headTailHash: `ht-${key}-${revision}`,
          }),
        ],
      });

    async function withPanel(
      teka: Record<string, unknown>,
      run: (h: {
        dom: ReturnType<typeof createMinimalDom>;
        checkConflict: ReturnType<typeof vi.fn>;
        render: (
          stack: ImageStackModel,
          opts?: { rehydrateSeq?: number; onSave?: () => Promise<unknown> },
        ) => Promise<void>;
        typeTitle: (value: string) => Promise<void>;
        titleValue: () => string | undefined;
        submit: () => Promise<void>;
      }) => Promise<void>,
    ): Promise<void> {
      const dom = createMinimalDom();
      const checkConflict = vi.fn(async () => ({ hasConflict: false, files: [] }));
      dom.win.teka = {
        getIngestDefaults: async () => null,
        getArtistProfile: async () => null,
        getUserProfile: async () => null,
        getArchiveFieldSuggestions: async () => emptySuggestions,
        getVaultLanguages: async () => ({ mainLanguage: 'en', secondLanguage: null }),
        inspectStackColorProfile: async () => null,
        checkStackExternalConflict: checkConflict,
        ...teka,
      };
      const summary = makeSummary();
      const root = createRoot(dom.container as unknown as Element);
      const titleInput = () => dom.container.querySelector('[data-testid="details-title-input"]');
      try {
        await run({
          dom,
          checkConflict,
          render: async (stack, opts = {}) => {
            await act(async () => {
              root.render(
                React.createElement(
                  detailsMod.MetadataHistoryContext.Provider,
                  {
                    value: {
                      status: detailsMod.EMPTY_METADATA_HISTORY_STATUS,
                      busy: false,
                      refusal: null,
                      dirtyDraftNotice: null,
                      rehydrateSeq: opts.rehydrateSeq ?? 0,
                      onDismissRefusal: () => {},
                      onDismissDirtyNotice: () => {},
                      onDirtyChange: () => {},
                      onSaveMetadataCommand:
                        opts.onSave ??
                        (async () => ({ ok: true, data: { txId: 'tx', updatedFiles: 1 } })),
                      onUndoMetadataSave: async () => null,
                      onRedoMetadataSave: async () => null,
                      onRetireMetadataHistoryCommand: async () => null,
                    },
                  },
                  React.createElement(detailsMod.DetailsPanel, {
                    summary,
                    selectedStacks: [stack],
                    allArtworks: [],
                    onSaveStackMetadata: async () => {},
                    onBatchSaveMetadata: async () => {},
                  }),
                ),
              );
            });
          },
          typeTitle: async (value) => {
            await act(async () => {
              titleInput()!.focus();
              dom.setInputValue(titleInput()!, value);
            });
          },
          titleValue: () => titleInput()?.value,
          submit: async () => {
            await act(async () => {
              dom.submitForm(dom.container.querySelector('form')!);
            });
            await flushMicrotasks();
          },
        });
      } finally {
        await act(async () => {
          root.unmount();
        });
        dom.cleanup();
      }
    }

    it('B9-1: a stack refreshed while the save is awaited becomes the baseline of the next save', async () => {
      await withPanel({}, async ({ dom, checkConflict, render, typeTitle, submit }) => {
        let resolveSave!: (value: unknown) => void;
        const onSave = vi.fn(
          () =>
            new Promise<unknown>((resolve) => {
              resolveSave = resolve;
            }),
        );
        await render(makeShot('shot-s', 'Before'), { onSave });
        await typeTitle('First Edit');
        await submit();
        expect(onSave).toHaveBeenCalledTimes(1);

        // The refresh renders the written file before the save callback resolves.
        await render(makeShot('shot-s', 'First Edit', 1), { onSave });
        await act(async () => {
          resolveSave({ ok: true, data: { txId: 'tx-1', updatedFiles: 1 } });
        });
        await flushMicrotasks();
        expect(dom.container.querySelector('[data-testid="external-dirty-notice"]')).toBeNull();

        await typeTitle('Second Edit');
        await submit();
        expect(dom.container.querySelector('[data-testid="external-conflict-prompt"]')).toBeNull();
        expect(checkConflict).toHaveBeenLastCalledWith('shot-s', [
          expect.objectContaining({ stMtimeMs: 1_700_000_001_000, stSize: 2049 }),
        ]);
        expect(onSave).toHaveBeenCalledTimes(2);
      });
    });

    it('B9-1: a save that resolves after another shot was selected leaves that shot clean', async () => {
      await withPanel({}, async ({ dom, render, typeTitle, titleValue, submit }) => {
        let resolveSave!: (value: unknown) => void;
        const onSave = vi.fn(
          () =>
            new Promise<unknown>((resolve) => {
              resolveSave = resolve;
            }),
        );
        await render(makeShot('shot-a', 'Original A'), { onSave });
        await typeTitle('Edited A');
        await submit();
        await render(makeShot('shot-b', 'Original B'), { onSave });
        await act(async () => {
          resolveSave({ ok: true, data: { txId: 'tx-1', updatedFiles: 1 } });
        });
        await flushMicrotasks();

        // A clean shot B follows its disk state; a baseline taken from shot A would mark it dirty instead.
        await render(makeShot('shot-b', 'Renamed B', 1), { onSave });
        expect(titleValue()).toBe('Renamed B');
        expect(dom.container.querySelector('[data-testid="external-dirty-notice"]')).toBeNull();
      });
    });

    it('B9-2: saving one shot keeps the unsaved edits stashed for another', async () => {
      await withPanel({}, async ({ render, typeTitle, titleValue }) => {
        await render(makeShot('shot-a', 'Original A'));
        await typeTitle('Edited A');
        await render(makeShot('shot-b', 'Original B'));
        // App bumps rehydrateSeq after every successful save, undo and redo.
        await render(makeShot('shot-b', 'Saved B', 1), { rehydrateSeq: 1 });
        expect(titleValue()).toBe('Saved B');
        await render(makeShot('shot-a', 'Original A'), { rehydrateSeq: 1 });
        expect(titleValue()).toBe('Edited A');
      });
    });

    it('B9-7: defaults that load after typing started are not reported as a change on disk', async () => {
      let resolveProfile!: (value: unknown) => void;
      const teka = {
        getArtistProfile: () =>
          new Promise((resolve) => {
            resolveProfile = resolve;
          }),
      };
      await withPanel(teka, async ({ dom, render, typeTitle, submit }) => {
        const onSave = vi.fn(async () => ({ ok: true, data: { txId: 'tx', updatedFiles: 1 } }));
        await render(makeShot('shot-d', 'Original'), { onSave });
        await typeTitle('Edited');
        await act(async () => {
          resolveProfile({
            artistName: 'Marcel Broodthaers',
            defaultCreditLine: 'Courtesy Example Gallery',
            defaultCopyright: '© Marcel Broodthaers',
          });
        });
        await flushMicrotasks();
        expect(dom.container.querySelector('[data-testid="external-dirty-notice"]')).toBeNull();
        await submit();
        expect(dom.container.querySelector('[data-testid="external-conflict-prompt"]')).toBeNull();
        expect(onSave).toHaveBeenCalledTimes(1);
      });
    });
  });

  it('P-37: removes Works Visible chip by inventory number even when missing ids precede visible chips', async () => {
    expect(
      describeStageMod.removeVisibleArtworkByChipIndex(
        ['TK-MISSING', 'TK-A', 'TK-B'],
        [{ key: 'TK-A' }, { key: 'TK-B' }],
        0,
      ),
    ).toEqual({
      removedInvNo: 'TK-A',
      nextInvNos: ['TK-MISSING', 'TK-B'],
    });
    expect(
      describeStageMod.removeVisibleArtworkByChipIndex(
        ['TK-MISSING', 'TK-A', 'TK-B'],
        [{ key: 'TK-A' }, { key: 'TK-B' }],
        1,
      ),
    ).toEqual({
      removedInvNo: 'TK-B',
      nextInvNos: ['TK-MISSING', 'TK-A'],
    });

    const dom = createMinimalDom();
    const capturedPatches: Array<Partial<CardDraft>> = [];
    const candidates: TitleCandidate[] = [
      {
        invNo: 'TK-A',
        title: 'Alpha Work',
        year: '2026',
        medium: null,
        media: [],
        artworkType: null,
        artworkTypes: [],
        heightCm: null,
        widthCm: null,
        depthCm: null,
        dimensionsRaw: null,
        creator: null,
        copyright: null,
        source: 'archive',
      },
      {
        invNo: 'TK-B',
        title: 'Beta Work',
        year: '2026',
        medium: null,
        media: [],
        artworkType: null,
        artworkTypes: [],
        heightCm: null,
        widthCm: null,
        depthCm: null,
        dimensionsRaw: null,
        creator: null,
        copyright: null,
        source: 'archive',
      },
    ];
    const card: IngestCard = {
      cardId: 'card-1',
      baseName: 'install_01',
      previewFsPath: '',
      files: [],
      hasMaster: false,
      hasJpeg: true,
      hasRaw: false,
      isExcluded: false,
    } as unknown as IngestCard;
    const draft: CardDraft = {
      classification: 'view',
      viewKind: 'install',
      visibleArtworkInvNos: ['TK-MISSING', 'TK-A', 'TK-B'],
      destinations: [],
      title: '',
      titleSecondary: '',
      creators: [],
      year: '2026',
      heightStr: '',
      widthStr: '',
      depthStr: '',
      mediumParts: [],
      artworkTypesList: [],
      shotVariant: 'install',
      imageVariant: '',
      photographer: '',
      credit: '',
      copyright: '',
      captionExtra: '',
      shotNote: '',
      autofilledFields: {},
      autofilledChips: { visibleWorks: ['TK-A', 'TK-B'] },
    } as unknown as CardDraft;
    const defaults = { year: '2026' } as BatchIngestDefaults;
    const sessionWorks: ArtworkObjectEntry[] = [];

    let root: Root | null = null;
    try {
      root = createRoot(dom.container as unknown as Element);
      await act(async () => {
        root!.render(
          React.createElement(describeStageMod.DescribeStage, {
            cards: [card],
            activeCardIdx: 0,
            activeCard: card,
            activeDraft: draft,
            batchDefaults: defaults,
            allCandidates: candidates,
            archiveSuggestions: {
              people: [],
              venues: [],
              cities: [],
              countries: [],
              curators: [],
              photographers: [],
              credits: [],
              eventNames: [],
              mediums: [],
            },
            sessionWorks,
            setSessionWorks: () => {},
            creditTemplate: '',
            userDisplayName: '',
            curatorOptions: [],
            inputClass: '',
            mediumOptions: [],
            artworkTypeOptions: [],
            viewKindOptions: [],
            loadUnifiedOptions: async () => [],
            isReq: () => false,
            patchActiveDraft: (nextPatch: Partial<CardDraft>) => {
              capturedPatches.push(nextPatch);
            },
            flushNow: () => {},
            recordSessionValue: () => {},
            handleAcceptTitleCandidate: () => {},
            handleCreateOrLinkTitle: () => {},
            onNextShot: () => {},
          }),
        );
      });

      const removeAlphaBtn = dom.container.querySelector('[aria-label="Remove Alpha Work"]');
      expect(removeAlphaBtn).not.toBeNull();
      await act(async () => {
        dom.click(removeAlphaBtn!);
      });

      const lastPatch = capturedPatches.at(-1);
      expect(lastPatch?.visibleArtworkInvNos).toEqual(['TK-MISSING', 'TK-B']);
      expect(lastPatch?.autofilledChips?.visibleWorks).toEqual(['TK-B']);

      // P-31: an id nothing resolves is still a chip, so what blocks planning can be removed.
      const removeMissingBtn = dom.container.querySelector('[aria-label="Remove TK-MISSING"]');
      expect(removeMissingBtn).not.toBeNull();
      await act(async () => {
        dom.click(removeMissingBtn!);
      });
      expect(capturedPatches.at(-1)?.visibleArtworkInvNos).toEqual(['TK-A', 'TK-B']);

      // P-31: a work created here travels in the draft, not only in React state.
      const worksInput = dom.container.querySelector('[data-testid="ingest-works-visible-input"]');
      expect(worksInput).not.toBeNull();
      await act(async () => {
        worksInput!.focus();
        dom.setInputValue(worksInput!, 'Gamma Work');
      });
      await act(async () => {
        dom.keyDown(worksInput!, 'Enter');
      });
      const createdPatch = capturedPatches.at(-1);
      expect(createdPatch?.createdWorks?.map((work) => work.title)).toEqual(['Gamma Work']);
      expect(createdPatch?.visibleArtworkInvNos?.at(-1)).toBe(
        createdPatch?.createdWorks?.[0].invNo,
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

  it('P-44: does not show "Cover changed" or keep override on failed setShotCover, and clears override when stored cover changes', async () => {
    const dom = createMinimalDom();
    const stack = makeThreeFileShot();
    let rejectSave = true;
    const setShotCover = vi.fn(async (_shotKey: string, fileId: string | null) => {
      if (rejectSave) throw new Error('Disk full');
      const found = stack.files.find((f) => f.fileId === fileId) ?? stack.files[0];
      return { ...stack, previewFile: found };
    });
    dom.win.teka = { setShotCover };

    let root: Root | null = null;
    try {
      root = createRoot(dom.container as unknown as Element);
      const render = async (s: ImageStackModel) => {
        await act(async () => {
          root!.render(
            React.createElement(imageStackMod.ImageStack, {
              stack: s,
              selected: false,
              onSelect: () => {},
              onOpenLoupe: () => {},
            }),
          );
        });
      };

      await render(stack);
      const openBtn = dom.container.querySelector('[data-testid="shot-stack-button"]');
      expect(openBtn).not.toBeNull();
      await act(async () => {
        dom.click(openBtn!);
      });

      // Click "Make cover" on the second tile (file-web).
      const makeCoverBtn = dom.doc.querySelector('[data-testid="shot-stack-make-cover"]');
      expect(makeCoverBtn).not.toBeNull();
      await act(async () => {
        dom.click(makeCoverBtn!);
      });
      await flushMicrotasks();

      expect(setShotCover).toHaveBeenCalledTimes(1);
      expect(dom.doc.querySelector('[data-testid="shot-stack-cover-confirmation"]')).toBeNull();
      const errBanner = dom.doc.querySelector('[data-testid="shot-stack-cover-error"]');
      expect(errBanner).not.toBeNull();
      expect(errBanner?.textContent).toContain('Disk full');
      const cardImg = dom.container.querySelector('img');
      expect(cardImg?.getAttribute('src')).toContain('file-master');

      // Now succeed: confirmation appears and card shows override immediately.
      rejectSave = false;
      await act(async () => {
        dom.click(makeCoverBtn!);
      });
      await flushMicrotasks();
      expect(dom.doc.querySelector('[data-testid="shot-stack-cover-error"]')).toBeNull();
      expect(dom.doc.querySelector('[data-testid="shot-stack-cover-confirmation"]')).not.toBeNull();
      expect(dom.container.querySelector('img')?.getAttribute('src')).toContain('file-web');

      // Parent updates stored previewFile to file-detail -> stale override must be cleared.
      await render({ ...stack, previewFile: stack.files[2] });
      expect(dom.container.querySelector('img')?.getAttribute('src')).toContain('file-detail');
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      dom.cleanup();
    }
  });

  it('P-48: GalleryGrid ignores Space on buttons and inside open dialogs; ImageStack ignores bubbled Enter', async () => {
    const dom = createMinimalDom();
    const stack = makeThreeFileShot();
    const onOpenLoupe = vi.fn();
    let root: Root | null = null;
    try {
      const btn = dom.doc.createElement('button');
      const cardEl = dom.doc.createElement('div');
      cardEl.setAttribute('role', 'button');
      cardEl.setAttribute('data-testid', 'stack-card');
      expect(keyboardFocusMod.isInteractiveKeyboardTarget(btn)).toBe(true);
      expect(keyboardFocusMod.isInteractiveKeyboardTarget(cardEl)).toBe(false);
      expect(keyboardFocusMod.shouldGalleryGridHandleKeyEvent({ target: btn }, dom.doc)).toBe(false);
      expect(keyboardFocusMod.shouldGalleryGridHandleKeyEvent({ target: cardEl }, dom.doc)).toBe(true);

      root = createRoot(dom.container as unknown as Element);
      await act(async () => {
        root!.render(
          React.createElement(galleryGridMod.GalleryGrid, {
            stacks: [stack],
            focusedShotKey: stack.shotKey,
            selectedShotKeys: [],
            onSelectStack: () => {},
            onFocusStack: () => {},
            onOpenLoupe,
            headingTitle: 'All Works',
            headingSubtitle: '1 shot',
            gridColumns: 4,
            onAdjustGridColumns: () => {},
          }),
        );
      });

      const button = dom.container.querySelector('button');
      expect(button).not.toBeNull();
      const btnSpaceEv = dom.keyDown(button!, ' ');
      expect(btnSpaceEv.defaultPrevented).toBe(false);
      expect(onOpenLoupe).not.toHaveBeenCalled();

      // Open dialog blocks Space on window.
      const dialog = dom.doc.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dom.doc.body.appendChild(dialog);
      const dialogSpaceEv = dom.keyDown(dom.doc.body, ' ');
      expect(dialogSpaceEv.defaultPrevented).toBe(false);
      expect(onOpenLoupe).not.toHaveBeenCalled();
      dom.doc.body.removeChild(dialog);

      // Space on the stack card itself still opens the loupe.
      const card = dom.container.querySelector('[data-testid="stack-card"]');
      expect(card).not.toBeNull();
      const cardSpaceEv = dom.keyDown(card!, ' ');
      expect(cardSpaceEv.defaultPrevented).toBe(true);
      expect(onOpenLoupe).toHaveBeenCalledTimes(1);

      // Enter on nested stack controls must NOT bubble to open the loupe.
      onOpenLoupe.mockClear();
      await act(async () => {
        root!.render(
          React.createElement(imageStackMod.ImageStack, {
            stack,
            selected: false,
            onSelect: () => {},
            onToggleSelect: () => {},
            onOpenLoupe,
          }),
        );
      });
      const checkbox = dom.container.querySelector('[data-testid="stack-checkbox"]');
      const stackBtn = dom.container.querySelector('[data-testid="shot-stack-button"]');
      expect(checkbox).not.toBeNull();
      expect(stackBtn).not.toBeNull();
      dom.keyDown(checkbox!, 'Enter');
      dom.keyDown(stackBtn!, 'Enter');
      expect(onOpenLoupe).not.toHaveBeenCalled();

      const innerCard = dom.container.querySelector('[data-testid="stack-card"]');
      dom.keyDown(innerCard!, 'Enter');
      expect(onOpenLoupe).toHaveBeenCalledTimes(1);
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      dom.cleanup();
    }
  });

  it('S6-26: text still being typed in a list field is handed over before the screen changes', async () => {
    const dom = createMinimalDom();
    const onAddChip = vi.fn();
    let root: Root | null = null;
    try {
      root = createRoot(dom.container as unknown as Element);
      await act(async () => {
        root!.render(
          React.createElement(
            comboboxMod.SmartCombobox as unknown as React.FC<Record<string, unknown>>,
            { mode: 'chips', chips: [], onAddChip, inputTestId: 'chip-input' },
          ),
        );
      });
      const input = dom.container.querySelector('[data-testid="chip-input"]')!;
      await act(async () => {
        input.focus();
      });
      await act(async () => {
        dom.setInputValue(input, 'gouache');
      });
      expect(onAddChip).not.toHaveBeenCalled();
      await act(async () => {
        keyboardFocusMod.commitFocusedField();
      });
      expect(onAddChip).toHaveBeenCalledWith('gouache');
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      dom.cleanup();
    }
  });

  it('P-49: SmartCombobox refuses to auto-accept stale async suggestions from a previous query', async () => {
    const dom = createMinimalDom();
    const pending = new Map<string, (opts: Array<{ value: string; label?: string }>) => void>();
    const loadOptions = vi.fn(
      (query: string) =>
        new Promise<Array<{ value: string; label?: string }>>((resolve) => {
          pending.set(query, resolve);
        }),
    );
    const onSelectOption = vi.fn();
    let currentValue = '';
    let root: Root | null = null;
    try {
      root = createRoot(dom.container as unknown as Element);

      const Harness: React.FC = () => {
        const [val, setVal] = React.useState('');
        currentValue = val;
        return React.createElement(comboboxMod.SmartCombobox, {
          mode: 'single',
          value: val,
          inputTestId: 'p49-input',
          listTestId: 'p49-list',
          itemTestId: 'p49-item',
          loadOptions,
          onSelectOption,
          onChange: (next) => {
            currentValue = next;
            setVal(next);
          },
        });
      };

      await act(async () => {
        root!.render(React.createElement(Harness));
      });

      const input = dom.container.querySelector('[data-testid="p49-input"]');
      expect(input).not.toBeNull();
      await act(async () => {
        input!.focus();
        dom.setInputValue(input!, 'Par');
      });
      await act(async () => {
        pending.get('Par')?.([{ value: 'Paris', label: 'Paris' }]);
        await Promise.resolve();
      });

      // Change query to "Berlin" while its async response is still pending.
      await act(async () => {
        dom.setInputValue(input!, 'Berlin');
      });
      await act(async () => {
        dom.keyDown(input!, 'Tab');
        dom.keyDown(input!, 'Enter');
      });
      expect(onSelectOption).not.toHaveBeenCalled();
      expect(currentValue).toBe('Berlin');

      // Once "Berlin" resolves, Tab accepts it.
      await act(async () => {
        pending.get('Berlin')?.([{ value: 'Berlin', label: 'Berlin' }]);
        await Promise.resolve();
      });
      await act(async () => {
        dom.keyDown(input!, 'Tab');
      });
      expect(onSelectOption).toHaveBeenCalledTimes(1);
      expect(onSelectOption).toHaveBeenCalledWith(expect.objectContaining({ value: 'Berlin' }));
      expect(currentValue).toBe('Berlin');
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      dom.cleanup();
    }
  });
});
