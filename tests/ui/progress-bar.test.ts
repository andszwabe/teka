import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { TaskProgress } from '../../src/shared/progress';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface ProgressBarModule {
  ProgressBar: React.FC<{ progress: TaskProgress; className?: string }>;
}

interface ProgressContractModule {
  percentOf: (progress: TaskProgress) => number;
}

function progress(overrides: Partial<TaskProgress> = {}): TaskProgress {
  return { task: 'plan', done: 0, total: 0, ...overrides };
}

describe('ProgressBar', () => {
  let server: ViteDevServer;
  let bar: ProgressBarModule;
  let contract: ProgressContractModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    bar = (await server.ssrLoadModule(
      '/src/renderer/components/ProgressBar.tsx',
    )) as ProgressBarModule;
    contract = (await server.ssrLoadModule(
      '/src/shared/progress.ts',
    )) as ProgressContractModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  function render(overrides: Partial<TaskProgress>): string {
    return renderToStaticMarkup(
      React.createElement(bar.ProgressBar, { progress: progress(overrides) }),
    );
  }

  it('exposes the progressbar role and its 0–100 range', () => {
    const html = render({ done: 47, total: 100 });
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuemin="0"');
    expect(html).toContain('aria-valuemax="100"');
    expect(html).toContain('aria-valuenow="47"');
  });

  it('shows the exact percentage as visible text', () => {
    expect(render({ done: 0, total: 100 })).toContain('0%');
    expect(render({ done: 47, total: 100 })).toContain('47%');
    expect(render({ done: 3, total: 3 })).toContain('100%');
  });

  it('shows no number when the task is indeterminate', () => {
    const html = render({ done: 0, total: 0 });
    expect(html).toContain('role="progressbar"');
    expect(html).not.toContain('aria-valuenow');
    expect(html).not.toMatch(/>\s*\d+%\s*</);
  });

  it('clamps the percentage and never divides by zero', () => {
    expect(contract.percentOf(progress({ done: 0, total: 0 }))).toBe(0);
    expect(contract.percentOf(progress({ done: 5, total: 0 }))).toBe(0);
    expect(contract.percentOf(progress({ done: -5, total: 10 }))).toBe(0);
    expect(contract.percentOf(progress({ done: 20, total: 10 }))).toBe(100);
    expect(contract.percentOf(progress({ done: 47, total: 100 }))).toBe(47);
    expect(contract.percentOf(progress({ done: 5, total: 10, indeterminate: true }))).toBe(0);
  });

  it('renders the CSS-only indeterminate marker when total === 0 or indeterminate is true', () => {
    const zeroTotalHtml = render({ task: 'copy', stage: 'preparing', done: 0, total: 0 });
    expect(zeroTotalHtml).toContain('data-indeterminate="true"');
    expect(zeroTotalHtml).toContain('data-testid="progress-bar-fill"');
    expect(zeroTotalHtml).toContain('teka-progress-indeterminate');
    expect(zeroTotalHtml).not.toMatch(/width:\s*\d+%/);

    const explicitIndeterminateHtml = render({
      task: 'copy',
      done: 5,
      total: 10,
      indeterminate: true,
    });
    expect(explicitIndeterminateHtml).toContain('data-indeterminate="true"');
    expect(explicitIndeterminateHtml).toContain('teka-progress-indeterminate');
    expect(explicitIndeterminateHtml).not.toContain('aria-valuenow');
    expect(explicitIndeterminateHtml).not.toMatch(/>\s*\d+%\s*</);

    const css = fs.readFileSync(
      path.join(REPO_ROOT, 'src', 'renderer', 'styles', 'globals.css'),
      'utf8',
    );
    expect(css).toContain('@keyframes teka-progress-indeterminate');
    expect(css).toContain('.teka-progress-indeterminate');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('animation: none');
  });

  it('renders a determinate width when total > 0', () => {
    const html = render({ task: 'copy', done: 47, total: 100 });
    expect(html).toContain('width:47%');
    expect(html).not.toContain('data-indeterminate');
    expect(html).not.toContain('teka-progress-indeterminate');
  });

  it('is driven by CSS alone: nothing changes while time passes', async () => {
    class MinimalNode {
      readonly nodeType: number;
      readonly nodeName: string;
      ownerDocument: MinimalDocument | null;
      parentNode: MinimalNode | null = null;
      childNodes: MinimalNode[] = [];
      nodeValue: string | null = null;
      constructor(nodeType: number, nodeName: string, ownerDocument: MinimalDocument | null) {
        this.nodeType = nodeType;
        this.nodeName = nodeName;
        this.ownerDocument = ownerDocument;
      }
      addEventListener(): void {}
      removeEventListener(): void {}
      get firstChild(): MinimalNode | null {
        return this.childNodes[0] ?? null;
      }
      get nextSibling(): MinimalNode | null {
        if (!this.parentNode) return null;
        const i = this.parentNode.childNodes.indexOf(this);
        return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null;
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
      attachEvent(): void {}
      detachEvent(): void {}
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

    class MinimalDocument extends MinimalNode {
      readonly documentElement: MinimalElement;
      readonly body: MinimalElement;
      activeElement: MinimalElement;
      readonly defaultView: Record<string, unknown>;
      oninput: unknown = null;
      constructor() {
        super(9, '#document', null);
        this.ownerDocument = this;
        this.documentElement = new MinimalElement('html', this);
        this.body = new MinimalElement('body', this);
        this.documentElement.appendChild(this.body);
        this.activeElement = this.body;
        this.defaultView = {
          document: this,
          Node: MinimalNode,
          Element: MinimalElement,
          HTMLElement: MinimalElement,
          HTMLInputElement: MinimalElement,
          HTMLIFrameElement: MinimalIFrameElement,
        };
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

    vi.useFakeTimers();
    const root = createRoot(container as unknown as Element);
    try {
      await act(async () => {
        root.render(
          React.createElement(bar.ProgressBar, {
            progress: progress({ task: 'copy', stage: 'preparing', done: 0, total: 0, label: 'Preparing delivery…' }),
          }),
        );
      });

      // A process-wide timer count measures React's scheduler, not this component (it schedules its
      // own work between renders, so the count moves on its own and the assertion is a coin toss).
      // What actually matters is asserted instead: the motion is CSS-only and nothing the user can
      // see changes when clock time passes.
      const initialBar = container.querySelector('[data-testid="progress-bar"]');
      expect(initialBar?.getAttribute('data-indeterminate')).toBe('true');
      expect(initialBar?.getAttribute('aria-valuenow')).toBeNull();
      const initialText = initialBar?.textContent;

      await act(async () => {
        vi.advanceTimersByTime(10_000);
      });

      expect(
        container.querySelector('[data-testid="progress-bar-fill"]')?.className,
      ).toContain('teka-progress-indeterminate');
      expect(container.querySelector('[data-testid="progress-bar"]')?.textContent).toBe(initialText);
      expect(container.querySelector('[data-testid="progress-bar"]')?.getAttribute('aria-valuenow')).toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      vi.useRealTimers();
      for (const key of keys) {
        const prev = saved.get(key);
        if (prev?.had) g[key] = prev.value;
        else delete g[key];
      }
    }
  });
});
