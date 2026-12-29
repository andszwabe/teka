import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import sharp from 'sharp';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  confirmImport,
  createSession,
  decideShot,
  deriveSessionCards,
  describeShot,
  getSession,
  getSessionWithContext,
  ImportRefusalError,
  listResumable,
  setRawsDecision,
  setSource,
  setStage,
} from '../../src/core/import-session';
import type { ImportContext } from '../../src/shared/import-context';
import type {
  ImportCopyProgress,
  ImportCopySummary,
  ImportProbeSummary,
  ImportReply,
  ImportSessionRecordView,
  ImportSessionSnapshot,
  ImportSessionView,
  ImportStageName,
  ResumableStageFilter,
  ResumableSummary,
} from '../../src/shared/import-session';
import type {
  ArchiveFieldSuggestions,
  ArtistProfile,
  ArtworkSummary,
  IngestDefaults,
  UserProfile,
} from '../../src/shared/types';

/**
 * S4-02, the half that is testable without a UI: a resume in flight must be visible on the control
 * itself. The inert-button complaint came from a click that produced no feedback at all, so the
 * banner now says "Resuming…" and refuses a second click while `handleResume` is still running.
 */
const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface ResumeBannerModule {
  ResumeBanner: React.FC<{
    sessions: ResumableSummary[];
    onResume: (id: string) => void;
    busy?: boolean;
  }>;
}

const session: ResumableSummary = {
  id: 'ses_test',
  name: 'import_quiet-room_first-light_2026-12-06',
  stage: 'classify',
  progress: 'classification in progress',
  createdAt: '2026-12-06T13:10:50.183Z',
  updatedAt: '2026-12-06T13:25:49.334Z',
  sourcePath: '/deliveries/first-light',
};

describe('ResumeBanner feedback', () => {
  let server: ViteDevServer;
  let banner: ResumeBannerModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    banner = (await server.ssrLoadModule(
      '/src/renderer/components/import/ResumeBanner.tsx',
    )) as unknown as ResumeBannerModule;
  });

  afterAll(async () => {
    await server?.close();
  });

  function render(busy?: boolean): string {
    return renderToStaticMarkup(
      React.createElement(banner.ResumeBanner, { sessions: [session], onResume: () => {}, busy }),
    );
  }

  it('idles with a plain Resume label and an enabled button', () => {
    const html = render(false);
    expect(html).toContain('import-resume-banner');
    expect(html).toContain('>Resume</button>');
    expect(html).not.toContain('disabled');
    expect(html).not.toContain('aria-busy');
  });

  it('reports the resume in flight instead of looking inert', () => {
    const html = render(true);
    expect(html).toContain('Resuming…');
    expect(html).toContain('disabled');
    expect(html).toContain('aria-busy="true"');
  });

  it('renders nothing when there is no unfinished import to offer', () => {
    expect(
      renderToStaticMarkup(
        React.createElement(banner.ResumeBanner, { sessions: [], onResume: () => {} }),
      ),
    ).toBe('');
  });
});

interface ImportFlowModule {
  ImportFlow: React.FC<{
    vault: string;
    onEnterClassify: (handoff: { sessionId: string; editedDir: string }) => Promise<void> | void;
    initialResumeId?: string | null;
    onInitialResumeHandled?: () => void;
  }>;
}

interface IngestWizardModule {
  IngestWizard: React.FC<{
    defaultArchiveRoot: string | null;
    archiveArtworks: ArtworkSummary[];
    requiredFields?: readonly string[];
    onClose: () => void;
    onCompleted: (targetArchiveRoot: string) => Promise<void>;
    pendingResumeId?: string | null;
    onPendingResumeConsumed?: () => void;
  }>;
}

const SAMPLE_DATE = '2026-05-04T12:00:00.000Z';

const SAMPLE_CONTEXT: ImportContext = {
  captureType: 'studio',
  photographer: '',
  eventName: '',
  credit: '',
  year: '2026',
  venue: '',
  city: '',
  country: '',
  curator: [],
  untitledWord: 'untitled',
  withArtists: [],
  artistName: 'Test Artist',
  defaultMedium: 'oil on canvas',
  defaultCopyright: '© Test Artist',
};

function makeSnapshot(overrides: Partial<ImportSessionSnapshot> = {}): ImportSessionSnapshot {
  return {
    schemaVersion: 2,
    id: 'ses_test',
    branch: 'studio',
    folderName: '2026-05-04 Studio',
    stage: 'type',
    createdAt: SAMPLE_DATE,
    updatedAt: SAMPLE_DATE,
    rawsDecision: null,
    sourcePath: '/deliveries/studio-01',
    sourceKind: 'folder',
    ...overrides,
  };
}

function makeRecordView(overrides: Partial<ImportSessionRecordView> = {}): ImportSessionRecordView {
  return {
    ...makeSnapshot(overrides),
    shots: {},
    splits: [],
    joins: [],
    ...overrides,
  };
}

function makeProbeSummary(kind: 'folder' | 'zip' = 'folder'): ImportProbeSummary {
  return {
    kind,
    imageCount: 2,
    totalBytes: 4096,
    shotCount: 2,
    subfolderCount: 0,
    rawsFound: false,
    rawsByExtension: {},
    outlierNotices: [],
    importContext: null,
  };
}

function makeArtistProfile(): ArtistProfile {
  return {
    artistName: 'Test Artist',
    defaultMedium: 'oil on canvas',
    defaultMedia: ['oil on canvas'],
    defaultMediumParts: [],
    defaultTypes: [],
    defaultPhotographer: '',
    defaultCreditTemplate: '{artist}',
    defaultCopyright: '© Test Artist',
    defaultCity: '',
    defaultCountry: '',
  };
}

function makeUserProfile(): UserProfile {
  return {
    displayName: 'Test Artist',
    role: 'artist',
  };
}

function makeIngestDefaults(): IngestDefaults {
  return {
    defaultMedia: [],
    defaultTypes: [],
    creditTemplate: '{artist}',
    requiredFields: ['work_title'],
    viewKinds: [],
    untitledWord: 'untitled',
  };
}

function makeArchiveSuggestions(): ArchiveFieldSuggestions {
  return {
    people: [],
    venues: [],
    cities: [],
    countries: [],
    curators: [],
    photographers: [],
    credits: [],
    eventNames: [],
    mediums: [],
  };
}

function createFakeDom() {
  type DomListener = (event: FakeDomEvent) => void;

  class FakeDomEvent {
    readonly type: string;
    readonly bubbles: boolean;
    readonly cancelable: boolean;
    target: FakeDomTarget | null = null;
    currentTarget: FakeDomTarget | null = null;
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

  class FakeDomKeyboardEvent extends FakeDomEvent {
    readonly key: string;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    readonly shiftKey: boolean;
    readonly altKey: boolean;

    constructor(
      type: string,
      init: {
        bubbles?: boolean;
        cancelable?: boolean;
        key?: string;
        ctrlKey?: boolean;
        metaKey?: boolean;
        shiftKey?: boolean;
        altKey?: boolean;
      } = {},
    ) {
      super(type, init);
      this.key = init.key ?? '';
      this.ctrlKey = Boolean(init.ctrlKey);
      this.metaKey = Boolean(init.metaKey);
      this.shiftKey = Boolean(init.shiftKey);
      this.altKey = Boolean(init.altKey);
    }
  }

  class FakeDomMouseEvent extends FakeDomEvent {}

  class FakeDomTarget {
    private readonly _listeners = new Map<string, Set<DomListener>>();

    addEventListener(
      type: string,
      listener: DomListener,
      options?: boolean | { capture?: boolean },
    ): void {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const key = `${type}:${capture ? '1' : '0'}`;
      let set = this._listeners.get(key);
      if (!set) {
        set = new Set();
        this._listeners.set(key, set);
      }
      set.add(listener);
    }

    removeEventListener(
      type: string,
      listener: DomListener,
      options?: boolean | { capture?: boolean },
    ): void {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      this._listeners.get(`${type}:${capture ? '1' : '0'}`)?.delete(listener);
    }

    _listenersFor(type: string, capture: boolean): DomListener[] {
      return [...(this._listeners.get(`${type}:${capture ? '1' : '0'}`) ?? [])];
    }

    dispatchEvent(event: FakeDomEvent): boolean {
      event.target ??= this;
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
          if (event._immediateStopped) break;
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
    const attrValueMatch = trimmed.match(/^([a-zA-Z0-9_-]*)\[([^=\]]+)="([^"]*)"\]$/);
    if (attrValueMatch) {
      const [, tag, attr, expected] = attrValueMatch;
      if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
      return el.getAttribute(attr) === expected;
    }
    const attrPresentMatch = trimmed.match(/^([a-zA-Z0-9_-]*)\[([^=\]]+)\]$/);
    if (attrPresentMatch) {
      const [, tag, attr] = attrPresentMatch;
      if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
      return el.getAttribute(attr) !== null;
    }
    if (trimmed.startsWith('#')) {
      return el.getAttribute('id') === trimmed.slice(1);
    }
    if (trimmed.startsWith('.')) {
      const cls = trimmed.slice(1);
      return el.className.split(/\s+/).includes(cls);
    }
    return el.tagName.toLowerCase() === trimmed.toLowerCase();
  }

  class FakeDomElement extends FakeDomNode {
    readonly tagName: string;
    readonly namespaceURI = 'http://www.w3.org/1999/xhtml';
    private readonly _attrs = new Map<string, string>();
    private _value = '';
    private _disabled = false;
    readonly style: Record<string, string> & {
      setProperty: (k: string, v: string) => void;
      removeProperty: (k: string) => void;
    };
    defaultValue = '';
    checked = false;
    defaultChecked = false;
    readOnly = false;
    selected = false;
    multiple = false;
    type = '';
    tabIndex = 0;
    isContentEditable = false;

    constructor(tag: string, ownerDocument: FakeDomDocument) {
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

    get value(): string {
      return this._value;
    }

    set value(v: string) {
      this._value = String(v);
    }

    get disabled(): boolean {
      return this._disabled;
    }

    set disabled(v: boolean) {
      const bool = Boolean(v);
      this._disabled = bool;
      if (bool) this._attrs.set('disabled', '');
      else this._attrs.delete('disabled');
    }

    setAttribute(name: string, value: string): void {
      const str = String(value);
      const key = name.toLowerCase();
      this._attrs.set(key, str);
      if (key === 'value') this._value = str;
      if (key === 'type') this.type = str;
      if (key === 'disabled') this._disabled = true;
    }

    getAttribute(name: string): string | null {
      return this._attrs.get(name.toLowerCase()) ?? null;
    }

    removeAttribute(name: string): void {
      const key = name.toLowerCase();
      this._attrs.delete(key);
      if (key === 'disabled') this._disabled = false;
    }

    get className(): string {
      return this.getAttribute('class') ?? '';
    }

    set className(v: string) {
      this.setAttribute('class', v);
    }

    getBoundingClientRect() {
      return { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };
    }

    scrollIntoView(): void {}
    focus(): void {}
    blur(): void {}
    setSelectionRange(): void {}

    click(): void {
      if (this._disabled) return;
      this.dispatchEvent(new FakeDomMouseEvent('click', { bubbles: true, cancelable: true }));
    }

    attachEvent(): void {}
    detachEvent(): void {}

    querySelectorAll(selector: string): FakeDomElement[] {
      const parts = selector
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const out: FakeDomElement[] = [];
      const seen = new Set<FakeDomElement>();
      const visit = (node: FakeDomNode): void => {
        for (const child of node.childNodes) {
          if (child instanceof FakeDomElement) {
            if (!seen.has(child) && parts.some((part) => matchesSimpleSelector(child, part))) {
              seen.add(child);
              out.push(child);
            }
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

  class FakeStorage {
    private readonly store = new Map<string, string>();

    get length(): number {
      return this.store.size;
    }

    getItem(key: string): string | null {
      return this.store.get(String(key)) ?? null;
    }

    setItem(key: string, value: string): void {
      this.store.set(String(key), String(value));
    }

    removeItem(key: string): void {
      this.store.delete(String(key));
    }

    clear(): void {
      this.store.clear();
    }

    key(index: number): string | null {
      return [...this.store.keys()][index] ?? null;
    }
  }

  class FakeDomWindow extends FakeDomTarget {
    readonly document: FakeDomDocument;
    readonly window: FakeDomWindow;
    readonly innerWidth = 1440;
    readonly innerHeight = 900;
    readonly Node = FakeDomNode;
    readonly Element = FakeDomElement;
    readonly HTMLElement = FakeDomElement;
    readonly HTMLInputElement = FakeDomElement;
    readonly HTMLIFrameElement = FakeDomIFrameElement;
    readonly Event = FakeDomEvent;
    readonly KeyboardEvent = FakeDomKeyboardEvent;
    readonly MouseEvent = FakeDomMouseEvent;
    readonly localStorage = new FakeStorage();
    readonly navigator = {
      userAgent: 'node',
      clipboard: {
        writeText: async () => {},
      },
    };
    teka?: Record<string, unknown>;

    constructor(document: FakeDomDocument) {
      super();
      this.document = document;
      this.window = this;
      document.defaultView = this;
    }
  }

  const doc = new FakeDomDocument();
  const win = new FakeDomWindow(doc);
  return {
    doc,
    win,
    FakeDomNode,
    FakeDomElement,
    FakeDomIFrameElement,
    FakeDomEvent,
    FakeDomKeyboardEvent,
    FakeDomMouseEvent,
  };
}

type FakeDomContext = ReturnType<typeof createFakeDom> & {
  container: ReturnType<typeof createFakeDom>['doc']['body'];
  root: Root;
};

async function withDomHarness(
  teka: Record<string, unknown>,
  run: (ctx: FakeDomContext) => Promise<void>,
): Promise<void> {
  const dom = createFakeDom();
  dom.win.teka = teka;
  const container = dom.doc.createElement('div');
  dom.doc.body.appendChild(container);

  const g = globalThis as unknown as Record<string, unknown>;
  const assignments: Record<string, unknown> = {
    window: dom.win,
    document: dom.doc,
    Node: dom.FakeDomNode,
    Element: dom.FakeDomElement,
    HTMLElement: dom.FakeDomElement,
    HTMLInputElement: dom.FakeDomElement,
    HTMLIFrameElement: dom.FakeDomIFrameElement,
    Event: dom.FakeDomEvent,
    KeyboardEvent: dom.FakeDomKeyboardEvent,
    MouseEvent: dom.FakeDomMouseEvent,
    localStorage: dom.win.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const keys = Object.keys(assignments);
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of keys) {
    saved.set(key, Object.getOwnPropertyDescriptor(g, key));
    Object.defineProperty(g, key, {
      value: assignments[key],
      configurable: true,
      writable: true,
      enumerable: true,
    });
  }

  const root = createRoot(container as unknown as Element);
  try {
    await run({ ...dom, container, root });
  } finally {
    await act(async () => {
      root.unmount();
    });
    for (const key of keys) {
      const prev = saved.get(key);
      if (prev) Object.defineProperty(g, key, prev);
      else delete g[key];
    }
  }
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function waitForSelector(
  container: { querySelector: (sel: string) => FakeDomContext['container'] | null },
  selector: string,
  timeoutMs = 5000,
): Promise<NonNullable<FakeDomContext['container']>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = container.querySelector(selector);
    if (found) return found;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(`Timed out waiting for selector: ${selector}`);
}

function baseTekaMocks(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    listResumableImports: vi.fn(async (): Promise<ImportReply<ResumableSummary[]>> => ({
      schemaVersion: 2,
      ok: true,
      data: [],
    })),
    getArtistProfile: vi.fn(async () => makeArtistProfile()),
    getUserProfile: vi.fn(async () => makeUserProfile()),
    getIngestDefaults: vi.fn(async () => makeIngestDefaults()),
    getVaultLanguages: vi.fn(async () => ({ mainLanguage: 'en', secondLanguage: null })),
    getArchiveFieldSuggestions: vi.fn(async () => makeArchiveSuggestions()),
    nextStudioImportName: vi.fn(async () => '2026-05-04 Studio'),
    suggestField: vi.fn(async () => []),
    recordSessionSuggestion: vi.fn(async () => {}),
    listEvents: vi.fn(async () => []),
    deriveCountryForCity: vi.fn(async () => ({ countryName: null, ambiguous: false })),
    probeImportSource: vi.fn(async (): Promise<ImportReply<ImportProbeSummary>> => ({
      schemaVersion: 2,
      ok: true,
      data: makeProbeSummary('folder'),
    })),
    ...overrides,
  };
}

function wrapReply<T>(run: () => Promise<T> | T): Promise<ImportReply<T>> {
  return Promise.resolve()
    .then(run)
    .then(
      (data): ImportReply<T> => ({ schemaVersion: 2, ok: true, data }),
      (error: unknown): ImportReply<T> => {
        if (error instanceof ImportRefusalError) {
          return {
            schemaVersion: 2,
            ok: false,
            code: error.code,
            message: error.message,
            nextSteps: error.nextSteps,
          };
        }
        throw error;
      },
    );
}

describe('FIX-3 resume feedback and stage landing', () => {
  let server: ViteDevServer;
  let importFlowMod: ImportFlowModule;
  let ingestWizardMod: IngestWizardModule;
  const tempDirs: string[] = [];

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    importFlowMod = (await server.ssrLoadModule(
      '/src/renderer/components/import/ImportFlow.tsx',
    )) as unknown as ImportFlowModule;
    ingestWizardMod = (await server.ssrLoadModule(
      '/src/renderer/components/IngestWizard.tsx',
    )) as unknown as IngestWizardModule;
  });

  afterAll(async () => {
    await server?.close();
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('1. Browse-to-Import resume handoff feedback', () => {
    it('shows indeterminate Resuming import… status until getImportSessionView and onEnterClassify resolve', async () => {
      let resolveView!: (value: ImportReply<ImportSessionView>) => void;
      let resolveEnterClassify!: () => void;

      const getImportSessionView = vi.fn(
        (): Promise<ImportReply<ImportSessionView>> =>
          new Promise((resolve) => {
            resolveView = resolve;
          }),
      );
      const onEnterClassify = vi.fn(
        (): Promise<void> =>
          new Promise((resolve) => {
            resolveEnterClassify = resolve;
          }),
      );

      await withDomHarness(
        baseTekaMocks({ getImportSessionView }),
        async ({ container, root }) => {
          await act(async () => {
            root.render(
              React.createElement(importFlowMod.ImportFlow, {
                vault: '/vault',
                onEnterClassify,
                initialResumeId: 'ses_browse',
              }),
            );
          });

          const statusEl = container.querySelector('[data-testid="import-resuming-status"]');
          expect(statusEl).not.toBeNull();
          expect(statusEl!.getAttribute('aria-busy')).toBe('true');
          expect(statusEl!.textContent).toContain('Resuming import…');
          const bar = statusEl!.querySelector('[data-testid="progress-bar"]');
          expect(bar).not.toBeNull();
          expect(bar!.getAttribute('data-indeterminate')).toBe('true');
          expect(container.querySelector('[data-testid="import-type-event"]')).toBeNull();

          await act(async () => {
            resolveView({
              schemaVersion: 2,
              ok: true,
              data: {
                record: makeRecordView({ id: 'ses_browse', stage: 'describe' }),
                context: SAMPLE_CONTEXT,
                sessionDir: '/vault/imports/2026-05-04 Studio',
              },
            });
          });

          expect(onEnterClassify).toHaveBeenCalledTimes(1);
          expect(onEnterClassify).toHaveBeenCalledWith({
            sessionId: 'ses_browse',
            editedDir: '/vault/imports/2026-05-04 Studio/edited',
            resumed: true,
          });
          expect(container.querySelector('[data-testid="import-resuming-status"]')).not.toBeNull();

          await act(async () => {
            resolveEnterClassify();
          });

          expect(container.querySelector('[data-testid="import-resuming-status"]')).toBeNull();
        },
      );
    });

    it('clears resuming status and falls back to StepType with import-error on SESSION_NOT_FOUND', async () => {
      const getImportSessionView = vi.fn(
        async (): Promise<ImportReply<ImportSessionView>> => ({
          schemaVersion: 2,
          ok: false,
          code: 'SESSION_NOT_FOUND',
          message: 'Import session not found.',
        }),
      );

      await withDomHarness(
        baseTekaMocks({ getImportSessionView }),
        async ({ container, root }) => {
          await act(async () => {
            root.render(
              React.createElement(importFlowMod.ImportFlow, {
                vault: '/vault',
                onEnterClassify: vi.fn(),
                initialResumeId: 'ses_missing',
              }),
            );
          });
          await flushMicrotasks();

          expect(container.querySelector('[data-testid="import-resuming-status"]')).toBeNull();
          const errEl = container.querySelector('[data-testid="import-error"]');
          expect(errEl).not.toBeNull();
          expect(errEl!.textContent).toBe('Import session not found.');
          expect(container.querySelector('[data-testid="import-type-event"]')).not.toBeNull();
        },
      );
    });
  });

  describe('2. awaiting-edits Resume button feedback', () => {
    it('shows Resuming… with disabled and aria-busy while setImportStage("source") is pending, reads edited/ without probing sourcePath, and enters Classify', async () => {
      let viewCall = 0;
      const getImportSessionView = vi.fn(async (): Promise<ImportReply<ImportSessionView>> => {
        viewCall += 1;
        const stage: ImportStageName = viewCall === 1 ? 'copy' : 'awaiting-edits';
        return {
          schemaVersion: 2,
          ok: true,
          data: {
            record: makeRecordView({
              id: 'ses_raws',
              stage,
              sourcePath: '/Volumes/UNMOUNTED_SD/delivery',
            }),
            context: SAMPLE_CONTEXT,
            sessionDir: '/vault/imports/2026-05-04 Studio',
          },
        };
      });

      let copyCall = 0;
      const confirmImportCopy = vi.fn(
        async (
          _root: string,
          _id: string,
          _onProgress?: (p: ImportCopyProgress) => void,
        ): Promise<ImportReply<ImportCopySummary>> => {
          copyCall += 1;
          const rawsAwaitingEdits = copyCall === 1;
          return {
            schemaVersion: 2,
            ok: true,
            data: {
              sessionDir: '/vault/imports/2026-05-04 Studio',
              rawDir: '/vault/imports/2026-05-04 Studio/raw',
              editedDir: '/vault/imports/2026-05-04 Studio/edited',
              copiedCount: rawsAwaitingEdits ? 2 : 0,
              skippedCount: rawsAwaitingEdits ? 0 : 3,
              totalBytes: 4096,
              rawsAwaitingEdits,
              notification: rawsAwaitingEdits
                ? 'Copy complete. Place your edited exports in edited/ and resume.'
                : null,
            },
          };
        },
      );

      let resolveSourceStage!: (value: ImportReply<ImportSessionSnapshot>) => void;
      let resolveSummaryStage!: (value: ImportReply<ImportSessionSnapshot>) => void;

      const setImportStage = vi.fn(
        (_root: string, _id: string, to: ImportStageName): Promise<ImportReply<ImportSessionSnapshot>> => {
          if (to === 'awaiting-edits') {
            return Promise.resolve({
              schemaVersion: 2,
              ok: true,
              data: makeSnapshot({ id: 'ses_raws', stage: 'awaiting-edits' }),
            });
          }
          if (to === 'source') {
            return new Promise((resolve) => {
              resolveSourceStage = resolve;
            });
          }
          if (to === 'summary') {
            return new Promise((resolve) => {
              resolveSummaryStage = resolve;
            });
          }
          return Promise.resolve({
            schemaVersion: 2,
            ok: true,
            data: makeSnapshot({ id: 'ses_raws', stage: to }),
          });
        },
      );

      const probeImportSource = vi.fn(
        async (): Promise<ImportReply<ImportProbeSummary>> => ({
          schemaVersion: 2,
          ok: false,
          code: 'SOURCE_UNREADABLE',
          message: 'Source SD card is unmounted.',
        }),
      );
      const onEnterClassify = vi.fn();

      await withDomHarness(
        baseTekaMocks({
          getImportSessionView,
          confirmImportCopy,
          setImportStage,
          probeImportSource,
        }),
        async ({ container, root, FakeDomEvent }) => {
          await act(async () => {
            root.render(
              React.createElement(importFlowMod.ImportFlow, {
                vault: '/vault',
                onEnterClassify,
                initialResumeId: 'ses_raws',
              }),
            );
          });
          await flushMicrotasks();

          expect(container.querySelector('[data-testid="import-awaiting-edits"]')).not.toBeNull();
          const resumeBtn = container.querySelector('[data-testid="import-awaiting-resume"]');
          expect(resumeBtn).not.toBeNull();
          expect(resumeBtn!.textContent).toBe('Resume');
          expect(resumeBtn!.disabled).toBe(false);
          expect(resumeBtn!.getAttribute('aria-busy')).toBeNull();

          await act(async () => {
            resumeBtn!.dispatchEvent(new FakeDomEvent('click', { bubbles: true, cancelable: true }));
          });

          const busyBtn = container.querySelector('[data-testid="import-awaiting-resume"]');
          expect(busyBtn).not.toBeNull();
          expect(busyBtn!.textContent).toBe('Resuming…');
          expect(busyBtn!.disabled).toBe(true);
          expect(busyBtn!.getAttribute('aria-busy')).toBe('true');

          await act(async () => {
            resolveSourceStage({
              schemaVersion: 2,
              ok: true,
              data: makeSnapshot({ id: 'ses_raws', stage: 'source' }),
            });
          });
          await act(async () => {
            resolveSummaryStage({
              schemaVersion: 2,
              ok: true,
              data: makeSnapshot({ id: 'ses_raws', stage: 'summary' }),
            });
          });
          await flushMicrotasks();

          expect(probeImportSource).not.toHaveBeenCalled();
          expect(confirmImportCopy).toHaveBeenCalledTimes(2);
          expect(setImportStage).toHaveBeenCalledWith(
            '/vault/imports',
            'ses_raws',
            'copy',
          );
          expect(setImportStage).toHaveBeenCalledWith(
            '/vault/imports',
            'ses_raws',
            'classify',
          );
          expect(onEnterClassify).toHaveBeenCalledWith({
            sessionId: 'ses_raws',
            editedDir: '/vault/imports/2026-05-04 Studio/edited',
          });
        },
      );
    });
  });

  describe('2b. failed awaiting-edits resume', () => {
    it.each(['refusal', 'exception'] as const)(
      'puts the stored stage back to awaiting-edits after a copy %s',
      async (failure) => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-b9-awaiting-'));
        tempDirs.push(tmpRoot);
        const created = createSession({
          vault: tmpRoot,
          branch: 'studio',
          context: SAMPLE_CONTEXT,
          studioName: 'Test Studio',
        });
        const importsRoot = path.join(tmpRoot, 'imports');
        setStage(importsRoot, created.id, 'context');
        setStage(importsRoot, created.id, 'source');
        setStage(importsRoot, created.id, 'raws');
        setRawsDecision(importsRoot, created.id, 'edit-first');
        setStage(importsRoot, created.id, 'awaiting-edits');

        const confirmImportCopy = vi.fn(async (): Promise<ImportReply<ImportCopySummary>> => {
          if (failure === 'exception') throw new Error('Copy failed.');
          return { schemaVersion: 2, ok: false, code: 'SOURCE_UNREADABLE', message: 'Copy failed.' };
        });
        await withDomHarness(
          baseTekaMocks({
            getImportSessionView: (root: string, id: string) =>
              wrapReply(() => getSessionWithContext(root, id)),
            setImportStage: (root: string, id: string, to: ImportStageName) =>
              wrapReply(() => setStage(root, id, to)),
            confirmImportCopy,
          }),
          async ({ container, root }) => {
            await act(async () => {
              root.render(
                React.createElement(importFlowMod.ImportFlow, {
                  vault: tmpRoot,
                  onEnterClassify: vi.fn(),
                  initialResumeId: created.id,
                }),
              );
            });
            const errorEl = await waitForSelector(container, '[data-testid="import-awaiting-error"]');
            await flushMicrotasks();
            expect(errorEl.textContent).toBe('Copy failed.');
            expect(confirmImportCopy).toHaveBeenCalledTimes(1);
            expect(getSessionWithContext(importsRoot, created.id).record.stage).toBe('awaiting-edits');
          },
        );
      },
    );
  });

  describe('3. End-to-end Classify -> Describe -> Resume stage landing', () => {
    it('advances stage on disk, handles Back -> Continue without error, and resumes directly on Describe', async () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-fix3-e2e-'));
      tempDirs.push(tmpRoot);
      const vaultDir = path.join(tmpRoot, 'vault');
      const deliveryDir = path.join(tmpRoot, 'delivery');
      fs.mkdirSync(vaultDir, { recursive: true });
      fs.mkdirSync(deliveryDir, { recursive: true });

      const tinyJpegBuffer = await sharp({
        create: { width: 16, height: 16, channels: 3, background: { r: 120, g: 120, b: 120 } },
      })
        .jpeg()
        .toBuffer();
      fs.writeFileSync(path.join(deliveryDir, 'alpha.jpg'), tinyJpegBuffer);
      fs.writeFileSync(path.join(deliveryDir, 'beta.jpg'), tinyJpegBuffer);

      const created = createSession({
        vault: vaultDir,
        branch: 'studio',
        context: SAMPLE_CONTEXT,
        studioName: 'Test Studio',
      });
      const importsRoot = path.join(vaultDir, 'imports');
      setStage(importsRoot, created.id, 'context');
      setStage(importsRoot, created.id, 'source');
      setSource(importsRoot, created.id, deliveryDir, 'folder');
      setStage(importsRoot, created.id, 'summary');
      await confirmImport(importsRoot, created.id);
      setStage(importsRoot, created.id, 'copy');
      setStage(importsRoot, created.id, 'classify');

      const realTeka = baseTekaMocks({
        getImportSessionView: (root: string, id: string) =>
          wrapReply(() => getSessionWithContext(root, id)),
        listResumableImports: (root: string, stageFilter?: ResumableStageFilter) =>
          wrapReply(() =>
            listResumable(root)
              .filter((r) => stageFilter === undefined || r.stage === stageFilter)
              .map(
                (r): ResumableSummary => ({
                  id: r.id,
                  name: r.folderName,
                  stage: r.stage,
                  progress: r.stage,
                  createdAt: r.createdAt,
                  updatedAt: r.updatedAt,
                  sourcePath: r.sourcePath,
                }),
              ),
          ),
        setImportStage: (root: string, id: string, to: ImportStageName) =>
          wrapReply(() => setStage(root, id, to)),
        decideImportShot: (
          root: string,
          id: string,
          cardId: string,
          cls: 'artwork' | 'view' | 'reject',
        ) => wrapReply(() => decideShot(root, id, cardId, cls)),
        describeImportShot: (
          root: string,
          id: string,
          cardId: string,
          patch: Record<string, string | string[]>,
        ) => wrapReply(() => describeShot(root, id, cardId, patch)),
        getImportCards: (root: string, id: string) =>
          wrapReply(() => deriveSessionCards(root, id)),
      });

      // 1) Mount IngestWizard with pendingResumeId -> Classify -> Describe -> Back -> Continue
      await withDomHarness(realTeka, async ({ container, root, FakeDomEvent }) => {
        await act(async () => {
          root.render(
            React.createElement(ingestWizardMod.IngestWizard, {
              defaultArchiveRoot: vaultDir,
              archiveArtworks: [],
              onClose: vi.fn(),
              onCompleted: vi.fn(async () => {}),
              pendingResumeId: created.id,
              onPendingResumeConsumed: vi.fn(),
            }),
          );
        });

        const continueBtn = await waitForSelector(
          container,
          '[data-testid="ingest-classify-continue-btn"]',
        );

        expect(
          container.querySelector('[data-testid="import-not-in-vault"]')!.textContent,
        ).toContain('Your photos are not in the vault yet.');

        let guard = 0;
        while (continueBtn.disabled && guard < 10) {
          guard += 1;
          const artworkBtn = container.querySelector('[data-testid="classify-artwork"]');
          expect(artworkBtn).not.toBeNull();
          await act(async () => {
            artworkBtn!.dispatchEvent(
              new FakeDomEvent('click', { bubbles: true, cancelable: true }),
            );
          });
        }
        expect(continueBtn.disabled).toBe(false);
        await flushMicrotasks();

        await act(async () => {
          continueBtn.dispatchEvent(new FakeDomEvent('click', { bubbles: true, cancelable: true }));
        });

        await waitForSelector(container, '[data-testid="ingest-review-summary-btn"]');
        expect(getSession(importsRoot, created.id).stage).toBe('describe');

        const backBtn = container.querySelector('[data-testid="ingest-back-btn"]');
        expect(backBtn).not.toBeNull();
        await act(async () => {
          backBtn!.dispatchEvent(new FakeDomEvent('click', { bubbles: true, cancelable: true }));
        });

        const continueAgainBtn = await waitForSelector(
          container,
          '[data-testid="ingest-classify-continue-btn"]',
        );
        expect(continueAgainBtn.disabled).toBe(false);

        await act(async () => {
          continueAgainBtn.dispatchEvent(
            new FakeDomEvent('click', { bubbles: true, cancelable: true }),
          );
        });

        await waitForSelector(container, '[data-testid="ingest-review-summary-btn"]');
        expect(container.querySelector('[data-testid="ingest-error-banner"]')).toBeNull();
        expect(getSession(importsRoot, created.id).stage).toBe('describe');
      });

      // 2) Mount fresh IngestWizard with pendingResumeId (Browse-to-Import resume) -> lands directly on Describe
      await withDomHarness(realTeka, async ({ container, root }) => {
        await act(async () => {
          root.render(
            React.createElement(ingestWizardMod.IngestWizard, {
              defaultArchiveRoot: vaultDir,
              archiveArtworks: [],
              onClose: vi.fn(),
              onCompleted: vi.fn(async () => {}),
              pendingResumeId: created.id,
              onPendingResumeConsumed: vi.fn(),
            }),
          );
        });

        await waitForSelector(container, '[data-testid="ingest-review-summary-btn"]');
        expect(container.querySelector('[data-testid="ingest-classify-continue-btn"]')).toBeNull();
      });

      // 3) Mount fresh IngestWizard without pendingResumeId, click ResumeBanner -> lands directly on Describe
      await withDomHarness(realTeka, async ({ container, root, FakeDomEvent }) => {
        await act(async () => {
          root.render(
            React.createElement(ingestWizardMod.IngestWizard, {
              defaultArchiveRoot: vaultDir,
              archiveArtworks: [],
              onClose: vi.fn(),
              onCompleted: vi.fn(async () => {}),
            }),
          );
        });

        const bannerResumeBtn = await waitForSelector(
          container,
          '[data-testid="import-resume-button"]',
        );
        await act(async () => {
          bannerResumeBtn.dispatchEvent(
            new FakeDomEvent('click', { bubbles: true, cancelable: true }),
          );
        });

        await waitForSelector(container, '[data-testid="ingest-review-summary-btn"]');
        expect(container.querySelector('[data-testid="ingest-classify-continue-btn"]')).toBeNull();
      });
    });
  });

  describe('4. handleResume stage landing across earlier stages', () => {
    it('lands on StepContext (import-studio-name) when stage is type', async () => {
      const getImportSessionView = vi.fn(
        async (): Promise<ImportReply<ImportSessionView>> => ({
          schemaVersion: 2,
          ok: true,
          data: {
            record: makeRecordView({ id: 'ses_type', stage: 'type', branch: 'studio' }),
            context: SAMPLE_CONTEXT,
            sessionDir: '/vault/imports/2026-05-04 Studio',
          },
        }),
      );

      await withDomHarness(baseTekaMocks({ getImportSessionView }), async ({ container, root }) => {
        await act(async () => {
          root.render(
            React.createElement(importFlowMod.ImportFlow, {
              vault: '/vault',
              onEnterClassify: vi.fn(),
              initialResumeId: 'ses_type',
            }),
          );
        });
        await flushMicrotasks();

        expect(container.querySelector('[data-testid="import-studio-name"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="import-next"]')).not.toBeNull();
      });
    });

    it('lands on StepSource (import-source-dropzone) when stage is context or source', async () => {
      for (const stage of ['context', 'source'] as const) {
        const getImportSessionView = vi.fn(
          async (): Promise<ImportReply<ImportSessionView>> => ({
            schemaVersion: 2,
            ok: true,
            data: {
              record: makeRecordView({
                id: `ses_${stage}`,
                stage,
                sourcePath: stage === 'context' ? null : '/deliveries/studio-01',
                sourceKind: stage === 'context' ? null : 'folder',
              }),
              context: SAMPLE_CONTEXT,
              sessionDir: '/vault/imports/2026-05-04 Studio',
            },
          }),
        );

        await withDomHarness(
          baseTekaMocks({ getImportSessionView }),
          async ({ container, root }) => {
            await act(async () => {
              root.render(
                React.createElement(importFlowMod.ImportFlow, {
                  vault: '/vault',
                  onEnterClassify: vi.fn(),
                  initialResumeId: `ses_${stage}`,
                }),
              );
            });
            await flushMicrotasks();

            expect(
              container.querySelector('[data-testid="import-source-dropzone"]'),
            ).not.toBeNull();
          },
        );
      }
    });

    it('lands on StepSummary (import-confirm) when stage is summary after probeImportSource', async () => {
      const getImportSessionView = vi.fn(
        async (): Promise<ImportReply<ImportSessionView>> => ({
          schemaVersion: 2,
          ok: true,
          data: {
            record: makeRecordView({
              id: 'ses_summary',
              stage: 'summary',
              sourcePath: '/deliveries/studio-01',
              sourceKind: 'folder',
            }),
            context: SAMPLE_CONTEXT,
            sessionDir: '/vault/imports/2026-05-04 Studio',
          },
        }),
      );
      const probeImportSource = vi.fn(
        async (): Promise<ImportReply<ImportProbeSummary>> => ({
          schemaVersion: 2,
          ok: true,
          data: makeProbeSummary('folder'),
        }),
      );

      await withDomHarness(
        baseTekaMocks({ getImportSessionView, probeImportSource }),
        async ({ container, root }) => {
          await act(async () => {
            root.render(
              React.createElement(importFlowMod.ImportFlow, {
                vault: '/vault',
                onEnterClassify: vi.fn(),
                initialResumeId: 'ses_summary',
              }),
            );
          });
          await flushMicrotasks();

          expect(probeImportSource).toHaveBeenCalledWith('/deliveries/studio-01');
          expect(container.querySelector('[data-testid="import-confirm"]')).not.toBeNull();
        },
      );
    });

    it('asks for the folder again when a summary-stage source can no longer be read', async () => {
      await withDomHarness(
        baseTekaMocks({
          getImportSessionView: vi.fn(
            async (): Promise<ImportReply<ImportSessionView>> => ({
              schemaVersion: 2,
              ok: true,
              data: {
                record: makeRecordView({ id: 'ses_gone', stage: 'summary' }),
                context: SAMPLE_CONTEXT,
                sessionDir: '/vault/imports/2026-05-04 Studio',
              },
            }),
          ),
          probeImportSource: vi.fn(
            async (): Promise<ImportReply<ImportProbeSummary>> => ({
              schemaVersion: 2,
              ok: false,
              code: 'SOURCE_UNREADABLE',
              message: 'The folder is gone.',
            }),
          ),
        }),
        async ({ container, root }) => {
          await act(async () => {
            root.render(
              React.createElement(importFlowMod.ImportFlow, {
                vault: '/vault',
                onEnterClassify: vi.fn(),
                initialResumeId: 'ses_gone',
              }),
            );
          });
          const errorEl = await waitForSelector(container, '[data-testid="import-source-error"]');
          expect(errorEl.textContent).toBe('The folder is gone.');
        },
      );
    });
  });

  describe('5. Copy step wording, Back and Try again (S6-30)', () => {
    type Container = FakeDomContext['container'];

    const byId = (container: Container, id: string): Container | null =>
      container.querySelector(`[data-testid="${id}"]`);

    async function click(ctx: FakeDomContext, id: string): Promise<void> {
      const target = await waitForSelector(ctx.container, `[data-testid="${id}"]`);
      expect(target.disabled).toBe(false);
      await act(async () => {
        target.dispatchEvent(new ctx.FakeDomEvent('click', { bubbles: true, cancelable: true }));
      });
      await flushMicrotasks();
    }

    /** Calls the input's React `onChange`; the fake DOM has no native input events. */
    async function type(ctx: FakeDomContext, id: string, value: string): Promise<void> {
      const input = await waitForSelector(ctx.container, `[data-testid="${id}"]`);
      const key = Object.keys(input).find((name) => name.startsWith('__reactProps$'));
      const props = (input as unknown as Record<string, unknown>)[key!] as {
        onChange: (event: { target: { value: string } }) => void;
      };
      await act(async () => {
        props.onChange({ target: { value } });
      });
    }

    async function shownName(ctx: FakeDomContext): Promise<string> {
      return (await waitForSelector(ctx.container, '[data-testid="import-studio-name"]')).value;
    }

    function makeVault(): { vault: string; importsRoot: string } {
      const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-s630-'));
      tempDirs.push(vault);
      return { vault, importsRoot: path.join(vault, 'imports') };
    }

    function copyOk(rawsAwaitingEdits = false): ImportReply<ImportCopySummary> {
      return {
        schemaVersion: 2,
        ok: true,
        data: {
          sessionDir: '/s',
          rawDir: '/s/raw',
          editedDir: '/s/edited',
          copiedCount: 2,
          skippedCount: 0,
          totalBytes: 4096,
          rawsAwaitingEdits,
          notification: null,
        },
      };
    }

    const copyRefused: ImportReply<ImportCopySummary> = {
      schemaVersion: 2,
      ok: false,
      code: 'SOURCE_UNREADABLE',
      message: 'The card was unplugged.',
    };

    /** The real session service behind the window, so an illegal stage move fails the test. */
    function sessionTeka(overrides: Record<string, unknown> = {}): Record<string, unknown> {
      return baseTekaMocks({
        createImportSession: (input: Parameters<typeof createSession>[0]) =>
          wrapReply(() => createSession(input)),
        getImportSessionView: (root: string, id: string) =>
          wrapReply(() => getSessionWithContext(root, id)),
        setImportStage: (root: string, id: string, to: ImportStageName) =>
          wrapReply(() => setStage(root, id, to)),
        setImportSource: (root: string, id: string, source: string, kind: 'folder' | 'zip') =>
          wrapReply(() => setSource(root, id, source, kind)),
        setImportRawsDecision: (root: string, id: string, decision: 'edit-first' | 'pre-edited') =>
          wrapReply(() => setRawsDecision(root, id, decision)),
        pickIncomingFolder: vi.fn(async () => '/deliveries/studio-01'),
        ...overrides,
      });
    }

    async function mount(
      ctx: FakeDomContext,
      vault: string,
      onEnterClassify: (handoff: { sessionId: string; editedDir: string }) => void,
      initialResumeId?: string,
    ): Promise<void> {
      await act(async () => {
        ctx.root.render(
          React.createElement(importFlowMod.ImportFlow, { vault, onEnterClassify, initialResumeId }),
        );
      });
      await flushMicrotasks();
    }

    it('goes back from the first screens with the name and source kept, for the same import', async () => {
      const { vault, importsRoot } = makeVault();
      await withDomHarness(sessionTeka(), async (ctx) => {
        await mount(ctx, vault, vi.fn());
        await click(ctx, 'import-type-studio');
        await click(ctx, 'import-type-next');

        // Back before anything exists on disk keeps what was typed.
        await type(ctx, 'import-studio-name', 'Example Studio');
        await click(ctx, 'import-back');
        expect(byId(ctx.container, 'import-entry')).not.toBeNull();
        await click(ctx, 'import-type-next');
        expect(await shownName(ctx)).toBe('Example Studio');

        await click(ctx, 'import-next');
        await click(ctx, 'import-choose-folder');
        await waitForSelector(ctx.container, '[data-testid="import-counts"]');
        const [first] = listResumable(importsRoot);

        // Esc is the same as the visible Back.
        await act(async () => {
          ctx.win.dispatchEvent(
            new ctx.FakeDomKeyboardEvent('keydown', { key: 'Escape', cancelable: true }),
          );
        });
        expect(await shownName(ctx)).toBe('Example Studio');
        await click(ctx, 'import-next');
        await waitForSelector(ctx.container, '[data-testid="import-counts"]');
        expect(listResumable(importsRoot).map((record) => record.id)).toEqual([first.id]);

        await click(ctx, 'import-next');
        const summary = await waitForSelector(ctx.container, '[data-testid="import-summary"]');
        expect(summary.textContent).toContain('Copy the photos to work on');
        expect(summary.textContent).toContain('Your photos are not in the vault yet.');
        expect(byId(ctx.container, 'import-confirm')!.textContent).toBe(
          'Copy 2 images and continue',
        );

        // Another name replaces the import that has nothing in it yet.
        await click(ctx, 'import-back');
        await click(ctx, 'import-back');
        await type(ctx, 'import-studio-name', 'Second Studio');
        await click(ctx, 'import-next');
        await waitForSelector(ctx.container, '[data-testid="import-counts"]');
        const left = listResumable(importsRoot);
        expect(left).toHaveLength(1);
        expect(left[0].id).not.toBe(first.id);
        expect(getSession(importsRoot, first.id).stage).toBe('abandoned');
      });
    });

    it('shows Try again after a failed copy and copies the same import again', async () => {
      const { vault, importsRoot } = makeVault();
      const confirmImportCopy = vi
        .fn()
        .mockResolvedValueOnce(copyRefused)
        .mockRejectedValueOnce(new Error('The disk went away.'))
        .mockResolvedValueOnce(copyRefused)
        .mockResolvedValueOnce(copyOk());
      const onEnterClassify = vi.fn();
      await withDomHarness(sessionTeka({ confirmImportCopy }), async (ctx) => {
        await mount(ctx, vault, onEnterClassify);
        await click(ctx, 'import-type-studio');
        await click(ctx, 'import-type-next');
        await click(ctx, 'import-next');
        await click(ctx, 'import-choose-folder');
        await waitForSelector(ctx.container, '[data-testid="import-counts"]');
        await click(ctx, 'import-next');
        await click(ctx, 'import-confirm');

        const [record] = listResumable(importsRoot);
        expect(byId(ctx.container, 'import-copy-title')!.textContent).toBe('The copy did not finish');
        expect(byId(ctx.container, 'import-copy-error')!.textContent).toBe('The card was unplugged.');
        expect(byId(ctx.container, 'import-copy-retry')!.textContent).toBe('Try again');

        await click(ctx, 'import-copy-retry');
        expect(byId(ctx.container, 'import-copy-error')!.textContent).toBe('The disk went away.');

        // After a copy began, Back stops at the source: the name can no longer change.
        await click(ctx, 'import-back');
        await click(ctx, 'import-back');
        expect(byId(ctx.container, 'import-source-dropzone')).not.toBeNull();
        expect(byId(ctx.container, 'import-back')).toBeNull();
        await click(ctx, 'import-next');
        await click(ctx, 'import-confirm');

        await click(ctx, 'import-copy-retry');
        expect(confirmImportCopy).toHaveBeenCalledTimes(4);
        expect(confirmImportCopy.mock.calls.map((call) => call[1])).toEqual(
          Array(4).fill(record.id),
        );
        expect(getSession(importsRoot, record.id).stage).toBe('classify');
        expect(onEnterClassify).toHaveBeenCalledTimes(1);
        expect(onEnterClassify).toHaveBeenCalledWith({
          sessionId: record.id,
          editedDir: '/s/edited',
        });
      });
    });

    it('offers only Try again when the photos are copied but the next step failed', async () => {
      const { vault, importsRoot } = makeVault();
      const created = createSession({
        vault,
        branch: 'studio',
        context: SAMPLE_CONTEXT,
        studioName: 'Test Studio',
      });
      for (const stage of ['context', 'source', 'summary', 'copy'] as const) {
        setStage(importsRoot, created.id, stage);
      }
      let refuse = true;
      const onEnterClassify = vi.fn();
      const teka = sessionTeka({
        confirmImportCopy: vi.fn(async () => copyOk()),
        setImportStage: (root: string, id: string, to: ImportStageName) =>
          wrapReply(() => {
            if (refuse) {
              refuse = false;
              throw new ImportRefusalError('STAGE_ILLEGAL', 'Not now.');
            }
            return setStage(root, id, to);
          }),
      });
      await withDomHarness(teka, async (ctx) => {
        await mount(ctx, vault, onEnterClassify, created.id);
        await waitForSelector(ctx.container, '[data-testid="import-copy-retry"]');
        expect(byId(ctx.container, 'import-back')).toBeNull();
        await click(ctx, 'import-copy-retry');
        expect(getSession(importsRoot, created.id).stage).toBe('classify');
        expect(onEnterClassify).toHaveBeenCalledTimes(1);
      });
    });

    it('lets the camera-originals choice change on Back, and the button names what is copied', async () => {
      const { vault, importsRoot } = makeVault();
      const created = createSession({
        vault,
        branch: 'studio',
        context: SAMPLE_CONTEXT,
        studioName: 'Test Studio',
      });
      setStage(importsRoot, created.id, 'context');
      setStage(importsRoot, created.id, 'source');
      setSource(importsRoot, created.id, '/deliveries/studio-01', 'folder');
      setStage(importsRoot, created.id, 'raws');
      const teka = sessionTeka({
        confirmImportCopy: vi.fn(async () => copyOk(true)),
        probeImportSource: vi.fn(
          async (): Promise<ImportReply<ImportProbeSummary>> => ({
            schemaVersion: 2,
            ok: true,
            data: { ...makeProbeSummary('folder'), rawsFound: true, rawsByExtension: { '.cr3': 3 } },
          }),
        ),
      });
      await withDomHarness(teka, async (ctx) => {
        await mount(ctx, vault, vi.fn(), created.id);
        await click(ctx, 'import-raws-pre-edited');
        await click(ctx, 'import-raws-confirm');
        expect(byId(ctx.container, 'import-confirm')!.textContent).toBe(
          'Copy 2 images and continue',
        );

        await click(ctx, 'import-back');
        await click(ctx, 'import-back');
        expect(byId(ctx.container, 'import-source-dropzone')).not.toBeNull();
        await click(ctx, 'import-next');
        await click(ctx, 'import-raws-edit-first');
        await click(ctx, 'import-raws-confirm');
        expect(byId(ctx.container, 'import-confirm')!.textContent).toBe(
          'Copy 3 camera originals and continue',
        );

        await click(ctx, 'import-confirm');
        const waiting = await waitForSelector(ctx.container, '[data-testid="import-awaiting-edits"]');
        expect(waiting.textContent).toContain('Originals copied — waiting for your edited photos');
        expect(waiting.textContent).toContain('Your photos are not in the vault yet.');
      });
    });
  });
});
