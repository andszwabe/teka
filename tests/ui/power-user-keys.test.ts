import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyDraftChanges, diffDrafts } from '../../src/shared/draft-undo';
import {
  createDefaultBatchDefaults,
  createInitialCardDraft,
  type CardDraft,
} from '../../src/shared/ingest-draft';
import { createFakeDom, type FakeDomElement } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface KeyInit {
  key: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

type AnyComponent = React.FC<Record<string, unknown>>;

interface ArrowCardsModule {
  arrowCardTarget: (
    rects: ReadonlyArray<{ left: number; top: number; width: number; height: number }>,
    current: number,
    key: string,
  ) => number;
  useArrowCards: (options: Record<string, unknown>) => void;
}

interface TopBarModule {
  resolveAppShortcut: (
    event: Required<KeyInit>,
    context: {
      stage: string;
      editableFocus: boolean;
      shortcutsDisabled: boolean;
      dialogOpen: boolean;
    },
  ) => string | null;
}

describe('undo for the shots of an import (S6-32)', () => {
  const draft = (patch: Partial<CardDraft>): CardDraft => ({
    ...createInitialCardDraft(createDefaultBatchDefaults()),
    ...patch,
  });

  it('takes back only what the step changed, and does it again', () => {
    const before = {
      a: draft({ photographer: 'Old', dirtyFields: { credit: true } }),
      b: draft({ photographer: 'Old' }),
    };
    const after = {
      a: { ...before.a, photographer: 'New', dirtyFields: { credit: true, photographer: true } },
      b: before.b,
    };
    const changes = diffDrafts(before, after)!;
    expect(Object.keys(changes)).toEqual(['a']);

    // Another field typed since stays, with its own mark.
    const typedSince = {
      ...after,
      a: { ...after.a, year: '1968', dirtyFields: { ...after.a.dirtyFields, year: true } },
    };
    const undone = applyDraftChanges(typedSince, changes, 'undo');
    expect(undone.changedCardIds).toEqual(['a']);
    expect(undone.drafts.a).toMatchObject({ photographer: 'Old', year: '1968' });
    expect(undone.drafts.a.dirtyFields).toEqual({ credit: true, year: true });

    const redone = applyDraftChanges(undone.drafts, changes, 'redo');
    expect(redone.drafts.a.photographer).toBe('New');
    expect(redone.drafts.a.dirtyFields).toEqual({ credit: true, photographer: true, year: true });
  });

  it('leaves a shot whose field was typed again, and one already in the vault', () => {
    const before = { a: draft({ photographer: 'Old' }), b: draft({ photographer: 'Old' }) };
    const after = {
      a: { ...before.a, photographer: 'New' },
      b: { ...before.b, photographer: 'New' },
    };
    const now = {
      a: { ...after.a, photographer: 'Typed again' },
      b: { ...after.b, committedAt: '2026-12-29T12:00:00.000Z' },
    };
    const undone = applyDraftChanges(now, diffDrafts(before, after)!, 'undo');
    expect(undone.changedCardIds).toEqual([]);
    expect(undone.drafts).toEqual(now);
    expect(diffDrafts(before, before)).toBeNull();
  });
});

describe('keys for the power user (S6-32)', () => {
  let server: ViteDevServer;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;
  let arrowCards: ArrowCardsModule;
  let topBar: TopBarModule;
  const components: Record<string, AnyComponent> = {};

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    for (const name of ['VaultCopyDialog', 'CrashRecoveryModal', 'ShortcutsDialog', 'TopBar']) {
      const mod = await server.ssrLoadModule(`/src/renderer/components/${name}.tsx`);
      components[name] = mod[name] as AnyComponent;
      if (name === 'TopBar') topBar = mod as unknown as TopBarModule;
    }
    arrowCards = (await server.ssrLoadModule(
      '/src/renderer/lib/arrow-cards.ts',
    )) as unknown as ArrowCardsModule;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
  });

  const find = (testId: string) => dom.container.querySelector(`[data-testid="${testId}"]`);
  const focused = () => (dom.doc as { activeElement: FakeDomElement }).activeElement;

  async function mount(component: AnyComponent, props: Record<string, unknown>): Promise<void> {
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(React.createElement(component, props));
    });
  }

  /** Presses a key where the focus is, as the keyboard does. */
  async function press(init: KeyInit): Promise<void> {
    const event = new dom.FakeEvent('keydown', { bubbles: true, cancelable: true, ...init });
    await act(async () => {
      focused().dispatchEvent(event);
    });
  }

  it('the vault copy question starts on Cancel and Esc cancels', async () => {
    const onCancel = vi.fn();
    const onChoose = vi.fn();
    await mount(components.VaultCopyDialog, {
      original: { id: 'a', path: '/vaults/a', label: 'Studio', artistName: null },
      copyPath: '/copies/a',
      onChoose,
      onCancel,
    });
    expect(focused().getAttribute('data-testid')).toBe('vault-copy-cancel');
    await press({ key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('an interrupted save starts on the recommended answer, and Esc does not skip it', async () => {
    const onRecover = vi.fn(async () => {});
    await mount(components.CrashRecoveryModal, {
      transactions: [{ txId: 'tx-1', txType: 'rename', opCount: 3, doneCount: 1 }],
      onRecover,
    });
    expect(focused().getAttribute('data-testid')).toBe('crash-recovery-resume');
    await press({ key: 'Escape' });
    expect(onRecover).not.toHaveBeenCalled();
    expect(find('crash-recovery-dialog')).not.toBeNull();
  });

  it('the list of shortcuts keeps keys to itself and closes on Esc or ?', async () => {
    const onClose = vi.fn();
    const underneath = vi.fn();
    const win = dom.win as unknown as {
      addEventListener: (type: string, listener: () => void) => void;
    };
    win.addEventListener('keydown', underneath);
    await mount(components.ShortcutsDialog, { onClose });
    expect(focused().getAttribute('data-testid')).toBe('shortcuts-close');
    await press({ key: 'x' });
    expect(onClose).not.toHaveBeenCalled();
    await press({ key: '?' });
    await press({ key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(underneath).not.toHaveBeenCalled();
  });

  it('? , Ctrl+, and Ctrl+E open the shortcuts, Settings and Export from the top bar', async () => {
    const onOpenShortcuts = vi.fn();
    const onOpenSettings = vi.fn();
    const onOpenExport = vi.fn();
    await mount(components.TopBar, {
      stage: 'browse',
      viewMode: 'artworks',
      summary: { years: [], mediums: [], eventKinds: [] },
      search: '',
      artworkFilter: {},
      eventFilter: {},
      year: null,
      assetRole: 'all',
      missingJpegOnly: false,
      cloudOnly: false,
      theme: 'light',
      loading: false,
      onStageChange: vi.fn(),
      onSearchChange: vi.fn(),
      onOpenShortcuts,
      onOpenSettings,
      onOpenExport,
    });
    await press({ key: '?', shiftKey: true });
    await press({ key: ',', ctrlKey: true });
    await press({ key: 'e', ctrlKey: true });
    for (const open of [onOpenShortcuts, onOpenSettings, onOpenExport]) {
      expect(open).toHaveBeenCalledTimes(1);
    }

    // A question mark typed into the search field is only text.
    await act(async () => find('topbar-search-input')!.focus());
    await press({ key: '?', shiftKey: true });
    expect(onOpenShortcuts).toHaveBeenCalledTimes(1);
  });

  it('the top bar keys stay off behind a dialog, and Export belongs to Browse', () => {
    const context = {
      stage: 'browse',
      editableFocus: false,
      shortcutsDisabled: false,
      dialogOpen: false,
    };
    const key = (init: KeyInit) => ({
      ctrlKey: false,
      shiftKey: false,
      metaKey: false,
      altKey: false,
      ...init,
    });
    const { resolveAppShortcut } = topBar;
    expect(resolveAppShortcut(key({ key: ',', metaKey: true }), context)).toBe('settings');
    expect(resolveAppShortcut(key({ key: 'e', ctrlKey: true }), context)).toBe('export');
    expect(
      resolveAppShortcut(key({ key: 'e', ctrlKey: true }), { ...context, stage: 'ingest' }),
    ).toBeNull();
    for (const blocked of [{ dialogOpen: true }, { shortcutsDisabled: true }]) {
      expect(resolveAppShortcut(key({ key: '?' }), { ...context, ...blocked })).toBeNull();
      expect(
        resolveAppShortcut(key({ key: ',', ctrlKey: true }), { ...context, ...blocked }),
      ).toBeNull();
    }
  });

  // Two rows: a b c / d e
  const RECTS = [0, 1, 2, 3, 4].map((i) => ({
    left: (i % 3) * 100,
    top: Math.floor(i / 3) * 100,
    width: 90,
    height: 90,
  }));

  it('finds the card an arrow key leads to', () => {
    const { arrowCardTarget } = arrowCards;
    expect(arrowCardTarget(RECTS, -1, 'ArrowDown')).toBe(0);
    expect(arrowCardTarget(RECTS, 0, 'ArrowRight')).toBe(1);
    expect(arrowCardTarget(RECTS, 0, 'ArrowLeft')).toBe(-1);
    expect(arrowCardTarget(RECTS, 1, 'ArrowDown')).toBe(4);
    expect(arrowCardTarget(RECTS, 2, 'ArrowDown')).toBe(4);
    expect(arrowCardTarget(RECTS, 4, 'ArrowUp')).toBe(1);
    expect(arrowCardTarget(RECTS, 4, 'ArrowRight')).toBe(-1);
    expect(arrowCardTarget([], -1, 'ArrowRight')).toBe(-1);
  });

  it('arrows walk the cards, Space enlarges a shot and Shift+arrow moves it', async () => {
    const onFocusShot = vi.fn();
    const onOpenLoupe = vi.fn();
    const onMoveShot = vi.fn();
    Object.assign(dom.FakeElement.prototype, {
      getBoundingClientRect(this: FakeDomElement) {
        return RECTS[Number(this.getAttribute('data-index'))];
      },
    });
    const Page: AnyComponent = () => {
      const containerRef = React.useRef<HTMLDivElement | null>(null);
      arrowCards.useArrowCards({ containerRef, onFocusShot, onOpenLoupe, onMoveShot });
      return React.createElement(
        'div',
        { ref: containerRef },
        ['a', 'b', 'c', 'd', 'e'].map((shotKey, index) =>
          React.createElement('div', {
            key: shotKey,
            role: 'button',
            tabIndex: 0,
            'data-arrow-card': 'true',
            'data-shot-key': shotKey,
            'data-index': index,
          }),
        ),
      );
    };
    await mount(Page, {});
    const at = () => focused().getAttribute('data-shot-key');

    await press({ key: 'ArrowRight' });
    expect(at()).toBe('a');
    await press({ key: 'ArrowRight' });
    await press({ key: 'ArrowDown' });
    expect(at()).toBe('e');
    expect(onFocusShot.mock.calls.flat()).toEqual(['a', 'b', 'e']);

    await press({ key: ' ' });
    expect(onOpenLoupe).toHaveBeenCalledExactlyOnceWith('e');
    await press({ key: 'ArrowLeft', shiftKey: true });
    expect(onMoveShot).toHaveBeenCalledExactlyOnceWith('e', 'd');
    // The parent decides the new order; the focus stays on the moved card.
    expect(at()).toBe('e');
  });
});
