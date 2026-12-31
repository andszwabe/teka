import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PortfolioMaster, PortfolioSnapshotWork } from '../../src/shared/ipc';
import { createFakeDom, type FakeDomElement } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const id = (n: number) => `w${String(n).padStart(2, '0')}`;
const ids = (total: number) => Array.from({ length: total }, (_, i) => id(i + 1));

function makeWork(workId: string): PortfolioSnapshotWork {
  return {
    id: workId,
    projectIds: [],
    title: `Work ${workId}`,
    titleSecondary: null,
    creators: ['Marcel Broodthaers'],
    year: '1968',
    medium: null,
    dimensions: null,
    caption: '1968',
    description: null,
    shots: [
      {
        id: `sh_${workId}`,
        order: 1,
        isCover: true,
        width: 1600,
        height: 1000,
        ratio: 1.6,
        orientation: 'horizontal',
        variant: null,
        title: null,
        description: null,
        caption: null,
        imageKey: `img_${workId}`,
      },
    ],
  };
}

type Filter = 'all' | 'included' | 'left-out';

interface Setup {
  total: number;
  filter?: Filter;
  excluded?: string[];
}

describe('Portfolio Works list keyboard focus', () => {
  let server: ViteDevServer;
  let WorksList: React.FC<Record<string, unknown>>;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  /** Each save waits here; `false` is a save that was not kept. */
  let saves: Array<(ok: boolean) => void> = [];

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    WorksList = (await server.ssrLoadModule('/src/renderer/portfolio/master/WorksList.tsx'))
      .WorksList as React.FC<Record<string, unknown>>;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
    saves = [];
    // The fake DOM has no layout: a row with open photos is much taller.
    (dom.FakeElement.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect =
      function (this: { childNodes: Array<{ tagName?: string }> }) {
        return { height: this.childNodes.some((c) => c.tagName === 'UL') ? 2076 : 76 };
      };
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
  });

  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const focused = () =>
    (dom.doc as { activeElement: FakeDomElement }).activeElement.getAttribute('data-testid');
  const toggle = (workId: string) => `portfolio-work-toggle-${workId}`;
  const EXCLUDE = 'portfolio-works-bulk-exclude';
  const INCLUDE = 'portfolio-works-bulk-include';
  const SEARCH = 'portfolio-works-search';
  const filterButton = (filter: Filter) => `portfolio-works-filter-${filter}`;

  async function click(testId: string) {
    expect(find(testId), testId).not.toBeNull();
    await act(async () => find(testId)!.click());
  }

  /** What Enter or Space on a focused button does. */
  async function press(testId: string) {
    expect(find(testId), testId).not.toBeNull();
    find(testId)!.focus();
    await click(testId);
  }

  async function finish(ok = true) {
    await act(async () => saves.shift()!(ok));
  }

  async function scrollTo(top: number) {
    const scroller = find('portfolio-works-scroll')!;
    await act(async () => {
      (scroller as unknown as { scrollTop: number }).scrollTop = top;
      scroller.dispatchEvent(new dom.FakeEvent('scroll', { bubbles: false }));
    });
  }

  async function mount({ total, filter = 'all', excluded = [] }: Setup) {
    const order = ids(total);
    const works = order.map(makeWork);
    const Harness: React.FC = () => {
      const [master, setMaster] = React.useState({
        excludedWorks: excluded,
        excludedShots: [],
        order,
      } as unknown as PortfolioMaster);
      const portfolio = {
        data: { master: { data: master, readOnly: false }, snapshot: { works } },
        order,
        reorder: async () => true,
        saveMaster: (change: (m: PortfolioMaster) => PortfolioMaster) =>
          new Promise<boolean>((resolve) => {
            saves.push((ok) => {
              if (ok) setMaster(change);
              resolve(ok);
            });
          }),
      };
      return React.createElement(WorksList, { portfolio, openArtwork: () => undefined });
    };
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(React.createElement(Harness));
    });
    if (filter !== 'all') await click(filterButton(filter));
  }

  describe.each([
    { filter: 'included' as const, leftOut: false },
    { filter: 'left-out' as const, leftOut: true },
  ])('row button with the $filter filter', ({ filter, leftOut }) => {
    const setup = (total: number): Setup => ({ total, filter, excluded: leftOut ? ids(total) : [] });

    it.each([
      { name: 'first', total: 3, pressed: 1, next: 2 },
      { name: 'middle', total: 3, pressed: 2, next: 3 },
      { name: 'last', total: 3, pressed: 3, next: 2 },
      { name: 'first of 45', total: 45, pressed: 1, next: 2 },
      { name: 'middle of 45', total: 45, pressed: 5, next: 6 },
      { name: '41 works, where the list stops being windowed', total: 41, pressed: 3, next: 4 },
    ])('moves to the row that takes its place: $name', async ({ total, pressed, next }) => {
      await mount(setup(total));
      await press(toggle(id(pressed)));
      await finish();
      expect(find(toggle(id(pressed)))).toBeNull();
      expect(focused()).toBe(toggle(id(next)));
    });

    it('moves to the previous row when the last of 45 leaves', async () => {
      await mount(setup(45));
      await scrollTo(76 * 40);
      await press(toggle('w45'));
      await finish();
      expect(focused()).toBe(toggle('w44'));
    });

    it('moves to the filter button when the only row leaves', async () => {
      await mount(setup(1));
      await press(toggle('w01'));
      await finish();
      expect(focused()).toBe(filterButton(filter));
    });

    it('brings the next row into the window after scrolling through open photos', async () => {
      await mount(setup(60));
      await click('portfolio-photos-w05');
      find(toggle('w05'))!.focus();
      await scrollTo(4 * 76 + 1900);
      await click(toggle('w05'));
      await finish();
      expect(focused()).toBe(toggle('w06'));
    });

    it.each([SEARCH, filterButton('all')])(
      'does not take focus back from %s',
      async (elsewhere) => {
        await mount(setup(3));
        await press(toggle('w02'));
        find(elsewhere)!.focus();
        await finish();
        expect(focused()).toBe(elsewhere);
      },
    );

    it('stays on the same button when the save is not kept', async () => {
      await mount(setup(3));
      await press(toggle('w02'));
      await finish(false);
      expect(focused()).toBe(toggle('w02'));
    });
  });

  it.each([3, 45])('keeps the same row button with the All filter (%i works)', async (total) => {
    await mount({ total });
    for (let i = 0; i < 2; i += 1) {
      await press(toggle('w02'));
      await finish();
      expect(focused()).toBe(toggle('w02'));
    }
  });

  it('does not scroll back when the focused row is only scrolled out of the window', async () => {
    await mount({ total: 60 });
    find(toggle('w02'))!.focus();
    await scrollTo(76 * 40);
    expect(find(toggle('w02'))).toBeNull();
    const scroller = find('portfolio-works-scroll') as unknown as { scrollTop: number };
    expect(scroller.scrollTop).toBe(76 * 40);
    expect(find(toggle('w41'))).not.toBeNull();
  });

  describe.each([
    { name: 'Leave out shown', pressed: EXCLUDE, other: INCLUDE, leftOut: false },
    { name: 'Include shown', pressed: INCLUDE, other: EXCLUDE, leftOut: true },
  ])('$name', ({ pressed, other, leftOut }) => {
    const own: Filter = leftOut ? 'left-out' : 'included';
    const setup = (total: number, filter: Filter = 'all'): Setup => ({
      total,
      filter,
      excluded: leftOut ? ids(total) : [],
    });

    it.each([1, 3, 45])('moves to the other bulk button (%i works)', async (total) => {
      await mount(setup(total));
      await press(pressed);
      await finish();
      expect(focused()).toBe(other);
    });

    it.each([1, 45])('moves to the filter button when the list empties (%i)', async (total) => {
      await mount(setup(total, own));
      await press(pressed);
      await finish();
      expect(focused()).toBe(filterButton(own));
    });

    it('does not take focus back from the search field', async () => {
      await mount(setup(3));
      await press(pressed);
      find(SEARCH)!.focus();
      await finish();
      expect(focused()).toBe(SEARCH);
    });

    it('stays on the same button when the save is not kept', async () => {
      await mount(setup(3));
      await press(pressed);
      await finish(false);
      expect(focused()).toBe(pressed);
    });
  });
});
