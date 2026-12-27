export interface FakeDomElement {
  value: string;
  textContent: string;
  focus(): void;
  click(): void;
  dispatchEvent(event: object): boolean;
  getAttribute(name: string): string | null;
  querySelector(selector: string): FakeDomElement | null;
  querySelectorAll(selector: string): FakeDomElement[];
}

export interface FakeDom {
  win: { dispatchEvent(event: object): boolean };
  doc: object;
  container: FakeDomElement;
  FakeEvent: new (
    type: string,
    init?: { bubbles?: boolean; cancelable?: boolean; key?: string },
  ) => object;
  FakeElement: { prototype: object };
  cleanup(): void;
}

/**
 * A DOM just big enough for React to mount a form in the node test environment, installed on `globalThis`
 * until `cleanup()`. Same code as the harness inside `tests/ui/first-run-identity-gate.test.ts`.
 */
export function createFakeDom(): FakeDom {
  class FakeEvent {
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

  type Listener = { fn: (ev: FakeEvent) => void; capture: boolean };

  class FakeEventTarget {
    private readonly _listeners = new Map<string, Listener[]>();

    addEventListener(
      type: string,
      fn: (ev: FakeEvent) => void,
      options?: boolean | { capture?: boolean },
    ): void {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const list = this._listeners.get(type) ?? [];
      list.push({ fn, capture });
      this._listeners.set(type, list);
    }

    removeEventListener(
      type: string,
      fn: (ev: FakeEvent) => void,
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

    private _listenersFor(type: string, capture: boolean): Array<(ev: FakeEvent) => void> {
      return (this._listeners.get(type) ?? [])
        .filter((entry) => entry.capture === capture)
        .map((entry) => entry.fn);
    }

    dispatchEvent(event: FakeEvent): boolean {
      if (!event.target) event.target = this;
      const pathList: FakeEventTarget[] = [];
      const g = globalThis as unknown as { document?: FakeDocument; window?: FakeWindow };
      const collectAncestors = (start: FakeEventTarget) => {
        let cur: FakeEventTarget | null = start;
        while (cur) {
          pathList.unshift(cur);
          if (cur instanceof FakeNode) {
            cur = cur.parentNode ?? (cur === g.document ? (g.window ?? null) : null);
          } else {
            cur = null;
          }
        }
      };
      collectAncestors(this);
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

  class FakeNode extends FakeEventTarget {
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

    get nextSibling(): FakeNode | null {
      if (!this.parentNode) return null;
      const i = this.parentNode.childNodes.indexOf(this);
      return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
    }

    appendChild(child: FakeNode): FakeNode {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }

    insertBefore(child: FakeNode, before: FakeNode | null): FakeNode {
      if (!before) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = this.childNodes.indexOf(before);
      child.parentNode = this;
      if (idx < 0) this.childNodes.push(child);
      else this.childNodes.splice(idx, 0, child);
      return child;
    }

    removeChild(child: FakeNode): FakeNode {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    contains(node: FakeNode | null): boolean {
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

    constructor(tag: string, ownerDocument: FakeDocument) {
      super(1, tag.toUpperCase(), ownerDocument);
      this.tagName = tag.toUpperCase();
      this.type =
        this.tagName === 'INPUT' ? 'text' : this.tagName === 'BUTTON' ? 'submit' : '';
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

    get children(): FakeElement[] {
      return this.childNodes.filter((n): n is FakeElement => n instanceof FakeElement);
    }

    get options(): FakeElement[] {
      return this.querySelectorAll('option');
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

    hasAttribute(name: string): boolean {
      return this._attrs.has(name.toLowerCase());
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

    get id(): string {
      return this.getAttribute('id') ?? '';
    }

    set id(v: string) {
      this.setAttribute('id', v);
    }

    focus(): void {
      if (!this.ownerDocument || this.ownerDocument.activeElement === this) return;
      const prev = this.ownerDocument.activeElement;
      this.ownerDocument.activeElement = this;
      if (prev && prev !== this.ownerDocument.body) {
        prev.dispatchEvent(new FakeEvent('focusout', { bubbles: true }));
      }
      this.dispatchEvent(new FakeEvent('focusin', { bubbles: true }));
    }

    blur(): void {
      if (this.ownerDocument && this.ownerDocument.activeElement === this) {
        this.ownerDocument.activeElement = this.ownerDocument.body;
        this.dispatchEvent(new FakeEvent('focusout', { bubbles: true }));
      }
    }

    select(): void {}

    attachEvent(): void {}

    detachEvent(): void {}

    querySelectorAll(selector: string): FakeElement[] {
      const out: FakeElement[] = [];
      const attrMatch = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/);
      const visit = (node: FakeNode): void => {
        for (const child of node.childNodes) {
          if (child instanceof FakeElement) {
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

    querySelector(selector: string): FakeElement | null {
      return this.querySelectorAll(selector)[0] ?? null;
    }

    click(): void {
      if (this.disabled) return;
      const notCancelled = this.dispatchEvent(
        new FakeEvent('click', { bubbles: true, cancelable: true }),
      );
      if (notCancelled && this.tagName === 'BUTTON' && (this.type || 'submit') === 'submit') {
        let cur: FakeNode | null = this.parentNode;
        while (cur) {
          if (cur instanceof FakeElement && cur.tagName === 'FORM') {
            cur.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true }));
            break;
          }
          cur = cur.parentNode;
        }
      }
    }
  }

  class FakeIFrameElement extends FakeElement {}

  class FakeDocument extends FakeNode {
    readonly documentElement: FakeElement;
    readonly body: FakeElement;
    activeElement: FakeElement;
    defaultView: FakeWindow | null = null;
    oninput: unknown = null;

    constructor() {
      super(9, '#document', null);
      this.ownerDocument = this;
      this.documentElement = new FakeElement('html', this);
      this.body = new FakeElement('body', this);
      this.documentElement.appendChild(this.body);
      this.appendChild(this.documentElement);
      this.activeElement = this.body;
    }

    createElement(tag: string): FakeElement {
      return new FakeElement(tag, this);
    }

    createElementNS(_ns: string, tag: string): FakeElement {
      return new FakeElement(tag, this);
    }

    createTextNode(text: string): FakeNode {
      const node = new FakeNode(3, '#text', this);
      node.nodeValue = String(text);
      return node;
    }

    createComment(text: string): FakeNode {
      const node = new FakeNode(8, '#comment', this);
      node.nodeValue = String(text);
      return node;
    }

    createDocumentFragment(): FakeNode {
      return new FakeNode(11, '#document-fragment', this);
    }

    querySelector(selector: string): FakeElement | null {
      return this.documentElement.querySelector(selector);
    }

    querySelectorAll(selector: string): FakeElement[] {
      return this.documentElement.querySelectorAll(selector);
    }
  }

  class FakeWindow extends FakeEventTarget {
    readonly document: FakeDocument;
    readonly window: FakeWindow;
    readonly Node = FakeNode;
    readonly Element = FakeElement;
    readonly HTMLElement = FakeElement;
    readonly HTMLInputElement = FakeElement;
    readonly HTMLButtonElement = FakeElement;
    readonly HTMLIFrameElement = FakeIFrameElement;
    readonly Event = FakeEvent;
    readonly KeyboardEvent = FakeEvent;
    readonly MouseEvent = FakeEvent;

    constructor(document: FakeDocument) {
      super();
      this.document = document;
      this.window = this;
      document.defaultView = this;
    }

    /** React's select-event plugin reads the selection on every input event. */
    getSelection(): {
      removeAllRanges: () => void;
      addRange: () => void;
      rangeCount: number;
      isCollapsed: boolean;
      toString: () => string;
    } {
      return {
        removeAllRanges: () => {},
        addRange: () => {},
        rangeCount: 0,
        isCollapsed: true,
        toString: () => '',
      };
    }
  }

  const doc = new FakeDocument();
  const win = new FakeWindow(doc);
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
    'KeyboardEvent',
    'MouseEvent',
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
  g.Node = FakeNode;
  g.Element = FakeElement;
  g.HTMLElement = FakeElement;
  g.HTMLInputElement = FakeElement;
  g.HTMLButtonElement = FakeElement;
  g.HTMLIFrameElement = FakeIFrameElement;
  g.Event = FakeEvent;
  g.KeyboardEvent = FakeEvent;
  g.MouseEvent = FakeEvent;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  return {
    win,
    doc,
    container,
    FakeEvent,
    FakeElement,
    cleanup: () => {
      for (const key of keys) {
        const prev = saved.get(key);
        if (prev?.had) {
          g[key] = prev.value;
        } else {
          delete g[key];
        }
      }
    },
  };
}
