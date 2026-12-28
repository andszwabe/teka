import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDefaultBatchDefaults, createInitialCardDraft } from '../../src/shared/ingest-draft';
import type { EmbeddedFileFields, IngestCard } from '../../src/shared/types';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

interface DescribeStageModule {
  DescribeStage: React.FC<Record<string, unknown>>;
}

const EMBEDDED: EmbeddedFileFields = {
  photographer: 'Delivered Photographer',
  credit: 'Delivered Credit',
  copyright: 'Delivered Notice',
  curator: ['Delivered Curator'],
};

const CARD: IngestCard = {
  cardId: 'card-1',
  baseName: 'shot_001',
  seq: 1,
  seriesTemplate: 'shot_',
  files: [
    {
      rawFsPath: '/incoming/shot_001.jpg',
      fileNameNfc: 'shot_001.jpg',
      extension: '.jpg',
      imageRole: 'master',
      mediaFamily: 'raster',
      pixelWidth: 2400,
      pixelHeight: 1600,
      stSize: 1_000_000,
      isDataless: false,
      verdict: 'verified',
      qualityHint: 'high',
      reducedCopy: false,
      variantLabel: null,
      flags: [],
      embedded: EMBEDDED,
    },
  ],
  previewFsPath: '/incoming/shot_001.jpg',
  hasJpeg: true,
  hasDerivative: false,
  hasMaster: true,
  hasRaw: false,
  flags: [],
};

describe('Describe shows what the file already says (S6-13)', () => {
  const globalWithWindow = globalThis as { window?: unknown };
  let previousWindow: unknown;
  let server: ViteDevServer | undefined;
  let stage: DescribeStageModule;

  beforeAll(async () => {
    server = await createServer({
      root: REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    stage = (await server.ssrLoadModule(
      '/src/renderer/components/ingest/DescribeStage.tsx',
    )) as unknown as DescribeStageModule;
  });

  afterAll(async () => {
    await server?.close();
  });

  beforeEach(() => {
    previousWindow = globalWithWindow.window;
    globalWithWindow.window = {};
  });

  afterEach(() => {
    if (previousWindow === undefined) delete globalWithWindow.window;
    else globalWithWindow.window = previousWindow;
  });

  function render(patch: Record<string, unknown> = {}, props: Record<string, unknown> = {}): string {
    const batchDefaults = createDefaultBatchDefaults();
    return renderToStaticMarkup(
      React.createElement(stage.DescribeStage, {
        cards: [CARD],
        activeCardIdx: 0,
        activeCard: CARD,
        activeDraft: {
          ...createInitialCardDraft(batchDefaults, CARD),
          classification: 'artwork',
          ...patch,
        },
        batchDefaults,
        allCandidates: [],
        archiveSuggestions: {
          people: [],
          venues: [],
          cities: [],
          countries: [],
          curators: [],
          photographers: [],
          credits: [],
          eventNames: [],
          mediums: [],
        },
        sessionWorks: [],
        setSessionWorks: () => {},
        creditTemplate: '',
        userDisplayName: '',
        curatorOptions: [],
        inputClass: '',
        mediumOptions: [],
        artworkTypeOptions: [],
        viewKindOptions: [],
        loadUnifiedOptions: async () => [],
        isReq: () => false,
        patchActiveDraft: () => {},
        flushNow: () => {},
        recordSessionValue: () => {},
        handleAcceptTitleCandidate: () => {},
        handleCreateOrLinkTitle: () => {},
        onNextShot: () => {},
        ...props,
      }),
    );
  }

  it('prefills photographer, credit, copyright and curator, and says they are in the file', () => {
    const html = render();
    expect(html).toContain('value="Delivered Photographer"');
    expect(html).toContain('value="Delivered Credit"');
    expect(html).toContain('value="Delivered Notice"');
    expect(html).toContain('Delivered Curator');
    expect(html).toContain('Already in the file.');
    expect(html).not.toContain('The file says:');
    expect(html).toMatch(/<details[^>]*data-testid="ingest-event-fields"[^>]*open=""/);
  });

  it('keeps the delivered value in sight after an edit', () => {
    const html = render({ photographer: 'Edited Photographer' });
    expect(html).toContain('value="Edited Photographer"');
    expect(html).toContain('The file says: Delivered Photographer');
  });

  it('says that a value came from EXIF (S6-23)', () => {
    const embedded: EmbeddedFileFields = { exif: { photographer: 'Camera Owner' } };
    const activeCard = { ...CARD, files: [{ ...CARD.files[0], embedded }] };
    expect(render({ photographer: 'Camera Owner' }, { activeCard })).toContain(
      'Already in the file (EXIF).',
    );
    expect(render({ photographer: '' }, { activeCard })).toContain(
      'The file says (EXIF): Camera Owner',
    );
  });

  it('shows the delivered second-language title, also after it is cleared (S6-20)', () => {
    const embedded = { ...EMBEDDED, titleSecondary: 'Czerwone muszle', titleSecondaryLang: 'pl' };
    const activeCard = { ...CARD, files: [{ ...CARD.files[0], embedded }] };
    const props = { activeCard, secondLanguage: 'pl' };
    const title = { titleSecondary: 'Czerwone muszle', titleSecondaryLang: 'pl' };
    expect(render(title, props)).toContain('value="Czerwone muszle"');
    expect(render({ ...title, titleSecondary: '' }, props)).toContain(
      'The file says: Czerwone muszle',
    );
  });

  it('offers the other shots only after a change, and reports what was applied', () => {
    expect(render()).not.toContain('session-wide-');
    expect(
      render({}, { sessionWideOffers: [{ field: 'photographer', otherCount: 0 }] }),
    ).not.toContain('session-wide-');

    const offered = render({}, { sessionWideOffers: [{ field: 'photographer', otherCount: 3 }] });
    expect(offered).toContain('data-testid="session-wide-photographer"');
    expect(offered).toContain('This shot');
    expect(offered).toContain('All other shots (3)');

    const applied = render(
      {},
      { sessionWideOffers: [{ field: 'photographer', otherCount: 0, appliedCount: 3 }] },
    );
    expect(applied).toContain('Applied to 3 other shots.');
    expect(applied).not.toContain('session-wide-all');
  });
});
