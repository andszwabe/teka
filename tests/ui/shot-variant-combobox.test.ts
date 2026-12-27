import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDefaultBatchDefaults,
  createInitialCardDraft,
  type CardDraft,
} from '../../src/shared/ingest-draft';
import { ARTWORK_SHOT_VARIANTS } from '../../src/shared/shot-variants';
import type {
  BatchIngestDefaults,
  FileRecord,
  ImageStack,
  IngestCard,
  IngestCardFile,
} from '../../src/shared/types';

interface EscapeDocumentLike {
  activeElement?: unknown;
}

interface EscapeWindowLike {
  document?: EscapeDocumentLike | null;
  addEventListener: (
    type: 'keydown',
    listener: (e: unknown) => void,
    options?: boolean,
  ) => void;
  removeEventListener: (
    type: 'keydown',
    listener: (e: unknown) => void,
    options?: boolean,
  ) => void;
}

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const BACK_HELP = 'Back of the work (verso): signature, inscription, stamp or label';

interface ShotVariantComboboxModule {
  ShotVariantCombobox: React.FC<{
    value: string;
    options: readonly { value: string; label: string; help?: string }[];
    onChange: (value: string) => void;
    testId: string;
    className?: string;
    'aria-label'?: string;
  }>;
}

/**
 * A hand-rolled DOM for React 19 + createRoot + act (vitest runs in `node`).
 * Adapted from the same harness in `tests/ui/event-name-autofill.test.ts` and
 * `tests/ui/date-field-formatting.test.ts`, adding the input methods this combobox calls.
 */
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
    selectionStart = 0;
    selectionEnd = 0;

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
  g.HTMLButtonElement = FakeDomElement;
  g.HTMLIFrameElement = FakeDomIFrameElement;
  g.Event = FakeDomEvent;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  const nativeValueSetter = Object.getOwnPropertyDescriptor(FakeDomElement.prototype, 'value')?.set;

  const focusOn = async (el: FakeDomElement): Promise<void> => {
    await act(async () => {
      doc.activeElement = el;
      el.dispatchEvent(new FakeDomEvent('focusin', { bubbles: true }));
    });
  };

  const typeInto = async (el: FakeDomElement, text: string): Promise<void> => {
    await act(async () => {
      doc.activeElement = el;
      nativeValueSetter?.call(el, text);
      el.dispatchEvent(new FakeDomEvent('input', { bubbles: true }));
      // Without a live window at module init React uses its onChange polyfill, which reads the
      // value on keyup rather than input — the same reason the DateField tests dispatch keyup.
      el.dispatchEvent(new FakeDomEvent('keyup', { bubbles: true }));
    });
  };

  const pressKey = async (
    el: FakeDomElement,
    key: string,
    mods: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {},
  ): Promise<FakeDomEvent> => {
    const ev = new FakeDomEvent('keydown', { key, bubbles: true, cancelable: true, ...mods });
    await act(async () => {
      el.dispatchEvent(ev);
    });
    return ev;
  };

  const clickOn = async (el: FakeDomElement): Promise<void> => {
    await act(async () => {
      el.dispatchEvent(new FakeDomEvent('click', { bubbles: true, cancelable: true }));
    });
  };

  const blurFrom = async (el: FakeDomElement): Promise<void> => {
    await act(async () => {
      el.dispatchEvent(new FakeDomEvent('focusout', { bubbles: true }));
    });
  };

  const mouseDownOn = async (el: FakeDomElement): Promise<void> => {
    await act(async () => {
      el.dispatchEvent(new FakeDomEvent('mousedown', { bubbles: true, cancelable: true }));
    });
  };

  const restore = (): void => {
    for (const key of keys) {
      const prev = saved.get(key);
      if (prev?.had) g[key] = prev.value;
      else delete g[key];
    }
  };

  return {
    win,
    doc,
    container,
    body: doc.body,
    focusOn,
    typeInto,
    pressKey,
    clickOn,
    blurFrom,
    mouseDownOn,
    restore,
  };
}

type DomHandle = ReturnType<typeof createMinimalDom>;

interface KeyboardFocusModule {
  attachEscapeBlurListener: (
    win: EscapeWindowLike | null | undefined,
    doc?: EscapeDocumentLike | null,
  ) => () => void;
}

interface DescribeStageModule {
  DescribeStage: React.FC<Record<string, unknown>>;
}

interface DetailsPanelModule {
  DetailsPanel: React.FC<Record<string, unknown>>;
}

interface IngestWizardModule {
  createSplitCardDrafts: (
    prevDrafts: Readonly<Record<string, CardDraft>>,
    prevCards: readonly IngestCard[],
    nextCards: readonly IngestCard[],
    sourceCardId: string,
    newCardId: string,
    defaults: BatchIngestDefaults,
  ) => { fresh: CardDraft; nextDrafts: Record<string, CardDraft> };
}

let shotVariantMod: ShotVariantComboboxModule | undefined;
let keyboardFocusMod: KeyboardFocusModule | undefined;
let describeStageMod: DescribeStageModule | undefined;
let detailsPanelMod: DetailsPanelModule | undefined;
let ingestWizardMod: IngestWizardModule | undefined;

function countEnclosingLabels(html: string, testId: string): number {
  const idx = html.indexOf(`data-testid="${testId}"`);
  expect(idx).toBeGreaterThan(-1);
  const before = html.slice(0, idx);
  let depth = 0;
  const tagRe = /<\/?label(?:\s|>)/gi;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(before)) !== null) {
    if (match[0].startsWith('</')) depth = Math.max(0, depth - 1);
    else depth += 1;
  }
  return depth;
}

function makeCard(cardId: string): IngestCard {
  return {
    cardId,
    baseName: cardId,
    seq: null,
    seriesTemplate: cardId,
    files: [],
    previewFsPath: null,
    hasJpeg: false,
    hasDerivative: false,
    hasMaster: false,
    hasRaw: false,
    flags: [],
  };
}

function makeCardFile(
  fileNameNfc: string,
  imageRole: IngestCardFile['imageRole'],
): IngestCardFile {
  const dotIdx = fileNameNfc.lastIndexOf('.');
  const extension = dotIdx >= 0 ? fileNameNfc.slice(dotIdx).toLowerCase() : '';
  return {
    rawFsPath: `/incoming/${fileNameNfc}`,
    fileNameNfc,
    extension,
    imageRole,
    mediaFamily: 'raster',
    pixelWidth: 2000,
    pixelHeight: 1500,
    stSize: 1024,
    isDataless: false,
    verdict: 'verified',
    qualityHint: null,
    reducedCopy: false,
    variantLabel: null,
    flags: [],
  };
}

function makeDescribeStageProps(
  overrides: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
  const cards = [makeCard('card-1')];
  const draft: CardDraft = {
    ...createInitialCardDraft(createDefaultBatchDefaults()),
    classification: 'artwork',
    shotVariant: 'wall',
  };
  return {
    cards,
    activeCardIdx: 0,
    activeCard: cards[0],
    activeDraft: draft,
    batchDefaults: createDefaultBatchDefaults(),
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
    inputClass: 'control',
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

function makeArtworkStack(): ImageStack {
  const shotKey = '/vault/2025/2025_001/2025_001_crop';
  const file: FileRecord = {
    fileId: 'file-1',
    rawFsPath: `${shotKey}.jpg`,
    canonicalNfcPath: `${shotKey}.jpg`,
    relativeNfcPath: '2025/2025_001/2025_001_crop.jpg',
    parentDirNfc: '/vault/2025/2025_001',
    logicalParentDirNfc: '/vault/2025/2025_001',
    fileNameNfc: '2025_001_crop.jpg',
    extension: '.jpg',
    shotKey,
    assetRole: 'work_stack',
    imageRole: 'web',
    stDev: 1,
    stIno: 1,
    stSize: 1024,
    stMtimeMs: 1_700_000_000_000,
    isDataless: false,
    imageDataHash: null,
    pdq: null,
    headTailHash: null,
    xmpDocId: null,
    xmpInstanceId: null,
    stackOrder: 1,
    metadataJson: null,
    indexedAt: 1_700_000_000_000,
  };
  return {
    shotKey,
    baseName: '2025_001_crop',
    displayTitle: 'Untitled Study',
    logicalParentDirNfc: '/vault/2025/2025_001',
    relativeFolderNfc: '2025/2025_001',
    year: '2025',
    assetRole: 'work_stack',
    files: [file],
    previewFile: file,
    metadata: null,
    hasJpeg: true,
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    totalSizeBytes: 1024,
    latestMtimeMs: 1_700_000_000_000,
    parsed: {
      year: '2025',
      title: 'Untitled Study',
      dimensionsRaw: null,
      shotVariant: 'crop',
      venue: null,
    },
  };
}

async function mountCombobox(dom: DomHandle, initialValue: string) {
  const calls: string[] = [];

  const Harness: React.FC = () => {
    const [value, setValue] = React.useState(initialValue);
    return React.createElement(shotVariantMod!.ShotVariantCombobox, {
      value,
      options: ARTWORK_SHOT_VARIANTS,
      onChange: (next: string) => {
        calls.push(next);
        setValue(next);
      },
      testId: 'variant',
    });
  };

  const root = createRoot(dom.container as unknown as Element);
  await act(async () => {
    root.render(React.createElement(Harness));
  });

  const input = dom.container.querySelector('[data-testid="variant"]');
  expect(input).not.toBeNull();
  return { calls, root, input: input! };
}

type MountedView = Awaited<ReturnType<typeof mountCombobox>> & { dom: DomHandle };

async function withCombobox(
  initialValue: string,
  run: (view: MountedView) => Promise<void>,
): Promise<void> {
  const dom = createMinimalDom();
  let root: Root | null = null;
  try {
    const mounted = await mountCombobox(dom, initialValue);
    root = mounted.root;
    await run({ ...mounted, dom });
  } finally {
    const r = root;
    if (r) {
      await act(async () => {
        r.unmount();
      });
    }
    dom.restore();
  }
}

let server: ViteDevServer | undefined;

beforeAll(async () => {
  server = await createServer({
    root: REPO_ROOT,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  shotVariantMod = (await server.ssrLoadModule(
    '/src/renderer/components/SmartCombobox.tsx',
  )) as unknown as ShotVariantComboboxModule;
  keyboardFocusMod = (await server.ssrLoadModule(
    '/src/renderer/lib/keyboard-focus.ts',
  )) as unknown as KeyboardFocusModule;
  describeStageMod = (await server.ssrLoadModule(
    '/src/renderer/components/ingest/DescribeStage.tsx',
  )) as unknown as DescribeStageModule;
  detailsPanelMod = (await server.ssrLoadModule(
    '/src/renderer/components/DetailsPanel.tsx',
  )) as unknown as DetailsPanelModule;
  ingestWizardMod = (await server.ssrLoadModule(
    '/src/renderer/components/IngestWizard.tsx',
  )) as unknown as IngestWizardModule;
}, 30_000);

afterAll(async () => {
  await server?.close();
});

describe('S4-11: ShotVariantCombobox interaction', () => {

  it('1. Focus opens the listbox with six options in canonical order and an active descendant on the current value', async () => {
    await withCombobox('wall', async ({ dom, input }) => {
      expect(input.getAttribute('role')).toBe('combobox');
      expect(input.getAttribute('aria-haspopup')).toBe('listbox');
      expect(input.getAttribute('aria-autocomplete')).toBe('list');
      expect(input.getAttribute('aria-expanded')).toBe('false');
      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).toBeNull();

      await dom.focusOn(input);

      expect(input.getAttribute('aria-expanded')).toBe('true');
      const listbox = dom.container.querySelector('[data-testid="variant-listbox"]');
      expect(listbox).not.toBeNull();
      expect(listbox!.getAttribute('role')).toBe('listbox');
      expect(input.getAttribute('aria-controls')).toBe(listbox!.getAttribute('id'));

      const options = dom.container.querySelectorAll('[role="option"]');
      expect(options.length).toBe(6);
      expect(options.map((el) => el.getAttribute('data-testid'))).toEqual([
        'variant-option-crop',
        'variant-option-wall',
        'variant-option-view',
        'variant-option-detail',
        'variant-option-angle',
        'variant-option-verso',
      ]);
      expect(options.map((el) => el.textContent)).toEqual([
        'crop',
        'wall',
        'view',
        'detail',
        'angle',
        'Back',
      ]);

      const wallOption = dom.container.querySelector('[data-testid="variant-option-wall"]')!;
      expect(input.getAttribute('aria-activedescendant')).toBe(wallOption.getAttribute('id'));
      expect(wallOption.getAttribute('aria-selected')).toBe('true');
      expect(
        dom.container
          .querySelector('[data-testid="variant-option-crop"]')!
          .getAttribute('aria-selected'),
      ).toBe('false');
    });
  });

  it('2. Typing "ack" matches Back by substring, marks it, shows verso help, and Enter commits verso', async () => {
    await withCombobox('wall', async ({ dom, input, calls }) => {
      await dom.focusOn(input);
      await dom.typeInto(input, 'ack');
      expect(calls).toEqual([]);
      expect(input.getAttribute('aria-expanded')).toBe('true');

      const options = dom.container.querySelectorAll('[role="option"]');
      expect(options.length).toBe(1);
      expect(options[0].getAttribute('data-testid')).toBe('variant-option-verso');
      expect(options[0].getAttribute('aria-selected')).toBe('true');
      expect(input.getAttribute('aria-activedescendant')).toBe(options[0].getAttribute('id'));

      const mark = dom.container.querySelector('[data-shot-variant-match="verso"]');
      expect(mark).not.toBeNull();
      expect(mark!.textContent).toBe('ack');

      const help = dom.container.querySelector('[data-testid="variant-help"]');
      expect(help).not.toBeNull();
      expect(help!.textContent).toBe(BACK_HELP);

      await dom.pressKey(input, 'Enter');

      expect(calls).toEqual(['verso']);
      expect(input.value).toBe('Back');
      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).toBeNull();
    });
  });

  it('3. Typing "wa" and Enter commits wall from a crop start', async () => {
    await withCombobox('crop', async ({ dom, input, calls }) => {
      await dom.focusOn(input);
      await dom.typeInto(input, 'wa');

      const options = dom.container.querySelectorAll('[role="option"]');
      expect(options.length).toBe(1);
      expect(options[0].getAttribute('data-testid')).toBe('variant-option-wall');
      expect(input.getAttribute('aria-activedescendant')).toBe(options[0].getAttribute('id'));

      await dom.pressKey(input, 'Enter');

      expect(calls).toEqual(['wall']);
      expect(input.value).toBe('wall');
      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).toBeNull();
    });
  });

  it('4. Arrow keys wrap at both ends and filter tiers put angle before wall and Back', async () => {
    await withCombobox('crop', async ({ dom, input }) => {
      await dom.focusOn(input);
      expect(input.getAttribute('aria-activedescendant')).toBe(
        dom.container.querySelector('[data-testid="variant-option-crop"]')!.getAttribute('id'),
      );

      await dom.pressKey(input, 'ArrowUp');
      expect(input.getAttribute('aria-activedescendant')).toBe(
        dom.container.querySelector('[data-testid="variant-option-verso"]')!.getAttribute('id'),
      );

      await dom.pressKey(input, 'ArrowDown');
      expect(input.getAttribute('aria-activedescendant')).toBe(
        dom.container.querySelector('[data-testid="variant-option-crop"]')!.getAttribute('id'),
      );

      await dom.typeInto(input, 'a');
      const options = dom.container.querySelectorAll('[role="option"]');
      expect(options.map((el) => el.getAttribute('data-testid'))).toEqual([
        'variant-option-angle',
        'variant-option-wall',
        'variant-option-detail',
        'variant-option-verso',
      ]);
      expect(input.getAttribute('aria-activedescendant')).toBe(options[0].getAttribute('id'));

      await dom.pressKey(input, 'ArrowDown');
      expect(input.getAttribute('aria-activedescendant')).toBe(options[1].getAttribute('id'));
      await dom.pressKey(input, 'ArrowDown');
      expect(input.getAttribute('aria-activedescendant')).toBe(options[2].getAttribute('id'));
      await dom.pressKey(input, 'ArrowDown');
      expect(input.getAttribute('aria-activedescendant')).toBe(options[3].getAttribute('id'));
      await dom.pressKey(input, 'ArrowDown');
      expect(input.getAttribute('aria-activedescendant')).toBe(options[0].getAttribute('id'));
      await dom.pressKey(input, 'ArrowUp');
      expect(input.getAttribute('aria-activedescendant')).toBe(options[3].getAttribute('id'));
    });
  });

  it('5. Escape closes the list and restores the committed value without calling onChange', async () => {
    await withCombobox('wall', async ({ dom, input, calls }) => {
      await dom.focusOn(input);
      await dom.typeInto(input, 'det');
      expect(dom.container.querySelector('[role="option"]')).not.toBeNull();

      await dom.pressKey(input, 'Escape');

      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).toBeNull();
      expect(input.value).toBe('wall');
      expect(calls).toEqual([]);
    });
  });

  it('6. Blurring after garbage input restores the committed label and never commits', async () => {
    await withCombobox('wall', async ({ dom, input, calls }) => {
      await dom.focusOn(input);
      await dom.typeInto(input, 'zzzz');

      expect(dom.container.querySelectorAll('[role="option"]').length).toBe(0);

      await dom.blurFrom(input);

      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).toBeNull();
      expect(input.value).toBe('wall');
      expect(calls).toEqual([]);
    });
  });

  it('7. Mousedown on an option commits it and closes the list', async () => {
    await withCombobox('wall', async ({ dom, input, calls }) => {
      await dom.focusOn(input);

      const viewOption = dom.container.querySelector('[data-testid="variant-option-view"]');
      expect(viewOption).not.toBeNull();
      await dom.mouseDownOn(viewOption!);

      expect(calls).toEqual(['view']);
      expect(input.value).toBe('view');
      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).toBeNull();
    });
  });

  it('8. Mousedown outside closes the list without committing', async () => {
    await withCombobox('wall', async ({ dom, input, calls }) => {
      await dom.focusOn(input);
      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).not.toBeNull();

      await dom.mouseDownOn(dom.body);

      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).toBeNull();
      expect(calls).toEqual([]);
      expect(input.value).toBe('wall');
    });
  });

  it('8b. Clicking away after typing an exact variant commits it like Enter', async () => {
    await withCombobox('wall', async ({ dom, input, calls }) => {
      await dom.focusOn(input);
      await dom.typeInto(input, 'back');

      await dom.mouseDownOn(dom.body);
      await dom.blurFrom(input);

      expect(calls).toEqual(['verso']);
      expect(input.value).toBe('Back');
    });
  });

  it('9. Accent-folded query "BA" matches Back, marks "Ba", and Enter commits verso', async () => {
    await withCombobox('wall', async ({ dom, input, calls }) => {
      await dom.focusOn(input);
      await dom.typeInto(input, 'BA');

      const options = dom.container.querySelectorAll('[role="option"]');
      expect(options.length).toBe(1);
      expect(options[0].getAttribute('data-testid')).toBe('variant-option-verso');

      const mark = dom.container.querySelector('[data-shot-variant-match="verso"]');
      expect(mark).not.toBeNull();
      expect(mark!.textContent).toBe('Ba');

      await dom.pressKey(input, 'Enter');

      expect(calls).toEqual(['verso']);
      expect(input.value).toBe('Back');
      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).toBeNull();
    });
  });

  it('10. Escape cancels and restores the committed value even with App capture-phase Escape-blur listener attached', async () => {
    const dom = createMinimalDom();
    const detach = keyboardFocusMod!.attachEscapeBlurListener(
      dom.win as unknown as EscapeWindowLike,
      dom.doc as unknown as EscapeDocumentLike,
    );
    let root: Root | null = null;
    try {
      const mounted = await mountCombobox(dom, 'wall');
      root = mounted.root;
      const { input, calls } = mounted;

      await dom.focusOn(input);
      await dom.typeInto(input, 'Back');
      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).not.toBeNull();

      await dom.pressKey(input, 'Escape');

      expect(calls).toEqual([]);
      expect(input.value).toBe('wall');
      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).toBeNull();
      expect(input.getAttribute('aria-expanded')).toBe('false');
      expect(dom.doc.activeElement).toBe(dom.body);

      await dom.focusOn(input);
      await dom.typeInto(input, 'crop');
      await dom.pressKey(input, 'Escape');

      expect(calls).toEqual([]);
      expect(input.value).toBe('wall');
      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).toBeNull();
      expect(dom.doc.activeElement).toBe(dom.body);
    } finally {
      detach();
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      dom.restore();
    }
  });

  it('11. Tab and Shift+Tab move focus without trapping, and Ctrl/Cmd/Alt+Tab is ignored', async () => {
    await withCombobox('wall', async ({ dom, input, calls }) => {
      // Plain Tab on open list without typing does not call preventDefault and closes listbox
      await dom.focusOn(input);
      const plainTabEv = await dom.pressKey(input, 'Tab');
      expect(plainTabEv.defaultPrevented).toBe(false);
      expect(calls).toEqual([]);
      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).toBeNull();

      // Typing "ack" then Tab commits 'verso' without preventDefault, and subsequent blur does not double-commit
      await dom.focusOn(input);
      await dom.typeInto(input, 'ack');
      const commitTabEv = await dom.pressKey(input, 'Tab');
      expect(commitTabEv.defaultPrevented).toBe(false);
      expect(calls).toEqual(['verso']);
      expect(input.value).toBe('Back');
      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).toBeNull();

      await dom.blurFrom(input);
      expect(calls).toEqual(['verso']);
      expect(input.value).toBe('Back');

      // ArrowDown then Shift+Tab closes without preventDefault and without committing the ArrowDown highlight
      await dom.focusOn(input);
      await dom.pressKey(input, 'ArrowDown');
      const shiftTabEv = await dom.pressKey(input, 'Tab', { shiftKey: true });
      expect(shiftTabEv.defaultPrevented).toBe(false);
      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).toBeNull();
      expect(calls).toEqual(['verso']);

      // Ctrl+Tab, Cmd+Tab, Ctrl+Shift+Tab, and Alt+Tab are ignored (neither preventDefault nor commit/close)
      await dom.focusOn(input);
      await dom.typeInto(input, 'crop');
      for (const mods of [
        { ctrlKey: true },
        { metaKey: true },
        { ctrlKey: true, shiftKey: true },
        { altKey: true },
      ]) {
        const modEv = await dom.pressKey(input, 'Tab', mods);
        expect(modEv.defaultPrevented).toBe(false);
        expect(calls).toEqual(['verso']);
        expect(dom.container.querySelector('[data-testid="variant-listbox"]')).not.toBeNull();
      }
    });
  });

  it('12. Clicking an already-focused input reopens the listbox with all 6 options', async () => {
    await withCombobox('wall', async ({ dom, input, calls }) => {
      await dom.focusOn(input);
      const viewOption = dom.container.querySelector('[data-testid="variant-option-view"]');
      expect(viewOption).not.toBeNull();
      await dom.mouseDownOn(viewOption!);

      expect(calls).toEqual(['view']);
      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).toBeNull();

      await dom.clickOn(input);
      expect(input.getAttribute('aria-expanded')).toBe('true');
      const reopenedOptions = dom.container.querySelectorAll('[role="option"]');
      expect(reopenedOptions.length).toBe(6);
      const viewOptAfterCommit = dom.container.querySelector('[data-testid="variant-option-view"]')!;
      expect(input.getAttribute('aria-activedescendant')).toBe(viewOptAfterCommit.getAttribute('id'));

      // Standalone Escape closes while input remains focused; clicking reopens with all 6 options
      await dom.pressKey(input, 'Escape');
      expect(dom.container.querySelector('[data-testid="variant-listbox"]')).toBeNull();

      await dom.clickOn(input);
      expect(input.getAttribute('aria-expanded')).toBe('true');
      expect(dom.container.querySelectorAll('[role="option"]').length).toBe(6);
      expect(input.getAttribute('aria-activedescendant')).toBe(
        dom.container.querySelector('[data-testid="variant-option-view"]')!.getAttribute('id'),
      );
    });
  });

  it('13. DescribeStage and DetailsPanel wrap ShotVariantCombobox in a div rather than a label', () => {
    const describeHtml = renderToStaticMarkup(
      React.createElement(describeStageMod!.DescribeStage, makeDescribeStageProps()),
    );
    expect(describeHtml).toContain('data-testid="ingest-variant-select"');
    expect(describeHtml).toContain('aria-label="Shot Variant"');
    expect(countEnclosingLabels(describeHtml, 'ingest-variant-select')).toBe(0);

    const globalWithWindow = globalThis as unknown as { window?: unknown };
    const hadWindow = Object.prototype.hasOwnProperty.call(globalWithWindow, 'window');
    const prevWindow = globalWithWindow.window;
    globalWithWindow.window = {};
    try {
      const detailsHtml = renderToStaticMarkup(
        React.createElement(detailsPanelMod!.DetailsPanel, {
          summary: null,
          selectedStacks: [makeArtworkStack()],
          allArtworks: [],
          onSaveStackMetadata: async () => {},
          onBatchSaveMetadata: async () => {},
        }),
      );
      expect(detailsHtml).toContain('data-testid="details-variant-select"');
      expect(detailsHtml).toContain('aria-label="Shot Variant"');
      expect(countEnclosingLabels(detailsHtml, 'details-variant-select')).toBe(0);
    } finally {
      if (hadWindow) globalWithWindow.window = prevWindow;
      else delete globalWithWindow.window;
    }
  });
});

describe('GAP-11: DescribeStage Image variant, empty-default Note, and read-only original filename', () => {
  it('renders Image variant, empty Note, and read-only original filename on artwork shots, omits Image variant on views, and omits all on excluded shots', () => {
    const defaults = createDefaultBatchDefaults();
    const card: IngestCard = {
      ...makeCard('card-1'),
      baseName: 'DSC01234_cutout_final',
      files: [
        makeCardFile('DSC01234_cutout_final.tif', 'master'),
        makeCardFile('DSC01234_cutout_final.jpg', 'web'),
      ],
      hasMaster: true,
      hasJpeg: true,
    };

    const artworkDraft: CardDraft = {
      ...createInitialCardDraft(defaults, card),
      classification: 'artwork',
    };
    const artworkHtml = renderToStaticMarkup(
      React.createElement(
        describeStageMod!.DescribeStage,
        makeDescribeStageProps({
          cards: [card],
          activeCard: card,
          activeDraft: artworkDraft,
          batchDefaults: defaults,
        }),
      ),
    );
    expect(artworkHtml).toContain('data-testid="ingest-image-variant-input"');
    expect(artworkHtml).toContain('aria-label="Image variant"');
    expect(artworkHtml).toContain('data-testid="ingest-shot-note-input"');
    expect(artworkHtml).toContain('aria-label="Note"');
    expect(artworkHtml).toMatch(/data-testid="ingest-shot-note-input"[^>]*value=""/);
    expect(artworkHtml).not.toContain('value="DSC01234_cutout_final.tif"');
    expect(artworkHtml).toContain('data-testid="ingest-original-filename"');
    expect(artworkHtml).toContain('DSC01234_cutout_final.tif');
    expect(artworkHtml).not.toContain('>Destinations<');
    for (const dest of ['website', 'portfolio', 'instagram', 'press']) {
      expect(artworkHtml).not.toContain(`>${dest}</button>`);
    }

    const viewDraft: CardDraft = {
      ...createInitialCardDraft(defaults, card),
      classification: 'view',
    };
    const viewHtml = renderToStaticMarkup(
      React.createElement(
        describeStageMod!.DescribeStage,
        makeDescribeStageProps({
          cards: [card],
          activeCard: card,
          activeDraft: viewDraft,
          batchDefaults: defaults,
        }),
      ),
    );
    expect(viewHtml).toContain('data-testid="ingest-shot-note-input"');
    expect(viewHtml).toMatch(/data-testid="ingest-shot-note-input"[^>]*value=""/);
    expect(viewHtml).not.toContain('value="DSC01234_cutout_final.tif"');
    expect(viewHtml).toContain('data-testid="ingest-original-filename"');
    expect(viewHtml).not.toContain('data-testid="ingest-image-variant-input"');
    expect(viewHtml).not.toContain('>Destinations<');
    for (const dest of ['website', 'portfolio', 'instagram', 'press']) {
      expect(viewHtml).not.toContain(`>${dest}</button>`);
    }

    const excludedDraft: CardDraft = {
      ...createInitialCardDraft(defaults, card),
      classification: 'exclude',
    };
    const excludedHtml = renderToStaticMarkup(
      React.createElement(
        describeStageMod!.DescribeStage,
        makeDescribeStageProps({
          cards: [card],
          activeCard: card,
          activeDraft: excludedDraft,
          batchDefaults: defaults,
        }),
      ),
    );
    expect(excludedHtml).not.toContain('data-testid="ingest-image-variant-input"');
    expect(excludedHtml).not.toContain('data-testid="ingest-shot-note-input"');
    expect(excludedHtml).not.toContain('data-testid="ingest-original-filename"');
  });

  it('editing Image variant and editing or clearing Note patches only imageVariant or shotNote', async () => {
    const defaults = createDefaultBatchDefaults();
    const card: IngestCard = {
      ...makeCard('card-1'),
      baseName: 'DSC01234_cutout_final',
      files: [
        makeCardFile('DSC01234_cutout_final.tif', 'master'),
        makeCardFile('DSC01234_cutout_final.jpg', 'web'),
      ],
      hasMaster: true,
      hasJpeg: true,
    };
    const initialDraft: CardDraft = {
      ...createInitialCardDraft(defaults, card),
      classification: 'artwork',
      shotVariant: 'wall',
    };

    const patchCalls: Partial<CardDraft>[] = [];
    const Harness: React.FC = () => {
      const [draft, setDraft] = React.useState<CardDraft>(initialDraft);
      return React.createElement(
        describeStageMod!.DescribeStage,
        makeDescribeStageProps({
          cards: [card],
          activeCard: card,
          activeDraft: draft,
          batchDefaults: defaults,
          patchActiveDraft: (patch: Partial<CardDraft>) => {
            patchCalls.push(patch);
            setDraft((prev) => ({ ...prev, ...patch }));
          },
        }),
      );
    };

    const dom = createMinimalDom();
    let root: Root | null = null;
    try {
      root = createRoot(dom.container as unknown as Element);
      await act(async () => {
        root!.render(React.createElement(Harness));
      });

      const imageVariantInput = dom.container.querySelector(
        '[data-testid="ingest-image-variant-input"]',
      );
      const shotNoteInput = dom.container.querySelector(
        '[data-testid="ingest-shot-note-input"]',
      );
      expect(imageVariantInput).not.toBeNull();
      expect(shotNoteInput).not.toBeNull();

      await dom.focusOn(imageVariantInput!);
      await dom.typeInto(imageVariantInput!, 'no background');
      expect(patchCalls).toContainEqual({ imageVariant: 'no background' });
      expect(imageVariantInput!.value).toBe('no background');

      await dom.focusOn(shotNoteInput!);
      await dom.typeInto(shotNoteInput!, 'cutout on white');
      expect(patchCalls).toContainEqual({ shotNote: 'cutout on white' });
      expect(shotNoteInput!.value).toBe('cutout on white');

      await dom.typeInto(shotNoteInput!, '');
      expect(patchCalls).toContainEqual({ shotNote: '' });
      expect(shotNoteInput!.value).toBe('');

      for (const patch of patchCalls) {
        expect(Object.prototype.hasOwnProperty.call(patch, 'shotVariant')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(patch, 'workTitle')).toBe(false);
      }
    } finally {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      dom.restore();
    }
  });

  it('disables Image variant and Note inputs inside the inspector fieldset when committedAt is set', () => {
    const defaults = createDefaultBatchDefaults();
    const card: IngestCard = {
      ...makeCard('card-1'),
      baseName: 'DSC01234_cutout_final',
      files: [makeCardFile('DSC01234_cutout_final.tif', 'master')],
      hasMaster: true,
    };
    const archivedDraft: CardDraft = {
      ...createInitialCardDraft(defaults, card),
      classification: 'artwork',
      committedAt: '2026-12-07T00:00:00.000Z',
    };

    const html = renderToStaticMarkup(
      React.createElement(
        describeStageMod!.DescribeStage,
        makeDescribeStageProps({
          cards: [card],
          activeCard: card,
          activeDraft: archivedDraft,
          batchDefaults: defaults,
        }),
      ),
    );
    expect(html).toContain('data-testid="ingest-shot-archived-notice"');
    const fieldsetMatch = html.match(
      /<fieldset\b[^>]*data-testid="ingest-inspector-fields"[^>]*>/,
    );
    expect(fieldsetMatch).not.toBeNull();
    expect(fieldsetMatch![0]).toMatch(/\bdisabled(?:=|(?=[\s>]))/);
    expect(html).toContain('data-testid="ingest-image-variant-input"');
    expect(html).toContain('data-testid="ingest-shot-note-input"');
  });

  it('createSplitCardDrafts leaves split and untouched parent shot Note empty and keeps custom parent Note', () => {
    const defaults = createDefaultBatchDefaults();
    const masterFile = makeCardFile('DSC01234_cutout_final.tif', 'master');
    const otherFile = makeCardFile('DSC01234_alternate.jpg', 'web');

    const prevParentCard: IngestCard = {
      ...makeCard('card-1'),
      files: [masterFile, otherFile],
      hasMaster: true,
      hasJpeg: true,
    };
    const updatedParentCard: IngestCard = {
      ...makeCard('card-1'),
      files: [otherFile],
      hasMaster: false,
      hasJpeg: true,
    };
    const splitCard: IngestCard = {
      ...makeCard('card-2'),
      files: [masterFile],
      hasMaster: true,
      hasJpeg: false,
    };

    const untouchedParentDraft = createInitialCardDraft(defaults, prevParentCard);
    expect(untouchedParentDraft.shotNote).toBe('');

    const untouchedSplit = ingestWizardMod!.createSplitCardDrafts(
      { 'card-1': untouchedParentDraft },
      [prevParentCard],
      [updatedParentCard, splitCard],
      'card-1',
      'card-2',
      defaults,
    );
    expect(untouchedSplit.fresh.shotNote).toBe('');
    expect(untouchedSplit.fresh.imageVariant).toBe('');
    expect(untouchedSplit.nextDrafts['card-1']?.shotNote).toBe('');

    const customParentDraft: CardDraft = {
      ...untouchedParentDraft,
      shotNote: 'custom gallery note',
    };
    const customSplit = ingestWizardMod!.createSplitCardDrafts(
      { 'card-1': customParentDraft },
      [prevParentCard],
      [updatedParentCard, splitCard],
      'card-1',
      'card-2',
      defaults,
    );
    expect(customSplit.nextDrafts['card-1']?.shotNote).toBe('custom gallery note');
    expect(customSplit.fresh.shotNote).toBe('');
  });
});
