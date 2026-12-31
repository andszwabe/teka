import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PortfolioSnapshotWork } from '../../src/shared/ipc';
import { createFakeDom, type FakeDomElement } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const TOTAL = 500;
const PHOTOS_HEIGHT = 2000;

function makeWork(index: number): PortfolioSnapshotWork {
  const id = `w${String(index + 1).padStart(3, '0')}`;
  return {
    id,
    projectIds: [],
    title: `Work ${index + 1}`,
    titleSecondary: null,
    creators: ['Marcel Broodthaers'],
    year: '1968',
    medium: null,
    dimensions: null,
    caption: '1968',
    description: null,
    shots: Array.from({ length: 40 }, (_, n) => ({
      id: `sh_${id}_${n}`,
      order: n + 1,
      isCover: n === 0,
      width: 1600,
      height: 1000,
      ratio: 1.6,
      orientation: 'horizontal' as const,
      variant: null,
      title: null,
      description: null,
      caption: null,
      imageKey: `img_${id}_${n}`,
    })),
  };
}

const WORKS = Array.from({ length: TOTAL }, (_, i) => makeWork(i));

/** The fake DOM has no layout, so rows and their ResizeObserver are stood in for here. */
interface FakeNodeLike {
  tagName?: string;
  childNodes: FakeNodeLike[];
  getAttribute(name: string): string | null;
}

interface ListCase {
  name: string;
  rowHeight: number;
  rowAttr: string;
  scrollTestId: string;
  toggleTestId: (id: string) => string;
}

const CASES: ListCase[] = [
  {
    name: 'Master',
    rowHeight: 76,
    rowAttr: 'data-work-id',
    scrollTestId: 'portfolio-works-scroll',
    toggleTestId: (id) => `portfolio-photos-${id}`,
  },
  {
    name: 'Version',
    rowHeight: 28,
    rowAttr: 'data-version-work-id',
    scrollTestId: 'portfolio-version-works-scroll',
    toggleTestId: (id) => `portfolio-version-photos-${id}`,
  },
];

describe('Portfolio long lists with photos open', () => {
  let server: ViteDevServer;
  let components: Record<string, React.FC<Record<string, unknown>>>;
  let computeListWindow: (input: Record<string, number>) => unknown;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let photosHeight = PHOTOS_HEIGHT;
  let observers: Array<{ notify: () => void }> = [];

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    const master = await server.ssrLoadModule('/src/renderer/portfolio/master/WorksList.tsx');
    const version = await server.ssrLoadModule('/src/renderer/portfolio/version/VersionWorks.tsx');
    const model = await server.ssrLoadModule('/src/renderer/portfolio/master/model.ts');
    components = {
      Master: master.WorksList as React.FC<Record<string, unknown>>,
      Version: version.VersionWorks as React.FC<Record<string, unknown>>,
    };
    computeListWindow = model.computeListWindow as typeof computeListWindow;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
    photosHeight = PHOTOS_HEIGHT;
    observers = [];
    (dom.FakeElement.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect =
      function (this: FakeNodeLike) {
        const listCase = CASES.find((c) => this.getAttribute(c.rowAttr) !== null);
        const open = this.childNodes.some((c) => c.tagName === 'UL');
        return { height: listCase ? listCase.rowHeight + (open ? photosHeight : 0) : 0 };
      };
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private target: FakeNodeLike | null = null;
        constructor(callback: (entries: unknown[]) => void) {
          observers.push({
            notify: () => {
              if (this.target?.tagName === 'LI') {
                callback([{ target: this.target, contentRect: { height: 1 } }]);
              }
            },
          });
        }
        observe(target: FakeNodeLike) {
          this.target = target;
        }
        disconnect() {
          this.target = null;
        }
      },
    );
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
    vi.unstubAllGlobals();
  });

  async function mount(listCase: ListCase) {
    const master = { excludedWorks: [], excludedShots: [], order: WORKS.map((w) => w.id) };
    const props =
      listCase.name === 'Master'
        ? {
            openArtwork: () => undefined,
            portfolio: {
              data: { master: { data: master, readOnly: false }, snapshot: { works: WORKS } },
              order: master.order,
              reorder: async () => undefined,
              saveMaster: async () => undefined,
            },
          }
        : {
            works: WORKS,
            masterOrder: master.order,
            master,
            version: { selection: { mode: 'follow', ids: [] }, hiddenShots: [] },
            readOnly: false,
            change: () => undefined,
          };
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(React.createElement(components[listCase.name], props));
    });
  }

  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);

  async function toggle(listCase: ListCase, id: string) {
    await act(async () => find(listCase.toggleTestId(id))!.click());
  }

  async function scrollTo(listCase: ListCase, top: number) {
    const scroller = find(listCase.scrollTestId)!;
    await act(async () => {
      (scroller as unknown as { scrollTop: number }).scrollTop = top;
      scroller.dispatchEvent(new dom.FakeEvent('scroll', { bubbles: false }));
    });
  }

  function rows(listCase: ListCase): FakeDomElement[] {
    return dom.container
      .querySelectorAll('li')
      .filter((el) => el.getAttribute(listCase.rowAttr) !== null);
  }

  const ids = (listCase: ListCase) => rows(listCase).map((el) => el.getAttribute(listCase.rowAttr)!);

  /** Space above + rendered rows + space below: what the scrollbar is sized from. */
  function listHeight(listCase: ListCase): number {
    const list = find(listCase.scrollTestId)!.querySelector('ol')!;
    const { style } = list as unknown as { style: Record<string, string> };
    const rendered = rows(listCase).reduce(
      (sum, el) =>
        sum +
        (el as unknown as { getBoundingClientRect(): { height: number } }).getBoundingClientRect()
          .height,
      0,
    );
    return parseFloat(style.paddingTop) + rendered + parseFloat(style.paddingBottom);
  }

  describe.each(CASES)('$name list', (listCase) => {
    const h = listCase.rowHeight;
    /** `w005` is at index 4, so its row starts at 4 rows down. */
    const openTop = 4 * h;

    it('keeps the open row while any part of it is in view', async () => {
      await mount(listCase);
      await toggle(listCase, 'w005');
      for (const top of [openTop, openTop + 1000, openTop + h + PHOTOS_HEIGHT - 1]) {
        await scrollTo(listCase, top);
        expect(ids(listCase), `scrollTop ${top}`).toContain('w005');
        expect(rows(listCase).length).toBeLessThanOrEqual(40);
      }
    });

    it('keeps the list height steady when the open row leaves the rendered range', async () => {
      await mount(listCase);
      await toggle(listCase, 'w005');
      for (const top of [0, openTop + 1000, 200 * h + PHOTOS_HEIGHT, TOTAL * h, 0]) {
        await scrollTo(listCase, top);
        expect(listHeight(listCase), `scrollTop ${top}`).toBe(TOTAL * h + PHOTOS_HEIGHT);
        expect(rows(listCase).length).toBeLessThanOrEqual(40);
      }
      // Past the open row, the rows chosen account for its height.
      await scrollTo(listCase, 200 * h + PHOTOS_HEIGHT);
      expect(ids(listCase)).not.toContain('w005');
      expect(ids(listCase)).toContain('w201');
    });

    it('follows rewrapped photos, another work opening, and closing', async () => {
      await mount(listCase);
      await toggle(listCase, 'w005');

      photosHeight = 3100;
      await act(async () => observers.forEach((o) => o.notify()));
      expect(listHeight(listCase)).toBe(TOTAL * h + 3100);
      await scrollTo(listCase, openTop + 3000);
      expect(ids(listCase)).toContain('w005');

      await scrollTo(listCase, 0);
      photosHeight = 900;
      await toggle(listCase, 'w002');
      expect(listHeight(listCase)).toBe(TOTAL * h + 900);
      await scrollTo(listCase, h + 800);
      expect(ids(listCase)).toContain('w002');

      await toggle(listCase, 'w002');
      expect(listHeight(listCase)).toBe(TOTAL * h);
      await scrollTo(listCase, 120 * h);
      expect(ids(listCase)).toContain('w121');
      expect(ids(listCase)).not.toContain('w002');
    });
  });

  it('chooses the same rows as before when no photos are open', () => {
    for (const rowHeight of [28, 76]) {
      for (const scrollTop of [-5, 0, 1, 500, 9120, 1_000_000]) {
        for (const viewportHeight of [0, 360, 541]) {
          const input = {
            total: 500,
            scrollTop,
            viewportHeight,
            rowHeight,
            overscan: 6,
            threshold: 40,
            defaultViewport: 520,
          };
          const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
          const start = Math.max(0, first - 6);
          const end = Math.min(500, first + Math.ceil((viewportHeight || 520) / rowHeight) + 6);
          expect(computeListWindow(input)).toEqual({
            start,
            end,
            padTop: start * rowHeight,
            padBottom: Math.max(0, (500 - end) * rowHeight),
            virtualized: true,
          });
        }
      }
    }
  });
});
