import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planIngest, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  applyCandidateToDraft,
  buildIngestItemDecisions,
  buildTitleCandidates,
  createDefaultBatchDefaults,
  initializeCardDrafts,
  stackNeedsMetadata,
  syncDraftsWithBatchDefaults,
  updateCardDraft,
} from '../../src/shared/ingest-draft';
import type { ArtworkObjectEntry, BatchIngestDefaults, IngestCard, ImageStack } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

function makeMockCard(id: string, baseName: string): IngestCard {
  return {
    cardId: id,
    baseName,
    files: [
      {
        rawFsPath: `/tmp/${baseName}.jpg`,
        fileNameNfc: `${baseName}.jpg`,
        extension: '.jpg',
        imageRole: 'master',
        mediaFamily: 'raster',
        pixelWidth: 4000,
        pixelHeight: 3000,
        stSize: 1024,
        isDataless: false,
        verdict: 'verified',
        qualityHint: null,
        reducedCopy: false,
        variantLabel: null,
        flags: [],
      },
    ],
    previewFsPath: `/tmp/${baseName}.jpg`,
    hasJpeg: false,
    hasDerivative: false,
    hasMaster: true,
    hasRaw: false,
    seq: null,
    seriesTemplate: baseName,
    flags: [],
  };
}

describe('Ingest draft retention, title matching, and mixed batch defaults', () => {
  let tmpRoot = '';

  beforeAll(() => {
    tmpRoot = createTempDir('teka-draft-retention-');
  });

  afterAll(() => {
    cleanupTempDir(tmpRoot);
  });

  it('retains per-card edits across card switching and pre-stage batch-default updates', () => {
    const cards = [makeMockCard('c1', 'IMG_001'), makeMockCard('c2', 'IMG_002')];
    const defaultsA: BatchIngestDefaults = {
      ...createDefaultBatchDefaults({ artistName: 'Katarzyna Kobro', defaultMedium: 'Oil on canvas' }),
      captureType: 'mixed',
      photographer: 'Jan Kowalski',
      eventName: 'Repassage',
      credit: 'Fot. Jan Kowalski',
      year: '2026',
    };

    let drafts = initializeCardDrafts(cards, defaultsA);
    // Edit card 1: custom title, dimensions, destinations, and override photographer
    drafts = updateCardDraft(
      drafts,
      'c1',
      {
        workTitle: 'Ciche ogrody I',
        heightStr: '100',
        widthStr: '120',
        destinations: ['website', 'portfolio'],
        photographer: 'Anna Nowak',
        cardBranch: 'studio',
      },
      ['photographer'],
    );

    // Navigate back to pre-stage and change photographer + year; card 2 should follow, card 1 keeps override
    const defaultsB: BatchIngestDefaults = {
      ...defaultsA,
      photographer: 'Marek Zielinski',
      year: '2025',
    };
    drafts = syncDraftsWithBatchDefaults(drafts, cards, defaultsB);

    expect(drafts.c1.workTitle).toBe('Ciche ogrody I');
    expect(drafts.c1.heightStr).toBe('100');
    expect(drafts.c1.widthStr).toBe('120');
    expect(drafts.c1.destinations).toEqual(['website', 'portfolio']);
    expect(drafts.c1.photographer).toBe('Anna Nowak');
    expect(drafts.c1.year).toBe('2025'); // not marked dirty, so updated with batch default
    expect(drafts.c1.cardBranch).toBe('studio');

    expect(drafts.c2.photographer).toBe('Marek Zielinski');
    expect(drafts.c2.year).toBe('2025');
    expect(drafts.c2.workTitle).toBe('');
  });

  it('copies year/dims/medium on suggestion accept and avoids duplicate exact titles', () => {
    const cards = [makeMockCard('c1', 'IMG_001'), makeMockCard('c2', 'IMG_002')];
    const defaults = createDefaultBatchDefaults({ artistName: 'Katarzyna Kobro' });
    const sessionWorks: ArtworkObjectEntry[] = [
      {
        invNo: 'TK-26-SES01',
        title: 'Światło nad wodą',
        creator: 'Katarzyna Kobro',
        year: '2024',
        medium: 'Olej na płótnie',
        heightCm: 100,
        widthCm: 120,
        depthCm: 3,
        dimensionsRaw: '100 × 120 × 3 cm',
        copyright: null,
      },
    ];
    const candidates = buildTitleCandidates(sessionWorks, [
      {
        artworkInvNo: '2025/25_nocne_80x60cm::Nocne',
        title: 'Nocne',
        creator: null,
        year: '2025',
        dimensionsRaw: '80x60cm',
        heightCm: null,
        widthCm: null,
        depthCm: null,
        medium: null,
        copyright: null,
        stackCount: 1,
        folderPathNfc: null,
      },
    ]);

    let drafts = initializeCardDrafts(cards, defaults);
    drafts = {
      ...drafts,
      c1: applyCandidateToDraft({ ...drafts.c1, classification: 'artwork' }, candidates[0]),
      // c2 types exact title of archive work in different case
      c2: {
        ...drafts.c2,
        classification: 'artwork',
        workTitle: 'nocne',
        heightStr: '80',
        widthStr: '60',
      },
    };

    expect(drafts.c1.year).toBe('2024');
    expect(drafts.c1.heightStr).toBe('100');
    expect(drafts.c1.widthStr).toBe('120');
    expect(drafts.c1.depthStr).toBe('3');
    expect(drafts.c1.medium).toBe('Olej na płótnie');

    const decisions = buildIngestItemDecisions(cards, drafts, candidates, defaults);
    expect(decisions[0].artwork?.invNo).toBe('TK-26-SES01');
    // Synthetic `::` invNo from heuristic archive entry is stripped so planIngest mints a clean TK-YY-... id
    expect(decisions[1].artwork?.invNo).toBe('');
    expect(decisions[1].artwork?.title).toBe('Nocne');
  });

  it('plans mixed captureType with batchDefaults and per-card overrides', async () => {
    const deliveryDir = path.join(tmpRoot, 'mixed-delivery');
    const archiveDir = path.join(tmpRoot, 'mixed-archive');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(deliveryDir, 'IMG_01.jpg'), await makeJpegBuffer(1200, 900, { r: 60, g: 80, b: 100 }));
    fs.writeFileSync(path.join(deliveryDir, 'IMG_02.jpg'), await makeJpegBuffer(1200, 900, { r: 100, g: 80, b: 60 }));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'mixed-cache'),
    });
    const cards = await scanIncomingFolder(deliveryDir, platform);
    expect(cards).toHaveLength(2);

    const defaults: BatchIngestDefaults = {
      ...createDefaultBatchDefaults({ artistName: 'Katarzyna Kobro' }),
      captureType: 'mixed',
      photographer: 'Batch Photo',
      eventName: 'Summer Show',
      credit: 'Credit Batch',
      year: '2026',
      venue: 'Galeria A',
    };

    const plan = await planIngest(
      {
        branch: 'mixed',
        inputFolder: deliveryDir,
        targetArchiveRoot: archiveDir,
        batchDefaults: defaults,
        items: [
          {
            cardId: cards[0].cardId,
            classification: 'artwork',
            cardBranch: 'exhibition',
            photographer: 'Override Photo',
          },
          {
            cardId: cards[1].cardId,
            classification: 'artwork',
            cardBranch: 'studio',
          },
        ],
      },
      cards,
    );

    expect(plan.validation.valid).toBe(true);
    expect(plan.operations).toHaveLength(2);
    const meta0 = plan.operations[0].metadata!;
    const meta1 = plan.operations[1].metadata!;
    expect(meta0.photographer).toBe('Override Photo');
    expect(meta0.eventTitle).toBe('Summer Show');
    expect(meta1.photographer).toBe('Batch Photo');
    expect(meta1.eventTitle).toBeNull();
  });

  it('detects stacks needing metadata (missing dimensions or title)', () => {
    const baseStack = {
      shotKey: 'k1',
      baseName: '26_obra_100x120cm_crop',
      displayTitle: 'Obra',
      logicalParentDirNfc: '/vault/2026/26_obra_100x120cm',
      relativeFolderNfc: '2026/26_obra_100x120cm',
      year: '2026',
      assetRole: 'work_stack' as const,
      files: [],
      previewFile: null,
      hasJpeg: true,
      hasMaster: false,
      hasRaw: false,
      hasCloudOnlyFiles: false,
      totalSizeBytes: 100,
      latestMtimeMs: 0,
      parsed: { year: '2026', title: 'Obra', dimensionsRaw: '100x120cm', shotVariant: 'crop', venue: null },
      metadata: null,
    } satisfies ImageStack;

    expect(stackNeedsMetadata(baseStack)).toBe(false);
    expect(
      stackNeedsMetadata({
        ...baseStack,
        parsed: { ...baseStack.parsed, dimensionsRaw: null },
      }),
    ).toBe(true);
    expect(
      stackNeedsMetadata({
        ...baseStack,
        assetRole: 'unclassified_media',
        parsed: { year: null, title: null, dimensionsRaw: null, shotVariant: null, venue: null },
      }),
    ).toBe(true);
    expect(
      stackNeedsMetadata({
        ...baseStack,
        assetRole: 'accompanying_text',
        parsed: { year: null, title: null, dimensionsRaw: null, shotVariant: null, venue: null },
      }),
    ).toBe(false);
  });
});
