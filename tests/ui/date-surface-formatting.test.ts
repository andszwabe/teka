import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { EventDetail, EventSummary } from '../../src/shared/types';
import type { ResumableSummary } from '../../src/shared/import-session';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

type DateFormatSetting = 'system' | 'DD-MM-YYYY' | 'DD.MM.YYYY' | 'MM/DD/YYYY' | 'YYYY-MM-DD';

interface DateFormatModule {
  setActiveDateFormat: (format: DateFormatSetting) => void;
  resetActiveDateFormatForTests: () => void;
  setActiveSystemLocale: (locale: string) => void;
  formatIsoDate: (iso: string | null | undefined, preference?: DateFormatSetting) => string;
}

interface EventsViewProps {
  events: EventSummary[];
  detail: EventDetail | null;
  selectedShotKeys: string[];
  onSelectEvent: (eventId: string | null) => void;
  onOpenArtwork: (invNo: string) => void;
  onSelectStack: (shotKey: string) => void;
  onOpenLoupe: (shotKey: string) => void;
  headingTitle: string;
  headingSubtitle: string;
}

interface EventsViewModule {
  EventsView: React.FC<EventsViewProps>;
}

interface ResumeBannerProps {
  sessions: ResumableSummary[];
  onResume: (id: string) => void;
}

interface ResumeBannerModule {
  ResumeBanner: React.FC<ResumeBannerProps>;
}

function makeEvent(openingDate: string, closingDate: string): EventSummary {
  return {
    eventId: 'ev-winter',
    title: 'Winter Show',
    kind: 'gallery',
    composition: 'solo',
    year: '2026',
    openingDate,
    closingDate,
    venue: 'Iolas Gallery',
    city: 'Warsaw',
    country: 'Poland',
    curators: ['Anna Nowak'],
    defaultFolderPath: '/vault/2026/ev-winter',
    artworkCount: 0,
    viewCount: 0,
    fileCount: 0,
    stackCount: 0,
    previewFile: null,
  };
}

function makeDetail(openingDate: string, closingDate: string): EventDetail {
  return {
    event: makeEvent(openingDate, closingDate),
    views: [],
    artworks: [],
    texts: [],
  };
}

function makeSession(
  id: string,
  createdAt: string,
  updatedAt: string,
): ResumableSummary {
  return {
    id,
    name: `Session ${id}`,
    stage: 'context',
    progress: 'details saved — pick the source folder',
    createdAt,
    updatedAt,
    sourcePath: null,
  };
}

function elementText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Same calendar day expressed as numbers only, so a locale's zero-padding is not part of the contract. */
function dateNumbers(text: string): number[] {
  return (text.match(/\d+/g) ?? []).map(Number);
}

function resumeRows(html: string): string[] {
  return [
    ...html.matchAll(/<li\b[^>]*data-testid="import-resume-row"[^>]*>([\s\S]*?)<\/li>/g),
  ].map((match) => elementText(match[1]));
}

describe('S3-S5b: Events window and Import resume banner read the active date preference', () => {
  let server: ViteDevServer | undefined;
  let dateFormatMod: DateFormatModule | undefined;
  let eventsViewMod: EventsViewModule | undefined;
  let resumeBannerMod: ResumeBannerModule | undefined;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    dateFormatMod = (await server.ssrLoadModule(
      '/src/shared/date-format.ts',
    )) as unknown as DateFormatModule;
    eventsViewMod = (await server.ssrLoadModule(
      '/src/renderer/components/EventsView.tsx',
    )) as unknown as EventsViewModule;
    resumeBannerMod = (await server.ssrLoadModule(
      '/src/renderer/components/import/ResumeBanner.tsx',
    )) as unknown as ResumeBannerModule;
  }, 30_000);

  afterEach(() => {
    dateFormatMod?.resetActiveDateFormatForTests();
  });

  afterAll(async () => {
    await server?.close();
  });

  const renderEventsDetail = (openingDate: string, closingDate: string): string =>
    renderToStaticMarkup(
      React.createElement(eventsViewMod!.EventsView, {
        events: [makeEvent(openingDate, closingDate)],
        detail: makeDetail(openingDate, closingDate),
        selectedShotKeys: [],
        onSelectEvent: () => undefined,
        onOpenArtwork: () => undefined,
        onSelectStack: () => undefined,
        onOpenLoupe: () => undefined,
        headingTitle: 'Events',
        headingSubtitle: 'Exhibitions, fairs & shows',
      }),
    );

  it('renders the event date range in DD-MM-YYYY when that preference is active', () => {
    dateFormatMod!.setActiveDateFormat('DD-MM-YYYY');
    const html = renderEventsDetail('2026-12-04', '2027-01-18');

    const datesEl = /<p\b[^>]*data-testid="event-detail-dates"[^>]*>([\s\S]*?)<\/p>/.exec(html);
    expect(datesEl).not.toBeNull();
    expect(elementText(datesEl![0])).toBe('04-12-2026 – 18-01-2027');
  });

  it('renders the resume banner created date in DD-MM-YYYY when that preference is active', () => {
    dateFormatMod!.setActiveDateFormat('DD-MM-YYYY');
    const html = renderToStaticMarkup(
      React.createElement(resumeBannerMod!.ResumeBanner, {
        sessions: [
          makeSession('a', '2026-12-04T12:00:00', '2026-12-05T09:30:00'),
          makeSession('b', '2026-11-02T12:00:00', '2026-11-03T09:30:00'),
        ],
        onResume: () => undefined,
      }),
    );

    const rows = resumeRows(html);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('04-12-2026');
    expect(rows[0]).not.toContain('2026-12-04');
    // Only the date portion follows the preference; the time of day stays a locale time.
    expect(rows[0]).toMatch(
      /04-12-2026 · details saved · last touched 05-12-2026, \d{1,2}:\d{2}/u,
    );
  });

  it('with the preference left at system both surfaces agree with toLocaleDateString()', () => {
    dateFormatMod!.setActiveSystemLocale(Intl.DateTimeFormat().resolvedOptions().locale);
    const opening = dateFormatMod!.formatIsoDate('2026-12-04', 'system');
    const closing = dateFormatMod!.formatIsoDate('2027-01-18', 'system');
    const html = renderEventsDetail('2026-12-04', '2027-01-18');

    const datesEl = /<p\b[^>]*data-testid="event-detail-dates"[^>]*>([\s\S]*?)<\/p>/.exec(html);
    expect(datesEl).not.toBeNull();
    expect(elementText(datesEl![0])).toBe(`${opening} – ${closing}`);

    expect(dateNumbers(opening)).toEqual(
      dateNumbers(new Date(2026, 11, 4, 12).toLocaleDateString()),
    );
    expect(dateNumbers(closing)).toEqual(
      dateNumbers(new Date(2027, 0, 18, 12).toLocaleDateString()),
    );

    const createdAt = '2026-12-04T12:00:00';
    const bannerHtml = renderToStaticMarkup(
      React.createElement(resumeBannerMod!.ResumeBanner, {
        sessions: [
          makeSession('a', createdAt, '2026-12-05T09:30:00'),
          makeSession('b', '2026-11-02T12:00:00', '2026-11-03T09:30:00'),
        ],
        onResume: () => undefined,
      }),
    );
    const rows = resumeRows(bannerHtml);
    expect(rows[0]).toContain(dateFormatMod!.formatIsoDate(createdAt, 'system'));
    expect(dateNumbers(dateFormatMod!.formatIsoDate(createdAt, 'system'))).toEqual(
      dateNumbers(new Date(2026, 11, 4, 12).toLocaleDateString()),
    );
  });
});
