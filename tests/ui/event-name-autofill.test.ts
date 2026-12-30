import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { countryForCity, searchCities } from '../../src/core/geo/gazetteer';
import { emptyImportContext, type ImportContext } from '../../src/shared/import-context';
import type { EventSummary } from '../../src/shared/types';
import { matchEventCandidates } from '../../src/shared/title-matcher';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface StepContextModule {
  StepContext: React.FC<{
    branch: 'event' | 'studio';
    initialName: string;
    initialContext: ImportContext | null;
    defaults: {
      artistName: string;
      displayName: string;
      city: string;
      country: string;
      creditTemplate: string;
      untitledWord: string;
      defaultMedium: string;
      defaultCopyright: string;
    };
    onNext: (payload: { context: ImportContext; studioName: string }) => void;
    busy: boolean;
    error: string | null;
    dateFormat?: 'YYYY-MM-DD' | 'DD-MM-YYYY';
  }>;
}

interface DateFieldModule {
  DateField: React.FC<{
    value: string;
    onChange: (nextIso: string) => void;
    dateFormat?: 'YYYY-MM-DD' | 'DD-MM-YYYY';
    style?: React.CSSProperties;
    autofilled?: boolean;
    'data-testid'?: string;
  }>;
  resetDateFormatHydrationForTests: () => void;
}

interface SmartComboboxModule {
  SmartCombobox: React.FC<Record<string, unknown>>;
}

function makeEventSummary(overrides: Partial<EventSummary> & { eventId: string; title: string }): EventSummary {
  return {
    kind: 'gallery',
    composition: 'solo',
    year: '2025',
    openingDate: '2025-10-01',
    closingDate: null,
    venue: null,
    city: null,
    country: null,
    curators: [],
    defaultFolderPath: null,
    artworkCount: 0,
    viewCount: 0,
    fileCount: 0,
    stackCount: 0,
    ...overrides,
  };
}

const ARCHIVE_EVENTS: EventSummary[] = [
  makeEventSummary({
    eventId: 'ev-kwiatostan',
    title: 'Kwiatostan — Łódź',
    kind: 'museum',
    composition: 'solo',
    year: '2025',
    openingDate: '2025-10-12',
    closingDate: '2025-11-30',
    venue: 'Example Museum',
    city: 'Łódź',
    country: 'Poland',
    curators: ['Anna Nowak'],
  }),
  makeEventSummary({
    eventId: 'ev-winter-2024',
    title: 'Winter Light',
    kind: 'gallery',
    composition: 'group',
    year: '2024',
    openingDate: '2024-11-08',
    closingDate: '2024-12-20',
    venue: 'Galeria Repassage',
    city: 'Warsaw',
    country: 'Poland',
    curators: ['Marek Zieliński'],
  }),
  makeEventSummary({
    eventId: 'ev-winter-2026',
    title: 'Winter Light',
    kind: 'biennial',
    composition: 'duo',
    year: '2026',
    openingDate: '2026-02-14',
    closingDate: '2026-04-05',
    venue: 'Kunsthalle Mitte',
    city: 'Berlin',
    country: 'Germany',
    curators: ['Elena Richter'],
  }),
];

function createMinimalDom(
  listEventsMock: () => Promise<EventSummary[]>,
  extraTeka: Record<string, unknown> = {},
) {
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
    private _selected = false;
    readonly style: Record<string, string> & {
      setProperty: (k: string, v: string) => void;
      removeProperty: (k: string) => void;
    };
    defaultValue = '';
    checked = false;
    defaultChecked = false;
    disabled = false;
    readOnly = false;
    defaultSelected = false;
    multiple = false;
    type = '';
    tabIndex = 0;

    constructor(tag: string, ownerDocument: FakeDomDocument) {
      super(1, tag.toUpperCase(), ownerDocument);
      this.tagName = tag.toUpperCase();
      if (this.tagName === 'INPUT') {
        this.type = 'text';
      }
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
      if (this.tagName === 'SELECT') {
        const selectedOpt = this.options.find((opt) => opt.selected);
        if (selectedOpt) return selectedOpt.value;
        return this.options[0]?.value ?? this._value;
      }
      return this._value;
    }

    set value(v: string) {
      const next = String(v);
      this._value = next;
      if (this.tagName === 'SELECT') {
        for (const opt of this.options) {
          opt.selected = opt.value === next;
        }
      }
    }

    get selected(): boolean {
      return this._selected;
    }

    set selected(v: boolean) {
      const next = Boolean(v);
      this._selected = next;
      if (
        next &&
        this.tagName === 'OPTION' &&
        this.parentNode instanceof FakeDomElement &&
        this.parentNode.tagName === 'SELECT' &&
        !this.parentNode.multiple
      ) {
        for (const opt of this.parentNode.options) {
          if (opt !== this) opt._selected = false;
        }
      }
    }

    get options(): FakeDomElement[] {
      return this.childNodes.filter(
        (child): child is FakeDomElement =>
          child instanceof FakeDomElement && child.tagName === 'OPTION',
      );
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

    focus(): void {}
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
    readonly HTMLSelectElement = FakeDomElement;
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

    getSelection() {
      return {
        rangeCount: 0,
        removeAllRanges: () => {},
        toString: () => '',
      };
    }
  }

  const doc = new FakeDomDocument();
  const win = new FakeDomWindow(doc);
  win.teka = {
    listEvents: listEventsMock,
    ...extraTeka,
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
    'HTMLSelectElement',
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
  g.HTMLSelectElement = FakeDomElement;
  g.HTMLIFrameElement = FakeDomIFrameElement;
  g.Event = FakeDomEvent;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  const nativeValueSetter = Object.getOwnPropertyDescriptor(FakeDomElement.prototype, 'value')?.set;

  const focusAndType = async (el: FakeDomElement, text: string) => {
    await act(async () => {
      doc.activeElement = el;
      el.dispatchEvent(new FakeDomEvent('focusin', { bubbles: true }));
      nativeValueSetter?.call(el, text);
      el.dispatchEvent(new FakeDomEvent('input', { bubbles: true }));
      el.dispatchEvent(new FakeDomEvent('keyup', { bubbles: true }));
    });
  };

  const changeInput = async (el: FakeDomElement, text: string) => {
    await act(async () => {
      doc.activeElement = el;
      el.dispatchEvent(new FakeDomEvent('focusin', { bubbles: true }));
      nativeValueSetter?.call(el, text);
      el.dispatchEvent(new FakeDomEvent('input', { bubbles: true }));
      el.dispatchEvent(new FakeDomEvent('keyup', { bubbles: true }));
    });
  };

  const changeSelect = async (el: FakeDomElement, nextValue: string) => {
    await act(async () => {
      nativeValueSetter?.call(el, nextValue);
      el.dispatchEvent(new FakeDomEvent('change', { bubbles: true }));
    });
  };

  const chooseOption = async (optBtn: FakeDomElement) => {
    await act(async () => {
      optBtn.dispatchEvent(new FakeDomEvent('mousedown', { bubbles: true, cancelable: true }));
    });
  };

  const clickButton = async (btn: FakeDomElement) => {
    await act(async () => {
      btn.dispatchEvent(new FakeDomEvent('click', { bubbles: true, cancelable: true }));
    });
  };

  const pressKey = async (
    el: FakeDomElement,
    key: string,
    mods: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {},
  ): Promise<FakeDomEvent> => {
    const ev = new FakeDomEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key,
      ...mods,
    });
    await act(async () => {
      el.dispatchEvent(ev);
    });
    return ev;
  };

  const blurInput = async (el: FakeDomElement): Promise<void> => {
    await act(async () => {
      doc.activeElement = doc.body;
      el.dispatchEvent(new FakeDomEvent('focusout', { bubbles: true }));
    });
  };

  const restore = () => {
    for (const key of keys) {
      const prev = saved.get(key);
      if (prev?.had) g[key] = prev.value;
      else delete g[key];
    }
  };

  return {
    container,
    focusAndType,
    changeInput,
    changeSelect,
    chooseOption,
    clickButton,
    pressKey,
    blurInput,
    restore,
  };
}

const DEFAULT_PROFILE = {
  artistName: 'Katarzyna Kobro',
  displayName: 'Katarzyna Kobro',
  city: '',
  country: '',
  creditTemplate: '© {artist}, courtesy of {venue}',
  untitledWord: 'untitled',
  defaultMedium: '',
  defaultCopyright: '',
};

describe('StepContext event-name searchable autofill (S4-10)', () => {
  let server: ViteDevServer;
  let stepContextMod: StepContextModule;
  let dateFieldMod: DateFieldModule;
  let smartComboboxMod: SmartComboboxModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    stepContextMod = (await server.ssrLoadModule(
      '/src/renderer/components/import/StepContext.tsx',
    )) as unknown as StepContextModule;
    dateFieldMod = (await server.ssrLoadModule(
      '/src/renderer/components/DateField.tsx',
    )) as unknown as DateFieldModule;
    smartComboboxMod = (await server.ssrLoadModule(
      '/src/renderer/components/SmartCombobox.tsx',
    )) as unknown as SmartComboboxModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  it('1. Filters diacritic-folded matches, distinguishes same-name shows by venue/city/year, and allows unmatched free entry', async () => {
    expect(matchEventCandidates('kwiato', ARCHIVE_EVENTS).map((e) => e.eventId)).toEqual([
      'ev-kwiatostan',
    ]);
    expect(matchEventCandidates('lodz', ARCHIVE_EVENTS).map((e) => e.eventId)).toEqual([
      'ev-kwiatostan',
    ]);

    const listEvents = vi.fn(async () => ARCHIVE_EVENTS);
    const dom = createMinimalDom(listEvents);
    const root = createRoot(dom.container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          React.createElement(stepContextMod.StepContext, {
            branch: 'event',
            initialName: '',
            initialContext: null,
            defaults: DEFAULT_PROFILE,
            onNext: () => undefined,
            busy: false,
            error: null,
            dateFormat: 'YYYY-MM-DD',
          }),
        );
      });

      expect(listEvents).toHaveBeenCalledTimes(1);

      const titleInput = dom.container.querySelector('[data-testid="import-title-input"]');
      expect(titleInput).not.toBeNull();

      await dom.focusAndType(titleInput!, 'kwi');
      let items = dom.container.querySelectorAll('[data-testid="event-suggestion-item"]');
      expect(items.length).toBe(1);
      expect(items[0].textContent).toContain('Kwiatostan — Łódź');
      expect(items[0].textContent).toContain('Example Museum · Łódź · 2025');

      await dom.focusAndType(titleInput!, 'kwiato');
      items = dom.container.querySelectorAll('[data-testid="event-suggestion-item"]');
      expect(items.length).toBe(1);

      await dom.focusAndType(titleInput!, 'winter');
      items = dom.container.querySelectorAll('[data-testid="event-suggestion-item"]');
      expect(items.length).toBe(2);
      expect(items[0].textContent).toContain('Kunsthalle Mitte · Berlin · 2026');
      expect(items[1].textContent).toContain('Galeria Repassage · Warsaw · 2024');

      await dom.focusAndType(titleInput!, 'Nonexistent Exhibition');
      expect(dom.container.querySelector('[data-testid="event-suggestions-list"]')).toBeNull();
      expect(titleInput!.value).toBe('Nonexistent Exhibition');
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.restore();
    }
  });

  it('2. Choosing an existing event fills all 8 event fields in var(--text-autofill) green and forwards DateField styles', async () => {
    const listEvents = vi.fn(async () => ARCHIVE_EVENTS);
    const dom = createMinimalDom(listEvents);
    const root = createRoot(dom.container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          React.createElement(stepContextMod.StepContext, {
            branch: 'event',
            initialName: '',
            initialContext: null,
            defaults: DEFAULT_PROFILE,
            onNext: () => undefined,
            busy: false,
            error: null,
            dateFormat: 'YYYY-MM-DD',
          }),
        );
      });

      const titleInput = dom.container.querySelector('[data-testid="import-title-input"]')!;
      await dom.focusAndType(titleInput, 'kwiato');

      const option = dom.container.querySelector('[data-testid="event-suggestion-item"]')!;
      await dom.chooseOption(option);

      const kindSelect = dom.container.querySelector('[data-testid="import-kind-select"]')!;
      const openingInput = dom.container.querySelector('[data-testid="import-opening-date"]')!;
      const closingInput = dom.container.querySelector('[data-testid="import-closing-date"]')!;
      const venueInput = dom.container.querySelector('[data-testid="import-venue-input"]')!;
      const cityInput = dom.container.querySelector('[data-testid="import-city-input"]')!;
      const countryInput = dom.container.querySelector('[data-testid="import-country-input"]')!;
      const curatorChips = dom.container.querySelectorAll('[data-testid="import-curator-chip"]');

      expect(titleInput.value).toBe('Kwiatostan — Łódź');
      expect(kindSelect.value).toBe('museum');
      expect(openingInput.value).toBe('2025-10-12');
      expect(closingInput.value).toBe('2025-11-30');
      expect(venueInput.value).toBe('Example Museum');
      expect(cityInput.value).toBe('Łódź');
      expect(countryInput.value).toBe('Poland');
      expect(curatorChips).toHaveLength(1);
      expect(curatorChips[0].textContent).toContain('Anna Nowak');

      for (const el of [
        titleInput,
        kindSelect,
        openingInput,
        closingInput,
        venueInput,
        cityInput,
        countryInput,
        curatorChips[0],
      ]) {
        expect(el.getAttribute('data-autofilled')).toBe('true');
        expect(el.style.color).toBe('var(--text-autofill)');
      }

      // Direct DateField style forwarding check
      await act(async () => {
        root.render(
          React.createElement(dateFieldMod.DateField, {
            value: '2025-10-12',
            onChange: () => undefined,
            dateFormat: 'YYYY-MM-DD',
            style: { color: 'var(--text-autofill)' },
            'data-testid': 'styled-date-field',
          }),
        );
      });
      const styledDate = dom.container.querySelector('[data-testid="styled-date-field"]')!;
      expect(styledDate.style.color).toBe('var(--text-autofill)');
    } finally {
      dateFieldMod.resetDateFormatHydrationForTests();
      await act(async () => {
        root.unmount();
      });
      dom.restore();
    }
  });

  it('3. Editing venue clears green on venue only while the other 7 fields remain green', async () => {
    const dom = createMinimalDom(async () => ARCHIVE_EVENTS);
    const root = createRoot(dom.container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          React.createElement(stepContextMod.StepContext, {
            branch: 'event',
            initialName: '',
            initialContext: null,
            defaults: DEFAULT_PROFILE,
            onNext: () => undefined,
            busy: false,
            error: null,
            dateFormat: 'YYYY-MM-DD',
          }),
        );
      });

      const titleInput = dom.container.querySelector('[data-testid="import-title-input"]')!;
      await dom.focusAndType(titleInput, 'kwi');
      await dom.chooseOption(dom.container.querySelector('[data-testid="event-suggestion-item"]')!);

      const venueInput = dom.container.querySelector('[data-testid="import-venue-input"]')!;
      await dom.changeInput(venueInput, 'Example Museum ms2');

      expect(venueInput.value).toBe('Example Museum ms2');
      expect(venueInput.getAttribute('data-autofilled')).toBeNull();
      expect(venueInput.style.color || '').toBe('');

      for (const testId of [
        'import-title-input',
        'import-kind-select',
        'import-opening-date',
        'import-closing-date',
        'import-city-input',
        'import-country-input',
        'import-curator-chip',
      ]) {
        const el = dom.container.querySelector(`[data-testid="${testId}"]`)!;
        expect(el.getAttribute('data-autofilled')).toBe('true');
        expect(el.style.color).toBe('var(--text-autofill)');
      }
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.restore();
    }
  });

  it('4. Editing Event name detaches without wiping values, and choosing a second event preserves manually edited fields', async () => {
    const dom = createMinimalDom(async () => ARCHIVE_EVENTS);
    const root = createRoot(dom.container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          React.createElement(stepContextMod.StepContext, {
            branch: 'event',
            initialName: '',
            initialContext: null,
            defaults: DEFAULT_PROFILE,
            onNext: () => undefined,
            busy: false,
            error: null,
            dateFormat: 'YYYY-MM-DD',
          }),
        );
      });

      const titleInput = dom.container.querySelector('[data-testid="import-title-input"]')!;
      await dom.focusAndType(titleInput, 'kwiato');
      await dom.chooseOption(dom.container.querySelector('[data-testid="event-suggestion-item"]')!);

      // Hand-edit venue and kind
      const venueInput = dom.container.querySelector('[data-testid="import-venue-input"]')!;
      const kindSelect = dom.container.querySelector('[data-testid="import-kind-select"]')!;
      await dom.changeInput(venueInput, 'My Custom Gallery');
      await dom.changeSelect(kindSelect, 'other');

      // Typing in Event name detaches without wiping the other values, and ungreens them
      await dom.focusAndType(titleInput, 'winter');
      const cityInput = dom.container.querySelector('[data-testid="import-city-input"]')!;
      const curatorChipBefore = dom.container.querySelector('[data-testid="import-curator-chip"]')!;
      expect(cityInput.value).toBe('Łódź');
      expect(curatorChipBefore.textContent).toContain('Anna Nowak');
      expect(cityInput.getAttribute('data-autofilled')).toBeNull();
      expect(curatorChipBefore.getAttribute('data-autofilled')).toBeNull();

      // Choose Winter Light (2026, first item): fills non-manual fields, never overwrites venue or kind
      const items = dom.container.querySelectorAll('[data-testid="event-suggestion-item"]');
      expect(items.length).toBe(2);
      await dom.chooseOption(items[0]);

      const openingInput = dom.container.querySelector('[data-testid="import-opening-date"]')!;
      const closingInput = dom.container.querySelector('[data-testid="import-closing-date"]')!;
      const countryInput = dom.container.querySelector('[data-testid="import-country-input"]')!;
      const curatorChipAfter = dom.container.querySelector('[data-testid="import-curator-chip"]')!;

      expect(titleInput.value).toBe('Winter Light');
      expect(venueInput.value).toBe('My Custom Gallery');
      expect(venueInput.getAttribute('data-autofilled')).toBeNull();
      expect(venueInput.style.color || '').toBe('');

      expect(kindSelect.value).toBe('other');
      expect(kindSelect.getAttribute('data-autofilled')).toBeNull();
      expect(kindSelect.style.color || '').toBe('');

      expect(openingInput.value).toBe('2026-02-14');
      expect(closingInput.value).toBe('2026-04-05');
      expect(cityInput.value).toBe('Berlin');
      expect(countryInput.value).toBe('Germany');
      expect(curatorChipAfter.textContent).toContain('Elena Richter');

      for (const el of [
        titleInput,
        openingInput,
        closingInput,
        cityInput,
        countryInput,
        curatorChipAfter,
      ]) {
        expect(el.getAttribute('data-autofilled')).toBe('true');
        expect(el.style.color).toBe('var(--text-autofill)');
      }
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.restore();
    }
  });

  it('5. Brand-new event name submits exactly as typed with zero autofill greens', async () => {
    const dom = createMinimalDom(async () => ARCHIVE_EVENTS);
    const root = createRoot(dom.container as unknown as Element);
    const submitted: Array<{ context: ImportContext; studioName: string }> = [];

    try {
      await act(async () => {
        root.render(
          React.createElement(stepContextMod.StepContext, {
            branch: 'event',
            initialName: '',
            initialContext: null,
            defaults: DEFAULT_PROFILE,
            onNext: (payload) => submitted.push(payload),
            busy: false,
            error: null,
            dateFormat: 'YYYY-MM-DD',
          }),
        );
      });

      const titleInput = dom.container.querySelector('[data-testid="import-title-input"]')!;
      await dom.focusAndType(titleInput, 'Brand New Show 2027');

      for (const testId of [
        'import-title-input',
        'import-kind-select',
        'import-opening-date',
        'import-closing-date',
        'import-venue-input',
        'import-city-input',
        'import-country-input',
        'import-curator-input',
      ]) {
        const el = dom.container.querySelector(`[data-testid="${testId}"]`)!;
        expect(el.getAttribute('data-autofilled')).toBeNull();
        expect(el.style.color || '').toBe('');
      }

      const nextBtn = dom.container.querySelector('[data-testid="import-next"]')!;
      expect(nextBtn.disabled).toBe(false);
      await dom.clickButton(nextBtn);

      expect(submitted).toHaveLength(1);
      expect(submitted[0].context.eventName).toBe('Brand New Show 2027');
      expect(submitted[0].context.eventKind).toBe('gallery');
      // Nobody typed a date, so none is filled in and the hint says that is fine.
      expect(submitted[0].context.openingDate).toBe('');
      expect(submitted[0].context.year).toBe('');
      expect(
        dom.container.querySelector('[data-testid="import-opening-date-hint"]')!.textContent,
      ).toBe('Leave empty if unknown.');
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.restore();
    }
  });

  const loadEventPanel = async () => {
    const { EventPanel, rebaseEventDraft } = (await server.ssrLoadModule(
      '/src/renderer/components/EventPanel.tsx',
    )) as unknown as {
      EventPanel: React.FC<Record<string, unknown>>;
      rebaseEventDraft: (
        draft: Record<string, unknown>,
        loaded: Record<string, unknown>,
      ) => { draft: { fields: Record<string, unknown> }; overlap: boolean };
    };
    const { DraftStore } = (await server.ssrLoadModule('/src/renderer/lib/draft-store.ts')) as unknown as {
      DraftStore: new () => { unsaved: () => Array<{ eventTitle: string }> };
    };
    return { EventPanel, rebaseEventDraft, DraftStore };
  };

  it('Event panel: one save sends the whole event once, and a refusal stays on screen', async () => {
    const { EventPanel, DraftStore } = await loadEventPanel();
    let stored = {
      title: 'Quiet Room',
      kind: 'gallery',
      year: '2026',
      yearFromFolder: false,
      openingDate: '',
      closingDate: '',
      venue: 'Example Gallery',
      city: '',
      country: '',
      curators: ['Marcel Broodthaers'],
      textAuthors: [],
    };
    const dom = createMinimalDom(async () => [], { getEventFields: async () => ({ ...stored }) });
    const root = createRoot(dom.container as unknown as Element);
    const drafts = new DraftStore();
    const onSave = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, message: 'Nothing was changed.', files: ['a.jpg'] })
      .mockImplementationOnce(async () => {
        stored = { ...stored, title: 'Loud Room' };
        return { ok: true, eventId: 'ev-1', updatedFiles: 2 };
      });
    const get = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`)!;

    try {
      await act(async () => {
        root.render(
          React.createElement(EventPanel, {
            eventId: 'ev-1',
            drafts,
            draftKey: 'vault:ev-1',
            onSave,
            dateFormat: 'YYYY-MM-DD',
          }),
        );
      });
      await dom.changeInput(get('event-edit-title'), 'Loud Room');
      expect(get('event-unsaved').textContent).toContain('Not saved yet');
      await dom.clickButton(get('event-panel-save-btn'));
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave).toHaveBeenCalledWith('ev-1', {
        title: 'Loud Room',
        year: '2026',
        kind: 'gallery',
        openingDate: '',
        closingDate: '',
        venue: 'Example Gallery',
        city: '',
        country: '',
        curator: ['Marcel Broodthaers'],
        exhibitionTextAuthor: [],
      });
      expect(get('event-edit-problem').textContent).toContain('Nothing was changed.');
      expect(get('event-edit-title').value).toBe('Loud Room');
      expect(drafts.unsaved()).toHaveLength(1);

      await dom.clickButton(get('event-panel-save-btn'));
      expect(onSave).toHaveBeenCalledTimes(2);
      expect(get('event-edit-title').value).toBe('Loud Room');
      expect(dom.container.querySelector('[data-testid="event-unsaved"]')).toBeNull();
      expect(drafts.unsaved()).toEqual([]);
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.restore();
    }
  });

  it('Event panel: typed fields stay and the others follow what the photos say now', async () => {
    const { rebaseEventDraft } = await loadEventPanel();
    const before = { title: 'Quiet Room', venue: 'Example Gallery', city: '' };
    const draft = {
      eventTitle: 'Quiet Room',
      baseline: before,
      fields: { ...before, title: 'Loud Room' },
      openingDateText: '',
      closingDateText: '',
    };

    const moved = rebaseEventDraft(draft, { ...before, city: 'Berlin' });
    expect(moved.draft.fields).toEqual({ title: 'Loud Room', venue: 'Example Gallery', city: 'Berlin' });
    expect(moved.overlap).toBe(false);

    const clash = rebaseEventDraft(draft, { ...before, title: 'Third Room' });
    expect(clash.draft.fields.title).toBe('Loud Room');
    expect(clash.overlap).toBe(true);
  });

  it('Event panel: the whole draft comes back for its event; an unfinished date is never saved', async () => {
    const { EventPanel, DraftStore } = await loadEventPanel();
    const dom = createMinimalDom(async () => [], {
      getEventFields: async () => ({
        title: 'Quiet Room',
        kind: 'gallery',
        year: '2026',
        yearFromFolder: false,
        openingDate: '2026-03-01',
        closingDate: '',
        venue: 'Example Gallery',
        city: '',
        country: '',
        curators: [],
        textAuthors: [],
      }),
    });
    const root = createRoot(dom.container as unknown as Element);
    const drafts = new DraftStore();
    const onSave = vi.fn(async () => ({ ok: true, eventId: 'ev-1', updatedFiles: 1 }));
    const get = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`)!;
    const close = () => act(async () => root.render(null));
    const open = (eventId: string) =>
      act(async () => {
        root.render(
          React.createElement(EventPanel, {
            key: eventId,
            eventId,
            drafts,
            draftKey: eventId,
            onSave,
            dateFormat: 'YYYY-MM-DD',
          }),
        );
      });

    try {
      await open('ev-1');
      await dom.changeInput(get('event-edit-title'), 'Loud Room');
      await dom.changeInput(get('event-edit-venue'), 'Other Gallery');
      await dom.changeInput(get('event-edit-opening-date'), '2026-0');
      await dom.changeInput(get('event-edit-closing-date'), '2026-1');
      await dom.clickButton(get('event-panel-save-btn'));
      expect(onSave).not.toHaveBeenCalled();
      expect(get('event-edit-problem').textContent).toContain('A date isn’t complete yet.');
      await close();
      expect(drafts.unsaved().map((entry) => entry.eventTitle)).toEqual(['Quiet Room']);

      await open('ev-2');
      expect(get('event-edit-opening-date').value).toBe('2026-03-01');
      await close();

      await open('ev-1');
      expect(get('event-edit-title').value).toBe('Loud Room');
      expect(get('event-edit-venue').value).toBe('Other Gallery');
      expect(get('event-edit-opening-date').value).toBe('2026-0');
      expect(get('event-edit-closing-date').value).toBe('2026-1');
      expect(get('event-edit-opening-date-error').textContent).toBe("This date isn't complete yet.");
      await dom.clickButton(get('event-panel-save-btn'));
      expect(onSave).not.toHaveBeenCalled();

      await dom.changeInput(get('event-edit-opening-date'), '2026-04-02');
      await dom.changeInput(get('event-edit-closing-date'), '');
      await dom.clickButton(get('event-panel-save-btn'));
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSave).toHaveBeenCalledWith(
        'ev-1',
        expect.objectContaining({
          title: 'Loud Room',
          venue: 'Other Gallery',
          openingDate: '2026-04-02',
          closingDate: '',
        }),
      );
      expect(drafts.unsaved()).toEqual([]);

      await dom.changeInput(get('event-edit-title'), 'Another Room');
      await dom.clickButton(get('event-unsaved-discard-btn'));
      expect(get('event-edit-title').value).toBe('Quiet Room');
      expect(drafts.unsaved()).toEqual([]);
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.restore();
    }
  });

  it('6. Tab without highlighting keeps a new substring event name instead of overwriting it with an existing show', async () => {
    const dom = createMinimalDom(async () => ARCHIVE_EVENTS);
    const root = createRoot(dom.container as unknown as Element);
    const submitted: Array<{ context: ImportContext; studioName: string }> = [];

    try {
      await act(async () => {
        root.render(
          React.createElement(stepContextMod.StepContext, {
            branch: 'event',
            initialName: '',
            initialContext: null,
            defaults: DEFAULT_PROFILE,
            onNext: (payload) => submitted.push(payload),
            busy: false,
            error: null,
            dateFormat: 'YYYY-MM-DD',
          }),
        );
      });

      const titleInput = dom.container.querySelector('[data-testid="import-title-input"]')!;
      await dom.focusAndType(titleInput, 'Winter');
      expect(dom.container.querySelectorAll('[data-testid="event-suggestion-item"]')).toHaveLength(2);

      const tabEv = await dom.pressKey(titleInput, 'Tab');
      expect(tabEv.defaultPrevented).toBe(false);
      await dom.blurInput(titleInput);

      expect(titleInput.value).toBe('Winter');
      expect(dom.container.querySelector('[data-testid="event-suggestions-list"]')).toBeNull();

      const kindSelect = dom.container.querySelector('[data-testid="import-kind-select"]')!;
      const venueInput = dom.container.querySelector('[data-testid="import-venue-input"]')!;
      const cityInput = dom.container.querySelector('[data-testid="import-city-input"]')!;
      const countryInput = dom.container.querySelector('[data-testid="import-country-input"]')!;
      const curatorInput = dom.container.querySelector('[data-testid="import-curator-input"]')!;

      expect(kindSelect.value).toBe('gallery');
      expect(venueInput.value).toBe('');
      expect(cityInput.value).toBe('');
      expect(countryInput.value).toBe('');
      expect(curatorInput.value).toBe('');

      for (const testId of [
        'import-title-input',
        'import-kind-select',
        'import-opening-date',
        'import-closing-date',
        'import-venue-input',
        'import-city-input',
        'import-country-input',
        'import-curator-input',
      ]) {
        const el = dom.container.querySelector(`[data-testid="${testId}"]`)!;
        expect(el.getAttribute('data-autofilled')).toBeNull();
      }

      await dom.clickButton(dom.container.querySelector('[data-testid="import-next"]')!);
      expect(submitted).toHaveLength(1);
      expect(submitted[0].context.eventName).toBe('Winter');

      // Typing after highlighting resets highlight so Tab still does not overwrite
      await dom.focusAndType(titleInput, 'Win');
      await dom.pressKey(titleInput, 'ArrowDown');
      await dom.focusAndType(titleInput, 'Winter');
      const tabAfterTypingEv = await dom.pressKey(titleInput, 'Tab');
      expect(tabAfterTypingEv.defaultPrevented).toBe(false);
      expect(titleInput.value).toBe('Winter');
      expect(venueInput.value).toBe('');
      expect(titleInput.getAttribute('data-autofilled')).toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.restore();
    }
  });

  it('7. Explicitly highlighting a suggestion with ArrowDown lets Tab accept it, while Shift+Tab and Ctrl+Tab do not', async () => {
    const dom = createMinimalDom(async () => ARCHIVE_EVENTS);
    const root = createRoot(dom.container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          React.createElement(stepContextMod.StepContext, {
            branch: 'event',
            initialName: '',
            initialContext: null,
            defaults: DEFAULT_PROFILE,
            onNext: () => undefined,
            busy: false,
            error: null,
            dateFormat: 'YYYY-MM-DD',
          }),
        );
      });

      const titleInput = dom.container.querySelector('[data-testid="import-title-input"]')!;
      const openingInput = dom.container.querySelector('[data-testid="import-opening-date"]')!;
      const venueInput = dom.container.querySelector('[data-testid="import-venue-input"]')!;
      const cityInput = dom.container.querySelector('[data-testid="import-city-input"]')!;

      await dom.focusAndType(titleInput, 'Winter');
      await dom.pressKey(titleInput, 'ArrowDown');

      const shiftTabEv = await dom.pressKey(titleInput, 'Tab', { shiftKey: true });
      expect(shiftTabEv.defaultPrevented).toBe(false);
      expect(titleInput.value).toBe('Winter');
      expect(venueInput.value).toBe('');

      const ctrlTabEv = await dom.pressKey(titleInput, 'Tab', { ctrlKey: true });
      expect(ctrlTabEv.defaultPrevented).toBe(false);
      expect(titleInput.value).toBe('Winter');
      expect(venueInput.value).toBe('');

      const tabEv = await dom.pressKey(titleInput, 'Tab');
      expect(tabEv.defaultPrevented).toBe(true);
      expect(titleInput.value).toBe('Winter Light');
      expect(venueInput.value).toBe('Kunsthalle Mitte');
      expect(cityInput.value).toBe('Berlin');
      expect(openingInput.value).toBe('2026-02-14');
      for (const el of [titleInput, venueInput, cityInput, openingInput]) {
        expect(el.getAttribute('data-autofilled')).toBe('true');
      }

      // Highlighting the second suggestion via ArrowDown twice accepts the 2024 show
      await dom.focusAndType(titleInput, 'Winter');
      await dom.pressKey(titleInput, 'ArrowDown');
      await dom.pressKey(titleInput, 'ArrowDown');
      const secondTabEv = await dom.pressKey(titleInput, 'Tab');
      expect(secondTabEv.defaultPrevented).toBe(true);
      expect(venueInput.value).toBe('Galeria Repassage');
      expect(cityInput.value).toBe('Warsaw');
      expect(openingInput.value).toBe('2024-11-08');
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.restore();
    }
  });

  it('8. SmartCombobox leaves a partial suggestion unaccepted on Tab and blur without a highlight', async () => {
    const dom = createMinimalDom(async () => []);
    const root = createRoot(dom.container as unknown as Element);
    const onChange = vi.fn();
    const onSelectOption = vi.fn();

    try {
      await act(async () => {
        root.render(
          React.createElement(smartComboboxMod.SmartCombobox, {
            mode: 'single',
            inputTestId: 'default-combobox-input',
            listTestId: 'default-combobox-list',
            itemTestId: 'default-combobox-item',
            options: [{ key: '1', value: 'Winter Light', label: 'Winter Light' }],
            onChange,
            onSelectOption,
          }),
        );
      });

      const input = dom.container.querySelector('[data-testid="default-combobox-input"]')!;
      await dom.focusAndType(input, 'Winter');
      expect(dom.container.querySelectorAll('[data-testid="default-combobox-item"]')).toHaveLength(1);

      const tabEv = await dom.pressKey(input, 'Tab');
      expect(tabEv.defaultPrevented).toBe(false);
      await dom.blurInput(input);
      expect(onSelectOption).not.toHaveBeenCalled();
      expect(onChange).toHaveBeenLastCalledWith('Winter', { fromSuggestion: false });
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.restore();
    }
  });

  it('9. Typing three letters lists gazetteer cities, and choosing one fills City and autofills Country', async () => {
    const dom = createMinimalDom(async () => [], {
      searchCities: vi.fn(async (query: string, limit?: number) =>
        searchCities(query, limit ?? 8),
      ),
      deriveCountryForCity: vi.fn(async (city: string) => countryForCity(city)),
    });
    const root = createRoot(dom.container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          React.createElement(stepContextMod.StepContext, {
            branch: 'event',
            initialName: '',
            initialContext: null,
            defaults: DEFAULT_PROFILE,
            onNext: () => undefined,
            busy: false,
            error: null,
            dateFormat: 'YYYY-MM-DD',
          }),
        );
      });

      const cityInput = dom.container.querySelector('[data-testid="import-city-input"]')!;
      await dom.focusAndType(cityInput, 'Krak');

      const items = dom.container.querySelectorAll('[data-testid="city-suggestion-item"]');
      const krakow = items.find((item) => item.textContent.includes('Kraków'));
      expect(krakow).not.toBeUndefined();

      await dom.chooseOption(krakow!);

      expect(cityInput.value).toBe('Kraków');
      const countryInput = dom.container.querySelector('[data-testid="import-country-input"]')!;
      expect(countryInput.value).toBe('Poland');
      expect(countryInput.getAttribute('data-autofilled')).toBe('true');
      expect(countryInput.style.color).toBe('var(--text-autofill)');
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.restore();
    }
  });

  it('10. A manually typed Country is never overwritten by a later city choice', async () => {
    const dom = createMinimalDom(async () => [], {
      searchCities: vi.fn(async (query: string, limit?: number) =>
        searchCities(query, limit ?? 8),
      ),
      deriveCountryForCity: vi.fn(async (city: string) => countryForCity(city)),
    });
    const root = createRoot(dom.container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          React.createElement(stepContextMod.StepContext, {
            branch: 'event',
            initialName: '',
            initialContext: null,
            defaults: DEFAULT_PROFILE,
            onNext: () => undefined,
            busy: false,
            error: null,
            dateFormat: 'YYYY-MM-DD',
          }),
        );
      });

      const cityInput = dom.container.querySelector('[data-testid="import-city-input"]')!;
      const countryInput = dom.container.querySelector('[data-testid="import-country-input"]')!;

      // Milk the autofill first, then override Country by hand.
      await dom.focusAndType(cityInput, 'War');
      await dom.chooseOption(
        dom.container.querySelector('[data-testid="city-suggestion-item"]')!,
      );
      expect(cityInput.value).toBe('Warsaw');
      expect(countryInput.value).toBe('Poland');

      await dom.changeInput(countryInput, 'Germany');
      expect(countryInput.value).toBe('Germany');
      expect(countryInput.getAttribute('data-autofilled')).toBeNull();

      await dom.focusAndType(cityInput, 'Ber');
      await dom.chooseOption(
        dom.container.querySelector('[data-testid="city-suggestion-item"]')!,
      );
      expect(cityInput.value).toBe('Berlin');
      expect(countryInput.value).toBe('Germany');
      expect(countryInput.getAttribute('data-autofilled')).toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.restore();
    }
  });
});

describe('S6-2: optional labels and commit-on-blur in the import context form', () => {
  let server: ViteDevServer;
  let stepContextMod: StepContextModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    stepContextMod = (await server.ssrLoadModule(
      '/src/renderer/components/import/StepContext.tsx',
    )) as unknown as StepContextModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  const props = {
    branch: 'event' as const,
    initialName: '',
    initialContext: null,
    defaults: DEFAULT_PROFILE,
    onNext: () => undefined,
    busy: false,
    error: null,
    dateFormat: 'YYYY-MM-DD' as const,
  };

  // Host galleries exist only for a fair, so that field needs a fair context.
  const fairContext: ImportContext = { ...emptyImportContext(), eventKind: 'fair' };

  async function draftAfter(
    testId: string,
    text: string,
    leave: 'Enter' | 'blur' | 'Escape',
    context: ImportContext | null = null,
  ) {
    const dom = createMinimalDom(async () => ARCHIVE_EVENTS);
    const root = createRoot(dom.container as unknown as Element);
    try {
      await act(async () => {
        root.render(
          React.createElement(stepContextMod.StepContext, { ...props, initialContext: context }),
        );
      });
      const find = (id: string) => dom.container.querySelector(`[data-testid="${id}"]`)!;
      const input = find(testId);
      await dom.focusAndType(input, text);
      if (leave !== 'blur') await dom.pressKey(input, leave);
      await dom.blurInput(input);
      return {
        eventName: find('import-title-input').value,
        venue: find('import-venue-input').value,
        city: find('import-city-input').value,
        // Host galleries exist only for a fair, so the field is absent otherwise.
        hostInput:
          (dom.container.querySelector('[data-testid="import-host-input"]') as {
            value?: string;
          } | null)?.value ?? null,
        hosts: dom.container.querySelectorAll('[data-testid="import-host-chip"]').length,
      };
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.restore();
    }
  }

  it('leaving a field produces the same draft as Enter', async () => {
    const cases: Array<[string, string, ImportContext | null]> = [
      ['import-title-input', 'winter light', null],
      ['import-host-input', 'Example Gallery', fairContext],
    ];
    for (const [testId, text, context] of cases) {
      expect(await draftAfter(testId, text, 'blur', context)).toEqual(
        await draftAfter(testId, text, 'Enter', context),
      );
    }
  });

  it('does not auto-accept a partial suggestion on blur', async () => {
    const draft = await draftAfter('import-title-input', 'Winter', 'blur');
    expect(draft.eventName).toBe('Winter');
    expect(draft.venue).toBe('');
  });

  it('Escape cancels without linking or adding', async () => {
    expect((await draftAfter('import-title-input', 'winter light', 'Escape')).venue).toBe('');
    const host = await draftAfter('import-host-input', 'Example Gallery', 'Escape', fairContext);
    expect(host.hosts).toBe(0);
    expect(host.hostInput).toBe('');
  });

  it('marks optional fields, and drops the suffix when settings require the field', () => {
    const render = (requiredFields: string[]) =>
      renderToStaticMarkup(
        React.createElement(stepContextMod.StepContext, {
          ...props,
          requiredFields,
        } as React.ComponentProps<StepContextModule['StepContext']>),
      );
    expect(render([])).toContain('>Curator (optional)<');
    expect(render([])).toContain('>Text by (optional)<');
    expect(render([])).toContain('>Photographer (optional)<');
    expect(render(['photographer'])).toContain('>Photographer<');
    expect(render(['photographer'])).not.toContain('Photographer (optional)');
  });
});

describe('S6-6: multi-value Curator and Text by pills, regex-searched Photographer pill', () => {
  let server: ViteDevServer;
  let stepContextMod: StepContextModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    stepContextMod = (await server.ssrLoadModule(
      '/src/renderer/components/import/StepContext.tsx',
    )) as unknown as StepContextModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  const PEOPLE_POOL = {
    people: ['Anna Nowak', 'Ewa Lis', 'Jan Kowalski', 'Marek Zieliński'],
    curators: ['Anna Nowak', 'Ewa Lis'],
    photographers: ['Jan Kowalski', 'Marek Zieliński'],
    venues: [],
    cities: [],
    countries: [],
    credits: [],
    eventNames: [],
    mediums: [],
  };

  it('choosing two curators and two text authors puts lists in the submitted context', async () => {
    const dom = createMinimalDom(async () => [], {
      getArchiveFieldSuggestions: vi.fn(async () => PEOPLE_POOL),
      suggestField: vi.fn(async (field: string, query: string) => {
        const list = field === 'curator' ? PEOPLE_POOL.curators : PEOPLE_POOL.people;
        const q = query.trim().toLowerCase();
        return list
          .filter((name) => !q || name.toLowerCase().includes(q))
          .map((value) => ({ value, source: 'archive' }));
      }),
    });
    const root = createRoot(dom.container as unknown as Element);
    const submitted: Array<{ context: ImportContext; studioName: string }> = [];

    try {
      await act(async () => {
        root.render(
          React.createElement(stepContextMod.StepContext, {
            branch: 'event',
            initialName: '',
            initialContext: null,
            defaults: DEFAULT_PROFILE,
            onNext: (payload) => submitted.push(payload),
            busy: false,
            error: null,
            dateFormat: 'YYYY-MM-DD',
          }),
        );
      });

      await dom.focusAndType(dom.container.querySelector('[data-testid="import-title-input"]')!, 'Autumn Show');

      const curatorInput = dom.container.querySelector('[data-testid="import-curator-input"]')!;
      await dom.focusAndType(curatorInput, 'Anna');
      await dom.chooseOption(dom.container.querySelector('[data-testid="curator-suggestion-item"]')!);
      await dom.focusAndType(curatorInput, 'Ewa');
      await dom.chooseOption(dom.container.querySelector('[data-testid="curator-suggestion-item"]')!);

      const textByInput = dom.container.querySelector('[data-testid="import-text-by-input"]')!;
      await dom.focusAndType(textByInput, 'Jan');
      await dom.chooseOption(dom.container.querySelector('[data-testid="text-by-suggestion-item"]')!);
      await dom.focusAndType(textByInput, 'Marek');
      await dom.chooseOption(dom.container.querySelector('[data-testid="text-by-suggestion-item"]')!);

      expect(dom.container.querySelectorAll('[data-testid="import-curator-chip"]')).toHaveLength(2);
      expect(dom.container.querySelectorAll('[data-testid="import-text-by-chip"]')).toHaveLength(2);

      await dom.clickButton(dom.container.querySelector('[data-testid="import-next"]')!);
      expect(submitted).toHaveLength(1);
      expect(submitted[0].context.curator).toEqual(['Anna Nowak', 'Ewa Lis']);
      expect(submitted[0].context.exhibitionTextAuthor).toEqual([
        'Jan Kowalski',
        'Marek Zieliński',
      ]);
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.restore();
    }
  });

  it('a partial match or nonsense typed in Curator leaves the field empty with no pill', async () => {
    const dom = createMinimalDom(async () => [], {
      getArchiveFieldSuggestions: vi.fn(async () => PEOPLE_POOL),
    });
    const root = createRoot(dom.container as unknown as Element);

    try {
      await act(async () => {
        root.render(
          React.createElement(stepContextMod.StepContext, {
            branch: 'event',
            initialName: '',
            initialContext: null,
            defaults: DEFAULT_PROFILE,
            onNext: () => undefined,
            busy: false,
            error: null,
            dateFormat: 'YYYY-MM-DD',
          }),
        );
      });

      const curatorInput = dom.container.querySelector('[data-testid="import-curator-input"]')!;

      await dom.focusAndType(curatorInput, 'Ann');
      await dom.blurInput(curatorInput);
      expect(dom.container.querySelectorAll('[data-testid="import-curator-chip"]')).toHaveLength(0);
      expect(curatorInput.value).toBe('');

      await dom.focusAndType(curatorInput, 'Zzz Nonsense');
      await dom.pressKey(curatorInput, 'Enter');
      expect(dom.container.querySelectorAll('[data-testid="import-curator-chip"]')).toHaveLength(0);
      expect(curatorInput.value).toBe('');
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.restore();
    }
  });

  it('Photographer commits typed text to a pill on blur/Enter, searches by regex, and rejects a partial suggestion', async () => {
    const dom = createMinimalDom(async () => [], {
      getArchiveFieldSuggestions: vi.fn(async () => PEOPLE_POOL),
      searchPeople: vi.fn(async () => []),
    });
    const root = createRoot(dom.container as unknown as Element);
    const submitted: Array<{ context: ImportContext; studioName: string }> = [];

    try {
      await act(async () => {
        root.render(
          React.createElement(stepContextMod.StepContext, {
            branch: 'event',
            initialName: '',
            initialContext: null,
            defaults: DEFAULT_PROFILE,
            onNext: (payload) => submitted.push(payload),
            busy: false,
            error: null,
            dateFormat: 'YYYY-MM-DD',
          }),
        );
      });

      await dom.focusAndType(dom.container.querySelector('[data-testid="import-title-input"]')!, 'Spring Show');
      const photographerInput = dom.container.querySelector('[data-testid="import-photographer-input"]')!;

      // Partial match must NOT auto-accept suggestion or produce a partial pill.
      await dom.focusAndType(photographerInput, 'Jan');
      expect(dom.container.querySelectorAll('[data-testid="photographer-suggestion-item"]')).toHaveLength(1);
      await dom.blurInput(photographerInput);
      expect(dom.container.querySelectorAll('[data-testid="import-photographer-chip"]')).toHaveLength(0);
      expect(photographerInput.value).toBe('');

      // Regex search matches suggestion; selecting it commits the pill.
      await dom.focusAndType(photographerInput, '^Mar.*ski$');
      const regexItem = dom.container.querySelector('[data-testid="photographer-suggestion-item"]')!;
      expect(regexItem.textContent).toContain('Marek Zieliński');
      await dom.chooseOption(regexItem);
      const pickedChips = dom.container.querySelectorAll('[data-testid="import-photographer-chip"]');
      expect(pickedChips).toHaveLength(1);
      expect(pickedChips[0].textContent).toContain('Marek Zieliński');

      // New full name (no suggestion match) commits to a pill on blur.
      await dom.focusAndType(photographerInput, 'Marcel Broodthaers');
      await dom.blurInput(photographerInput);
      let chips = dom.container.querySelectorAll('[data-testid="import-photographer-chip"]');
      expect(chips).toHaveLength(1);
      expect(chips[0].textContent).toContain('Marcel Broodthaers');

      // New full name also commits to a pill on Enter.
      await dom.focusAndType(photographerInput, 'Claude Cahun');
      await dom.pressKey(photographerInput, 'Enter');
      chips = dom.container.querySelectorAll('[data-testid="import-photographer-chip"]');
      expect(chips).toHaveLength(1);
      expect(chips[0].textContent).toContain('Claude Cahun');

      await dom.clickButton(dom.container.querySelector('[data-testid="import-next"]')!);
      expect(submitted).toHaveLength(1);
      expect(submitted[0].context.photographer).toBe('Claude Cahun');
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.restore();
    }
  });
});
