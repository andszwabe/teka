import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TitleCandidate } from '../../src/shared/title-matcher';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface ArtworkTitleFieldModule {
  ArtworkTitleField: React.FC<{
    value: string;
    candidates: readonly TitleCandidate[];
    onChange: (nextValue: string, meta?: { fromSuggestion?: boolean }) => void;
    onAcceptCandidate: (candidate: TitleCandidate) => void;
    onCreateWork: (cleanTitle: string) => void;
    placeholder?: string;
    inputTestId?: string;
    pillTestId?: string;
    className?: string;
    autofilled?: boolean;
    requiredEmpty?: boolean;
  }>;
}

/**
 * A hand-rolled DOM for React 19 + createRoot + act (vitest runs in `node`).
 * Copied from `tests/ui/shot-variant-combobox.test.ts`, which proves the same
 * focus/typing/keyboard helpers against React's delegated events.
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

let server: ViteDevServer | undefined;
let titleFieldMod: ArtworkTitleFieldModule | undefined;

beforeAll(async () => {
  server = await createServer({
    root: REPO_ROOT,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  titleFieldMod = (await server.ssrLoadModule(
    '/src/renderer/components/ArtworkTitleField.tsx',
  )) as unknown as ArtworkTitleFieldModule;
}, 30_000);

afterAll(async () => {
  await server?.close();
});

interface MountedTitle {
  root: Root;
  dom: DomHandle;
  value: () => string;
}

async function mountTitle(initialValue = ''): Promise<MountedTitle> {
  const dom = createMinimalDom();
  let current = initialValue;

  const Harness: React.FC = () => {
    const [value, setValue] = React.useState(initialValue);
    current = value;
    return React.createElement(titleFieldMod!.ArtworkTitleField, {
      value,
      candidates: [],
      onChange: (next: string) => setValue(next),
      onAcceptCandidate: (candidate: TitleCandidate) => setValue(candidate.title),
      onCreateWork: (cleanTitle: string) => setValue(cleanTitle),
    });
  };

  const root = createRoot(dom.container as unknown as Element);
  await act(async () => {
    root.render(React.createElement(Harness));
  });
  return { root, dom, value: () => current };
}

async function withTitle(
  run: (view: MountedTitle) => Promise<void>,
  initialValue = '',
): Promise<void> {
  const view = await mountTitle(initialValue);
  try {
    await run(view);
  } finally {
    await act(async () => {
      view.root.unmount();
    });
    view.dom.restore();
  }
}

function query(dom: DomHandle, testId: string) {
  return dom.container.querySelector(`[data-testid="${testId}"]`);
}

describe('Describe artwork title commits to a pill', () => {
  it('1. typing a title and pressing Enter collapses the input into a pill', async () => {
    await withTitle(async ({ dom }) => {
      const input = query(dom, 'ingest-title-input');
      expect(input).not.toBeNull();

      await dom.focusOn(input!);
      await dom.typeInto(input!, 'Autumn Study');
      expect(query(dom, 'ingest-title-pill')).toBeNull();

      await dom.pressKey(input!, 'Enter');

      const pill = query(dom, 'ingest-title-pill');
      expect(pill).not.toBeNull();
      expect(pill!.textContent).toContain('Autumn Study');
      expect(query(dom, 'ingest-title-input')).toBeNull();
    });
  });

  it('2. clicking the pill reopens the input prefilled with the same text', async () => {
    await withTitle(async ({ dom }) => {
      const input = query(dom, 'ingest-title-input');
      await dom.focusOn(input!);
      await dom.typeInto(input!, 'Shared Horizon');
      await dom.pressKey(input!, 'Enter');

      const pill = query(dom, 'ingest-title-pill');
      expect(pill).not.toBeNull();

      await dom.clickOn(pill!);

      const reopened = query(dom, 'ingest-title-input');
      expect(reopened).not.toBeNull();
      expect(reopened!.value).toBe('Shared Horizon');
      expect(query(dom, 'ingest-title-pill')).toBeNull();
    });
  });

  it('3. Escape cancels the edit and restores the previously committed title', async () => {
    await withTitle(async ({ dom }) => {
      const input = query(dom, 'ingest-title-input');
      await dom.focusOn(input!);
      await dom.typeInto(input!, 'Autumn Study');
      await dom.pressKey(input!, 'Enter');

      await dom.clickOn(query(dom, 'ingest-title-pill')!);
      const reopened = query(dom, 'ingest-title-input');
      expect(reopened).not.toBeNull();

      await dom.typeInto(reopened!, 'A different title');
      expect(reopened!.value).toBe('A different title');

      await dom.pressKey(reopened!, 'Escape');

      const pill = query(dom, 'ingest-title-pill');
      expect(pill).not.toBeNull();
      expect(pill!.textContent).toContain('Autumn Study');
      expect(pill!.textContent).not.toContain('A different title');
    });
  });

  it('4. an empty title never becomes a pill and Enter does nothing', async () => {
    await withTitle(async ({ dom }) => {
      const input = query(dom, 'ingest-title-input');
      expect(input).not.toBeNull();

      await dom.focusOn(input!);
      await dom.pressKey(input!, 'Enter');

      expect(query(dom, 'ingest-title-pill')).toBeNull();
      expect(query(dom, 'ingest-title-input')).not.toBeNull();
    });
  });

  it('6. blur creates the typed work and ignores a partial candidate', async () => {
    const run = async () => {
      const dom = createMinimalDom();
      const created: string[] = [];
      const accepted: string[] = [];
      const Harness: React.FC = () => {
        const [value, setValue] = React.useState('');
        return React.createElement(titleFieldMod!.ArtworkTitleField, {
          value,
          candidates: [
            {
              invNo: 'INV-1',
              title: 'Autumn Study',
              creator: null,
              creators: [],
              year: null,
              medium: null,
              heightCm: null,
              widthCm: null,
              depthCm: null,
              dimensionsRaw: null,
              copyright: null,
              source: 'archive',
            } as unknown as TitleCandidate,
          ],
          onChange: (next: string) => setValue(next),
          onAcceptCandidate: (candidate: TitleCandidate) => accepted.push(candidate.title),
          onCreateWork: (title: string) => created.push(title),
        });
      };
      const root = createRoot(dom.container as unknown as Element);
      try {
        await act(async () => {
          root.render(React.createElement(Harness));
        });
        const input = query(dom, 'ingest-title-input')!;
        await dom.focusOn(input);
        await dom.typeInto(input, 'Autumn');
        // Enter on a partial would take the suggestion; blur must not.
        await dom.blurFrom(input);
        return { created, accepted };
      } finally {
        await act(async () => {
          root.unmount();
        });
        dom.restore();
      }
    };

    expect(await run()).toEqual({ created: ['Autumn'], accepted: [] });
  });

  it('5. blurring the input after typing also commits to a pill', async () => {
    await withTitle(async ({ dom }) => {
      const input = query(dom, 'ingest-title-input');
      await dom.focusOn(input!);
      await dom.typeInto(input!, 'Studio Study');

      await dom.blurFrom(input!);

      const pill = query(dom, 'ingest-title-pill');
      expect(pill).not.toBeNull();
      expect(pill!.textContent).toContain('Studio Study');
    });
  });
});
