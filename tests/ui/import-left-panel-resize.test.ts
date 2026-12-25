import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDefaultBatchDefaults,
  createInitialCardDraft,
  type CardDraft,
} from '../../src/shared/ingest-draft';
import { cardPrimaryFileName } from '../../src/shared/ingest-cards';
import type { IngestCard, IngestCardFile } from '../../src/shared/types';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface HookModule {
  DEFAULT_MAX_VIEWPORT_RATIO: number;
  KEYBOARD_RESIZE_STEP: number;
  KEYBOARD_RESIZE_LARGE_STEP: number;
  computeMaxPanelWidth: (
    viewportWidth: number,
    minWidth: number,
    maxViewportRatio?: number,
  ) => number;
  clampPanelWidth: (width: number, minWidth: number, maxWidth: number) => number;
}

interface CardRailModule {
  CARD_RAIL_DEFAULT_WIDTH: number;
  CARD_RAIL_MIN_WIDTH: number;
  CardRail: React.FC<{
    cards: readonly IngestCard[];
    drafts: Record<string, CardDraft>;
    order: readonly number[];
    activeCardIdx: number;
    captureType: 'exhibition' | 'studio' | 'mixed';
    onSelect: (idx: number) => void;
    onBranchChange: (cardId: string, branch: 'exhibition' | 'studio') => void;
  }>;
}

interface ClassifyStageModule {
  CLASSIFY_RAIL_DEFAULT_WIDTH: number;
  CLASSIFY_RAIL_MIN_WIDTH: number;
  ClassifyStage: React.FC<{
    cards: readonly IngestCard[];
    drafts: Record<string, CardDraft>;
    activeCardIdx: number;
    captureType: 'exhibition' | 'studio' | 'mixed';
    masterNotice: string | null;
    showKeyMap: boolean;
    splitOpen: boolean;
    onSelect: (idx: number) => void;
    onClassify: (
      cardId: string,
      classification: 'artwork' | 'view' | 'exclude' | 'unassigned',
    ) => void;
    onPickMaster: (cardId: string, fsPath: string) => void;
    onToggleKeyMap: () => void;
    onToggleSplit: () => void;
    onCloseSplit: () => void;
    onSplit: (cardId: string, fsPaths: string[]) => void | Promise<void>;
  }>;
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

function makeEvent(type: string, props: Record<string, unknown> = {}): MinimalEvent {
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

function installMinimalDom(viewportWidth = 1440, viewportHeight = 900) {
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
    get title(): string {
      return this.getAttribute('title') ?? '';
    }
    set title(v: string) {
      this.setAttribute('title', v);
    }
    get tabIndex(): number {
      const raw = this.getAttribute('tabindex');
      return raw === null ? -1 : Number(raw);
    }
    set tabIndex(v: number) {
      this.setAttribute('tabindex', String(v));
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
    getBoundingClientRect() {
      return {
        left: 0,
        top: 0,
        right: win.innerWidth,
        bottom: win.innerHeight,
        width: win.innerWidth,
        height: win.innerHeight,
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
    innerWidth: number;
    innerHeight: number;
    private readonly _listeners = new Map<string, ListenerEntry[]>();

    constructor(doc: MinimalDocument, width: number, height: number) {
      this.document = doc;
      this.innerWidth = width;
      this.innerHeight = height;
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

    constructor(width: number, height: number) {
      super(9, '#document', null);
      this.ownerDocument = this;
      this.documentElement = new MinimalElement('html', this);
      this.body = new MinimalElement('body', this);
      this.documentElement.appendChild(this.body);
      this.activeElement = this.body;
      this.defaultView = new MinimalWindow(this, width, height);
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

  const doc = new MinimalDocument(viewportWidth, viewportHeight);
  const win = doc.defaultView;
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
  g.window = win;
  g.document = doc;
  g.Node = MinimalNode;
  g.Element = MinimalElement;
  g.HTMLElement = MinimalElement;
  g.HTMLInputElement = MinimalElement;
  g.HTMLIFrameElement = MinimalIFrameElement;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  return {
    doc,
    win,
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

function makeFile(
  fileNameNfc: string,
  imageRole: IngestCardFile['imageRole'],
  pixelWidth = 4000,
  pixelHeight = 3000,
): IngestCardFile {
  const dot = fileNameNfc.lastIndexOf('.');
  const extension = dot >= 0 ? fileNameNfc.slice(dot) : '.tif';
  return {
    rawFsPath: `/tmp/delivery/${fileNameNfc}`,
    fileNameNfc,
    extension,
    imageRole,
    mediaFamily: 'raster',
    pixelWidth,
    pixelHeight,
    stSize: 4096,
    isDataless: false,
    verdict: 'verified',
    qualityHint: 'high',
    reducedCopy: false,
    variantLabel: null,
    flags: [],
  };
}

function makeFixtureCards(): {
  cards: IngestCard[];
  drafts: Record<string, CardDraft>;
  longMasterName: string;
  longRawName: string;
} {
  const longMasterName =
    '2025_Katarzyna_Kobro_Exhibition_Installation_Very_Long_Crucial_Filename_DSC09482_Edited_Master.tif';
  const longWebName =
    '2025_Katarzyna_Kobro_Exhibition_Installation_Very_Long_Crucial_Filename_DSC09482_Web.jpg';
  const longRawName =
    '2025_Katarzyna_Kobro_Studio_Documentation_North_Wall_Study_Number_14_RAW_Only_No_Preview.cr3';

  const card1: IngestCard = {
    cardId: 'card-1',
    baseName: '2025_Katarzyna_Kobro_DSC09482',
    seq: 1,
    seriesTemplate: '2025_Katarzyna_Kobro',
    files: [
      makeFile(longWebName, 'web', 1600, 1200),
      makeFile(longMasterName, 'master', 5000, 3750),
    ],
    previewFsPath: `/tmp/delivery/${longWebName}`,
    hasJpeg: true,
    hasDerivative: true,
    hasMaster: true,
    hasRaw: false,
    flags: [],
  };

  const card2: IngestCard = {
    cardId: 'card-2',
    baseName: '2025_Katarzyna_Kobro_North_Wall',
    seq: 2,
    seriesTemplate: '2025_Katarzyna_Kobro',
    files: [makeFile(longRawName, 'raw', 6000, 4000)],
    previewFsPath: null,
    hasJpeg: false,
    hasDerivative: false,
    hasMaster: false,
    hasRaw: true,
    flags: [],
  };

  const defaults = createDefaultBatchDefaults();
  const drafts: Record<string, CardDraft> = {
    'card-1': {
      ...createInitialCardDraft(defaults),
      classification: 'artwork',
    },
    'card-2': {
      ...createInitialCardDraft(defaults),
      classification: 'unassigned',
    },
  };

  return { cards: [card1, card2], drafts, longMasterName, longRawName };
}

describe('S4-09: import left panel defaults, drag resize, clamping, and filename on hover', () => {
  let vite: ViteDevServer;
  let hookMod: HookModule;
  let cardRailMod: CardRailModule;
  let classifyMod: ClassifyStageModule;

  beforeAll(async () => {
    vite = await createServer({
      root: REPO_ROOT,
      configFile: false,
      plugins: [],
      server: { middlewareMode: true },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true },
      logLevel: 'silent',
    });
    hookMod = (await vite.ssrLoadModule(
      '/src/renderer/hooks/useResizablePanelWidth.ts',
    )) as unknown as HookModule;
    cardRailMod = (await vite.ssrLoadModule(
      '/src/renderer/components/ingest/CardRail.tsx',
    )) as unknown as CardRailModule;
    classifyMod = (await vite.ssrLoadModule(
      '/src/renderer/components/ingest/ClassifyStage.tsx',
    )) as unknown as ClassifyStageModule;
  });

  afterAll(async () => {
    await vite.close();
  });

  it('pure helpers compute 45% viewport ceiling, clamp strictly, and resolve full primary filenames', () => {
    expect(hookMod.DEFAULT_MAX_VIEWPORT_RATIO).toBe(0.45);
    expect(hookMod.computeMaxPanelWidth(1440, 240)).toBe(648);
    expect(hookMod.computeMaxPanelWidth(1000, 240)).toBe(450);
    expect(hookMod.computeMaxPanelWidth(400, 240)).toBe(240);

    expect(hookMod.clampPanelWidth(100, 240, 648)).toBe(240);
    expect(hookMod.clampPanelWidth(900, 240, 648)).toBe(648);
    expect(hookMod.clampPanelWidth(512.4, 220, 648)).toBe(512);
    expect(hookMod.clampPanelWidth(Number.NaN, 220, 648)).toBe(220);

    const { cards, longMasterName, longRawName } = makeFixtureCards();
    expect(cardPrimaryFileName(cards[0])).toBe(longMasterName);
    expect(cardPrimaryFileName(cards[1])).toBe(longRawName);

    const emptyFilesCard: IngestCard = {
      ...cards[0],
      files: [],
      previewFsPath: null,
      baseName: 'FallbackBaseName',
    };
    expect(cardPrimaryFileName(emptyFilesCard)).toBe('FallbackBaseName');
  });

  it('renders CardRail (576 px) and ClassifyStage rail (512 px) at doubled defaults and clamps on narrow viewports', async () => {
    expect(cardRailMod.CARD_RAIL_DEFAULT_WIDTH).toBe(576);
    expect(cardRailMod.CARD_RAIL_MIN_WIDTH).toBe(240);
    expect(classifyMod.CLASSIFY_RAIL_DEFAULT_WIDTH).toBe(512);
    expect(classifyMod.CLASSIFY_RAIL_MIN_WIDTH).toBe(220);

    const { cards, drafts } = makeFixtureCards();
    const envWide = installMinimalDom(1440, 900);
    const rootWide = createRoot(envWide.container as unknown as Element);

    try {
      await act(async () => {
        rootWide.render(
          React.createElement(cardRailMod.CardRail, {
            cards,
            drafts,
            order: [0, 1],
            activeCardIdx: 0,
            captureType: 'mixed',
            onSelect: () => {},
            onBranchChange: () => {},
          }),
        );
      });

      const railEl = envWide.container.querySelector('[data-testid="ingest-card-list"]')!;
      const handleEl = envWide.container.querySelector('[data-testid="ingest-rail-resize-handle"]')!;
      expect(railEl.style.width).toBe('576px');
      expect(handleEl.getAttribute('aria-valuenow')).toBe('576');
      expect(handleEl.getAttribute('aria-valuemin')).toBe('240');
      expect(handleEl.getAttribute('aria-valuemax')).toBe('648');

      await act(async () => {
        rootWide.render(
          React.createElement(classifyMod.ClassifyStage, {
            cards,
            drafts,
            activeCardIdx: 0,
            captureType: 'exhibition',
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
      });

      const classifyRail = envWide.container.querySelector('[data-testid="classify-rail"]')!;
      const classifyHandle = envWide.container.querySelector(
        '[data-testid="classify-rail-resize-handle"]',
      )!;
      expect(classifyRail.style.width).toBe('512px');
      expect(classifyHandle.getAttribute('aria-valuenow')).toBe('512');
      expect(classifyHandle.getAttribute('aria-valuemin')).toBe('220');
      expect(classifyHandle.getAttribute('aria-valuemax')).toBe('648');
    } finally {
      await act(async () => {
        rootWide.unmount();
      });
      envWide.cleanup();
    }

    const envNarrow = installMinimalDom(1000, 800);
    const rootNarrow = createRoot(envNarrow.container as unknown as Element);

    try {
      await act(async () => {
        rootNarrow.render(
          React.createElement(cardRailMod.CardRail, {
            cards,
            drafts,
            order: [0, 1],
            activeCardIdx: 0,
            captureType: 'mixed',
            onSelect: () => {},
            onBranchChange: () => {},
          }),
        );
      });
      expect(envNarrow.container.querySelector('[data-testid="ingest-card-list"]')!.style.width).toBe(
        '450px',
      );

      await act(async () => {
        rootNarrow.render(
          React.createElement(classifyMod.ClassifyStage, {
            cards,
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
      });
      expect(envNarrow.container.querySelector('[data-testid="classify-rail"]')!.style.width).toBe(
        '450px',
      );
    } finally {
      await act(async () => {
        rootNarrow.unmount();
      });
      envNarrow.cleanup();
    }
  });

  it('pointer drag resizes CardRail, clamps strictly at min (240) and max (648), clamps on window shrink, and double-click resets to 576', async () => {
    const { cards, drafts } = makeFixtureCards();
    const env = installMinimalDom(1440, 900);
    const root = createRoot(env.container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          React.createElement(cardRailMod.CardRail, {
            cards,
            drafts,
            order: [0, 1],
            activeCardIdx: 0,
            captureType: 'mixed',
            onSelect: () => {},
            onBranchChange: () => {},
          }),
        );
      });

      const railEl = env.container.querySelector('[data-testid="ingest-card-list"]')!;
      const handleEl = env.container.querySelector('[data-testid="ingest-rail-resize-handle"]')!;
      expect(railEl.style.width).toBe('576px');

      await act(async () => {
        handleEl.dispatchEvent(
          makeEvent('pointerdown', { button: 0, pointerId: 1, clientX: 576 }),
        );
      });
      await act(async () => {
        env.win.dispatchEvent(makeEvent('pointermove', { pointerId: 1, clientX: 610 }));
      });
      expect(railEl.style.width).toBe('610px');
      expect(handleEl.getAttribute('aria-valuenow')).toBe('610');

      // Drag past max (648): must stop at 648
      await act(async () => {
        env.win.dispatchEvent(makeEvent('pointermove', { pointerId: 1, clientX: 2000 }));
      });
      expect(railEl.style.width).toBe('648px');
      expect(handleEl.getAttribute('aria-valuenow')).toBe('648');

      // Drag past min (240): must stop at 240
      await act(async () => {
        env.win.dispatchEvent(makeEvent('pointermove', { pointerId: 1, clientX: -500 }));
      });
      expect(railEl.style.width).toBe('240px');
      expect(handleEl.getAttribute('aria-valuenow')).toBe('240');

      // Move to 320, release, then verify further moves are ignored
      await act(async () => {
        env.win.dispatchEvent(makeEvent('pointermove', { pointerId: 1, clientX: 320 }));
      });
      expect(railEl.style.width).toBe('320px');

      await act(async () => {
        env.win.dispatchEvent(makeEvent('pointerup', { pointerId: 1, clientX: 320 }));
      });
      await act(async () => {
        env.win.dispatchEvent(makeEvent('pointermove', { pointerId: 1, clientX: 500 }));
      });
      expect(railEl.style.width).toBe('320px');

      // Double-click restores default (576)
      await act(async () => {
        handleEl.dispatchEvent(makeEvent('dblclick', { clientX: 320 }));
      });
      expect(railEl.style.width).toBe('576px');
      expect(handleEl.getAttribute('aria-valuenow')).toBe('576');

      // Shrinking window clamps the already-wide rail to the new 45% ceiling
      env.win.innerWidth = 1000;
      await act(async () => {
        env.win.dispatchEvent(makeEvent('resize'));
      });
      expect(railEl.style.width).toBe('450px');
      expect(handleEl.getAttribute('aria-valuemax')).toBe('450');
      expect(handleEl.getAttribute('aria-valuenow')).toBe('450');
    } finally {
      await act(async () => {
        root.unmount();
      });
      env.cleanup();
    }
  });

  it('pointer drag resizes ClassifyStage rail, clamps strictly at min (220) and max (648), and double-click resets to 512', async () => {
    const { cards, drafts } = makeFixtureCards();
    const env = installMinimalDom(1440, 900);
    const root = createRoot(env.container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          React.createElement(classifyMod.ClassifyStage, {
            cards,
            drafts,
            activeCardIdx: 0,
            captureType: 'exhibition',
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
      });

      const railEl = env.container.querySelector('[data-testid="classify-rail"]')!;
      const handleEl = env.container.querySelector('[data-testid="classify-rail-resize-handle"]')!;
      expect(railEl.style.width).toBe('512px');

      await act(async () => {
        handleEl.dispatchEvent(
          makeEvent('pointerdown', { button: 0, pointerId: 2, clientX: 512 }),
        );
      });
      await act(async () => {
        env.win.dispatchEvent(makeEvent('pointermove', { pointerId: 2, clientX: 580 }));
      });
      expect(railEl.style.width).toBe('580px');

      // Drag past max (648): must stop at 648
      await act(async () => {
        env.win.dispatchEvent(makeEvent('pointermove', { pointerId: 2, clientX: 1900 }));
      });
      expect(railEl.style.width).toBe('648px');
      expect(handleEl.getAttribute('aria-valuenow')).toBe('648');

      // Drag past min (220): must stop at 220
      await act(async () => {
        env.win.dispatchEvent(makeEvent('pointermove', { pointerId: 2, clientX: -400 }));
      });
      expect(railEl.style.width).toBe('220px');
      expect(handleEl.getAttribute('aria-valuenow')).toBe('220');

      // Drag to 300 and release
      await act(async () => {
        env.win.dispatchEvent(makeEvent('pointermove', { pointerId: 2, clientX: 300 }));
      });
      await act(async () => {
        env.win.dispatchEvent(makeEvent('pointerup', { pointerId: 2, clientX: 300 }));
      });
      expect(railEl.style.width).toBe('300px');

      // Double-click restores default (512)
      await act(async () => {
        handleEl.dispatchEvent(makeEvent('dblclick', { clientX: 300 }));
      });
      expect(railEl.style.width).toBe('512px');
      expect(handleEl.getAttribute('aria-valuenow')).toBe('512');
    } finally {
      await act(async () => {
        root.unmount();
      });
      env.cleanup();
    }
  });

  it('exposes the untruncated filename in title attributes on every tile and thumbnail in both rails', async () => {
    const { cards, drafts, longMasterName, longRawName } = makeFixtureCards();
    const expectedNames = [longMasterName, longRawName];
    const env = installMinimalDom(1440, 900);
    const root = createRoot(env.container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          React.createElement(cardRailMod.CardRail, {
            cards,
            drafts,
            order: [0, 1],
            activeCardIdx: 0,
            captureType: 'mixed',
            onSelect: () => {},
            onBranchChange: () => {},
          }),
        );
      });

      const rows = env.container.querySelectorAll('[data-testid="ingest-card-row"]');
      const thumbs = env.container.querySelectorAll('[data-testid="ingest-card-thumb"]');
      const labels = env.container.querySelectorAll('[data-testid="ingest-card-filename"]');
      expect(rows).toHaveLength(2);
      expect(thumbs).toHaveLength(2);
      expect(labels).toHaveLength(2);

      rows.forEach((row, i) => {
        expect(row.getAttribute('title')).toBe(expectedNames[i]);
        expect(thumbs[i].getAttribute('title')).toBe(expectedNames[i]);
        expect(labels[i].getAttribute('title')).toBe(expectedNames[i]);
        expect(labels[i].textContent).toBe(expectedNames[i]);
        expect(labels[i].className).toContain('truncate');

        const img = thumbs[i].querySelector('img');
        if (img) {
          expect(img.getAttribute('title')).toBe(expectedNames[i]);
          expect(img.getAttribute('alt')).toBe(expectedNames[i]);
        } else {
          const fallback = thumbs[i].querySelector('span');
          expect(fallback?.getAttribute('title')).toBe(expectedNames[i]);
        }
      });

      await act(async () => {
        root.render(
          React.createElement(classifyMod.ClassifyStage, {
            cards,
            drafts,
            activeCardIdx: 0,
            captureType: 'exhibition',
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
      });

      const classifyCards = env.container.querySelectorAll('[data-testid="classify-card"]');
      const classifyNames = env.container.querySelectorAll('[data-testid="classify-card-filename"]');
      expect(classifyCards).toHaveLength(2);
      expect(classifyNames).toHaveLength(2);

      classifyCards.forEach((btn, i) => {
        expect(btn.getAttribute('title')).toBe(expectedNames[i]);
        expect(classifyNames[i].getAttribute('title')).toBe(expectedNames[i]);
        expect(classifyNames[i].textContent).toBe(expectedNames[i]);
        expect(classifyNames[i].className).toContain('truncate');
      });
    } finally {
      await act(async () => {
        root.unmount();
      });
      env.cleanup();
    }
  });

  it('handles are keyboard reachable, announce separator ARIA semantics, and resize/reset via keyboard', async () => {
    const { cards, drafts } = makeFixtureCards();
    const env = installMinimalDom(1440, 900);
    const root = createRoot(env.container as unknown as Element);

    try {
      for (const mode of ['card-rail', 'classify-rail'] as const) {
        const expectedDefault = mode === 'card-rail' ? 576 : 512;
        const expectedMin = mode === 'card-rail' ? 240 : 220;
        const railSelector =
          mode === 'card-rail' ? '[data-testid="ingest-card-list"]' : '[data-testid="classify-rail"]';
        const handleSelector =
          mode === 'card-rail'
            ? '[data-testid="ingest-rail-resize-handle"]'
            : '[data-testid="classify-rail-resize-handle"]';

        await act(async () => {
          root.render(
            mode === 'card-rail'
              ? React.createElement(cardRailMod.CardRail, {
                  cards,
                  drafts,
                  order: [0, 1],
                  activeCardIdx: 0,
                  captureType: 'mixed',
                  onSelect: () => {},
                  onBranchChange: () => {},
                })
              : React.createElement(classifyMod.ClassifyStage, {
                  cards,
                  drafts,
                  activeCardIdx: 0,
                  captureType: 'exhibition',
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
        });

        const railEl = env.container.querySelector(railSelector)!;
        const handleEl = env.container.querySelector(handleSelector)!;

        expect(handleEl.getAttribute('role')).toBe('separator');
        expect(handleEl.getAttribute('aria-orientation')).toBe('vertical');
        expect(handleEl.getAttribute('tabindex')).toBe('0');
        expect(handleEl.getAttribute('aria-label')).toBeTruthy();
        expect(handleEl.getAttribute('aria-valuemin')).toBe(String(expectedMin));
        expect(handleEl.getAttribute('aria-valuemax')).toBe('648');
        expect(handleEl.getAttribute('aria-valuenow')).toBe(String(expectedDefault));
        expect(handleEl.className).toContain('w-1');
        expect(handleEl.style.cursor).toBe('col-resize');

        handleEl.focus();
        expect(env.doc.activeElement).toBe(handleEl);

        const leftEv = makeEvent('keydown', { key: 'ArrowLeft' });
        await act(async () => {
          handleEl.dispatchEvent(leftEv);
        });
        expect(leftEv.defaultPrevented).toBe(true);
        expect(leftEv.propagationStopped).toBe(true);
        expect(railEl.style.width).toBe(`${expectedDefault - 16}px`);

        const rightLargeEv = makeEvent('keydown', { key: 'ArrowRight', shiftKey: true });
        await act(async () => {
          handleEl.dispatchEvent(rightLargeEv);
        });
        expect(rightLargeEv.defaultPrevented).toBe(true);
        expect(rightLargeEv.propagationStopped).toBe(true);
        expect(railEl.style.width).toBe(`${expectedDefault - 16 + 48}px`);

        const homeEv = makeEvent('keydown', { key: 'Home' });
        await act(async () => {
          handleEl.dispatchEvent(homeEv);
        });
        expect(railEl.style.width).toBe(`${expectedMin}px`);

        const endEv = makeEvent('keydown', { key: 'End' });
        await act(async () => {
          handleEl.dispatchEvent(endEv);
        });
        expect(railEl.style.width).toBe('648px');

        const enterEv = makeEvent('keydown', { key: 'Enter' });
        await act(async () => {
          handleEl.dispatchEvent(enterEv);
        });
        expect(railEl.style.width).toBe(`${expectedDefault}px`);
      }
    } finally {
      await act(async () => {
        root.unmount();
      });
      env.cleanup();
    }
  });
});
