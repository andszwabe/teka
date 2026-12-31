import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDom, type FakeDomElement } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const COUNT = 2000;

type Section = React.FC<{ portfolio: unknown }>;

/** Stands in for the browser's IntersectionObserver; the test says what has scrolled into view. */
class FakeObserver {
  static all: FakeObserver[] = [];
  readonly targets = new Set<FakeDomElement>();
  constructor(private readonly callback: (entries: object[]) => void) {
    FakeObserver.all.push(this);
  }
  observe(target: FakeDomElement) {
    this.targets.add(target);
  }
  unobserve(target: FakeDomElement) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
  }
  show(targets: FakeDomElement[]) {
    this.callback(targets.map((target) => ({ target, isIntersecting: true })));
  }
}

/** A portfolio of many works, one photo each, with one left-out work and one left-out photo. */
function portfolio() {
  const works = Array.from({ length: COUNT + 2 }, (_, i) => ({
    id: `w${i}`,
    title: `Work ${i}`,
    shots: [{ id: `sh_${i}`, imageKey: `img_${i}` }],
  }));
  return {
    saveMaster: vi.fn(async () => true),
    data: {
      master: {
        readOnly: false,
        data: {
          excludedWorks: [`w${COUNT}`],
          excludedShots: [`sh_${COUNT + 1}`],
          intro: { heading: '', body: '', contact: '' },
        },
      },
      snapshot: { artist: { name: '', bio: null, contact: null }, works },
    },
  };
}

describe('introduction photo picker with a large portfolio', () => {
  let server: ViteDevServer;
  let IntroSection: Section;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    IntroSection = (
      (await server.ssrLoadModule('/src/renderer/portfolio/master/IntroSection.tsx')) as {
        IntroSection: Section;
      }
    ).IntroSection;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
    FakeObserver.all = [];
    vi.stubGlobal('IntersectionObserver', FakeObserver);
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
    vi.unstubAllGlobals();
  });

  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const picker = () => find('portfolio-intro-picker')!;
  const buttons = () => picker().querySelectorAll('button');
  const images = () => picker().querySelectorAll('img');
  const watched = () => FakeObserver.all.flatMap((o) => [...o.targets]);
  /** Scrolls the given photo buttons into view. */
  const show = (items: FakeDomElement[]) => {
    const inside = new Set(items.flatMap((item) => item.querySelectorAll('span')));
    return act(async () => {
      for (const observer of FakeObserver.all) {
        observer.show([...observer.targets].filter((target) => inside.has(target)));
      }
    });
  };

  async function open(model = portfolio()) {
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(React.createElement(IntroSection, { portfolio: model }));
    });
    await act(async () => find('portfolio-intro-photo')!.click());
    return model;
  }

  it('requests only the pictures that come near view', async () => {
    await open();
    expect(buttons()).toHaveLength(COUNT);
    expect(images()).toHaveLength(0);

    await show(buttons().slice(0, 20));
    expect(images()).toHaveLength(20);

    await show(buttons().slice(20, 40));
    expect(images()).toHaveLength(40);
    // Loaded pictures stay, and are no longer watched.
    expect(watched()).toHaveLength(COUNT - 40);
  });

  it('keeps every photo named, in order and reachable, down to the last one', async () => {
    const model = await open();
    const all = buttons();
    expect(all.map((b) => b.getAttribute('aria-label'))).toEqual(
      Array.from({ length: COUNT }, (_, i) => `Use photo ${i + 1} of Work ${i}`),
    );
    expect(all.every((b) => b.getAttribute('aria-pressed') === 'false')).toBe(true);

    const last = all[COUNT - 1];
    last.focus();
    await show([last]);
    expect(images()).toHaveLength(1);
    expect(last.querySelector('img')).not.toBeNull();

    await act(async () => last.click());
    expect(model.saveMaster).toHaveBeenCalledTimes(1);
    expect(find('portfolio-intro-picker')).toBeNull();
    expect(watched()).toHaveLength(0);
  });

  it('loads every picture where the browser cannot tell what is in view', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    await open();
    expect(images()).toHaveLength(COUNT);
  });
});
