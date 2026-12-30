import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ONLY_IN_DRIVE_HELP, ONLY_IN_DRIVE_LABEL } from '../../src/shared/plain-words';
import type {
  ArtworkSummary,
  EventDetail,
  EventSummary,
  FileRecord,
  ImageStack as ImageStackModel,
} from '../../src/shared/types';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface ImageThumbModule {
  ImageThumb: React.FC<{
    src: string | null;
    alt: string;
    isCloudOnly?: boolean;
    compact?: boolean;
    fallback?: React.ReactNode;
    emptyLabel?: string;
    overlay?: React.ReactNode;
    draggable?: boolean;
    className?: string;
  }>;
  ImageCardCaption: React.FC<{
    title: string;
    serifTitle?: boolean;
    compact?: boolean;
    active?: boolean;
    focusFill?: boolean;
    metaLine?: string | null;
    subLine?: React.ReactNode;
    notice?: React.ReactNode;
  }>;
}

interface ImageStackModule {
  ImageStack: React.FC<{
    stack: ImageStackModel;
    arrowCard?: boolean;
    focused?: boolean;
    selected: boolean;
    selectionMode?: boolean;
    compact?: boolean;
    onSelect: (e: React.MouseEvent) => void;
    onToggleSelect?: () => void;
    onOpenLoupe: () => void;
  }>;
}

interface ArtworksViewModule {
  ArtworksView: React.FC<{
    artworks: ArtworkSummary[];
    detail: null;
    selectedShotKeys: string[];
    onSelectArtwork: (invNo: string | null) => void;
    onOpenEvent: (eventId: string) => void;
    onSelectStack: (shotKey: string) => void;
    onOpenLoupe: (shotKey: string) => void;
    gridColumns: number;
    onAdjustGridColumns: (delta: number) => void;
    headingTitle: string;
    headingSubtitle: string;
  }>;
}

interface EventsViewModule {
  EventsView: React.FC<{
    events: EventSummary[];
    detail: EventDetail | null;
    selectedShotKeys: string[];
    onSelectEvent: (eventId: string | null) => void;
    onOpenArtwork: (invNo: string) => void;
    onSelectStack: (shotKey: string) => void;
    onOpenLoupe: (shotKey: string) => void;
    headingTitle: string;
    headingSubtitle: string;
  }>;
}

interface GalleryGridLayout {
  columns: number;
  columnGap: number;
  rowGap: number;
  cardWidth: number;
  estimatedRowHeight: number;
}

interface GalleryGridModule {
  computeGalleryGridLayout: (containerWidth: number, gridColumns: number) => GalleryGridLayout;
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
    groupByYear?: boolean;
  }>;
}

function makeFileRecord(
  fileId: string,
  shotKey: string,
  overrides: Partial<FileRecord> = {},
): FileRecord {
  const fileName = overrides.fileNameNfc ?? `${shotKey}_web.jpg`;
  return {
    fileId,
    rawFsPath: `/vault/1970/${fileName}`,
    canonicalNfcPath: `/vault/1970/${fileName}`,
    relativeNfcPath: `1970/${fileName}`,
    parentDirNfc: '/vault/1970',
    logicalParentDirNfc: '/vault/1970',
    fileNameNfc: fileName,
    extension: '.jpg',
    shotKey,
    assetRole: 'work_stack',
    imageRole: 'web',
    stDev: 1,
    stIno: 1,
    stSize: 2048,
    stMtimeMs: 1_700_000_000_000,
    isDataless: false,
    imageDataHash: `hash-${fileId}`,
    pdq: null,
    headTailHash: null,
    xmpDocId: null,
    xmpInstanceId: null,
    metadataJson: null,
    indexedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeStack(
  shotKey: string,
  displayTitle: string,
  overrides: Partial<ImageStackModel> = {},
): ImageStackModel {
  const previewFile =
    overrides.previewFile !== undefined
      ? overrides.previewFile
      : makeFileRecord(`file-${shotKey}`, shotKey);
  return {
    shotKey,
    baseName: shotKey,
    displayTitle,
    logicalParentDirNfc: '/vault/1970',
    relativeFolderNfc: '1970',
    year: '1970',
    assetRole: 'work_stack',
    files: previewFile ? [previewFile] : [],
    previewFile,
    hasJpeg: Boolean(previewFile),
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: Boolean(previewFile?.isDataless),
    totalSizeBytes: 2048,
    latestMtimeMs: 1_700_000_000_000,
    parsed: {
      year: '1970',
      title: displayTitle,
      dimensionsRaw: '100 x 80 cm',
      shotVariant: 'wall',
      venue: null,
    },
    metadata: null,
    ...overrides,
  };
}

function makeArtwork(
  artworkInvNo: string,
  title: string,
  thumbnailFile: FileRecord | null,
  overrides: Partial<ArtworkSummary> = {},
): ArtworkSummary {
  return {
    artworkInvNo,
    title,
    creator: 'Marcel Broodthaers',
    year: '1970',
    dimensionsRaw: '100 x 80 cm',
    heightCm: 100,
    widthCm: 80,
    depthCm: null,
    medium: 'Mixed media',
    copyright: null,
    stackCount: 2,
    folderPathNfc: `/vault/1970/${artworkInvNo}`,
    thumbnailFile,
    ...overrides,
  };
}

function makeEventSummary(eventId: string): EventSummary {
  return {
    eventId,
    title: 'Example Exhibition',
    kind: 'gallery',
    composition: 'solo',
    year: '1970',
    openingDate: '1970-03-01',
    closingDate: '1970-04-01',
    venue: 'Example Gallery',
    city: 'Brussels',
    country: 'Belgium',
    curators: [],
    defaultFolderPath: `/vault/1970/${eventId}`,
    artworkCount: 1,
    viewCount: 0,
    fileCount: 1,
    stackCount: 1,
    previewFile: null,
  };
}

function extractElementsByTestId(html: string, testId: string): string[] {
  const results: string[] = [];
  const marker = `data-testid="${testId}"`;
  let cursor = 0;

  while (true) {
    const attrIdx = html.indexOf(marker, cursor);
    if (attrIdx === -1) break;
    const tagStart = html.lastIndexOf('<', attrIdx);
    const tagNameMatch = /^<([a-zA-Z0-9-]+)/.exec(html.slice(tagStart));
    if (!tagNameMatch) {
      cursor = attrIdx + marker.length;
      continue;
    }
    const tagName = tagNameMatch[1];
    const openRe = new RegExp(`<${tagName}\\b`, 'g');
    const closeRe = new RegExp(`</${tagName}>`, 'g');
    let depth = 0;
    let pos = tagStart;

    while (pos < html.length) {
      openRe.lastIndex = pos;
      closeRe.lastIndex = pos;
      const nextOpen = openRe.exec(html);
      const nextClose = closeRe.exec(html);
      if (!nextClose) break;
      if (nextOpen && nextOpen.index < nextClose.index) {
        depth += 1;
        pos = nextOpen.index + nextOpen[0].length;
      } else {
        depth -= 1;
        pos = nextClose.index + nextClose.length;
        if (depth === 0) {
          results.push(html.slice(tagStart, pos));
          break;
        }
      }
    }
    cursor = pos;
  }

  return results;
}

function createVirtualizerDom(
  scrollWidth: number,
  getRowHeight: (rowIndex: number) => number,
) {
  const roInstances: FakeResizeObserver[] = [];

  class FakeEvent {
    readonly type: string;
    readonly bubbles: boolean;
    readonly cancelable: boolean;
    target: unknown = null;
    currentTarget: unknown = null;
    defaultPrevented = false;
    constructor(type: string, init: { bubbles?: boolean; cancelable?: boolean } = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
    }
    preventDefault() {
      if (this.cancelable) this.defaultPrevented = true;
    }
    stopPropagation() {}
  }

  class FakeTarget {
    private readonly _listeners = new Map<string, Array<(ev: FakeEvent) => void>>();
    addEventListener(type: string, fn: (ev: FakeEvent) => void) {
      const list = this._listeners.get(type) ?? [];
      list.push(fn);
      this._listeners.set(type, list);
    }
    removeEventListener(type: string, fn: (ev: FakeEvent) => void) {
      const list = this._listeners.get(type);
      if (!list) return;
      this._listeners.set(
        type,
        list.filter((entry) => entry !== fn),
      );
    }
    dispatchEvent(event: FakeEvent) {
      event.target ??= this;
      event.currentTarget = this;
      for (const fn of this._listeners.get(event.type) ?? []) {
        fn(event);
      }
      return !event.defaultPrevented;
    }
  }

  class FakeNode extends FakeTarget {
    readonly nodeType: number;
    readonly nodeName: string;
    ownerDocument: FakeDocument | null;
    parentNode: FakeNode | null = null;
    childNodes: FakeNode[] = [];
    nodeValue: string | null = null;
    constructor(nodeType: number, nodeName: string, ownerDocument: FakeDocument | null) {
      super();
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.ownerDocument = ownerDocument;
    }
    get firstChild(): FakeNode | null {
      return this.childNodes[0] ?? null;
    }
    get isConnected(): boolean {
      return this.ownerDocument !== null && this.ownerDocument.contains(this);
    }
    get nextSibling(): FakeNode | null {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
    }
    appendChild(child: FakeNode) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(child: FakeNode, before: FakeNode | null) {
      if (!before) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = this.childNodes.indexOf(before);
      child.parentNode = this;
      if (idx < 0) this.childNodes.push(child);
      else this.childNodes.splice(idx, 0, child);
      return child;
    }
    removeChild(child: FakeNode) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    contains(node: FakeNode | null) {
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

  class FakeElement extends FakeNode {
    readonly tagName: string;
    readonly namespaceURI = 'http://www.w3.org/1999/xhtml';
    private readonly _attrs = new Map<string, string>();
    readonly style: Record<string, string> & {
      setProperty: (k: string, v: string) => void;
      removeProperty: (k: string) => void;
    };
    clientWidth = scrollWidth;
    clientHeight = 1400;
    scrollTop = 0;
    scrollLeft = 0;
    scrollHeight = 4000;
    disabled = false;
    checked = false;
    value = '';
    type = '';
    tabIndex = 0;

    constructor(tag: string, ownerDocument: FakeDocument) {
      super(1, tag.toUpperCase(), ownerDocument);
      this.tagName = tag.toUpperCase();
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
    get offsetHeight(): number {
      const idxAttr = this.getAttribute('data-index');
      if (idxAttr !== null) {
        return getRowHeight(Number(idxAttr));
      }
      return this.clientHeight;
    }
    get offsetWidth(): number {
      return this.clientWidth;
    }
    getBoundingClientRect() {
      const h = this.offsetHeight;
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: this.clientWidth,
        bottom: h,
        width: this.clientWidth,
        height: h,
      };
    }
    setAttribute(name: string, value: string) {
      this._attrs.set(name.toLowerCase(), String(value));
    }
    getAttribute(name: string) {
      return this._attrs.get(name.toLowerCase()) ?? null;
    }
    removeAttribute(name: string) {
      this._attrs.delete(name.toLowerCase());
    }
    querySelectorAll(selector: string): FakeElement[] {
      const out: FakeElement[] = [];
      const attrMatch = /^\[([^=\]]+)="([^"]*)"\]$/.exec(selector);
      const visit = (node: FakeNode) => {
        for (const child of node.childNodes) {
          if (child instanceof FakeElement) {
            const matched = attrMatch
              ? child.getAttribute(attrMatch[1]) === attrMatch[2]
              : child.tagName.toLowerCase() === selector.toLowerCase();
            if (matched) out.push(child);
            visit(child);
          }
        }
      };
      visit(this);
      return out;
    }
    querySelector(selector: string) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
    focus() {}
    blur() {}
    scrollTo(opts?: { top?: number }) {
      if (opts && typeof opts.top === 'number') this.scrollTop = opts.top;
    }
  }

  class FakeDocument extends FakeNode {
    readonly documentElement: FakeElement;
    readonly body: FakeElement;
    activeElement: FakeElement;
    defaultView: FakeWindow | null = null;
    constructor() {
      super(9, '#document', null);
      this.ownerDocument = this;
      this.documentElement = new FakeElement('html', this);
      this.body = new FakeElement('body', this);
      this.documentElement.appendChild(this.body);
      this.appendChild(this.documentElement);
      this.activeElement = this.body;
    }
    createElement(tag: string) {
      return new FakeElement(tag, this);
    }
    createElementNS(_ns: string, tag: string) {
      return new FakeElement(tag, this);
    }
    createTextNode(text: string) {
      const n = new FakeNode(3, '#text', this);
      n.nodeValue = String(text);
      return n;
    }
    createComment(text: string) {
      const n = new FakeNode(8, '#comment', this);
      n.nodeValue = String(text);
      return n;
    }
    querySelectorAll(selector: string) {
      return this.documentElement.querySelectorAll(selector);
    }
    querySelector(selector: string) {
      return this.documentElement.querySelector(selector);
    }
  }

  type RoCallback = (entries: Array<{
    target: FakeElement;
    contentRect: { width: number; height: number };
    borderBoxSize: Array<{ inlineSize: number; blockSize: number }>;
  }>) => void;

  class FakeResizeObserver {
    private readonly cb: RoCallback;
    private readonly observed: FakeElement[] = [];
    constructor(cb: RoCallback) {
      this.cb = cb;
      roInstances.push(this);
    }
    observe(target: FakeElement) {
      this.observed.push(target);
      const rect = target.getBoundingClientRect();
      this.cb([
        {
          target,
          contentRect: { width: rect.width, height: rect.height },
          borderBoxSize: [{ inlineSize: rect.width, blockSize: rect.height }],
        },
      ]);
    }
    unobserve(target: FakeElement) {
      const idx = this.observed.indexOf(target);
      if (idx >= 0) this.observed.splice(idx, 1);
    }
    disconnect() {
      this.observed.length = 0;
    }
  }

  class FakeWindow extends FakeTarget {
    readonly document: FakeDocument;
    readonly window: FakeWindow;
    readonly Node = FakeNode;
    readonly Element = FakeElement;
    readonly HTMLElement = FakeElement;
    readonly HTMLIFrameElement = class {};
    readonly ResizeObserver = FakeResizeObserver;
    readonly Event = FakeEvent;
    readonly KeyboardEvent = FakeEvent;
    readonly MouseEvent = FakeEvent;
    innerHeight = 1400;
    innerWidth = scrollWidth;
    devicePixelRatio = 1;
    teka: Record<string, unknown> = {};
    constructor(doc: FakeDocument) {
      super();
      this.document = doc;
      this.window = this;
      doc.defaultView = this;
    }
    requestAnimationFrame(cb: (t: number) => void) {
      cb(Date.now());
      return 1;
    }
    cancelAnimationFrame() {}
    setTimeout(fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) {
      return globalThis.setTimeout(fn, ms, ...args);
    }
    clearTimeout(id?: ReturnType<typeof globalThis.setTimeout>) {
      return globalThis.clearTimeout(id);
    }
    getComputedStyle() {
      return { overflowY: 'auto', overflowX: 'hidden' };
    }
  }

  const doc = new FakeDocument();
  const win = new FakeWindow(doc);
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const globals = globalThis as Record<string, unknown>;
  const entries: Record<string, unknown> = {
    window: win,
    document: doc,
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    ResizeObserver: FakeResizeObserver,
    requestAnimationFrame: (cb: (t: number) => void) => {
      cb(Date.now());
      return 1;
    },
    cancelAnimationFrame: () => {},
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const saved = Object.keys(entries).map((key) => [key, globals[key]] as const);
  Object.assign(globals, entries);

  return {
    container,
    doc,
    win,
    cleanup() {
      for (const [key, val] of saved) {
        if (val === undefined) delete globals[key];
        else globals[key] = val;
      }
    },
  };
}

describe('Plan 94 slice 1: frameless image objects', () => {
  let server: ViteDevServer;
  let imageThumbMod: ImageThumbModule;
  let imageStackMod: ImageStackModule;
  let artworksViewMod: ArtworksViewModule;
  let eventsViewMod: EventsViewModule;
  let galleryGridMod: GalleryGridModule;
  let arrowCardFocusClass: string;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    const arrowCardsMod = (await server.ssrLoadModule(
      '/src/renderer/lib/arrow-cards.ts',
    )) as unknown as { ARROW_CARD_FOCUS_CLASS: string };
    arrowCardFocusClass = arrowCardsMod.ARROW_CARD_FOCUS_CLASS;
    imageThumbMod = (await server.ssrLoadModule(
      '/src/renderer/components/ImageThumb.tsx',
    )) as unknown as ImageThumbModule;
    imageStackMod = (await server.ssrLoadModule(
      '/src/renderer/components/ImageStack.tsx',
    )) as unknown as ImageStackModule;
    artworksViewMod = (await server.ssrLoadModule(
      '/src/renderer/components/ArtworksView.tsx',
    )) as unknown as ArtworksViewModule;
    eventsViewMod = (await server.ssrLoadModule(
      '/src/renderer/components/EventsView.tsx',
    )) as unknown as EventsViewModule;
    galleryGridMod = (await server.ssrLoadModule(
      '/src/renderer/components/GalleryGrid.tsx',
    )) as unknown as GalleryGridModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  it('defines frameless thumbnail and state tokens in light and dark themes', () => {
    const css = fs.readFileSync(
      path.join(REPO_ROOT, 'src/renderer/styles/tokens.css'),
      'utf8',
    );
    const rootBlock = css.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? '';
    const darkBlock = css.match(/\[data-theme='dark'\]\s*\{([\s\S]*?)\}/)?.[1] ?? '';

    for (const token of ['--thumb-radius', '--thumb-shadow', '--state-hover', '--state-selected']) {
      expect(rootBlock, `:root missing ${token}`).toContain(`${token}:`);
      expect(darkBlock, `dark missing ${token}`).toContain(`${token}:`);
    }
    expect(rootBlock).toContain('--thumb-radius: 4px;');
    expect(rootBlock).toContain('--state-hover: #efefef;');
    expect(rootBlock).toContain('--state-selected: #dedede;');
    expect(darkBlock).toContain('--thumb-radius: 4px;');
    expect(darkBlock).toContain('--state-hover: #2f2f2f;');
    expect(darkBlock).toContain('--state-selected: #414141;');
  });

  it('renders frameless ImageThumb images with max-w/max-h object-contain and preserves keyboard focus ring on cards', () => {
    const thumbFile = makeFileRecord('f-1', 'shot-1');
    const artwork = makeArtwork('TK-70-001', 'White Room', thumbFile);
    const stack = makeStack('shot-1', 'White Room — Wall', { previewFile: thumbFile });
    const eventDetail: EventDetail = {
      event: makeEventSummary('ev-1'),
      views: [],
      artworks: [{ artwork, shots: [stack] }],
      texts: [],
    };

    const artworksHtml = renderToStaticMarkup(
      React.createElement(artworksViewMod.ArtworksView, {
        artworks: [artwork],
        detail: null,
        selectedShotKeys: [],
        onSelectArtwork: () => undefined,
        onOpenEvent: () => undefined,
        onSelectStack: () => undefined,
        onOpenLoupe: () => undefined,
        gridColumns: 4,
        onAdjustGridColumns: () => undefined,
        headingTitle: 'Artworks',
        headingSubtitle: 'Studio',
      }),
    );
    const [artCard] = extractElementsByTestId(artworksHtml, 'artwork-card');
    expect(artCard).toContain('border-0');
    expect(artCard).toContain('bg-transparent');
    expect(artCard).toContain('overflow-visible');
    expect(artCard).not.toContain('border-color:');
    expect(artCard).toContain(arrowCardFocusClass);
    expect(artCard).toContain('max-w-full max-h-full object-contain');
    expect(artCard).not.toContain('w-full h-full object-contain');
    expect(artCard).toContain('var(--thumb-radius)');
    expect(artCard).toContain('var(--thumb-shadow)');

    const stackHtml = renderToStaticMarkup(
      React.createElement(imageStackMod.ImageStack, {
        stack,
        arrowCard: true,
        selected: false,
        onSelect: () => undefined,
        onOpenLoupe: () => undefined,
      }),
    );
    const [stackCard] = extractElementsByTestId(stackHtml, 'stack-card');
    expect(stackCard).toContain('border-0');
    expect(stackCard).toContain('bg-transparent');
    expect(stackCard).toContain('overflow-visible');
    expect(stackCard).not.toContain('border-color:');
    expect(stackCard).toContain(arrowCardFocusClass);
    expect(stackCard).toContain('max-w-full max-h-full object-contain');
    expect(stackCard).not.toContain('w-full h-full object-contain');
    expect(stackCard).toContain('var(--thumb-radius)');
    expect(stackCard).toContain('var(--thumb-shadow)');

    const eventsHtml = renderToStaticMarkup(
      React.createElement(eventsViewMod.EventsView, {
        events: [eventDetail.event],
        detail: eventDetail,
        selectedShotKeys: [],
        onSelectEvent: () => undefined,
        onOpenArtwork: () => undefined,
        onSelectStack: () => undefined,
        onOpenLoupe: () => undefined,
        headingTitle: 'Events',
        headingSubtitle: 'Shows',
      }),
    );
    const [eventWorkCard] = extractElementsByTestId(eventsHtml, 'event-work-item');
    expect(eventWorkCard).toContain('border-0');
    expect(eventWorkCard).toContain('bg-transparent');
    expect(eventWorkCard).toContain('overflow-visible');
    expect(eventWorkCard).not.toContain('border-color:');
    expect(eventWorkCard).toContain(arrowCardFocusClass);
    expect(eventWorkCard).toContain('max-w-full max-h-full object-contain');
    expect(eventWorkCard).not.toContain('w-full h-full object-contain');
  });

  it('handles long titles cleanly with 2-line clamp, wrapping, full tooltip, serif on artworks and sans on shots', () => {
    const longMultiWordTitle =
      'Spatial Composition with Unbroken Glass Reflections and Painted Timber Construction from the Retrospective';
    const longUnbrokenToken = 'Superlongcataloguetitlewithoutanyspacesatall1234567890';
    const thumbFile = makeFileRecord('f-long', 'shot-long');

    const artwork = makeArtwork('TK-70-LONG', longMultiWordTitle, thumbFile);
    const stack = makeStack('shot-long', longUnbrokenToken, { previewFile: thumbFile });
    const eventDetail: EventDetail = {
      event: makeEventSummary('ev-long'),
      views: [],
      artworks: [{ artwork, shots: [stack] }],
      texts: [],
    };

    const artworksHtml = renderToStaticMarkup(
      React.createElement(artworksViewMod.ArtworksView, {
        artworks: [artwork],
        detail: null,
        selectedShotKeys: [],
        onSelectArtwork: () => undefined,
        onOpenEvent: () => undefined,
        onSelectStack: () => undefined,
        onOpenLoupe: () => undefined,
        gridColumns: 4,
        onAdjustGridColumns: () => undefined,
        headingTitle: 'Artworks',
        headingSubtitle: 'Studio',
      }),
    );
    const [artPill] = extractElementsByTestId(artworksHtml, 'card-title-pill');
    expect(artPill).toContain(`title="${longMultiWordTitle}"`);
    expect(artPill).toContain('max-w-full');
    expect(artPill).toContain('font-editorial');
    expect(artPill).toContain('line-clamp-2');
    expect(artPill).toContain('break-words');

    const stackHtml = renderToStaticMarkup(
      React.createElement(imageStackMod.ImageStack, {
        stack,
        selected: false,
        onSelect: () => undefined,
        onOpenLoupe: () => undefined,
      }),
    );
    const [shotPill] = extractElementsByTestId(stackHtml, 'card-title-pill');
    expect(shotPill).toContain(`title="${longUnbrokenToken}"`);
    expect(shotPill).toContain('max-w-full');
    expect(shotPill).not.toContain('font-editorial');
    expect(shotPill).toContain('line-clamp-2');
    expect(shotPill).toContain('break-words');

    const eventsHtml = renderToStaticMarkup(
      React.createElement(eventsViewMod.EventsView, {
        events: [eventDetail.event],
        detail: eventDetail,
        selectedShotKeys: [],
        onSelectEvent: () => undefined,
        onOpenArtwork: () => undefined,
        onSelectStack: () => undefined,
        onOpenLoupe: () => undefined,
        headingTitle: 'Events',
        headingSubtitle: 'Shows',
      }),
    );
    const [evPill] = extractElementsByTestId(eventsHtml, 'card-title-pill');
    expect(evPill).toContain(`title="${longMultiWordTitle}"`);
    expect(evPill).toContain('font-editorial');
    expect(evPill).toContain('line-clamp-2');
    expect(evPill).toContain('break-words');
  });

  it('renders frameless missing-picture states and falls back on image load error', async () => {
    const artwork = makeArtwork('TK-70-MISS', 'Lost Painting', null, {
      missingDisplayShot: true,
    });
    const stack = makeStack('shot-miss', 'Untitled Wall', { previewFile: null, files: [] });
    const eventDetail: EventDetail = {
      event: makeEventSummary('ev-miss'),
      views: [],
      artworks: [{ artwork, shots: [] }],
      texts: [],
    };

    const artworksHtml = renderToStaticMarkup(
      React.createElement(artworksViewMod.ArtworksView, {
        artworks: [artwork],
        detail: null,
        selectedShotKeys: [],
        onSelectArtwork: () => undefined,
        onOpenEvent: () => undefined,
        onSelectStack: () => undefined,
        onOpenLoupe: () => undefined,
        gridColumns: 4,
        onAdjustGridColumns: () => undefined,
        headingTitle: 'Artworks',
        headingSubtitle: 'Studio',
      }),
    );
    expect(artworksHtml).toContain('data-testid="image-thumb-missing"');
    expect(artworksHtml).not.toContain('<img');
    const [missingBadge] = extractElementsByTestId(artworksHtml, 'missing-display-shot-badge');
    expect(missingBadge).toContain('Missing display shot');
    expect(missingBadge).not.toContain('border');

    const stackHtml = renderToStaticMarkup(
      React.createElement(imageStackMod.ImageStack, {
        stack,
        selected: false,
        onSelect: () => undefined,
        onOpenLoupe: () => undefined,
      }),
    );
    expect(stackHtml).toContain('data-testid="image-thumb-missing"');
    expect(stackHtml).not.toContain('<img');

    const eventsHtml = renderToStaticMarkup(
      React.createElement(eventsViewMod.EventsView, {
        events: [eventDetail.event],
        detail: eventDetail,
        selectedShotKeys: [],
        onSelectEvent: () => undefined,
        onOpenArtwork: () => undefined,
        onSelectStack: () => undefined,
        onOpenLoupe: () => undefined,
        headingTitle: 'Events',
        headingSubtitle: 'Shows',
      }),
    );
    const [eventCard] = extractElementsByTestId(eventsHtml, 'event-work-item');
    expect(eventCard).toContain('data-testid="image-thumb-missing"');
    expect(eventCard).not.toContain('<img');

    // Interactive onError fallback on ImageThumb
    const dom = createVirtualizerDom(400, () => 200);
    let root: Root | null = null;
    try {
      root = createRoot(dom.container as unknown as Element);
      await act(async () => {
        root!.render(
          React.createElement(imageThumbMod.ImageThumb, {
            src: 'thumb://asset/broken?size=grid',
            alt: 'Broken picture',
            emptyLabel: 'No picture',
          }),
        );
      });
      const img = dom.container.querySelector('img');
      expect(img).not.toBeNull();
      await act(async () => {
        img!.dispatchEvent(new dom.win.Event('error'));
      });
      expect(dom.container.querySelector('img')).toBeNull();
      expect(dom.container.querySelector('[data-testid="image-thumb-missing"]')).not.toBeNull();
    } finally {
      if (root) {
        await act(async () => root!.unmount());
      }
      dom.cleanup();
    }
  });

  it('renders frameless Drive-only placeholders without thumb:// img tags or internal codes', () => {
    const cloudFile = makeFileRecord('f-cloud', 'shot-cloud', { isDataless: true });
    const artwork = makeArtwork('TK-70-CLOUD', 'Cloud Work', cloudFile);
    const stack = makeStack('shot-cloud', 'Cloud Shot', { previewFile: cloudFile });
    const eventDetail: EventDetail = {
      event: makeEventSummary('ev-cloud'),
      views: [],
      artworks: [{ artwork, shots: [stack] }],
      texts: [],
    };

    const htmlList = [
      renderToStaticMarkup(
        React.createElement(artworksViewMod.ArtworksView, {
          artworks: [artwork],
          detail: null,
          selectedShotKeys: [],
          onSelectArtwork: () => undefined,
          onOpenEvent: () => undefined,
          onSelectStack: () => undefined,
          onOpenLoupe: () => undefined,
          gridColumns: 4,
          onAdjustGridColumns: () => undefined,
          headingTitle: 'Artworks',
          headingSubtitle: 'Studio',
        }),
      ),
      renderToStaticMarkup(
        React.createElement(imageStackMod.ImageStack, {
          stack,
          selected: false,
          onSelect: () => undefined,
          onOpenLoupe: () => undefined,
        }),
      ),
      renderToStaticMarkup(
        React.createElement(eventsViewMod.EventsView, {
          events: [eventDetail.event],
          detail: eventDetail,
          selectedShotKeys: [],
          onSelectEvent: () => undefined,
          onOpenArtwork: () => undefined,
          onSelectStack: () => undefined,
          onOpenLoupe: () => undefined,
          headingTitle: 'Events',
          headingSubtitle: 'Shows',
        }),
      ),
    ];

    for (const html of htmlList) {
      expect(html).toContain('data-testid="image-thumb-cloud"');
      expect(html).toContain(ONLY_IN_DRIVE_LABEL);
      expect(html).toContain(ONLY_IN_DRIVE_HELP);
      expect(html).not.toContain('thumb://');
      const visibleText = html.replace(/<[^>]+>/g, ' ');
      expect(visibleText).not.toMatch(/SF_DATALESS|isDataless/);
    }
  });

  it('GalleryGrid computes 1:1 row estimates and measures rows without overlap at 2, 4, and 8 columns', async () => {
    for (const [cols, expectedColGap, expectedRowGap] of [
      [2, 24, 28],
      [4, 24, 28],
      [8, 12, 16],
    ] as const) {
      const layout = galleryGridMod.computeGalleryGridLayout(1000, cols);
      expect(layout.columns).toBe(cols);
      expect(layout.columnGap).toBe(expectedColGap);
      expect(layout.rowGap).toBe(expectedRowGap);
      expect(layout.estimatedRowHeight).toBeGreaterThan(layout.cardWidth + layout.rowGap);
    }

    const stacks = Array.from({ length: 16 }, (_, idx) =>
      makeStack(`shot-${idx}`, idx === 1 ? 'A very long title that wraps across two lines in the grid' : `Work ${idx}`),
    );

    for (const cols of [2, 4, 8] as const) {
      const layout = galleryGridMod.computeGalleryGridLayout(1000, cols);
      const rowHeightFor = (rowIndex: number) =>
        Math.ceil(layout.cardWidth) + (rowIndex === 0 ? 118 : 88) + layout.rowGap;

      const dom = createVirtualizerDom(1000, rowHeightFor);
      let root: Root | null = null;
      try {
        root = createRoot(dom.container as unknown as Element);
        await act(async () => {
          root!.render(
            React.createElement(galleryGridMod.GalleryGrid, {
              stacks,
              selectedShotKeys: [],
              onSelectStack: () => undefined,
              onOpenLoupe: () => undefined,
              headingTitle: 'Folder',
              headingSubtitle: '1970',
              gridColumns: cols,
              onAdjustGridColumns: () => undefined,
            }),
          );
        });
        await act(async () => {
          await Promise.resolve();
        });

        const rows = dom.container
          .querySelectorAll('[data-testid="gallery-grid-row"]')
          .map((row) => {
            const index = Number(row.getAttribute('data-index'));
            const transform = row.style.transform ?? '';
            const match = /translateY\(([-0-9.]+)px\)/.exec(transform);
            const top = match ? Number(match[1]) : NaN;
            return { index, top, height: rowHeightFor(index) };
          })
          .sort((a, b) => a.index - b.index);

        expect(rows.length).toBeGreaterThanOrEqual(2);
        for (const row of rows) {
          expect(Number.isFinite(row.index)).toBe(true);
          expect(Number.isFinite(row.top)).toBe(true);
        }
        for (let i = 1; i < rows.length; i += 1) {
          expect(
            rows[i].top,
            `cols=${cols} row ${rows[i].index} overlapped row ${rows[i - 1].index}`,
          ).toBeGreaterThanOrEqual(rows[i - 1].top + rows[i - 1].height);
        }
      } finally {
        if (root) {
          await act(async () => root!.unmount());
        }
        dom.cleanup();
      }
    }
  });
});
