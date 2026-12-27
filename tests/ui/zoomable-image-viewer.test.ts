import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BatchIngestDefaults, IngestCard } from '../../src/shared/types';
import {
  createDefaultBatchDefaults,
  createInitialCardDraft,
  type CardDraft,
} from '../../src/shared/ingest-draft';

const sharpTracker = vi.hoisted(() => ({
  calls: 0,
}));

const electronHandlers = vi.hoisted(() => ({
  registeredProtocol: null as ((request: Request) => Promise<Response>) | null,
}));

vi.mock('sharp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sharp')>();
  const realSharp = actual.default;
  const wrapped = Object.assign(
    (...args: Parameters<typeof realSharp>) => {
      sharpTracker.calls += 1;
      return realSharp(...args);
    },
    realSharp,
  );
  return {
    ...actual,
    default: wrapped,
  };
});

vi.mock('electron', () => ({
  protocol: {
    registerSchemesAsPrivileged: vi.fn(),
    handle: vi.fn((_scheme: string, handler: (request: Request) => Promise<Response>) => {
      electronHandlers.registeredProtocol = handler;
    }),
  },
}));

import sharp from 'sharp';
import {
  ArchiveService,
  INCOMING_PREVIEW_CACHE_MAX_ENTRIES,
} from '../../src/core/archive-service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  registerThumbProtocolHandler,
  resolveIncomingPreviewMaxEdge,
} from '../../src/electron/protocol';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface ZoomStateLike {
  scale: number;
  offsetX: number;
  offsetY: number;
}

interface Size2DLike {
  width: number;
  height: number;
}

interface Point2DLike {
  x: number;
  y: number;
}

interface ZoomableImageViewerModule {
  MIN_ZOOM_SCALE: number;
  MAX_ZOOM_SCALE: number;
  VIEW_MAX_EDGE: number;
  INITIAL_ZOOM_STATE: ZoomStateLike;
  ZoomableImageViewer: React.FC<{
    fitSrc: string;
    viewSrc: string;
    alt: string;
    naturalWidth?: number | null;
    naturalHeight?: number | null;
    resetKey?: string;
    imageTestId?: string;
    testId?: string;
    className?: string;
    onPrevShot?: () => void;
    onNextShot?: () => void;
    prevShotDisabled?: boolean;
    nextShotDisabled?: boolean;
  }>;
  incomingPreviewUrl: (rawFsPath: string, size?: 'thumb' | 'large' | 'view') => string;
  isZoomedScale: (scale: number) => boolean;
  resolveViewerImageSrc: (fitSrc: string, viewSrc: string, scale: number) => string;
  computeFittedBox: (viewport: Size2DLike, imageSize: Size2DLike | null) => Size2DLike;
  computeOneToOneScale: (viewport: Size2DLike, naturalSize: Size2DLike | null) => number;
  clampPanOffset: (
    offsetX: number,
    offsetY: number,
    scale: number,
    viewport: Size2DLike,
    imageSize: Size2DLike | null,
  ) => { offsetX: number; offsetY: number };
  zoomAboutPoint: (
    state: ZoomStateLike,
    targetScale: number,
    pointer: Point2DLike,
    viewport: Size2DLike,
    imageSize: Size2DLike | null,
  ) => ZoomStateLike;
  applyPinchWheelZoom: (
    state: ZoomStateLike,
    input: {
      ctrlKey: boolean;
      deltaY: number;
      pointer: Point2DLike;
      viewport: Size2DLike;
      imageSize: Size2DLike | null;
    },
  ) => ZoomStateLike | null;
  toggleFitAndActualSize: (
    state: ZoomStateLike,
    pointer: Point2DLike,
    viewport: Size2DLike,
    naturalSize: Size2DLike | null,
  ) => ZoomStateLike;
  panByDelta: (
    dragOrigin: { offsetX: number; offsetY: number },
    deltaX: number,
    deltaY: number,
    scale: number,
    viewport: Size2DLike,
    imageSize: Size2DLike | null,
  ) => ZoomStateLike;
  resolveZoomViewerKeyAction: (
    event: {
      key: string;
      metaKey?: boolean;
      ctrlKey?: boolean;
      altKey?: boolean;
      shiftKey?: boolean;
      target?: unknown;
    },
    scale: number,
    doc?: { activeElement?: unknown } | null,
  ) => 'in' | 'out' | 'reset' | null;
}

interface ClassifyStageModule {
  ClassifyStage: React.FC<{
    cards: readonly IngestCard[];
    drafts: Record<string, CardDraft>;
    activeCardIdx: number;
    captureType: BatchIngestDefaults['captureType'];
    masterNotice: string | null;
    showKeyMap: boolean;
    splitOpen: boolean;
    onSelect: (idx: number) => void;
    onClassify: (cardId: string, classification: 'artwork' | 'view' | 'exclude' | 'unassigned') => void;
    onPickMaster: (cardId: string, fsPath: string) => void;
    onToggleKeyMap: () => void;
    onToggleSplit: () => void;
    onCloseSplit: () => void;
    onSplit: (cardId: string, fsPaths: string[]) => void | Promise<void>;
  }>;
}

interface DescribeStageModule {
  DescribeStage: React.FC<Record<string, unknown>>;
}

type ListenerEntry = {
  fn: (event: MinimalEvent) => void;
  capture: boolean;
};

interface MinimalEvent {
  type: string;
  target: unknown;
  currentTarget: unknown;
  bubbles: boolean;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  immediatePropagationStopped: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
  stopImmediatePropagation: () => void;
  [key: string]: unknown;
}

function makeEvent(
  type: string,
  props: Record<string, unknown> = {},
): MinimalEvent {
  const ev: MinimalEvent = {
    type,
    target: null,
    currentTarget: null,
    bubbles: true,
    defaultPrevented: false,
    propagationStopped: false,
    immediatePropagationStopped: false,
    preventDefault() {
      ev.defaultPrevented = true;
    },
    stopPropagation() {
      ev.propagationStopped = true;
    },
    stopImmediatePropagation() {
      ev.propagationStopped = true;
      ev.immediatePropagationStopped = true;
    },
    ...props,
  };
  return ev;
}

function installMinimalDom(viewportWidth = 1000, viewportHeight = 800) {
  class MinimalNode {
    readonly nodeType: number;
    readonly nodeName: string;
    ownerDocument: MinimalDocument | null;
    parentNode: MinimalNode | null = null;
    childNodes: MinimalNode[] = [];
    nodeValue: string | null = null;
    private readonly _listeners = new Map<string, ListenerEntry[]>();

    constructor(nodeType: number, nodeName: string, ownerDocument: MinimalDocument | null) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.ownerDocument = ownerDocument;
    }

    addEventListener(
      type: string,
      fn: (event: MinimalEvent) => void,
      options?: boolean | { capture?: boolean },
    ): void {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const list = this._listeners.get(type) ?? [];
      list.push({ fn, capture });
      this._listeners.set(type, list);
    }

    removeEventListener(
      type: string,
      fn: (event: MinimalEvent) => void,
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

    dispatchEvent(event: MinimalEvent): boolean {
      if (!event.target) event.target = this;
      const chain: MinimalNode[] = [this];
      let cur: MinimalNode | null = this.parentNode;
      while (cur) {
        chain.unshift(cur);
        cur = cur.parentNode;
      }

      const invokePhase = (node: MinimalNode, capturePhase: boolean) => {
        const list = [...(node._listeners.get(event.type) ?? [])];
        for (const entry of list) {
          if (entry.capture !== capturePhase) continue;
          event.currentTarget = node;
          entry.fn(event);
          if (event.immediatePropagationStopped) return;
        }
      };

      for (const node of chain.slice(0, -1)) {
        if (event.propagationStopped) break;
        invokePhase(node, true);
      }
      if (!event.propagationStopped) {
        event.currentTarget = this;
        const list = [...(this._listeners.get(event.type) ?? [])];
        for (const entry of list) {
          entry.fn(event);
          if (event.immediatePropagationStopped) break;
        }
      }
      if (event.bubbles) {
        for (let i = chain.length - 2; i >= 0; i--) {
          if (event.propagationStopped) break;
          invokePhase(chain[i], false);
        }
      }
      return !event.defaultPrevented;
    }

    get firstChild(): MinimalNode | null {
      return this.childNodes[0] ?? null;
    }
    get nextSibling(): MinimalNode | null {
      if (!this.parentNode) return null;
      const i = this.parentNode.childNodes.indexOf(this);
      return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
    }
    contains(other: MinimalNode | null): boolean {
      let cur: MinimalNode | null = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    appendChild(child: MinimalNode): MinimalNode {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(child: MinimalNode, before: MinimalNode | null): MinimalNode {
      if (!before) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = this.childNodes.indexOf(before);
      child.parentNode = this;
      if (idx < 0) this.childNodes.push(child);
      else this.childNodes.splice(idx, 0, child);
      return child;
    }
    removeChild(child: MinimalNode): MinimalNode {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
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

  class MinimalElement extends MinimalNode {
    readonly tagName: string;
    readonly namespaceURI = 'http://www.w3.org/1999/xhtml';
    private readonly _attrs = new Map<string, string>();
    private readonly _capturedPointers = new Set<number>();
    isContentEditable = false;
    naturalWidth = 0;
    naturalHeight = 0;
    value = '';
    defaultValue = '';
    checked = false;
    defaultChecked = false;
    readOnly = false;
    tabIndex = 0;
    readonly style: Record<string, string> & {
      setProperty: (k: string, v: string) => void;
      removeProperty: (k: string) => void;
    };

    constructor(tag: string, ownerDocument: MinimalDocument) {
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

    setAttribute(name: string, value: string): void {
      this._attrs.set(name.toLowerCase(), String(value));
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
    get src(): string {
      return this.getAttribute('src') ?? '';
    }
    set src(v: string) {
      this.setAttribute('src', v);
    }
    get alt(): string {
      return this.getAttribute('alt') ?? '';
    }
    set alt(v: string) {
      this.setAttribute('alt', v);
    }
    get type(): string {
      return this.getAttribute('type') ?? '';
    }
    set type(v: string) {
      this.setAttribute('type', v);
    }
    get disabled(): boolean {
      return this._attrs.has('disabled');
    }
    set disabled(v: boolean) {
      if (v) this.setAttribute('disabled', '');
      else this.removeAttribute('disabled');
    }
    get draggable(): boolean {
      return this.getAttribute('draggable') !== 'false';
    }
    set draggable(v: boolean) {
      this.setAttribute('draggable', String(v));
    }
    closest(selector: string): MinimalElement | null {
      if (
        selector.includes('contenteditable') &&
        (this.isContentEditable || this.getAttribute('contenteditable') !== null)
      ) {
        return this;
      }
      let cur: MinimalNode | null = this.parentNode;
      while (cur) {
        if (cur instanceof MinimalElement) {
          if (
            selector.includes('contenteditable') &&
            (cur.isContentEditable || cur.getAttribute('contenteditable') !== null)
          ) {
            return cur;
          }
        }
        cur = cur.parentNode;
      }
      return null;
    }
    getBoundingClientRect() {
      return {
        left: 0,
        top: 0,
        right: viewportWidth,
        bottom: viewportHeight,
        width: viewportWidth,
        height: viewportHeight,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      };
    }
    setPointerCapture(pointerId: number): void {
      this._capturedPointers.add(pointerId);
    }
    releasePointerCapture(pointerId: number): void {
      this._capturedPointers.delete(pointerId);
    }
    hasPointerCapture(pointerId: number): boolean {
      return this._capturedPointers.has(pointerId);
    }
    attachEvent(): void {}
    detachEvent(): void {}
    focus(): void {
      if (this.ownerDocument) {
        this.ownerDocument.activeElement = this;
      }
    }
    blur(): void {
      if (this.ownerDocument && this.ownerDocument.activeElement === this) {
        this.ownerDocument.activeElement = this.ownerDocument.body;
      }
    }
    querySelectorAll(selector: string): MinimalElement[] {
      const out: MinimalElement[] = [];
      const attrMatch = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/);
      const visit = (node: MinimalNode): void => {
        for (const child of node.childNodes) {
          if (child instanceof MinimalElement) {
            const matches = attrMatch
              ? child.getAttribute(attrMatch[1]) === attrMatch[2]
              : child.tagName.toLowerCase() === selector.toLowerCase();
            if (matches) out.push(child);
            visit(child);
          }
        }
      };
      visit(this);
      return out;
    }
    querySelector(selector: string): MinimalElement | null {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  class MinimalIFrameElement extends MinimalElement {}

  class MinimalWindow {
    readonly document: MinimalDocument;
    readonly Node = MinimalNode;
    readonly Element = MinimalElement;
    readonly HTMLElement = MinimalElement;
    readonly HTMLInputElement = MinimalElement;
    readonly HTMLIFrameElement = MinimalIFrameElement;
    private readonly _listeners = new Map<string, ListenerEntry[]>();

    constructor(doc: MinimalDocument) {
      this.document = doc;
    }

    addEventListener(
      type: string,
      fn: (event: MinimalEvent) => void,
      options?: boolean | { capture?: boolean },
    ): void {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const list = this._listeners.get(type) ?? [];
      list.push({ fn, capture });
      this._listeners.set(type, list);
    }

    removeEventListener(
      type: string,
      fn: (event: MinimalEvent) => void,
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

    dispatchEvent(event: MinimalEvent): boolean {
      const list = [...(this._listeners.get(event.type) ?? [])];
      for (const entry of list) {
        event.currentTarget = this;
        entry.fn(event);
        if (event.immediatePropagationStopped) break;
      }
      return !event.defaultPrevented;
    }
  }

  class MinimalDocument extends MinimalNode {
    readonly documentElement: MinimalElement;
    readonly body: MinimalElement;
    activeElement: MinimalElement;
    readonly defaultView: MinimalWindow;
    oninput: unknown = null;

    constructor() {
      super(9, '#document', null);
      this.ownerDocument = this;
      this.documentElement = new MinimalElement('html', this);
      this.body = new MinimalElement('body', this);
      this.documentElement.appendChild(this.body);
      this.activeElement = this.body;
      this.defaultView = new MinimalWindow(this);
    }
    createElement(tag: string): MinimalElement {
      return new MinimalElement(tag, this);
    }
    createElementNS(_ns: string, tag: string): MinimalElement {
      return new MinimalElement(tag, this);
    }
    createTextNode(text: string): MinimalNode {
      const n = new MinimalNode(3, '#text', this);
      n.nodeValue = String(text);
      return n;
    }
    createComment(text: string): MinimalNode {
      const n = new MinimalNode(8, '#comment', this);
      n.nodeValue = String(text);
      return n;
    }
    createDocumentFragment(): MinimalNode {
      return new MinimalNode(11, '#document-fragment', this);
    }
  }

  const doc = new MinimalDocument();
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
    'HTMLIFrameElement',
    'IS_REACT_ACT_ENVIRONMENT',
  ] as const;
  const saved = new Map<string, { had: boolean; value: unknown }>();
  for (const key of keys) {
    saved.set(key, { had: Object.prototype.hasOwnProperty.call(g, key), value: g[key] });
  }
  g.window = doc.defaultView;
  g.document = doc;
  g.Node = MinimalNode;
  g.Element = MinimalElement;
  g.HTMLElement = MinimalElement;
  g.HTMLInputElement = MinimalElement;
  g.HTMLIFrameElement = MinimalIFrameElement;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  return {
    doc,
    win: doc.defaultView,
    container,
    cleanup() {
      for (const key of keys) {
        const prev = saved.get(key);
        if (prev?.had) g[key] = prev.value;
        else delete g[key];
      }
    },
  };
}

function makeTestCard(overrides?: {
  cardId?: string;
  baseName?: string;
  filePath?: string;
  previewFsPath?: string | null;
  seq?: number;
}): IngestCard {
  const cardId = overrides?.cardId ?? 'card-1';
  const baseName = overrides?.baseName ?? 'DSC_0001';
  const filePath = overrides?.filePath ?? '/tmp/delivery/DSC_0001.tif';
  const previewFsPath =
    overrides && 'previewFsPath' in overrides ? (overrides.previewFsPath ?? null) : filePath;
  const seq = overrides?.seq ?? 1;
  return {
    cardId,
    baseName,
    seq,
    seriesTemplate: baseName,
    files: [
      {
        rawFsPath: filePath,
        fileNameNfc: path.basename(filePath),
        extension: path.extname(filePath) || '.tif',
        imageRole: 'master',
        mediaFamily: 'raster',
        pixelWidth: 4000,
        pixelHeight: 3000,
        stSize: 48_000_000,
        isDataless: false,
        verdict: 'verified',
        qualityHint: 'high',
        reducedCopy: false,
        variantLabel: null,
        flags: [],
      },
    ],
    previewFsPath,
    hasJpeg: false,
    hasDerivative: false,
    hasMaster: true,
    hasRaw: false,
    flags: [],
  };
}

function makeDescribeStageProps(
  cards: readonly IngestCard[],
  activeCardIdx: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const batchDefaults = createDefaultBatchDefaults();
  const activeDraft: CardDraft = {
    ...createInitialCardDraft(batchDefaults),
    classification: 'artwork',
    shotVariant: 'wall',
  };
  return {
    cards,
    activeCardIdx,
    activeCard: cards[activeCardIdx],
    activeDraft,
    batchDefaults,
    allCandidates: [],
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
    sessionWorks: [],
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
    patchActiveDraft: () => {},
    flushNow: () => {},
    recordSessionValue: () => {},
    handleAcceptTitleCandidate: () => {},
    handleCreateOrLinkTitle: () => {},
    onNextShot: () => {},
    nextShotDisabled: false,
    ...overrides,
  };
}

describe('S4-07: ZoomableImageViewer, protocol size=view, ClassifyStage, and incoming preview cache', () => {
  let server: ViteDevServer;
  let viewerMod: ZoomableImageViewerModule;
  let classifyMod: ClassifyStageModule;
  let describeMod: DescribeStageModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    viewerMod = (await server.ssrLoadModule(
      '/src/renderer/components/ZoomableImageViewer.tsx',
    )) as ZoomableImageViewerModule;
    classifyMod = (await server.ssrLoadModule(
      '/src/renderer/components/ingest/ClassifyStage.tsx',
    )) as ClassifyStageModule;
    describeMod = (await server.ssrLoadModule(
      '/src/renderer/components/ingest/DescribeStage.tsx',
    )) as DescribeStageModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  it('protocol resolves size=view to 2400, size=large to 1200, and unknown/default to 420', async () => {
    expect(resolveIncomingPreviewMaxEdge('view')).toBe(2400);
    expect(resolveIncomingPreviewMaxEdge('large')).toBe(1200);
    expect(resolveIncomingPreviewMaxEdge(null)).toBe(420);
    expect(resolveIncomingPreviewMaxEdge('bogus')).toBe(420);

    const calls: Array<{ rawFsPath: string; maxEdge: number | undefined }> = [];
    const fakeArchiveService = {
      getIncomingPreview: vi.fn(async (rawFsPath: string, maxEdge?: number) => {
        calls.push({ rawFsPath, maxEdge });
        return {
          status: 'ready' as const,
          buffer: Buffer.from([0xff, 0xd8, 0xff]),
          mimeType: 'image/jpeg' as const,
        };
      }),
    };

    registerThumbProtocolHandler(fakeArchiveService as unknown as ArchiveService);
    const handler = electronHandlers.registeredProtocol;
    expect(handler).toBeTypeOf('function');

    await handler!(new Request('thumb://incoming?path=%2Ftmp%2Fa.jpg&size=view'));
    await handler!(new Request('thumb://incoming?path=%2Ftmp%2Fa.jpg&size=large'));
    await handler!(new Request('thumb://incoming?path=%2Ftmp%2Fa.jpg'));
    await handler!(new Request('thumb://incoming?path=%2Ftmp%2Fa.jpg&size=unknown-value'));

    expect(calls).toEqual([
      { rawFsPath: '/tmp/a.jpg', maxEdge: 2400 },
      { rawFsPath: '/tmp/a.jpg', maxEdge: 1200 },
      { rawFsPath: '/tmp/a.jpg', maxEdge: 420 },
      { rawFsPath: '/tmp/a.jpg', maxEdge: 420 },
    ]);
  });

  it('ClassifyStage renders size=large for fit, full-container object-contain, zoom controls, and no scale(1.6)', () => {
    const card = makeTestCard();
    const drafts: Record<string, CardDraft> = {
      [card.cardId]: {
        ...createDefaultBatchDefaults(),
        classification: 'unassigned',
        title: '',
        secondTitle: '',
        year: '',
        medium: '',
        dimensions: '',
        edition: '',
        artworkType: '',
        shotVariant: '',
        shotLabel: '',
        notes: '',
        cardBranch: 'artwork',
        viewKind: '',
        viewTitle: '',
        viewDepictedArtworks: [],
      } as unknown as CardDraft,
    };

    const html = renderToStaticMarkup(
      React.createElement(classifyMod.ClassifyStage, {
        cards: [card],
        drafts,
        activeCardIdx: 0,
        captureType: 'studio',
        masterNotice: null,
        showKeyMap: false,
        splitOpen: false,
        onSelect: () => {},
        onClassify: () => {},
        onPickMaster: () => {},
        onToggleKeyMap: () => {},
        onToggleSplit: () => {},
        onCloseSplit: () => {},
        onSplit: () => {},
      }),
    );

    const encodedPath = encodeURIComponent('/tmp/delivery/DSC_0001.tif');
    expect(html).toContain(`data-testid="classify-photo"`);
    expect(html).toContain(`thumb://incoming?path=${encodedPath}&amp;size=large`);
    expect(html).not.toContain(`src="thumb://incoming?path=${encodedPath}"`);
    expect(html).toContain('object-contain');
    expect(html).not.toContain('scale(1.6)');
    expect(html).toContain('data-testid="zoom-out"');
    expect(html).toContain('data-testid="zoom-fit-toggle"');
    expect(html).toContain('data-testid="zoom-in"');
    expect(html).toContain('data-testid="viewer-prev-shot"');
    expect(html).toContain('data-testid="viewer-next-shot"');
    expect(html).toMatch(/<button[^>]*data-testid="viewer-prev-shot"[^>]*disabled/);
    expect(html).toMatch(/<button[^>]*data-testid="viewer-next-shot"[^>]*disabled/);
  });

  it('renders hover prev/next arrows with accessible names, disables at ends, and ignores clicks while dragging', async () => {
    const fitUrl = viewerMod.incomingPreviewUrl('/tmp/shot.tif', 'large');
    const viewUrl = viewerMod.incomingPreviewUrl('/tmp/shot.tif', 'view');

    const bareHtml = renderToStaticMarkup(
      React.createElement(viewerMod.ZoomableImageViewer, {
        fitSrc: fitUrl,
        viewSrc: viewUrl,
        alt: 'Shot 1',
      }),
    );
    expect(bareHtml).not.toContain('data-testid="viewer-prev-shot"');
    expect(bareHtml).not.toContain('data-testid="viewer-next-shot"');

    const navHtml = renderToStaticMarkup(
      React.createElement(viewerMod.ZoomableImageViewer, {
        fitSrc: fitUrl,
        viewSrc: viewUrl,
        alt: 'Shot 1',
        onPrevShot: () => {},
        onNextShot: () => {},
        prevShotDisabled: true,
        nextShotDisabled: false,
      }),
    );
    expect(navHtml).toContain('group relative');
    const prevTag = navHtml.match(/<button[^>]*data-testid="viewer-prev-shot"[^>]*>/)?.[0] ?? '';
    const nextTag = navHtml.match(/<button[^>]*data-testid="viewer-next-shot"[^>]*>/)?.[0] ?? '';
    expect(prevTag).toContain('aria-label="Previous shot"');
    expect(prevTag).toContain('opacity-0');
    expect(prevTag).toContain('group-hover:opacity-35');
    expect(prevTag).toMatch(/\sdisabled(?:="")?(?=\s|>)/);
    expect(nextTag).toContain('aria-label="Next shot"');
    expect(nextTag).toContain('opacity-0');
    expect(nextTag).toContain('group-hover:opacity-100');
    expect(nextTag).toContain('focus-visible:opacity-100');
    expect(nextTag).not.toMatch(/\sdisabled(?:="")?(?=\s|>)/);

    const env = installMinimalDom(1000, 800);
    const root = createRoot(env.container as unknown as Element);
    let prevCalls = 0;
    let nextCalls = 0;
    const renderViewer = (overrides: { prevShotDisabled?: boolean; nextShotDisabled?: boolean }) =>
      React.createElement(viewerMod.ZoomableImageViewer, {
        fitSrc: fitUrl,
        viewSrc: viewUrl,
        alt: 'Shot 1',
        naturalWidth: 4000,
        naturalHeight: 3000,
        onPrevShot: () => {
          prevCalls += 1;
        },
        onNextShot: () => {
          nextCalls += 1;
        },
        prevShotDisabled: overrides.prevShotDisabled ?? false,
        nextShotDisabled: overrides.nextShotDisabled ?? false,
      });

    try {
      await act(async () => {
        root.render(renderViewer({ prevShotDisabled: false, nextShotDisabled: false }));
      });
      const viewerEl = env.container.querySelector('[data-testid="zoomable-image-viewer"]')!;
      const prevBtn = env.container.querySelector('[data-testid="viewer-prev-shot"]')!;
      const nextBtn = env.container.querySelector('[data-testid="viewer-next-shot"]')!;
      expect(viewerEl.getAttribute('data-hovered')).toBe('false');
      expect(prevBtn.getAttribute('data-visible')).toBe('false');
      expect(nextBtn.getAttribute('data-visible')).toBe('false');

      await act(async () => {
        nextBtn.dispatchEvent(makeEvent('click'));
        prevBtn.dispatchEvent(makeEvent('click'));
      });
      expect(nextCalls).toBe(1);
      expect(prevCalls).toBe(1);

      await act(async () => {
        root.render(renderViewer({ prevShotDisabled: true, nextShotDisabled: true }));
      });
      await act(async () => {
        nextBtn.dispatchEvent(makeEvent('click'));
        prevBtn.dispatchEvent(makeEvent('click'));
      });
      expect(nextCalls).toBe(1);
      expect(prevCalls).toBe(1);

      await act(async () => {
        root.render(renderViewer({ prevShotDisabled: false, nextShotDisabled: false }));
        viewerEl.dispatchEvent(
          makeEvent('wheel', { ctrlKey: true, deltaY: -80, clientX: 500, clientY: 400 }),
        );
      });
      await act(async () => {
        viewerEl.dispatchEvent(
          makeEvent('pointerdown', { button: 0, pointerId: 1, clientX: 500, clientY: 400 }),
        );
      });
      expect(nextBtn.getAttribute('data-visible')).toBe('false');
      await act(async () => {
        nextBtn.dispatchEvent(makeEvent('click'));
      });
      expect(nextCalls).toBe(1);

      await act(async () => {
        viewerEl.dispatchEvent(makeEvent('pointerup', { pointerId: 1, clientX: 500, clientY: 400 }));
      });
      await act(async () => {
        nextBtn.dispatchEvent(makeEvent('click'));
      });
      expect(nextCalls).toBe(2);
    } finally {
      await act(async () => {
        root.unmount();
      });
      env.cleanup();
    }
  });

  it('viewer swaps size=large -> size=view when zoomed, supports pointer-centered pinch, double-click, drag clamping, Esc, and input focus guard', async () => {
    const fitUrl = viewerMod.incomingPreviewUrl('/tmp/shot.tif', 'large');
    const viewUrl = viewerMod.incomingPreviewUrl('/tmp/shot.tif', 'view');
    expect(fitUrl).toContain('size=large');
    expect(viewUrl).toContain('size=view');
    expect(viewerMod.resolveViewerImageSrc(fitUrl, viewUrl, 1)).toBe(fitUrl);
    expect(viewerMod.resolveViewerImageSrc(fitUrl, viewUrl, 1.5)).toBe(viewUrl);

    const env = installMinimalDom(1000, 800);
    const root = createRoot(env.container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          React.createElement(viewerMod.ZoomableImageViewer, {
            fitSrc: fitUrl,
            viewSrc: viewUrl,
            alt: 'Shot 1',
            naturalWidth: 4000,
            naturalHeight: 3000,
            imageTestId: 'classify-photo',
          }),
        );
      });

      const viewerEl = env.container.querySelector('[data-testid="zoomable-image-viewer"]')!;
      const imgEl = env.container.querySelector('[data-testid="classify-photo"]')!;
      const stageEl = env.container.querySelector('[data-testid="zoomable-image-stage"]')!;

      // Initial fit state uses size=large
      expect(viewerEl.getAttribute('data-zoomed')).toBe('false');
      expect(imgEl.getAttribute('src')).toBe(fitUrl);

      // Esc at fit must NOT be swallowed
      const idleEsc = makeEvent('keydown', { key: 'Escape', target: env.doc.body });
      await act(async () => {
        env.win.dispatchEvent(idleEsc);
      });
      expect(idleEsc.defaultPrevented).toBe(false);
      expect(idleEsc.propagationStopped).toBe(false);

      // Non-pinch wheel (ctrlKey: false) must do nothing
      const plainWheel = makeEvent('wheel', { ctrlKey: false, deltaY: -80, clientX: 750, clientY: 400 });
      await act(async () => {
        viewerEl.dispatchEvent(plainWheel);
      });
      expect(plainWheel.defaultPrevented).toBe(false);
      expect(viewerEl.getAttribute('data-zoomed')).toBe('false');

      // Pinch zoom (wheel + ctrlKey: true) at right-hand pointer (750, 400) zooms about pointer & swaps to size=view
      const pinchWheel = makeEvent('wheel', { ctrlKey: true, deltaY: -80, clientX: 750, clientY: 400 });
      await act(async () => {
        viewerEl.dispatchEvent(pinchWheel);
      });
      expect(pinchWheel.defaultPrevented).toBe(true);
      expect(viewerEl.getAttribute('data-zoomed')).toBe('true');
      expect(Number(viewerEl.getAttribute('data-zoom-scale'))).toBeGreaterThan(1);
      expect(imgEl.getAttribute('src')).toBe(viewUrl);
      // Right-of-center zoom shifts stage left (negative translateX) to keep point under cursor fixed
      const transformAfterPinch = stageEl.style.transform;
      const translateMatch = transformAfterPinch.match(/translate3d\(([^p]+)px,\s*([^p]+)px/);
      expect(translateMatch).not.toBeNull();
      expect(Number(translateMatch![1])).toBeLessThan(0);

      // Keyboard shortcuts must be ignored while a text input has focus
      const textInput = env.doc.createElement('input');
      textInput.setAttribute('type', 'text');
      env.doc.activeElement = textInput;

      const escInInput = makeEvent('keydown', { key: 'Escape', target: textInput });
      const plusInInput = makeEvent('keydown', { key: '+', target: textInput });
      const scaleBeforeInputKey = viewerEl.getAttribute('data-zoom-scale');
      await act(async () => {
        env.win.dispatchEvent(escInInput);
        env.win.dispatchEvent(plusInInput);
      });
      expect(escInInput.defaultPrevented).toBe(false);
      expect(plusInInput.defaultPrevented).toBe(false);
      expect(viewerEl.getAttribute('data-zoom-scale')).toBe(scaleBeforeInputKey);
      expect(viewerEl.getAttribute('data-zoomed')).toBe('true');

      // Restore non-editable focus; Esc now resets zoom and restores size=large
      env.doc.activeElement = env.doc.body;
      const zoomEsc = makeEvent('keydown', { key: 'Escape', target: env.doc.body });
      await act(async () => {
        env.win.dispatchEvent(zoomEsc);
      });
      expect(zoomEsc.defaultPrevented).toBe(true);
      expect(zoomEsc.propagationStopped).toBe(true);
      expect(viewerEl.getAttribute('data-zoomed')).toBe('false');
      expect(Number(viewerEl.getAttribute('data-zoom-scale'))).toBe(1);
      expect(imgEl.getAttribute('src')).toBe(fitUrl);

      // Double-click toggles fit -> 100% (viewSrc), and a second double-click returns to fit
      await act(async () => {
        viewerEl.dispatchEvent(makeEvent('dblclick', { clientX: 500, clientY: 400 }));
      });
      expect(viewerEl.getAttribute('data-zoomed')).toBe('true');
      expect(imgEl.getAttribute('src')).toBe(viewUrl);
      const zoomedScale = Number(viewerEl.getAttribute('data-zoom-scale'));
      expect(zoomedScale).toBeGreaterThan(1);

      // Drag to pan while zoomed, and verify offset clamps at boundary
      await act(async () => {
        viewerEl.dispatchEvent(
          makeEvent('pointerdown', { button: 0, pointerId: 1, clientX: 500, clientY: 400 }),
        );
      });
      await act(async () => {
        viewerEl.dispatchEvent(
          makeEvent('pointermove', { pointerId: 1, clientX: 5000, clientY: 5000 }),
        );
      });
      await act(async () => {
        viewerEl.dispatchEvent(makeEvent('pointerup', { pointerId: 1, clientX: 5000, clientY: 5000 }));
      });
      const clampedMatch = stageEl.style.transform.match(/translate3d\(([^p]+)px,\s*([^p]+)px/);
      expect(clampedMatch).not.toBeNull();
      const maxExpected = viewerMod.clampPanOffset(
        5000,
        5000,
        zoomedScale,
        { width: 1000, height: 800 },
        { width: 4000, height: 3000 },
      );
      expect(Number(clampedMatch![1])).toBeCloseTo(maxExpected.offsetX, 4);
      expect(Number(clampedMatch![2])).toBeCloseTo(maxExpected.offsetY, 4);

      // Second double-click resets to fit
      await act(async () => {
        viewerEl.dispatchEvent(makeEvent('dblclick', { clientX: 500, clientY: 400 }));
      });
      expect(viewerEl.getAttribute('data-zoomed')).toBe('false');
      expect(imgEl.getAttribute('src')).toBe(fitUrl);
    } finally {
      await act(async () => {
        root.unmount();
      });
      env.cleanup();
    }
  });

  it('pure zoom/pan/key helpers satisfy pointer anchor, clamping, 100% toggle, and editable guard', () => {
    const viewport = { width: 1000, height: 800 };
    const natural = { width: 4000, height: 3000 };

    // Pinch at (750, 400) keeps screen point invariant:
    // screenPoint = center + offset + (pLocal) * scale -> (dx - offset) / scale stays constant
    const zoomed = viewerMod.applyPinchWheelZoom(viewerMod.INITIAL_ZOOM_STATE, {
      ctrlKey: true,
      deltaY: -100,
      pointer: { x: 750, y: 400 },
      viewport,
      imageSize: natural,
    });
    expect(zoomed).not.toBeNull();
    expect(zoomed!.scale).toBeGreaterThan(1);
    const dx = 750 - viewport.width / 2;
    expect(zoomed!.offsetX).toBeCloseTo(dx - dx * zoomed!.scale, 3);

    // Double-click toggle fit <-> 100%
    const oneToOne = viewerMod.toggleFitAndActualSize(
      viewerMod.INITIAL_ZOOM_STATE,
      { x: 500, y: 400 },
      viewport,
      natural,
    );
    expect(oneToOne.scale).toBeCloseTo(2.4, 3); // 2400x1800 view image fitted into 1000x800 (1000x750) -> 2400/1000 = 2.4
    const backToFit = viewerMod.toggleFitAndActualSize(oneToOne, { x: 500, y: 400 }, viewport, natural);
    expect(backToFit).toEqual(viewerMod.INITIAL_ZOOM_STATE);

    // Drag pan clamps within fitted bounds
    const panned = viewerMod.panByDelta(
      { offsetX: 0, offsetY: 0 },
      9999,
      -9999,
      2,
      viewport,
      natural,
    );
    // fitted box for 4:3 inside 1000x800 is 1000x750 -> at 2x: maxX = (2000-1000)/2 = 500, maxY = (1500-800)/2 = 350
    expect(panned.offsetX).toBeCloseTo(500, 4);
    expect(panned.offsetY).toBeCloseTo(-350, 4);

    // Key action guards
    expect(
      viewerMod.resolveZoomViewerKeyAction({ key: 'Escape', target: { tagName: 'DIV' } }, 1),
    ).toBeNull();
    expect(
      viewerMod.resolveZoomViewerKeyAction({ key: 'Escape', target: { tagName: 'DIV' } }, 2),
    ).toBe('reset');
    expect(
      viewerMod.resolveZoomViewerKeyAction({ key: '+', target: { tagName: 'TEXTAREA' } }, 1),
    ).toBeNull();
    expect(
      viewerMod.resolveZoomViewerKeyAction({ key: '=', metaKey: true, target: { tagName: 'DIV' } }, 1),
    ).toBeNull();
  });

  it('getIncomingPreview caches by (path, mtime, size, edge) with bounded 24-entry LRU and raises clamp to 2400', async () => {
    const tmpRoot = createTempDir('teka-preview-cache-');
    const incomingDir = path.join(tmpRoot, 'incoming');
    const cacheDir = path.join(tmpRoot, 'cache');
    fs.mkdirSync(incomingDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });

    const bigPath = path.join(incomingDir, 'large-master.jpg');
    const bigBuf = await makeJpegBuffer(2600, 1800, { r: 140, g: 90, b: 70 });
    fs.writeFileSync(bigPath, bigBuf);

    const tinyBuf = await makeJpegBuffer(20, 20, { r: 60, g: 120, b: 90 });
    const lruPaths: string[] = [];
    for (let i = 0; i < INCOMING_PREVIEW_CACHE_MAX_ENTRIES + 1; i++) {
      const p = path.join(incomingDir, `lru-${String(i).padStart(2, '0')}.jpg`);
      fs.writeFileSync(p, tinyBuf);
      lruPaths.push(p);
    }

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform);

    try {
      await svc.scanIncomingFolder(incomingDir);

      // 1. Two identical calls at edge=2400 decode once and produce a 2400 px preview
      sharpTracker.calls = 0;
      const first = await svc.getIncomingPreview(bigPath, 2400);
      const second = await svc.getIncomingPreview(bigPath, 2400);

      expect(first.status).toBe('ready');
      expect(second.status).toBe('ready');
      expect(sharpTracker.calls).toBe(1);
      if (first.status === 'ready') {
        const meta = await sharp(first.buffer).metadata();
        expect(meta.width).toBe(2400);
      }

      // 2. Changing mtimeMs invalidates the cache entry and re-decodes
      const currentStat = fs.statSync(bigPath);
      const bumpedMtime = new Date(currentStat.mtimeMs + 5000);
      fs.utimesSync(bigPath, bumpedMtime, bumpedMtime);

      sharpTracker.calls = 0;
      const afterMtimeChange = await svc.getIncomingPreview(bigPath, 2400);
      expect(afterMtimeChange.status).toBe('ready');
      expect(sharpTracker.calls).toBe(1);

      // 3. Bounded LRU (24 entries): warm 0..23, touch 0 (hit), insert 24 (evicts 1)
      expect(INCOMING_PREVIEW_CACHE_MAX_ENTRIES).toBe(24);
      sharpTracker.calls = 0;
      for (let i = 0; i < INCOMING_PREVIEW_CACHE_MAX_ENTRIES; i++) {
        const res = await svc.getIncomingPreview(lruPaths[i], 420);
        expect(res.status).toBe('ready');
      }
      expect(sharpTracker.calls).toBe(INCOMING_PREVIEW_CACHE_MAX_ENTRIES);

      // Touch entry 0 -> promotes it to MRU without calling sharp
      sharpTracker.calls = 0;
      await svc.getIncomingPreview(lruPaths[0], 420);
      expect(sharpTracker.calls).toBe(0);

      // Insert entry 24 -> evicts entry 1 (now the LRU entry)
      sharpTracker.calls = 0;
      await svc.getIncomingPreview(lruPaths[INCOMING_PREVIEW_CACHE_MAX_ENTRIES], 420);
      expect(sharpTracker.calls).toBe(1);

      // Entry 0 is still cached (0 calls), entry 1 was evicted (1 call)
      sharpTracker.calls = 0;
      await svc.getIncomingPreview(lruPaths[0], 420);
      expect(sharpTracker.calls).toBe(0);

      await svc.getIncomingPreview(lruPaths[1], 420);
      expect(sharpTracker.calls).toBe(1);
    } finally {
      await svc.close();
      cleanupTempDir(tmpRoot);
    }
  });

  describe('S4-08: DescribeStage uses ZoomableImageViewer, resets zoom per shot, and yields keyboard to fields', () => {
    it('DescribeStage renders ZoomableImageViewer with fitSrc size=large, viewSrc size=view, and empty-state fallback', async () => {
      const card = makeTestCard();
      const fitUrl = viewerMod.incomingPreviewUrl(card.previewFsPath!, 'large');
      const viewUrl = viewerMod.incomingPreviewUrl(card.previewFsPath!, 'view');

      const env = installMinimalDom(1000, 800);
      const root = createRoot(env.container as unknown as Element);

      try {
        await act(async () => {
          root.render(
            React.createElement(
              describeMod.DescribeStage,
              makeDescribeStageProps([card], 0),
            ),
          );
        });

        const previewPane = env.container.querySelector('[data-testid="ingest-preview-pane"]')!;
        expect(previewPane).not.toBeNull();
        const viewerEl = previewPane.querySelector('[data-testid="zoomable-image-viewer"]')!;
        const stageEl = previewPane.querySelector('[data-testid="zoomable-image-stage"]')!;
        const imgEl = previewPane.querySelector('[data-testid="describe-photo"]')!;
        expect(viewerEl).not.toBeNull();
        expect(stageEl).not.toBeNull();
        expect(imgEl).not.toBeNull();
        expect(previewPane.querySelector('[data-testid="zoom-controls"]')).not.toBeNull();
        expect(previewPane.querySelector('[data-testid="zoom-in"]')).not.toBeNull();
        expect(previewPane.querySelector('[data-testid="zoom-out"]')).not.toBeNull();
        expect(previewPane.querySelector('[data-testid="zoom-fit-toggle"]')).not.toBeNull();
        expect(previewPane.querySelector('[data-testid="viewer-prev-shot"]')).not.toBeNull();
        expect(previewPane.querySelector('[data-testid="viewer-next-shot"]')).not.toBeNull();
        expect(env.container.querySelector('[data-testid="ingest-next-shot"]')).toBeNull();

        expect(viewerEl.getAttribute('data-zoomed')).toBe('false');
        expect(stageEl.style.transform).toBe('none');
        expect(imgEl.getAttribute('src')).toBe(fitUrl);

        await act(async () => {
          env.win.dispatchEvent(makeEvent('keydown', { key: '+', target: env.doc.body }));
        });
        expect(viewerEl.getAttribute('data-zoomed')).toBe('true');
        expect(imgEl.getAttribute('src')).toBe(viewUrl);
      } finally {
        await act(async () => {
          root.unmount();
        });
        env.cleanup();
      }

      const emptyCard = makeTestCard({ previewFsPath: null });
      const emptyHtml = renderToStaticMarkup(
        React.createElement(
          describeMod.DescribeStage,
          makeDescribeStageProps([emptyCard], 0),
        ),
      );
      expect(emptyHtml).toContain(emptyCard.baseName);
      expect(emptyHtml).not.toContain('data-testid="zoomable-image-viewer"');
      expect(emptyHtml).not.toContain('data-testid="describe-photo"');
    });

    it('changing the active shot in DescribeStage resets zoom back to fit', async () => {
      const card1 = makeTestCard({
        cardId: 'card-1',
        baseName: 'DSC_0001',
        filePath: '/tmp/delivery/DSC_0001.tif',
        seq: 1,
      });
      const card2 = makeTestCard({
        cardId: 'card-2',
        baseName: 'DSC_0002',
        filePath: '/tmp/delivery/DSC_0002.tif',
        seq: 2,
      });
      const card2FitUrl = viewerMod.incomingPreviewUrl(card2.previewFsPath!, 'large');

      const env = installMinimalDom(1000, 800);
      const root = createRoot(env.container as unknown as Element);

      try {
        await act(async () => {
          root.render(
            React.createElement(
              describeMod.DescribeStage,
              makeDescribeStageProps([card1, card2], 0),
            ),
          );
        });

        const viewerEl = env.container.querySelector('[data-testid="zoomable-image-viewer"]')!;
        const stageEl = env.container.querySelector('[data-testid="zoomable-image-stage"]')!;
        const imgEl = env.container.querySelector('[data-testid="describe-photo"]')!;

        await act(async () => {
          viewerEl.dispatchEvent(
            makeEvent('wheel', { ctrlKey: true, deltaY: -80, clientX: 750, clientY: 400 }),
          );
        });
        expect(viewerEl.getAttribute('data-zoomed')).toBe('true');
        expect(Number(viewerEl.getAttribute('data-zoom-scale'))).toBeGreaterThan(1);
        expect(stageEl.style.transform).toContain('translate3d(');
        expect(stageEl.style.transform).toContain('scale(');

        await act(async () => {
          root.render(
            React.createElement(
              describeMod.DescribeStage,
              makeDescribeStageProps([card1, card2], 1),
            ),
          );
        });

        expect(viewerEl.getAttribute('data-zoomed')).toBe('false');
        expect(Number(viewerEl.getAttribute('data-zoom-scale'))).toBe(1);
        expect(stageEl.style.transform).toBe('none');
        expect(imgEl.getAttribute('src')).toBe(card2FitUrl);
      } finally {
        await act(async () => {
          root.unmount();
        });
        env.cleanup();
      }
    });

    it('Describe field focus blocks Esc and +/- zoom shortcuts; blurring restores them', async () => {
      const card = makeTestCard();
      const fitUrl = viewerMod.incomingPreviewUrl(card.previewFsPath!, 'large');
      const viewUrl = viewerMod.incomingPreviewUrl(card.previewFsPath!, 'view');

      const env = installMinimalDom(1000, 800);
      const root = createRoot(env.container as unknown as Element);

      try {
        await act(async () => {
          root.render(
            React.createElement(
              describeMod.DescribeStage,
              makeDescribeStageProps([card], 0),
            ),
          );
        });

        const viewerEl = env.container.querySelector('[data-testid="zoomable-image-viewer"]')!;
        const stageEl = env.container.querySelector('[data-testid="zoomable-image-stage"]')!;
        const imgEl = env.container.querySelector('[data-testid="describe-photo"]')!;
        const yearInput = env.container.querySelector('[data-testid="ingest-year-input"]')!;
        const titleInput = env.container.querySelector('[data-testid="ingest-title-input"]')!;
        expect(yearInput).not.toBeNull();
        expect(titleInput).not.toBeNull();

        // Zoom in while focus is outside fields
        await act(async () => {
          env.win.dispatchEvent(makeEvent('keydown', { key: '+', target: env.doc.body }));
        });
        expect(viewerEl.getAttribute('data-zoomed')).toBe('true');
        expect(Number(viewerEl.getAttribute('data-zoom-scale'))).toBeGreaterThan(1);
        expect(imgEl.getAttribute('src')).toBe(viewUrl);
        const scaleBefore = viewerEl.getAttribute('data-zoom-scale')!;

        // Focus Describe year input -> Esc, +, -, − must not touch zoom
        (yearInput as unknown as { focus: () => void }).focus();
        for (const key of ['+', '-', '−', 'Escape']) {
          const ev = makeEvent('keydown', { key, target: yearInput });
          await act(async () => {
            env.win.dispatchEvent(ev);
          });
          expect(ev.defaultPrevented).toBe(false);
          expect(viewerEl.getAttribute('data-zoom-scale')).toBe(scaleBefore);
          expect(viewerEl.getAttribute('data-zoomed')).toBe('true');
        }

        // Focus Describe title combobox input -> Esc and + must not touch zoom
        (titleInput as unknown as { focus: () => void }).focus();
        for (const key of ['+', '−', 'Escape']) {
          const ev = makeEvent('keydown', { key, target: titleInput });
          await act(async () => {
            env.win.dispatchEvent(ev);
          });
          expect(ev.defaultPrevented).toBe(false);
          expect(viewerEl.getAttribute('data-zoom-scale')).toBe(scaleBefore);
          expect(viewerEl.getAttribute('data-zoomed')).toBe('true');
        }

        // Blur back to body -> + zooms in, − zooms out, Escape resets to fit
        (titleInput as unknown as { blur: () => void }).blur();
        expect(env.doc.activeElement).toBe(env.doc.body);

        await act(async () => {
          env.win.dispatchEvent(makeEvent('keydown', { key: '+', target: env.doc.body }));
        });
        const scaleAfterPlus = Number(viewerEl.getAttribute('data-zoom-scale'));
        expect(scaleAfterPlus).toBeGreaterThan(Number(scaleBefore));

        await act(async () => {
          env.win.dispatchEvent(makeEvent('keydown', { key: '−', target: env.doc.body }));
        });
        const scaleAfterMinus = Number(viewerEl.getAttribute('data-zoom-scale'));
        expect(scaleAfterMinus).toBeCloseTo(Number(scaleBefore), 3);

        const escOut = makeEvent('keydown', { key: 'Escape', target: env.doc.body });
        await act(async () => {
          env.win.dispatchEvent(escOut);
        });
        expect(escOut.defaultPrevented).toBe(true);
        expect(viewerEl.getAttribute('data-zoomed')).toBe('false');
        expect(Number(viewerEl.getAttribute('data-zoom-scale'))).toBe(1);
        expect(stageEl.style.transform).toBe('none');
        expect(imgEl.getAttribute('src')).toBe(fitUrl);
      } finally {
        await act(async () => {
          root.unmount();
        });
        env.cleanup();
      }
    });
  });
});
