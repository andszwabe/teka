import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VaultIdentityStatus } from '../../src/shared/profile';
import type {
  AppStage,
  ArchiveSummary,
  UserProfile,
  VaultState,
  ViewMode,
} from '../../src/shared/types';
import { createFakeDom } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface CategoryFolderTabsModule {
  CategoryFolderTabs: React.FC<{
    viewMode: ViewMode;
    onViewModeChange: (mode: ViewMode) => void;
  }>;
  CATEGORY_TABPANEL_ID: string;
  PRIMARY_TABS: ReadonlyArray<{ id: string; label: string }>;
  getCategoryTabDomId: (id: 'artworks' | 'events' | 'venues' | 'people') => string;
  isPrimaryCategoryTab: (mode: ViewMode) => boolean;
  resolveCategoryTabKey: (
    key: string,
    currentIndex: number,
    count: number,
    modifiers: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  ) => number | null;
  resolveCategoryTabShortcut: (
    key: string,
    modifiers: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  ) => { kind: 'select'; index: number } | { kind: 'cycle'; delta: 1 | -1 } | null;
  categoryTabShortcutTarget: (
    viewMode: ViewMode,
    key: string,
    modifiers: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  ) => 'artworks' | 'events' | 'venues' | 'people' | null;
}

interface AppModule {
  App: React.FC<{
    initialState?: {
      summary?: ArchiveSummary | null;
      vaultState?: VaultState;
      userProfile?: UserProfile;
      vaultIdentityStatus?: VaultIdentityStatus | null;
      stage?: AppStage;
      viewMode?: ViewMode;
    };
  }>;
}

function makeSummary(): ArchiveSummary {
  return {
    archiveRootNfc: '/vaults/studio',
    archiveHash: 'hash-studio-tabs',
    totalFiles: 4,
    totalStacks: 2,
    unclassifiedCount: 0,
    cloudOnlyCount: 0,
    missingJpegCount: 0,
    years: ['2026'],
    mediums: ['oil on canvas'],
    eventKinds: ['gallery'],
    artworkTypes: ['painting'],
    indexedAt: 1_700_000_000_000,
  };
}

function makeVaultState(): VaultState {
  return {
    vaults: [
      {
        id: 'vault-1',
        path: '/vaults/studio',
        label: 'Studio Vault',
        artistName: null,
      },
    ],
    activeVaultId: 'vault-1',
  };
}

function makeCompletedIdentity(): VaultIdentityStatus {
  return {
    vaultRoot: '/vaults/studio',
    hasVaultProfile: true,
    isEmptyVault: false,
    needsFirstRunIdentity: false,
    profile: { displayName: 'Marcel Broodthaers', role: 'artist' },
  };
}

function extractTabTag(html: string, testId: string): string {
  const match = html.match(new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`));
  expect(match, `Expected button with data-testid="${testId}"`).not.toBeNull();
  return match![0];
}

describe('CategoryFolderTabs (plan 93 slice 2)', () => {
  let server: ViteDevServer;
  let tabsMod: CategoryFolderTabsModule;
  let appMod: AppModule;
  let dom: ReturnType<typeof createFakeDom>;
  let root: Root | null = null;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    tabsMod = (await server.ssrLoadModule(
      '/src/renderer/components/CategoryFolderTabs.tsx',
    )) as unknown as CategoryFolderTabsModule;
    appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as AppModule;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    dom = createFakeDom();
    (dom.win as unknown as { teka: object }).teka = {};
  });

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    dom.cleanup();
  });

  it('renders Artworks, Events, Venues, People in order inside a Categories tablist', () => {
    const html = renderToStaticMarkup(
      React.createElement(tabsMod.CategoryFolderTabs, {
        viewMode: 'events',
        onViewModeChange: () => {},
      }),
    );

    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-label="Categories"');
    expect(html).toContain('class="category-folder-tabs"');

    const labels = Array.from(
      html.matchAll(/<button[^>]*role="tab"[^>]*>([^<]+)<\/button>/g),
      (m) => m[1],
    );
    expect(labels).toEqual(['Artworks', 'Events', 'Venues', 'People']);

    const eventsTag = extractTabTag(html, 'view-tab-events');
    expect(eventsTag).toContain('aria-selected="true"');
    expect(eventsTag).toContain('active');
    expect(eventsTag).toContain('tabindex="0"');
    expect(eventsTag).toContain(`aria-controls="${tabsMod.CATEGORY_TABPANEL_ID}"`);

    for (const id of ['artworks', 'venues', 'people']) {
      const tag = extractTabTag(html, `view-tab-${id}`);
      expect(tag).toContain('aria-selected="false"');
      expect(tag).not.toContain(' active');
      expect(tag).toContain('tabindex="-1"');
      expect(tag).not.toContain('aria-controls=');
    }
  });

  it('resolves browser-style Ctrl+Shift+Tab forward cycling and Ctrl+1..4 selection while leaving Ctrl+Tab and Alt free', () => {
    const mods = { altKey: false, ctrlKey: true, metaKey: false, shiftKey: false };
    const shiftMods = { ...mods, shiftKey: true };
    // Ctrl+Tab stays free for future app tabs.
    expect(tabsMod.categoryTabShortcutTarget('artworks', 'Tab', mods)).toBeNull();
    expect(tabsMod.categoryTabShortcutTarget('people', 'Tab', mods)).toBeNull();
    // Ctrl+Shift+Tab cycles Artworks -> Events -> Venues -> People -> Artworks.
    expect(tabsMod.categoryTabShortcutTarget('artworks', 'Tab', shiftMods)).toBe('events');
    expect(tabsMod.categoryTabShortcutTarget('events', 'Tab', shiftMods)).toBe('venues');
    expect(tabsMod.categoryTabShortcutTarget('venues', 'Tab', shiftMods)).toBe('people');
    expect(tabsMod.categoryTabShortcutTarget('people', 'Tab', shiftMods)).toBe('artworks');
    expect(tabsMod.categoryTabShortcutTarget('other_files', 'Tab', shiftMods)).toBe('artworks');
    expect(tabsMod.categoryTabShortcutTarget('details_missing', 'Tab', shiftMods)).toBe('artworks');
    for (const [key, expected] of [['1', 'artworks'], ['2', 'events'], ['3', 'venues'], ['4', 'people']] as const) {
      expect(tabsMod.categoryTabShortcutTarget('events', key, mods)).toBe(expected);
      expect(tabsMod.categoryTabShortcutTarget('events', key, { altKey: false, ctrlKey: false, metaKey: true, shiftKey: false })).toBe(expected);
    }
    expect(tabsMod.categoryTabShortcutTarget('events', '1', { ...mods, altKey: true })).toBeNull();
    expect(tabsMod.categoryTabShortcutTarget('events', '1', { ...mods, shiftKey: true })).toBeNull();
    expect(tabsMod.categoryTabShortcutTarget('events', '5', mods)).toBeNull();
    expect(tabsMod.categoryTabShortcutTarget('events', 'Tab', { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false })).toBeNull();
  });

  it('marks no tab selected in Other files view and keeps Artworks as the single tab stop', () => {
    const html = renderToStaticMarkup(
      React.createElement(tabsMod.CategoryFolderTabs, {
        viewMode: 'other_files',
        onViewModeChange: () => {},
      }),
    );

    for (const id of ['artworks', 'events', 'venues', 'people']) {
      const tag = extractTabTag(html, `view-tab-${id}`);
      expect(tag).toContain('aria-selected="false"');
      expect(tag).not.toContain(' active');
      expect(tag).toContain(id === 'artworks' ? 'tabindex="0"' : 'tabindex="-1"');
      expect(tag).not.toContain('aria-controls=');
    }
  });

  it('invokes onViewModeChange on click (including clicking the active tab)', async () => {
    const onViewModeChange = vi.fn();
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(tabsMod.CategoryFolderTabs, {
          viewMode: 'artworks',
          onViewModeChange,
        }),
      );
    });

    await act(async () => {
      dom.container.querySelector('[data-testid="view-tab-artworks"]')!.click();
    });
    expect(onViewModeChange).toHaveBeenCalledWith('artworks');

    await act(async () => {
      dom.container.querySelector('[data-testid="view-tab-venues"]')!.click();
    });
    expect(onViewModeChange).toHaveBeenCalledWith('venues');
  });

  it('moves focus on Arrow/Home/End without activating, ignores modified arrows, and activates on Enter/Space', async () => {
    const onViewModeChange = vi.fn();
    await act(async () => {
      root = createRoot(dom.container as unknown as Element);
      root.render(
        React.createElement(tabsMod.CategoryFolderTabs, {
          viewMode: 'artworks',
          onViewModeChange,
        }),
      );
    });

    const artworks = dom.container.querySelector('[data-testid="view-tab-artworks"]')!;
    const events = dom.container.querySelector('[data-testid="view-tab-events"]')!;
    const venues = dom.container.querySelector('[data-testid="view-tab-venues"]')!;
    const people = dom.container.querySelector('[data-testid="view-tab-people"]')!;

    const doc = dom.doc as { activeElement: unknown };
    const dispatchKey = async (
      el: typeof artworks,
      key: string,
      modifiers: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = {},
    ) => {
      const event = new dom.FakeEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key,
        ...modifiers,
      }) as { defaultPrevented: boolean };
      await act(async () => {
        el.dispatchEvent(event);
      });
      return event;
    };

    artworks.focus();
    expect(doc.activeElement).toBe(artworks);

    // ArrowRight wraps across all four tabs without activating any of them.
    const r1 = await dispatchKey(artworks, 'ArrowRight');
    expect(r1.defaultPrevented).toBe(true);
    expect(doc.activeElement).toBe(events);

    await dispatchKey(events, 'ArrowRight');
    expect(doc.activeElement).toBe(venues);

    await dispatchKey(venues, 'End');
    expect(doc.activeElement).toBe(people);

    await dispatchKey(people, 'ArrowRight');
    expect(doc.activeElement).toBe(artworks);

    await dispatchKey(artworks, 'ArrowLeft');
    expect(doc.activeElement).toBe(people);

    await dispatchKey(people, 'Home');
    expect(doc.activeElement).toBe(artworks);

    expect(onViewModeChange).not.toHaveBeenCalled();

    // Modified arrow keys are ignored (e.g., Alt+Left remains Back).
    for (const modifiers of [
      { altKey: true },
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
    ]) {
      const ev = await dispatchKey(events, 'ArrowLeft', modifiers);
      expect(ev.defaultPrevented).toBe(false);
    }
    const altRight = await dispatchKey(events, 'ArrowRight', { altKey: true });
    expect(altRight.defaultPrevented).toBe(false);
    expect(onViewModeChange).not.toHaveBeenCalled();

    // Enter and Space activate the focused tab.
    const enterEv = await dispatchKey(venues, 'Enter');
    expect(enterEv.defaultPrevented).toBe(true);
    expect(onViewModeChange).toHaveBeenLastCalledWith('venues');

    const spaceEv = await dispatchKey(people, ' ');
    expect(spaceEv.defaultPrevented).toBe(true);
    expect(onViewModeChange).toHaveBeenLastCalledWith('people');
  });

  it('wires tabpanel role in App for Browse primary views only (omitted in Folders and Import)', () => {
    const baseState = {
      summary: makeSummary(),
      vaultState: makeVaultState(),
      userProfile: { displayName: 'Marcel Broodthaers', role: 'artist' as const },
      vaultIdentityStatus: makeCompletedIdentity(),
    };

    const artworksHtml = renderToStaticMarkup(
      React.createElement(appMod.App, {
        initialState: { ...baseState, stage: 'browse', viewMode: 'artworks' },
      }),
    );
    expect(artworksHtml).toContain('data-testid="view-tab-artworks"');
    expect(artworksHtml).toContain(
      `role="tabpanel" id="${tabsMod.CATEGORY_TABPANEL_ID}" aria-labelledby="category-tab-artworks"`,
    );
    expect(artworksHtml).not.toContain('data-testid="artworks-creator-filter-bar"');
    expect(artworksHtml).toContain('data-testid="filter-joint-effort-btn"');

    const otherFilesHtml = renderToStaticMarkup(
      React.createElement(appMod.App, {
        initialState: { ...baseState, stage: 'browse', viewMode: 'other_files' },
      }),
    );
    expect(otherFilesHtml).toContain('data-testid="view-tab-artworks"');
    expect(otherFilesHtml).not.toContain(`id="${tabsMod.CATEGORY_TABPANEL_ID}"`);

    const ingestHtml = renderToStaticMarkup(
      React.createElement(appMod.App, {
        initialState: { ...baseState, stage: 'ingest', viewMode: 'artworks' },
      }),
    );
    expect(ingestHtml).not.toContain('data-testid="view-tab-artworks"');
    expect(ingestHtml).not.toContain(`id="${tabsMod.CATEGORY_TABPANEL_ID}"`);
  });
});
