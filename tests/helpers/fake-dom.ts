/** Just enough DOM for react-dom to mount a small component and receive clicks. */

type Listener = (event: FakeEvent) => void;

class FakeEvent {
  target: unknown = null;
  currentTarget: unknown = null;
  defaultPrevented = false;
  stopped = false;
  readonly bubbles = true;
  constructor(readonly type: string) {}
  preventDefault(): void {
    this.defaultPrevented = true;
  }
  stopPropagation(): void {
    this.stopped = true;
  }
}

class FakeNode {
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  nodeValue: string | null = null;
  private readonly listeners: { type: string; capture: boolean; listener: Listener }[] = [];

  constructor(
    readonly nodeType: number,
    readonly nodeName: string,
    public ownerDocument: FakeDocument | null,
  ) {}

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): FakeNode | null {
    return this.childNodes.at(-1) ?? null;
  }
  get nextSibling(): FakeNode | null {
    const siblings = this.parentNode?.childNodes;
    return siblings?.[siblings.indexOf(this) + 1] ?? null;
  }

  appendChild(child: FakeNode): FakeNode {
    return this.insertBefore(child, null);
  }
  insertBefore(child: FakeNode, before: FakeNode | null): FakeNode {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    const index = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    this.childNodes.splice(index, 0, child);
    return child;
  }
  removeChild(child: FakeNode): FakeNode {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;
    return child;
  }
  contains(node: FakeNode | null): boolean {
    for (let current = node; current; current = current.parentNode) {
      if (current === this) return true;
    }
    return false;
  }

  get textContent(): string {
    if (this.nodeType === 3 || this.nodeType === 8) {
      return this.nodeType === 3 ? (this.nodeValue ?? '') : '';
    }
    return this.childNodes.map((child) => child.textContent).join('');
  }
  set textContent(value: string) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    if (value !== '' && this.ownerDocument) {
      this.appendChild(this.ownerDocument.createTextNode(value));
    }
  }

  addEventListener(type: string, listener: Listener, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    this.listeners.push({ type, capture, listener });
  }
  removeEventListener(type: string, listener: Listener) {
    const index = this.listeners.findIndex((l) => l.type === type && l.listener === listener);
    if (index >= 0) this.listeners.splice(index, 1);
  }
  dispatchEvent(event: FakeEvent): boolean {
    event.target ??= this;
    const path: FakeNode[] = [this];
    for (let node = this.parentNode; node; node = node.parentNode) path.push(node);
    for (const capture of [true, false]) {
      for (const node of capture ? [...path].reverse() : path) {
        if (event.stopped) break;
        event.currentTarget = node;
        for (const entry of [...node.listeners]) {
          if (entry.type === event.type && entry.capture === capture) entry.listener(event);
        }
      }
    }
    return !event.defaultPrevented;
  }
}

export class FakeElement extends FakeNode {
  readonly tagName: string;
  readonly namespaceURI = 'http://www.w3.org/1999/xhtml';
  readonly style: Record<string, unknown> = { setProperty: () => {}, removeProperty: () => {} };
  private readonly attributes = new Map<string, string>();
  checked = false;
  disabled = false;
  value = '';
  type = '';

  constructor(tag: string, ownerDocument: FakeDocument) {
    super(1, tag.toUpperCase(), ownerDocument);
    this.tagName = tag.toUpperCase();
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name.toLowerCase(), String(value));
    if (name === 'type') this.type = String(value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name.toLowerCase());
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }

  /** Supports a tag name or `[attribute="value"]`. */
  querySelectorAll(selector: string): FakeElement[] {
    const attribute = /^\[([^=\]]+)="([^"]*)"\]$/.exec(selector);
    return this.childNodes.flatMap((child) => {
      if (!(child instanceof FakeElement)) return [];
      const matches = attribute
        ? child.getAttribute(attribute[1]) === attribute[2]
        : child.tagName === selector.toUpperCase();
      return [...(matches ? [child] : []), ...child.querySelectorAll(selector)];
    });
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  click(): void {
    this.dispatchEvent(new FakeEvent('click'));
  }
  focus(): void {}
}

class FakeDocument extends FakeNode {
  readonly documentElement: FakeElement;
  readonly body: FakeElement;
  readonly activeElement: FakeElement;
  defaultView: unknown = null;

  constructor() {
    super(9, '#document', null);
    this.ownerDocument = this;
    this.documentElement = this.createElement('html');
    this.body = this.createElement('body');
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
  createElementNS(_namespace: string, tag: string): FakeElement {
    return this.createElement(tag);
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
}

export function installDomHarness(teka?: Record<string, unknown>) {
  const document = new FakeDocument();
  const window = Object.assign(new FakeNode(0, '#window', null), {
    document,
    teka,
    HTMLIFrameElement: class {},
  });
  document.defaultView = window;
  const container = document.createElement('div');
  document.body.appendChild(container);

  const globals = globalThis as unknown as Record<string, unknown>;
  const installed: Record<string, unknown> = {
    window,
    document,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const saved = Object.keys(installed).map((key) => [key, globals[key]] as const);
  Object.assign(globals, installed);

  return {
    container,
    cleanup: () => {
      for (const [key, value] of saved) {
        if (value === undefined) delete globals[key];
        else globals[key] = value;
      }
    },
  };
}
