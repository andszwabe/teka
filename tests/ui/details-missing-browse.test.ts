import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NavigationLocation } from '../../src/shared/history';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface AppModule {
  applyFocusShot: (prev: NavigationLocation, shotKey: string | null) => NavigationLocation;
  nextShotAfterRemoval: (
    before: readonly string[],
    after: readonly string[],
    savedKey: string,
  ) => string | null;
  normalizeNavigationLocation: (location: NavigationLocation) => NavigationLocation;
  toggleNeedsDetailsFilter: (prev: NavigationLocation) => NavigationLocation;
}

interface TopBarModule {
  TopBar: React.FC<Record<string, unknown>>;
}

function busyLocation(): NavigationLocation {
  return {
    stage: 'browse',
    viewMode: 'events',
    selection: {
      folderPathNfc: null,
      artworkInvNo: null,
      eventId: 'event-1',
      venueKey: null,
      personKey: null,
      shotKeys: ['a'],
      loupeShotKey: null,
    },
    filters: {
      search: 'linen',
      year: '1968',
      assetRole: 'work_stack',
      missingJpegOnly: true,
      cloudOnly: true,
      artwork: { medium: 'oil' },
      event: { year: '1968' },
      venue: {},
      person: {},
    },
  };
}

describe('Details missing in Browse', () => {
  let server: ViteDevServer;
  let app: AppModule;
  let topBar: TopBarModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    app = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as AppModule;
    topBar = (await server.ssrLoadModule(
      '/src/renderer/components/TopBar.tsx',
    )) as unknown as TopBarModule;
  });

  afterAll(async () => {
    await server?.close();
  });

  const renderBar = (needsDetailsCount: number, needsDetailsOnly: boolean) =>
    renderToStaticMarkup(
      React.createElement(topBar.TopBar, {
        stage: 'browse',
        viewMode: 'details_missing',
        summary: { needsDetailsCount, years: [], mediums: [], eventKinds: [] },
        search: '',
        artworkFilter: {},
        eventFilter: {},
        year: null,
        assetRole: 'all',
        theme: 'light',
        needsDetailsOnly,
      }),
    );

  it('shows the button with its number, and hides it when nothing is missing', () => {
    expect(renderBar(12, false)).toContain('Details missing (12)');
    expect(renderBar(0, false)).not.toContain('Details missing');
    expect(renderBar(0, true)).toContain('Details missing (0)');
  });

  it('lists all photos with every other filter cleared, and toggles off again', () => {
    const on = app.toggleNeedsDetailsFilter(busyLocation());
    expect(on.viewMode).toBe('details_missing');
    expect(on.selection.eventId).toBeNull();
    expect(on.selection.shotKeys).toEqual([]);
    expect(on.filters).toMatchObject({
      needsDetailsOnly: true,
      search: '',
      year: null,
      assetRole: 'all',
      missingJpegOnly: false,
      cloudOnly: false,
      artwork: {},
      event: {},
    });
    const off = app.toggleNeedsDetailsFilter(on);
    expect(off.viewMode).toBe('artworks');
    expect(off.filters.needsDetailsOnly).toBeUndefined();
  });

  it('keeps the filter while focusing photos and drops it when something else is opened', () => {
    const on = app.toggleNeedsDetailsFilter(busyLocation());
    expect(app.applyFocusShot(on, 'b').filters.needsDetailsOnly).toBe(true);
    const opened = app.normalizeNavigationLocation({ ...on, viewMode: 'artworks' });
    expect(opened.filters.needsDetailsOnly).toBeUndefined();
  });

  it('picks the next listed photo once the saved one leaves the list', () => {
    expect(app.nextShotAfterRemoval(['a', 'b', 'c'], ['a', 'c'], 'b')).toBe('c');
    expect(app.nextShotAfterRemoval(['a', 'b', 'c'], ['a', 'b'], 'c')).toBe('b');
    expect(app.nextShotAfterRemoval(['a'], [], 'a')).toBeNull();
    expect(app.nextShotAfterRemoval(['a', 'b'], ['a', 'b'], 'a')).toBeNull();
  });
});
