import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { VenueCoverActionResult, VenueCoverCandidate, VenueSummary } from '../../src/shared/types';
import { createFakeDom } from '../fixtures/fake-dom';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface VenuesViewModule {
  VenuesView: React.FC<{
    venues: VenueSummary[];
    selectedVenueKey: string | null;
    onSelectVenue: (venueKey: string | null) => void;
    onOpenEvent: (eventId: string) => void;
    headingTitle: string;
    headingSubtitle: string;
    onRefreshVenueCover?: (
      venueKey: string,
      options?: { force?: boolean },
    ) => Promise<VenueCoverActionResult>;
    onSetVenueCoverFromTeka?: (
      venueKey: string,
      fileId: string,
    ) => Promise<VenueCoverActionResult>;
    onPickVenueCoverFromDisk?: (venueKey: string) => Promise<VenueCoverActionResult>;
    onListVenueCoverCandidates?: (
      venueKey: string,
      options?: { scope?: 'venue' | 'all'; search?: string },
    ) => Promise<VenueCoverCandidate[]>;
  }>;
  resolveVenueCoverSrc: (cover?: VenueSummary['cover']) => string | null;
}

describe('VenuesView cover UI', () => {
  let server: ViteDevServer;
  let venuesMod: VenuesViewModule;
  let appMod: {
    resolveRightPanel: (input: {
      stage: 'browse' | 'ingest';
      viewMode: 'artworks' | 'events' | 'venues' | 'people' | 'details_missing' | 'other_files';
      eventId: string | null;
      checkedCount: number;
      focusedShotKey: string | null;
      visibleShotKeys: readonly string[];
    }) => 'photo' | 'event' | 'none';
  };
  let root: Root | null = null;
  let cleanupDom: (() => void) | null = null;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      logLevel: 'silent',
      server: { middlewareMode: true },
      appType: 'custom',
    });
    venuesMod = (await server.ssrLoadModule(
      '/src/renderer/components/VenuesView.tsx',
    )) as unknown as VenuesViewModule;
    appMod = (await server.ssrLoadModule('/src/renderer/App.tsx')) as unknown as typeof appMod;
  });

  afterAll(async () => {
    await server?.close();
  });

  afterEach(() => {
    if (root) {
      act(() => root!.unmount());
      root = null;
    }
    if (cleanupDom) {
      cleanupDom();
      cleanupDom = null;
    }
  });

  const sampleVenue: VenueSummary = {
    venueKey: 'example gallery',
    name: 'Example Gallery',
    city: 'Brussels',
    country: 'Belgium',
    eventCount: 1,
    artworkCount: 2,
    years: ['2026'],
    events: [],
    cover: {
      origin: 'auto',
      fileName: 'Example-Gallery_cover.jpg',
      revision: 2,
      missing: false,
      selectedAt: '2026-12-31T10:00:00.000Z',
    },
  };

  const missingManualVenue: VenueSummary = {
    ...sampleVenue,
    venueKey: 'galeria lodzka',
    name: 'Galeria Łódzka',
    cover: {
      origin: 'disk',
      fileName: null,
      revision: 3,
      missing: true,
      selectedAt: '2026-12-31T10:00:00.000Z',
      fallbackFileId: 'file-fallback-1',
    },
  };

  it('keeps right panel hidden in Venues view (no Vault Overview)', () => {
    expect(
      appMod.resolveRightPanel({
        stage: 'browse',
        viewMode: 'venues',
        eventId: null,
        checkedCount: 0,
        focusedShotKey: null,
        visibleShotKeys: [],
      }),
    ).toBe('none');
  });

  it('renders borderless 3:2 horizontal cover left of venue row and missing-cover fallback notice', () => {
    expect(venuesMod.resolveVenueCoverSrc(sampleVenue.cover)).toBe(
      'thumb://image/venues/Example-Gallery_cover.jpg?v=2',
    );
    expect(venuesMod.resolveVenueCoverSrc(missingManualVenue.cover)).toBe(
      'thumb://asset/file-fallback-1?size=grid',
    );

    const listHtml = renderToStaticMarkup(
      React.createElement(venuesMod.VenuesView, {
        venues: [sampleVenue, missingManualVenue],
        selectedVenueKey: null,
        onSelectVenue: () => {},
        onOpenEvent: () => {},
        headingTitle: 'Venues',
        headingSubtitle: '',
      }),
    );

    expect(listHtml).toContain('data-testid="venue-cover"');
    expect(listHtml).toContain('aspect-[3/2]');
    expect(listHtml).toContain('thumb://image/venues/Example-Gallery_cover.jpg?v=2');
    expect(listHtml).toContain('thumb://asset/file-fallback-1?size=grid');
    expect(listHtml).toContain('data-cover-missing="true"');
    // Cover container has no decorative border class
    const coverMatch = listHtml.match(/<div[^>]*data-testid="venue-cover"[^>]*>/);
    expect(coverMatch?.[0]).not.toMatch(/\bborder(?:-[trblxy])?\b/);

    const detailHtml = renderToStaticMarkup(
      React.createElement(venuesMod.VenuesView, {
        venues: [missingManualVenue],
        selectedVenueKey: missingManualVenue.venueKey,
        onSelectVenue: () => {},
        onOpenEvent: () => {},
        headingTitle: 'Venues',
        headingSubtitle: '',
        onRefreshVenueCover: async () => ({ ok: true, venueKey: missingManualVenue.venueKey }),
        onSetVenueCoverFromTeka: async () => ({ ok: true, venueKey: missingManualVenue.venueKey }),
        onPickVenueCoverFromDisk: async () => ({ ok: true, venueKey: missingManualVenue.venueKey }),
      }),
    );
    expect(detailHtml).toContain('data-testid="venue-cover-missing-notice"');
    expect(detailHtml).toContain('showing an automatic cover');
    expect(detailHtml).toContain('data-testid="venue-cover-refresh"');
    expect(detailHtml).toContain('data-testid="venue-cover-pick-teka"');
    expect(detailHtml).toContain('data-testid="venue-cover-pick-disk"');
  });

  it('unfolds cover controls, asks before replacing manual cover, and opens TEKA picker', async () => {
    const dom = createFakeDom();
    cleanupDom = dom.cleanup;
    const container = dom.container;

    const onRefreshVenueCover = vi.fn(async () => ({
      ok: true,
      venueKey: missingManualVenue.venueKey,
    }));
    const onSetVenueCoverFromTeka = vi.fn(async () => ({
      ok: true,
      venueKey: missingManualVenue.venueKey,
    }));
    const onPickVenueCoverFromDisk = vi.fn(async () => ({
      ok: false,
      venueKey: missingManualVenue.venueKey,
      reason: 'UNREADABLE_IMAGE' as const,
      message: 'TEKA could not read “notes.txt” as an image.',
    }));
    const onListVenueCoverCandidates = vi.fn(async () => [
      {
        fileId: 'cand-1',
        shotKey: 'shot-1',
        title: 'Wide View',
        subtitle: 'Opening · 3 artworks',
        eventId: 'ev-1',
        eventTitle: 'Opening',
        artworkCount: 3,
        isCloudOnly: false,
        fromVenue: true,
      },
    ]);

    root = createRoot(container as unknown as Element);
    await act(async () => {
      root!.render(
        React.createElement(venuesMod.VenuesView, {
          venues: [missingManualVenue],
          selectedVenueKey: null,
          onSelectVenue: () => {},
          onOpenEvent: () => {},
          headingTitle: 'Venues',
          headingSubtitle: '',
          onRefreshVenueCover,
          onSetVenueCoverFromTeka,
          onPickVenueCoverFromDisk,
          onListVenueCoverCandidates,
        }),
      );
    });

    // Unfold the venue row
    const rowBtn = container.querySelector('[data-testid="venue-row"]')!;
    expect(rowBtn).toBeTruthy();
    await act(async () => {
      rowBtn.click();
    });

    // Clicking Refresh on a manual cover prompts for confirmation first
    const refreshBtn = container.querySelector('[data-testid="venue-cover-refresh"]')!;
    await act(async () => {
      refreshBtn.click();
    });
    expect(onRefreshVenueCover).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="venue-cover-refresh-prompt"]')).toBeTruthy();

    const confirmBtn = container.querySelector('[data-testid="venue-cover-refresh-confirm"]')!;
    await act(async () => {
      confirmBtn.click();
    });
    expect(onRefreshVenueCover).toHaveBeenCalledWith(missingManualVenue.venueKey, { force: true });

    // Choose from disk surfaces plain error
    const diskBtn = container.querySelector('[data-testid="venue-cover-pick-disk"]')!;
    await act(async () => {
      diskBtn.click();
    });
    const errorEl = container.querySelector('[data-testid="venue-cover-error"]');
    expect(errorEl?.textContent).toContain('could not read');

    // Choose from TEKA opens picker and selects candidate
    const tekaBtn = container.querySelector('[data-testid="venue-cover-pick-teka"]')!;
    await act(async () => {
      tekaBtn.click();
    });
    expect(onListVenueCoverCandidates).toHaveBeenCalled();
    const candBtn = container.querySelector('[data-testid="venue-cover-candidate"]')!;
    expect(candBtn).toBeTruthy();
    await act(async () => {
      candBtn.click();
    });
    expect(onSetVenueCoverFromTeka).toHaveBeenCalledWith(missingManualVenue.venueKey, 'cand-1');
  });
});
