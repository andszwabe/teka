import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EventCorrection } from '../../src/shared/event-fields';
import type {
  ArchiveSummary,
  ArtworkDetail,
  ArtworkSummary,
  BatchMetadataPatch,
  DualLayerMetadata,
  EventDetail,
  EventSummary,
  FileRecord,
  ImageStack,
  RecordDisagreement,
} from '../../src/shared/types';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface DisagreementsNoticeModule {
  DisagreementsNotice: React.FC<{
    disagreements: readonly RecordDisagreement[];
    onEditEvent?: (eventId: string) => void;
    onCorrectEvent?: (eventId: string, correction: EventCorrection) => void;
  }>;
}

interface DetailsPanelModule {
  DetailsPanel: React.FC<{
    summary: ArchiveSummary | null;
    selectedStacks: ImageStack[];
    allArtworks: ArtworkSummary[];
    disagreements?: readonly RecordDisagreement[];
    onSaveStackMetadata: (shotKey: string, metadata: DualLayerMetadata) => Promise<void>;
    onBatchSaveMetadata: (shotKeys: string[], patch: BatchMetadataPatch) => Promise<void>;
  }>;
}

interface EventsViewModule {
  EventsView: React.FC<{
    events: EventSummary[];
    detail: EventDetail | null;
    disagreements?: readonly RecordDisagreement[];
    selectedShotKeys: string[];
    onSelectEvent: (eventId: string | null) => void;
    onOpenArtwork: (invNo: string) => void;
    onSelectStack: (shotKey: string) => void;
    onOpenLoupe: (shotKey: string) => void;
    onEditEvent?: (eventId: string) => void;
    headingTitle: string;
    headingSubtitle: string;
  }>;
}

interface ArtworksViewModule {
  ArtworksView: React.FC<{
    artworks: ArtworkSummary[];
    detail: ArtworkDetail | null;
    disagreements?: readonly RecordDisagreement[];
    selectedShotKeys: string[];
    onSelectArtwork: (invNo: string | null) => void;
    onOpenEvent: (eventId: string) => void;
    onSelectStack: (shotKey: string) => void;
    onOpenLoupe: (shotKey: string) => void;
    gridColumns: number;
    onAdjustGridColumns: (delta: number) => void;
    headingTitle: string;
    headingSubtitle: string;
  }>;
}

function makeFile(fileName: string, shotKey: string, assetRole: FileRecord['assetRole']): FileRecord {
  const rel = `2026/quiet-room/${fileName}`;
  return {
    fileId: `id:${fileName}`,
    rawFsPath: `/vault/${rel}`,
    canonicalNfcPath: `/vault/${rel}`,
    relativeNfcPath: rel,
    parentDirNfc: '/vault/2026/quiet-room',
    logicalParentDirNfc: '/vault/2026/quiet-room',
    fileNameNfc: fileName,
    extension: '.jpg',
    shotKey,
    assetRole,
    imageRole: 'web',
    stDev: 1,
    stIno: 1,
    stSize: 1024,
    stMtimeMs: 1_700_000_000_000,
    isDataless: false,
    imageDataHash: `hash:${fileName}`,
    pdq: null,
    headTailHash: null,
    xmpDocId: null,
    xmpInstanceId: null,
    metadataJson: null,
    indexedAt: 1_700_000_000_000,
  };
}

function makeSummary(): ArchiveSummary {
  return {
    archiveRootNfc: '/vault',
    archiveHash: 'hash-vault',
    totalFiles: 2,
    totalStacks: 2,
    unclassifiedCount: 0,
    cloudOnlyCount: 0,
    missingJpegCount: 0,
    years: ['2026'],
    mediums: [],
    eventKinds: [],
    indexedAt: 1_700_000_000_000,
  };
}

function makeArtworkSummary(): ArtworkSummary {
  return {
    artworkInvNo: 'TK-26-0001',
    title: 'Quiet Room',
    creator: 'Marcel Broodthaers',
    creators: ['Marcel Broodthaers'],
    year: '2026',
    dimensionsRaw: '100 × 80 cm',
    heightCm: 100,
    widthCm: 80,
    depthCm: null,
    medium: 'oil on canvas',
    copyright: '© Marcel Broodthaers',
    stackCount: 2,
    folderPathNfc: '/vault/2026/quiet-room',
    thumbnailFile: null,
  };
}

function makeArtworkStack(): ImageStack {
  const file = makeFile('quiet-room_web_crop.jpg', 'shot-crop', 'work_stack');
  return {
    shotKey: 'shot-crop',
    baseName: 'quiet-room_web_crop',
    displayTitle: 'Quiet Room',
    logicalParentDirNfc: '/vault/2026/quiet-room',
    relativeFolderNfc: '2026/quiet-room',
    year: '2026',
    assetRole: 'work_stack',
    files: [file],
    previewFile: file,
    hasJpeg: true,
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    totalSizeBytes: 1024,
    latestMtimeMs: 1_700_000_000_000,
    parsed: {
      year: '2026',
      title: 'Quiet Room',
      dimensionsRaw: '100 × 80 cm',
      shotVariant: 'crop',
      venue: null,
    },
    metadata: {
      assetType: 'artwork',
      shotVariant: 'crop',
      artworks: [
        {
          invNo: 'TK-26-0001',
          title: 'Quiet Room',
          creator: 'Marcel Broodthaers',
          creators: ['Marcel Broodthaers'],
          year: '2026',
          medium: 'oil on canvas',
          heightCm: 100,
          widthCm: 80,
          depthCm: null,
          dimensionsRaw: '100 × 80 cm',
          copyright: '© Marcel Broodthaers',
        },
      ],
      eventTitle: null,
      venue: null,
      city: null,
      country: null,
      curator: null,
      photographer: 'Ada Nowak',
      credit: null,
      copyright: null,
      destinations: [],
      autoGeneratedJpeg: false,
      captionExtra: null,
      documentId: null,
      instanceId: null,
    },
  };
}

function makeEventDetail(): EventDetail {
  const event: EventSummary = {
    eventId: 'ev_11111111-1111-4111-8111-111111111111',
    title: 'Example Show',
    kind: 'gallery',
    composition: 'solo',
    year: '2026',
    openingDate: '2026-05-01',
    closingDate: '2026-06-15',
    venue: 'Example Gallery',
    city: 'Brussels',
    country: 'Belgium',
    curators: ['Harald Szeemann'],
    defaultFolderPath: '/vault/2026/show',
    artworkCount: 0,
    viewCount: 0,
    fileCount: 0,
    stackCount: 0,
    previewFile: null,
  };
  return { event, views: [], artworks: [], texts: [] };
}

const ARTWORK_DISAGREEMENT: RecordDisagreement = {
  entityType: 'artwork',
  entityId: 'TK-26-0001',
  field: 'year',
  values: [
    { value: '2025', files: ['quiet-room_web_crop.jpg'] },
    { value: '2026', files: ['quiet-room_web_wall.jpg'] },
  ],
};

const EVENT_DISAGREEMENT: RecordDisagreement = {
  entityType: 'event',
  entityId: 'ev_11111111-1111-4111-8111-111111111111',
  field: 'curator',
  values: [
    { value: 'Harald Szeemann', files: ['install_01_web.jpg'] },
    { value: 'Walter Hopps', files: ['install_02_web.jpg'] },
  ],
};

describe('DisagreementsNotice in DetailsPanel, EventsView, and ArtworksView', () => {
  let server: ViteDevServer;
  let noticeMod: DisagreementsNoticeModule;
  let detailsMod: DetailsPanelModule;
  let eventsMod: EventsViewModule;
  let artworksMod: ArtworksViewModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    noticeMod = (await server.ssrLoadModule(
      '/src/renderer/components/DisagreementsNotice.tsx',
    )) as unknown as DisagreementsNoticeModule;
    detailsMod = (await server.ssrLoadModule(
      '/src/renderer/components/DetailsPanel.tsx',
    )) as unknown as DetailsPanelModule;
    eventsMod = (await server.ssrLoadModule(
      '/src/renderer/components/EventsView.tsx',
    )) as unknown as EventsViewModule;
    artworksMod = (await server.ssrLoadModule(
      '/src/renderer/components/ArtworksView.tsx',
    )) as unknown as ArtworksViewModule;
  }, 30_000);

  afterAll(async () => {
    await server?.close();
  });

  it('renders nothing when there are no disagreements', () => {
    const html = renderToStaticMarkup(
      React.createElement(noticeMod.DisagreementsNotice, { disagreements: [] }),
    );
    expect(html).toBe('');
  });

  it('shows "Photos disagree" in DetailsPanel only when the selected artwork disagrees', () => {
    const renderPanel = (disagreements: RecordDisagreement[]) =>
      renderToStaticMarkup(
        React.createElement(detailsMod.DetailsPanel, {
          summary: makeSummary(),
          selectedStacks: [makeArtworkStack()],
          allArtworks: [makeArtworkSummary()],
          disagreements,
          onSaveStackMetadata: async () => undefined,
          onBatchSaveMetadata: async () => undefined,
        }),
      );

    const clean = renderPanel([]);
    expect(clean).not.toContain('data-testid="disagreements-notice"');

    const unrelated = renderPanel([EVENT_DISAGREEMENT]);
    expect(unrelated).not.toContain('data-testid="disagreements-notice"');

    const contested = renderPanel([ARTWORK_DISAGREEMENT]);
    expect(contested).toContain('data-testid="disagreements-notice"');
    expect(contested).toContain('Photos disagree');
    expect(contested).toContain('data-field="year"');
    expect(contested).toContain('Year');
    expect(contested).toContain('2025');
    expect(contested).toContain('2026');
    expect(contested).toContain('quiet-room_web_crop.jpg');
    expect(contested).toContain('quiet-room_web_wall.jpg');
  });

  it('shows "Photos disagree" in EventsView detail only when the event disagrees, with plain monochrome vocabulary', () => {
    const detail = makeEventDetail();
    const renderEvent = (disagreements: RecordDisagreement[]) =>
      renderToStaticMarkup(
        React.createElement(eventsMod.EventsView, {
          events: [detail.event],
          detail,
          disagreements,
          selectedShotKeys: [],
          onSelectEvent: () => undefined,
          onOpenArtwork: () => undefined,
          onSelectStack: () => undefined,
          onOpenLoupe: () => undefined,
          headingTitle: 'Events',
          headingSubtitle: 'Exhibitions, fairs & shows',
        }),
      );

    expect(renderEvent([])).not.toContain('data-testid="disagreements-notice"');
    expect(renderEvent([ARTWORK_DISAGREEMENT])).not.toContain('data-testid="disagreements-notice"');

    const contested = renderEvent([EVENT_DISAGREEMENT]);
    expect(contested).toContain('data-testid="disagreements-notice"');
    expect(contested).toContain('Photos disagree');
    expect(contested).toContain('data-field="curator"');
    expect(contested).toContain('Curator');
    expect(contested).toContain('Harald Szeemann');
    expect(contested).toContain('Walter Hopps');
    expect(contested).toContain('install_01_web.jpg');
    expect(contested).toContain('install_02_web.jpg');

    const textOnly = contested.replace(/<[^>]+>/g, ' ');
    expect(textOnly).not.toMatch(/\bingest\b/i);
    expect(textOnly).not.toMatch(/\bstacks?\b/i);
  });

  /** The notice has no hooks, so its buttons can be found in the tree it returns and pressed. */
  function noticeButtons(
    props: React.ComponentProps<DisagreementsNoticeModule['DisagreementsNotice']>,
  ): Map<string, () => void> {
    const found = new Map<string, () => void>();
    const visit = (node: React.ReactNode): void => {
      if (Array.isArray(node)) {
        for (const child of node as React.ReactNode[]) visit(child);
        return;
      }
      if (!React.isValidElement(node)) return;
      const element = node as React.ReactElement<{
        'data-testid'?: string;
        onClick?: () => void;
        children?: React.ReactNode;
      }>;
      const { onClick, children } = element.props;
      if (element.type === 'button' && onClick) {
        found.set(element.props['data-testid'] ?? '', onClick);
      }
      visit(children);
    };
    const render = noticeMod.DisagreementsNotice as (p: typeof props) => React.ReactNode;
    visit(render(props));
    return found;
  }

  it('offers the most common date and Edit event, and both act on that event', () => {
    const item: RecordDisagreement = {
      ...EVENT_DISAGREEMENT,
      field: 'openingDate',
      values: [
        { value: '2026-04-01', files: ['install_01_web.jpg'] },
        { value: '2026-05-01', files: ['install_02_web.jpg', 'install_03_web.jpg'] },
      ],
    };
    const corrected: unknown[] = [];
    const edited: string[] = [];
    const actions = {
      onCorrectEvent: (eventId: string, correction: EventCorrection) =>
        corrected.push([eventId, correction]),
      onEditEvent: (eventId: string) => edited.push(eventId),
    };
    const buttons = noticeButtons({ disagreements: [item], ...actions });
    buttons.get('disagreement-use-date')?.();
    buttons.get('disagreement-edit-event')?.();
    expect(corrected).toEqual([[item.entityId, { openingDate: '2026-05-01' }]]);
    expect(edited).toEqual([item.entityId]);

    // On a tie only the user can know, so there is no date to press.
    const tied = { ...item, values: item.values.map((v) => ({ ...v, files: v.files.slice(0, 1) })) };
    expect([...noticeButtons({ disagreements: [tied], ...actions }).keys()]).toEqual([
      'disagreement-edit-event',
    ]);
    expect(noticeButtons({ disagreements: [ARTWORK_DISAGREEMENT], ...actions }).size).toBe(0);
  });

  it('has the Edit event button that the Unconfirmed tooltip names', () => {
    const detail = makeEventDetail();
    detail.event.unconfirmed = true;
    const html = renderToStaticMarkup(
      React.createElement(eventsMod.EventsView, {
        events: [detail.event],
        detail,
        disagreements: [],
        selectedShotKeys: [],
        onSelectEvent: () => undefined,
        onOpenArtwork: () => undefined,
        onSelectStack: () => undefined,
        onOpenLoupe: () => undefined,
        onEditEvent: () => undefined,
        headingTitle: 'Events',
        headingSubtitle: 'Exhibitions, fairs & shows',
      }),
    );
    const label = /data-testid="event-edit"[^>]*>([^<]+)</.exec(html)?.[1];
    const tooltip = /data-testid="event-unconfirmed" title="([^"]+)"/.exec(html)?.[1];
    expect(label).toBe('Edit event');
    expect(tooltip).toContain('press Save in Event details');
  });

  it('shows "Photos disagree" in ArtworksView detail only when the artwork disagrees', () => {
    const artwork = makeArtworkSummary();
    const detail: ArtworkDetail = {
      artwork,
      shotsByVariant: {
        crop: [],
        wall: [],
        view: [],
        detail: [],
        angle: [],
        verso: [],
        other: [],
      },
      artworkShots: [],
      eventImages: [],
      events: [],
      hasNoEvents: true,
    };
    const renderArtwork = (disagreements: RecordDisagreement[]) =>
      renderToStaticMarkup(
        React.createElement(artworksMod.ArtworksView, {
          artworks: [artwork],
          detail,
          disagreements,
          selectedShotKeys: [],
          onSelectArtwork: () => undefined,
          onOpenEvent: () => undefined,
          onSelectStack: () => undefined,
          onOpenLoupe: () => undefined,
          gridColumns: 4,
          onAdjustGridColumns: () => undefined,
          headingTitle: 'Artworks',
          headingSubtitle: 'All works',
        }),
      );

    expect(renderArtwork([])).not.toContain('data-testid="disagreements-notice"');
    const contested = renderArtwork([ARTWORK_DISAGREEMENT]);
    expect(contested).toContain('data-testid="disagreements-notice"');
    expect(contested).toContain('quiet-room_web_crop.jpg');
    expect(contested).toContain('quiet-room_web_wall.jpg');
  });
});
