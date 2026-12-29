import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import sharp from 'sharp';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { commitImport } from '../../src/core/import-session/commit';
import { confirmImport, type CopyProgress } from '../../src/core/import-session/copy';
import { planImport } from '../../src/core/import-session/plan';
import { probeSource } from '../../src/core/import-session/probe';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { LinuxPosixAdapter } from '../../src/core/platform/linux';
import { ProvenanceService } from '../../src/core/provenance/provenance-service';
import {
  createSession,
  decideShot,
  describeShot,
  setSource,
  setStage,
} from '../../src/core/import-session/service';
import type { ImportContext } from '../../src/shared/import-context';
import type {
  ImportCopyProgress,
  ImportCopySummary,
  ImportProbeSummary,
  ImportReply,
  ImportSessionRecordView,
  ImportSessionSnapshot,
  ImportSessionView,
  ResumableSummary,
} from '../../src/shared/import-session';
import type { TaskProgress } from '../../src/shared/progress';

const DATE = '2026-05-04T10:00:00.000Z';

const CONTEXT: ImportContext = {
  captureType: 'studio',
  photographer: 'Anna Nowak',
  eventName: '',
  credit: '',
  year: '2026',
  venue: '',
  city: 'Warsaw',
  country: 'Poland',
  curator: [],
  untitledWord: 'untitled',
  withArtists: [],
  artistName: 'Meret Oppenheim Katarzyna Kobro',
};

const tmpDirs: string[] = [];

afterAll(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

async function makeDelivery(): Promise<string> {
  const root = makeTempDir('teka-progress-delivery-');
  for (let i = 1; i <= 3; i += 1) {
    const filePath = path.join(root, `teka-progress-${String(i).padStart(3, '0')}.jpg`);
    await sharp({
      create: {
        width: 96 + i,
        height: 64,
        channels: 3,
        background: { r: 30 * i, g: 80, b: 160 },
      },
    })
      .jpeg({ quality: 85 })
      .toFile(filePath);
  }
  return root;
}

function expectMonotonic(events: readonly TaskProgress[], task: TaskProgress['task']): void {
  expect(events.length).toBeGreaterThan(0);
  const total = events[0].total;
  let previousDone = -1;
  for (const event of events) {
    expect(event.task).toBe(task);
    expect(event.total).toBe(total);
    expect(event.done).toBeGreaterThanOrEqual(previousDone);
    expect(event.done).toBeLessThanOrEqual(event.total);
    previousDone = event.done;
  }
  const last = events[events.length - 1];
  expect(last.done).toBe(last.total);
  expect(last.finished).toBe(true);
}

describe('long import processes emit TaskProgress', () => {
  it(
    'confirmImport, planImport and commitImport each end on a finished 100% update',
    async () => {
      const deliveryRoot = await makeDelivery();
      const vault = makeTempDir('teka-progress-vault-');
      const record = createSession({ vault, branch: 'studio', context: CONTEXT, dateIso: DATE });
      const importsRoot = path.join(vault, 'imports');
      const id = record.id;

      setStage(importsRoot, id, 'context');
      setStage(importsRoot, id, 'source');
      setSource(importsRoot, id, deliveryRoot, 'folder');
      setStage(importsRoot, id, 'summary');

      const copyEvents: TaskProgress[] = [];
      await confirmImport(importsRoot, id, { onTaskProgress: (p) => copyEvents.push(p) });
      expect(copyEvents.length).toBeGreaterThan(0);
      for (const event of copyEvents) {
        expect(event.task).toBe('copy');
      }
      const copyCountable = copyEvents.filter((e) => e.total > 0);
      expect(copyCountable.length).toBeGreaterThan(0);
      const copyTotal = copyCountable[0].total;
      let prevCopyDone = -1;
      for (const event of copyCountable) {
        expect(event.total).toBe(copyTotal);
        expect(event.done).toBeGreaterThanOrEqual(prevCopyDone);
        expect(event.done).toBeLessThanOrEqual(copyTotal);
        prevCopyDone = event.done;
      }
      const lastCopy = copyEvents[copyEvents.length - 1];
      expect(lastCopy.done).toBe(lastCopy.total);
      expect(lastCopy.total).toBe(copyTotal);
      expect(lastCopy.finished).toBe(true);

      setStage(importsRoot, id, 'copy');
      setStage(importsRoot, id, 'classify');

      const cards = await deriveSessionCards(importsRoot, id);
      expect(cards.length).toBeGreaterThan(0);
      for (const [index, card] of cards.entries()) {
        decideShot(importsRoot, id, card.cardId, 'artwork');
        describeShot(importsRoot, id, card.cardId, { workTitle: `Progress ${index + 1}` });
      }
      setStage(importsRoot, id, 'describe');

      const planEvents: TaskProgress[] = [];
      const planned = await planImport(importsRoot, id, {
        onProgress: (p) => planEvents.push(p),
      });
      expectMonotonic(planEvents, 'plan');

      const commitEvents: TaskProgress[] = [];
      const committed = await commitImport(importsRoot, id, planned.planId, {
        onProgress: (p) => commitEvents.push(p),
      });
      expect(committed.filesWritten).toBeGreaterThan(0);
      expectMonotonic(commitEvents, 'commit');
    },
    600000,
  );
});

const UNCOUNTABLE_PROBE_STAGES = new Set(['grouping']);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

async function makeGeneratedDelivery(count: number, rootDir: string): Promise<void> {
  fs.mkdirSync(rootDir, { recursive: true });
  for (let i = 1; i <= count; i += 1) {
    const filePath = path.join(rootDir, `studio-work-${String(i).padStart(3, '0')}.jpg`);
    await sharp({
      create: {
        width: 96 + i * 4,
        height: 72,
        channels: 3,
        background: { r: (i * 35) % 255, g: 90, b: 140 },
      },
    })
      .jpeg({ quality: 85 })
      .toFile(filePath);
  }
}

function deduplicateStages(events: readonly TaskProgress[]): string[] {
  const stages: string[] = [];
  for (const event of events) {
    const stage = event.stage ?? '';
    if (stages[stages.length - 1] !== stage) {
      stages.push(stage);
    }
  }
  return stages;
}

function lastStageIndex(events: readonly TaskProgress[], stage: string): number {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i].stage === stage) return i;
  }
  return -1;
}

function assertStageMonotonic(events: readonly TaskProgress[], expectedTotal: number): void {
  expect(events.length).toBeGreaterThan(0);
  let prevDone = -1;
  for (const event of events) {
    expect(event.total).toBe(expectedTotal);
    expect(event.done).toBeGreaterThanOrEqual(prevDone);
    expect(event.done).toBeLessThanOrEqual(expectedTotal);
    prevDone = event.done;
  }
  expect(events[events.length - 1].done).toBe(expectedTotal);
}

describe('probeSource progress stages', () => {
  it('emits scanning -> metadata -> grouping in order on a folder of N generated files', async () => {
    const fileCount = 6;
    const deliveryDir = makeTempDir('teka-probe-folder-');
    const cacheDir = makeTempDir('teka-probe-cache-');
    await makeGeneratedDelivery(fileCount, deliveryDir);

    const events: TaskProgress[] = [];
    const probe = await probeSource(
      deliveryDir,
      new LinuxPosixAdapter({ cacheBaseDirOverride: cacheDir }),
      { onProgress: (p) => events.push(p) },
    );

    expect(probe.kind).toBe('folder');
    expect(probe.imageCount).toBe(fileCount);

    for (const event of events) {
      expect(event.task).toBe('probe');
      expect(event.label?.trim().length).toBeGreaterThan(0);
      if (!UNCOUNTABLE_PROBE_STAGES.has(event.stage ?? '')) {
        expect(event.total).toBeGreaterThan(0);
      }
    }

    expect(deduplicateStages(events)).toEqual(['scanning', 'metadata', 'grouping']);

    const scanning = events.filter((e) => e.stage === 'scanning');
    const metadata = events.filter((e) => e.stage === 'metadata');
    const grouping = events.filter((e) => e.stage === 'grouping');

    assertStageMonotonic(scanning, fileCount);
    assertStageMonotonic(metadata, fileCount);
    expect(metadata.length).toBeGreaterThan(1);

    const lastMetadataIdx = lastStageIndex(events, 'metadata');
    const firstGroupingIdx = events.findIndex((e) => e.stage === 'grouping');
    expect(lastMetadataIdx).toBeLessThan(firstGroupingIdx);
    expect(events[lastMetadataIdx].done).toBe(fileCount);
    expect(events[lastMetadataIdx].total).toBe(fileCount);

    for (const event of grouping) {
      expect(event.total).toBe(0);
    }
    expect(events[events.length - 1].finished).toBe(true);
  });

  it('emits extracting first on a zip delivery followed by scanning -> metadata -> grouping', async () => {
    const fileCount = 4;
    const parentDir = makeTempDir('teka-probe-zip-');
    const cacheDir = makeTempDir('teka-probe-zip-cache-');
    const deliveryDir = path.join(parentDir, 'delivery');
    await makeGeneratedDelivery(fileCount, deliveryDir);
    const zipPath = path.join(parentDir, 'delivery.zip');
    execFileSync('zip', ['-qr', zipPath, 'delivery'], { cwd: parentDir });

    const events: TaskProgress[] = [];
    const probe = await probeSource(
      zipPath,
      new LinuxPosixAdapter({ cacheBaseDirOverride: cacheDir }),
      { onProgress: (p) => events.push(p) },
    );

    expect(probe.kind).toBe('zip');
    expect(probe.imageCount).toBe(fileCount);
    expect(events.length).toBeGreaterThan(0);
    expect(events[0].stage).toBe('extracting');
    expect(deduplicateStages(events)).toEqual(['extracting', 'scanning', 'metadata', 'grouping']);

    for (const event of events) {
      expect(event.task).toBe('probe');
      expect(event.label?.trim().length).toBeGreaterThan(0);
      if (!UNCOUNTABLE_PROBE_STAGES.has(event.stage ?? '')) {
        expect(event.total).toBeGreaterThan(0);
      }
    }

    const extracting = events.filter((e) => e.stage === 'extracting');
    assertStageMonotonic(extracting, extracting[0].total);

    const metadata = events.filter((e) => e.stage === 'metadata');
    assertStageMonotonic(metadata, fileCount);

    const lastMetadataIdx = lastStageIndex(events, 'metadata');
    const firstGroupingIdx = events.findIndex((e) => e.stage === 'grouping');
    expect(lastMetadataIdx).toBeLessThan(firstGroupingIdx);
    expect(events[events.length - 1].finished).toBe(true);
  });
});

interface StepSourceModule {
  StepSource: React.FC<{
    initialPath?: string | null;
    initialKind?: 'folder' | 'zip' | null;
    initialProbe?: ImportProbeSummary | null;
    onNext: (payload: {
      sourcePath: string;
      kind: 'folder' | 'zip';
      probe: ImportProbeSummary;
    }) => void;
    busy: boolean;
    error: string | null;
  }>;
}

function makeProbeSummary(kind: 'folder' | 'zip'): ImportProbeSummary {
  return {
    kind,
    imageCount: 6,
    totalBytes: 8192,
    shotCount: 6,
    subfolderCount: 0,
    rawsFound: false,
    rawsByExtension: {},
    outlierNotices: [],
    importContext: null,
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

    get className(): string {
      return this.getAttribute('class') ?? '';
    }

    set className(v: string) {
      this.setAttribute('class', v);
    }

    attachEvent(): void {}
    detachEvent(): void {}

    querySelectorAll(selector: string): FakeDomElement[] {
      const out: FakeDomElement[] = [];
      const attrMatch = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/);
      const visit = (node: FakeDomNode): void => {
        for (const child of node.childNodes) {
          if (child instanceof FakeDomElement) {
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
  }

  class FakeDomWindow extends FakeDomTarget {
    readonly document: FakeDomDocument;
    readonly window: FakeDomWindow;
    readonly Node = FakeDomNode;
    readonly Element = FakeDomElement;
    readonly HTMLElement = FakeDomElement;
    readonly HTMLInputElement = FakeDomElement;
    readonly HTMLIFrameElement = FakeDomIFrameElement;
    readonly Event = FakeDomEvent;
    readonly KeyboardEvent = FakeDomEvent;
    readonly MouseEvent = FakeDomEvent;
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
  return { doc, win, FakeDomNode, FakeDomElement, FakeDomIFrameElement, FakeDomEvent };
}

describe('StepSource progress bar while analysing', () => {
  let server: ViteDevServer;
  let stepSourceMod: StepSourceModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    stepSourceMod = (await server.ssrLoadModule(
      '/src/renderer/components/import/StepSource.tsx',
    )) as StepSourceModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  async function withDomHarness(
    tekaBridge: Record<string, unknown>,
    run: (ctx: {
      container: ReturnType<typeof createFakeDom>['doc']['body'];
      FakeDomEvent: ReturnType<typeof createFakeDom>['FakeDomEvent'];
    }) => Promise<void>,
  ): Promise<void> {
    const { doc, win, FakeDomNode, FakeDomElement, FakeDomIFrameElement, FakeDomEvent } =
      createFakeDom();
    win.teka = tekaBridge;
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
      'Event',
      'IS_REACT_ACT_ENVIRONMENT',
    ] as const;
    const saved = new Map<string, { had: boolean; value: unknown }>();
    for (const key of keys) {
      saved.set(key, {
        had: Object.prototype.hasOwnProperty.call(g, key),
        value: g[key],
      });
    }

    g.window = win;
    g.document = doc;
    g.Node = FakeDomNode;
    g.Element = FakeDomElement;
    g.HTMLElement = FakeDomElement;
    g.HTMLInputElement = FakeDomElement;
    g.HTMLIFrameElement = FakeDomIFrameElement;
    g.Event = FakeDomEvent;
    g.IS_REACT_ACT_ENVIRONMENT = true;

    const root = createRoot(container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          React.createElement(stepSourceMod.StepSource, {
            onNext: () => undefined,
            busy: false,
            error: null,
          }),
        );
      });

      await run({ container, FakeDomEvent });
    } finally {
      await act(async () => {
        root.unmount();
      });
      for (const key of keys) {
        const prev = saved.get(key);
        if (prev?.had) {
          g[key] = prev.value;
        } else {
          delete g[key];
        }
      }
    }
  }

  it('shows a captioned progress bar while probing and hides it once resolved', async () => {
    let capturedOnProgress: ((p: TaskProgress) => void) | undefined;
    let resolveProbe!: (value: ImportReply<ImportProbeSummary>) => void;

    const probeImportSource = vi.fn(
      (
        _candidate: string,
        options?: { onProgress?: (p: TaskProgress) => void },
      ): Promise<ImportReply<ImportProbeSummary>> => {
        capturedOnProgress = options?.onProgress;
        return new Promise((resolve) => {
          resolveProbe = resolve;
        });
      },
    );

    await withDomHarness(
      {
        pickIncomingFolder: vi.fn(async () => '/deliveries/studio-01'),
        pickIncomingZip: vi.fn(async () => null),
        probeImportSource,
        getPathForFile: () => '',
      },
      async ({ container, FakeDomEvent }) => {
        expect(container.querySelector('[data-testid="progress-bar"]')).toBeNull();

        const folderBtn = container.querySelector('[data-testid="import-choose-folder"]');
        await act(async () => {
          folderBtn!.dispatchEvent(new FakeDomEvent('click', { bubbles: true, cancelable: true }));
        });

        const initialBar = container.querySelector('[data-testid="progress-bar"]');
        expect(initialBar).not.toBeNull();
        expect(initialBar!.getAttribute('role')).toBe('progressbar');
        expect(initialBar!.getAttribute('aria-valuenow')).toBeNull();
        expect(initialBar!.textContent).toContain('Looking through the photos…');
        expect(initialBar!.textContent).not.toContain('0%');

        await act(async () => {
          capturedOnProgress?.({
            task: 'probe',
            stage: 'metadata',
            done: 3,
            total: 6,
            label: 'Reading metadata',
          });
        });

        const activeBar = container.querySelector('[data-testid="progress-bar"]');
        expect(activeBar).not.toBeNull();
        expect(activeBar!.getAttribute('aria-valuenow')).toBe('50');
        expect(activeBar!.textContent).toContain('Reading metadata');
        expect(activeBar!.textContent).toContain('3 of 6');
        expect(activeBar!.textContent).toContain('50%');

        await act(async () => {
          capturedOnProgress?.({
            task: 'probe',
            stage: 'grouping',
            done: 0,
            total: 0,
            label: 'Grouping shots',
          });
        });

        const groupingBar = container.querySelector('[data-testid="progress-bar"]');
        expect(groupingBar).not.toBeNull();
        expect(groupingBar!.getAttribute('aria-valuenow')).toBeNull();
        expect(groupingBar!.textContent).toContain('Grouping shots');

        await act(async () => {
          resolveProbe({
            schemaVersion: 2,
            ok: true,
            data: makeProbeSummary('folder'),
          });
        });

        expect(container.querySelector('[data-testid="progress-bar"]')).toBeNull();
        expect(container.querySelector('[data-testid="import-counts"]')?.textContent).toBe(
          '6 images · 6 shots',
        );
      },
    );
  });

  it('hides the progress bar and leaves the error visible when a probe fails', async () => {
    let resolveProbe!: (value: ImportReply<ImportProbeSummary>) => void;

    const probeImportSource = vi.fn(
      (): Promise<ImportReply<ImportProbeSummary>> =>
        new Promise((resolve) => {
          resolveProbe = resolve;
        }),
    );

    await withDomHarness(
      {
        pickIncomingFolder: vi.fn(async () => '/deliveries/empty'),
        pickIncomingZip: vi.fn(async () => null),
        probeImportSource,
        getPathForFile: () => '',
      },
      async ({ container, FakeDomEvent }) => {
        const folderBtn = container.querySelector('[data-testid="import-choose-folder"]');
        await act(async () => {
          folderBtn!.dispatchEvent(new FakeDomEvent('click', { bubbles: true, cancelable: true }));
        });

        expect(container.querySelector('[data-testid="progress-bar"]')).not.toBeNull();

        await act(async () => {
          resolveProbe({
            schemaVersion: 2,
            ok: false,
            code: 'SOURCE_EMPTY',
            message: 'The source contains no image files.',
            nextSteps: [],
          });
        });

        expect(container.querySelector('[data-testid="progress-bar"]')).toBeNull();
        expect(container.querySelector('[data-testid="import-source-error"]')?.textContent).toBe(
          'The source contains no image files.',
        );
      },
    );

    let rejectProbe!: (err: Error) => void;
    const rejectingProbe = vi.fn(
      (): Promise<ImportReply<ImportProbeSummary>> =>
        new Promise((_resolve, reject) => {
          rejectProbe = reject;
        }),
    );

    await withDomHarness(
      {
        pickIncomingFolder: vi.fn(async () => '/deliveries/unreadable'),
        pickIncomingZip: vi.fn(async () => null),
        probeImportSource: rejectingProbe,
        getPathForFile: () => '',
      },
      async ({ container, FakeDomEvent }) => {
        const folderBtn = container.querySelector('[data-testid="import-choose-folder"]');
        await act(async () => {
          folderBtn!.dispatchEvent(new FakeDomEvent('click', { bubbles: true, cancelable: true }));
        });

        expect(container.querySelector('[data-testid="progress-bar"]')).not.toBeNull();

        await act(async () => {
          rejectProbe(new Error('Disk unreadable'));
        });

        expect(container.querySelector('[data-testid="progress-bar"]')).toBeNull();
        expect(container.querySelector('[data-testid="import-source-error"]')?.textContent).toBe(
          'Disk unreadable',
        );
      },
    );
  });
});

describe('preload probeImportSource subscription lifecycle', () => {
  it('filters teka:importTaskProgress by request id and unsubscribes in finally on resolve and reject', async () => {
    vi.resetModules();
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const invokeMock = vi.fn();

    vi.doMock('electron', () => ({
      contextBridge: {
        exposeInMainWorld: (_name: string, api: unknown) => {
          (globalThis as unknown as { __exposedApi?: unknown }).__exposedApi = api;
        },
      },
      ipcRenderer: {
        on: (channel: string, listener: (...args: unknown[]) => void) => {
          let set = listeners.get(channel);
          if (!set) {
            set = new Set();
            listeners.set(channel, set);
          }
          set.add(listener);
        },
        removeListener: (channel: string, listener: (...args: unknown[]) => void) => {
          listeners.get(channel)?.delete(listener);
        },
        invoke: invokeMock,
      },
      webFrame: { setZoomFactor: vi.fn() },
      webUtils: { getPathForFile: vi.fn(() => '') },
    }));

    try {
      await import('../../src/electron/preload');
      const api = (
        globalThis as unknown as {
          __exposedApi: {
            probeImportSource: (
              p: string,
              opts?: { onProgress?: (p: TaskProgress) => void },
            ) => Promise<unknown>;
          };
        }
      ).__exposedApi;

      // Resolve path: only matching requestId events reach the callback, then listener is removed.
      let resolveInvoke!: (v: unknown) => void;
      invokeMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveInvoke = resolve;
          }),
      );
      const received: TaskProgress[] = [];
      const p1 = api.probeImportSource('/deliveries/a', { onProgress: (p) => received.push(p) });

      expect(invokeMock).toHaveBeenCalledTimes(1);
      const reqId1 = invokeMock.mock.calls[0][2] as string;
      expect(typeof reqId1).toBe('string');
      expect(listeners.get('teka:importTaskProgress')?.size).toBe(1);

      for (const fn of listeners.get('teka:importTaskProgress') ?? []) {
        fn({}, { id: 'other-request', progress: { task: 'probe', stage: 'scanning', done: 1, total: 2 } });
        fn({}, { id: reqId1, progress: { task: 'probe', stage: 'scanning', done: 1, total: 2, label: 'Scanning files' } });
      }
      expect(received).toHaveLength(1);
      expect(received[0].stage).toBe('scanning');

      resolveInvoke({ schemaVersion: 2, ok: true, data: makeProbeSummary('folder') });
      await p1;
      expect(listeners.get('teka:importTaskProgress')?.size).toBe(0);

      // Reject path: listener is still removed in finally.
      invokeMock.mockRejectedValueOnce(new Error('IPC failure'));
      await expect(
        api.probeImportSource('/deliveries/b', { onProgress: () => undefined }),
      ).rejects.toThrow('IPC failure');
      expect(listeners.get('teka:importTaskProgress')?.size).toBe(0);
    } finally {
      delete (globalThis as unknown as { __exposedApi?: unknown }).__exposedApi;
      vi.doUnmock('electron');
      vi.resetModules();
    }
  });
});

function makePatternPixels(width: number, height: number, period: number): Buffer {
  const buffer = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const light = (Math.floor(x / period) + Math.floor(y / period)) % 2 === 0;
      const offset = (y * width + x) * 3;
      buffer[offset] = light ? 235 : 20;
      buffer[offset + 1] = light ? 190 : 40;
      buffer[offset + 2] = light ? 110 : 60;
    }
  }
  return buffer;
}

describe('confirmImport copy progress lifecycle', () => {
  it('emits pre-copy indeterminate stages, never hits 100% before the final verify hash, and emits matching before completion', async () => {
    const deliveryDir = makeTempDir('teka-copy-order-delivery-');
    for (let i = 1; i <= 2; i += 1) {
      const filePath = path.join(deliveryDir, `file-${String(i).padStart(3, '0')}.jpg`);
      await sharp(makePatternPixels(96 + i * 4, 64, i * 4), {
        raw: { width: 96 + i * 4, height: 64, channels: 3 },
      })
        .jpeg({ quality: 85 })
        .toFile(filePath);
    }

    const vault = makeTempDir('teka-copy-order-vault-');
    const record = createSession({ vault, branch: 'studio', context: CONTEXT, dateIso: DATE });
    const importsRoot = path.join(vault, 'imports');
    const sessionDir = path.join(importsRoot, record.folderName);
    const id = record.id;

    setStage(importsRoot, id, 'context');
    setStage(importsRoot, id, 'source');
    setSource(importsRoot, id, deliveryDir, 'folder');
    setStage(importsRoot, id, 'summary');

    const copyEvents: CopyProgress[] = [];
    const taskEvents: TaskProgress[] = [];
    const timeline: string[] = [];

    const origCreateReadStream = fs.createReadStream;
    const readStreamSpy = vi
      .spyOn(fs, 'createReadStream')
      .mockImplementation(((filePath: fs.PathLike, options?: unknown) => {
        const stream = origCreateReadStream(
          filePath,
          options as Parameters<typeof fs.createReadStream>[1],
        );
        const asStr = String(filePath);
        if (asStr.startsWith(sessionDir)) {
          stream.on('end', () => {
            timeline.push(`verify-read-end:${path.basename(asStr)}`);
          });
        }
        return stream;
      }) as typeof fs.createReadStream);

    try {
      await confirmImport(importsRoot, id, {
        onProgress: (p) => {
          copyEvents.push(p);
          timeline.push(`copy:${p.phase}:${p.done}/${p.total}`);
        },
        onTaskProgress: (p) => {
          taskEvents.push(p);
          timeline.push(`task:${p.stage ?? 'finish'}:${p.done}/${p.total}${p.finished ? ':finished' : ''}`);
        },
      });
    } finally {
      readStreamSpy.mockRestore();
    }

    // Pre-copy indeterminate stages precede copying file 1
    expect(copyEvents[0]).toEqual({
      phase: 'preparing',
      done: 0,
      total: 0,
      label: 'Preparing delivery…',
    });
    expect(copyEvents[1]).toEqual({
      phase: 'reading',
      done: 0,
      total: 0,
      label: 'Reading delivery metadata…',
    });
    expect(copyEvents[2]).toEqual({ phase: 'copying', done: 0, total: 2 });

    // Every verify event comes strictly after its file's read-back hash stream finishes
    const verify1End = timeline.indexOf('verify-read-end:file-001.jpg');
    const verify1Emit = timeline.indexOf('copy:verifying:1/2');
    expect(verify1End).toBeGreaterThan(-1);
    expect(verify1Emit).toBeGreaterThan(verify1End);

    const verify2End = timeline.indexOf('verify-read-end:file-002.jpg');
    const firstFullCopyTick = timeline.findIndex(
      (entry) => entry.startsWith('copy:') && entry.endsWith(':2/2'),
    );
    const firstFullTaskTick = timeline.findIndex(
      (entry) => entry.startsWith('task:') && entry.includes(':2/2'),
    );
    expect(verify2End).toBeGreaterThan(-1);
    expect(firstFullCopyTick).toBeGreaterThan(verify2End);
    expect(firstFullTaskTick).toBeGreaterThan(verify2End);

    // Matching is emitted after final verify and before completion
    const matchingIdx = timeline.indexOf('copy:matching:0/0');
    const finishIdx = timeline.indexOf('task:finish:2/2:finished');
    expect(matchingIdx).toBeGreaterThan(firstFullCopyTick);
    expect(finishIdx).toBeGreaterThan(matchingIdx);

    // TaskProgress pre-copy events carry indeterminate total: 0
    expect(taskEvents[0]).toEqual({
      task: 'copy',
      stage: 'preparing',
      done: 0,
      total: 0,
      label: 'Preparing delivery…',
    });
    expect(taskEvents[1]).toEqual({
      task: 'copy',
      stage: 'reading',
      done: 0,
      total: 0,
      label: 'Reading delivery metadata…',
    });
  });

  it('emits matching 0 / N before hashing the first asset when provenance runs', async () => {
    const deliveryDir = makeTempDir('teka-copy-matching-delivery-');
    await sharp(makePatternPixels(96, 64, 4), {
      raw: { width: 96, height: 64, channels: 3 },
    })
      .jpeg({ quality: 85 })
      .toFile(path.join(deliveryDir, 'shot-001.jpg'));
    await sharp(makePatternPixels(100, 64, 7), {
      raw: { width: 100, height: 64, channels: 3 },
    })
      .jpeg({ quality: 85 })
      .toFile(path.join(deliveryDir, 'shot-002.cr3'));

    const vault = makeTempDir('teka-copy-matching-vault-');
    const record = createSession({ vault, branch: 'studio', context: CONTEXT, dateIso: DATE });
    const importsRoot = path.join(vault, 'imports');
    const id = record.id;

    setStage(importsRoot, id, 'context');
    setStage(importsRoot, id, 'source');
    setSource(importsRoot, id, deliveryDir, 'folder');
    setStage(importsRoot, id, 'summary');

    const timeline: string[] = [];
    const copyEvents: CopyProgress[] = [];

    const origFingerprint = ProvenanceService.prototype.fingerprintAsset;
    const fpSpy = vi
      .spyOn(ProvenanceService.prototype, 'fingerprintAsset')
      .mockImplementation(async function (this: ProvenanceService, assetId: string, fsPath: string) {
        timeline.push(`fingerprint-start:${assetId}`);
        return origFingerprint.call(this, assetId, fsPath);
      });

    try {
      await confirmImport(importsRoot, id, {
        onProgress: (p) => {
          copyEvents.push(p);
          timeline.push(`copy:${p.phase}:${p.done}/${p.total}`);
        },
      });
    } finally {
      fpSpy.mockRestore();
    }

    const matchingZeroIdx = timeline.indexOf('copy:matching:0/0');
    const matchingCountZeroIdx = timeline.indexOf('copy:matching:0/3');
    const firstFingerprintIdx = timeline.findIndex((entry) => entry.startsWith('fingerprint-start:'));

    expect(matchingZeroIdx).toBeGreaterThan(-1);
    expect(matchingCountZeroIdx).toBeGreaterThan(matchingZeroIdx);
    expect(firstFingerprintIdx).toBeGreaterThan(matchingCountZeroIdx);

    const matchingEvents = copyEvents.filter((e) => e.phase === 'matching');
    expect(matchingEvents).toEqual([
      { phase: 'matching', done: 0, total: 0 },
      { phase: 'matching', done: 0, total: 3 },
      { phase: 'matching', done: 1, total: 3 },
      { phase: 'matching', done: 2, total: 3 },
      { phase: 'matching', done: 3, total: 3 },
    ]);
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

describe('ImportFlow Classify handoff progress', () => {
  let server: ViteDevServer;
  let importFlowMod: ImportFlowModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    importFlowMod = (await server.ssrLoadModule(
      '/src/renderer/components/import/ImportFlow.tsx',
    )) as ImportFlowModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  it('shows Preparing delivery… at start and Preparing shots for Classify… until Classify mounts', async () => {
    const { doc, win, FakeDomNode, FakeDomElement, FakeDomIFrameElement, FakeDomEvent } =
      createFakeDom();

    const snapshot: ImportSessionSnapshot = {
      schemaVersion: 2,
      id: 'sess-1',
      branch: 'studio',
      folderName: '2026-05-04 Studio',
      stage: 'summary',
      createdAt: DATE,
      updatedAt: DATE,
      rawsDecision: null,
      sourcePath: '/deliveries/studio-01',
      sourceKind: 'folder',
    };
    const recordView: ImportSessionRecordView = {
      ...snapshot,
      shots: {},
      splits: [],
      joins: [],
    };

    let capturedCopyProgress: ((p: ImportCopyProgress) => void) | undefined;
    let resolveCopy!: (value: ImportReply<ImportCopySummary>) => void;
    const stageResolvers: Array<(value: ImportReply<ImportSessionSnapshot>) => void> = [];
    let resolveEnterClassify!: () => void;

    const confirmImportCopy = vi.fn(
      (
        _root: string,
        _id: string,
        onProgress?: (p: ImportCopyProgress) => void,
      ): Promise<ImportReply<ImportCopySummary>> => {
        capturedCopyProgress = onProgress;
        return new Promise((resolve) => {
          resolveCopy = resolve;
        });
      },
    );

    const setImportStage = vi.fn(
      (): Promise<ImportReply<ImportSessionSnapshot>> =>
        new Promise((resolve) => {
          stageResolvers.push(resolve);
        }),
    );

    const onEnterClassify = vi.fn(
      (): Promise<void> =>
        new Promise((resolve) => {
          resolveEnterClassify = resolve;
        }),
    );

    win.teka = {
      listResumableImports: vi.fn(async (): Promise<ImportReply<ResumableSummary[]>> => ({
        schemaVersion: 2,
        ok: true,
        data: [],
      })),
      getArtistProfile: vi.fn(async () => null),
      getUserProfile: vi.fn(async () => null),
      getIngestDefaults: vi.fn(async () => null),
      nextStudioImportName: vi.fn(async () => '2026-05-04 Studio'),
      getImportSessionView: vi.fn(async (): Promise<ImportReply<ImportSessionView>> => ({
        schemaVersion: 2,
        ok: true,
        data: {
          record: recordView,
          context: CONTEXT,
          sessionDir: '/vault/imports/2026-05-04 Studio',
        },
      })),
      probeImportSource: vi.fn(async (): Promise<ImportReply<ImportProbeSummary>> => ({
        schemaVersion: 2,
        ok: true,
        data: makeProbeSummary('folder'),
      })),
      confirmImportCopy,
      setImportStage,
    };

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
      'Event',
      'IS_REACT_ACT_ENVIRONMENT',
    ] as const;
    const saved = new Map<string, { had: boolean; value: unknown }>();
    for (const key of keys) {
      saved.set(key, {
        had: Object.prototype.hasOwnProperty.call(g, key),
        value: g[key],
      });
    }

    g.window = win;
    g.document = doc;
    g.Node = FakeDomNode;
    g.Element = FakeDomElement;
    g.HTMLElement = FakeDomElement;
    g.HTMLInputElement = FakeDomElement;
    g.HTMLIFrameElement = FakeDomIFrameElement;
    g.Event = FakeDomEvent;
    g.IS_REACT_ACT_ENVIRONMENT = true;

    const root = createRoot(container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          React.createElement(importFlowMod.ImportFlow, {
            vault: '/vault',
            onEnterClassify,
            initialResumeId: 'sess-1',
          }),
        );
      });

      const confirmBtn = container.querySelector('[data-testid="import-confirm"]');
      expect(confirmBtn).not.toBeNull();

      await act(async () => {
        confirmBtn!.dispatchEvent(new FakeDomEvent('click', { bubbles: true, cancelable: true }));
      });

      // Initial indeterminate state while preparing
      const prepBar = container.querySelector('[data-testid="progress-bar"]');
      expect(prepBar).not.toBeNull();
      expect(prepBar!.getAttribute('data-indeterminate')).toBe('true');
      expect(prepBar!.getAttribute('aria-valuenow')).toBeNull();
      expect(prepBar!.textContent).toContain('Preparing delivery…');
      expect(prepBar!.textContent).not.toContain('0%');

      // Drive a verifying 100% update
      await act(async () => {
        capturedCopyProgress?.({ phase: 'verifying', done: 2, total: 2 });
      });
      const verifiedBar = container.querySelector('[data-testid="progress-bar"]');
      expect(verifiedBar!.getAttribute('aria-valuenow')).toBe('100');
      expect(verifiedBar!.textContent).toContain('100%');

      // Resolve confirmImportCopy while setImportStage & onEnterClassify are still pending
      await act(async () => {
        resolveCopy({
          schemaVersion: 2,
          ok: true,
          data: {
            sessionDir: '/vault/imports/2026-05-04 Studio',
            rawDir: '/vault/imports/2026-05-04 Studio/raw',
            editedDir: '/vault/imports/2026-05-04 Studio/edited',
            copiedCount: 2,
            skippedCount: 0,
            totalBytes: 4096,
            rawsAwaitingEdits: false,
            notification: null,
          },
        });
      });

      const handoffBar = container.querySelector('[data-testid="progress-bar"]');
      expect(handoffBar).not.toBeNull();
      expect(handoffBar!.getAttribute('data-indeterminate')).toBe('true');
      expect(handoffBar!.getAttribute('aria-valuenow')).toBeNull();
      expect(handoffBar!.textContent).toContain('Preparing shots for Classify…');

      // Resolve setImportStage('copy') and setImportStage('classify')
      await act(async () => {
        stageResolvers.shift()?.({ schemaVersion: 2, ok: true, data: { ...snapshot, stage: 'copy' } });
      });
      await act(async () => {
        stageResolvers.shift()?.({ schemaVersion: 2, ok: true, data: { ...snapshot, stage: 'classify' } });
      });

      // Still showing handoff bar while onEnterClassify awaits getImportCards
      const stillHandoffBar = container.querySelector('[data-testid="progress-bar"]');
      expect(stillHandoffBar).not.toBeNull();
      expect(stillHandoffBar!.getAttribute('data-indeterminate')).toBe('true');
      expect(stillHandoffBar!.textContent).toContain('Preparing shots for Classify…');

      // Resolve onEnterClassify: progress bar clears
      await act(async () => {
        resolveEnterClassify();
      });
      expect(container.querySelector('[data-testid="progress-bar"]')).toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      for (const key of keys) {
        const prev = saved.get(key);
        if (prev?.had) g[key] = prev.value;
        else delete g[key];
      }
    }
  });
});
