import { describe, expect, it } from 'vitest';
import { planIngest } from '../../src/core/ingest/ingest-engine';
import type {
  ArtworkObjectEntry,
  BatchIngestDefaults,
  IngestCard,
  IngestRequest,
} from '../../src/shared/types';

function makeCard(id: string): IngestCard {
  return {
    cardId: id,
    baseName: `DSC_${id}`,
    previewFsPath: `/delivery/DSC_${id}.jpg`,
    hasJpeg: true,
    hasDerivative: false,
    hasMaster: false,
    hasRaw: false,
    seq: null,
    seriesTemplate: `DSC_${id}`,
    flags: [],
    files: [
      {
        rawFsPath: `/delivery/DSC_${id}.jpg`,
        fileNameNfc: `DSC_${id}.jpg`,
        extension: '.jpg',
        imageRole: 'web',
        mediaFamily: 'raster',
        pixelWidth: 4000,
        pixelHeight: 3000,
        stSize: 1234,
        isDataless: false,
        verdict: 'verified',
        qualityHint: null,
        reducedCopy: false,
        variantLabel: null,
        flags: [],
        capturedAtIso: '2025-05-04',
      },
    ],
  };
}

function makeBatchDefaults(
  overrides: Partial<BatchIngestDefaults> = {},
): BatchIngestDefaults {
  return {
    captureType: 'studio',
    photographer: '',
    eventName: '',
    credit: '',
    year: '2025',
    ...overrides,
  };
}

function makeArtworkEntry(
  overrides: Partial<ArtworkObjectEntry> = {},
): ArtworkObjectEntry {
  return {
    invNo: '',
    title: 'Study',
    creator: null,
    year: '2025',
    medium: 'oil on canvas',
    heightCm: 40,
    widthCm: 30,
    depthCm: null,
    dimensionsRaw: '40 × 30 cm',
    copyright: null,
    ...overrides,
  };
}

describe('GAP-1: planIngest guards creator, credit, and copyright against default TEKA', () => {
  it('strips TEKA from batchDefaults/studio artistName on artwork cards', async () => {
    const request: IngestRequest = {
      branch: 'studio',
      inputFolder: '/delivery',
      targetArchiveRoot: '/archive',
      studio: {
        year: '2025',
        photographer: '',
        credit: '',
        artistName: 'TEKA',
        defaultMedium: 'oil on canvas',
        defaultCopyright: '',
      },
      batchDefaults: makeBatchDefaults({
        artistName: 'TEKA',
        creditTemplate: '© {artist}',
        defaultCopyright: '© {artist}, {year}',
      }),
      items: [
        {
          cardId: 'c1',
          classification: 'artwork',
          shotVariant: 'wall',
          artwork: makeArtworkEntry({ title: 'Untitled Study' }),
        },
      ],
      settings: { jpegLongEdge: 2400 },
    };

    const plan = await planIngest(request, [makeCard('c1')]);
    expect(plan.operations).toHaveLength(1);
    const meta = plan.operations[0]?.metadata;
    expect(meta).toBeDefined();
    expect(meta!.artworks[0]?.creator).toBeNull();
    expect(meta!.credit).toBeNull();
    expect(meta!.copyright ?? '').not.toContain('TEKA');
  });

  it('strips TEKA from artwork.creator and falls back to photographer credit', async () => {
    const request: IngestRequest = {
      branch: 'studio',
      inputFolder: '/delivery',
      targetArchiveRoot: '/archive',
      studio: {
        year: '2025',
        photographer: 'Jan Foto',
        credit: '',
        artistName: 'TEKA',
        defaultMedium: 'oil on canvas',
        defaultCopyright: '',
      },
      batchDefaults: makeBatchDefaults({
        artistName: 'TEKA',
        creditTemplate: '© {artist}',
        defaultCopyright: '© {artist}, {year}',
      }),
      items: [
        {
          cardId: 'c2',
          classification: 'artwork',
          shotVariant: 'wall',
          artwork: makeArtworkEntry({
            title: 'Second Study',
            creator: 'TEKA',
            heightCm: 50,
            widthCm: 40,
            dimensionsRaw: '50 × 40 cm',
          }),
        },
      ],
      settings: { jpegLongEdge: 2400 },
    };

    const plan = await planIngest(request, [makeCard('c2')]);
    expect(plan.operations).toHaveLength(1);
    const meta = plan.operations[0]?.metadata;
    expect(meta).toBeDefined();
    expect(meta!.artworks[0]?.creator).toBeNull();
    expect(meta!.credit).toBe('© Jan Foto');
    expect(meta!.copyright ?? '').not.toContain('TEKA');
  });

  it('strips bare TEKA from explicit credit and artwork.copyright', async () => {
    const request: IngestRequest = {
      branch: 'studio',
      inputFolder: '/delivery',
      targetArchiveRoot: '/archive',
      studio: {
        year: '2025',
        photographer: '',
        credit: '',
        artistName: '',
        defaultMedium: 'oil on canvas',
        defaultCopyright: '',
      },
      items: [
        {
          cardId: 'c3',
          classification: 'artwork',
          shotVariant: 'wall',
          credit: 'TEKA',
          artwork: makeArtworkEntry({
            title: 'Third Study',
            heightCm: 50,
            widthCm: 40,
            dimensionsRaw: '50 × 40 cm',
            copyright: 'TEKA',
          }),
        },
      ],
      settings: { jpegLongEdge: 2400 },
    };

    const plan = await planIngest(request, [makeCard('c3')]);
    expect(plan.operations).toHaveLength(1);
    const meta = plan.operations[0]?.metadata;
    expect(meta).toBeDefined();
    expect(meta!.credit).toBeNull();
    expect(meta!.copyright).toBeNull();
  });

  it('strips TEKA from view cards and visibleArtworks creator/creators/credit/copyright', async () => {
    const request: IngestRequest = {
      branch: 'exhibition',
      inputFolder: '/delivery',
      targetArchiveRoot: '/archive',
      exhibition: {
        showKind: 'solo',
        showTitle: 'Autumn Show',
        year: '2025',
        venue: 'Iolas',
        city: 'Warszawa',
        country: 'Poland',
        curator: '',
        photographer: '',
        credit: '',
        creditTemplate: '© {artist}',
      },
      batchDefaults: makeBatchDefaults({
        captureType: 'exhibition',
        eventName: 'Autumn Show',
        artistName: 'TEKA',
        creditTemplate: '© {artist}',
        defaultCopyright: '© {artist}, {year}',
      }),
      items: [
        {
          cardId: 'v1',
          classification: 'view',
          viewKind: 'install',
          visibleArtworks: [
            makeArtworkEntry({
              title: 'Visible Work',
              creator: 'TEKA',
              creators: ['TEKA'],
              heightCm: 50,
              widthCm: 40,
              dimensionsRaw: '50 × 40 cm',
            }),
          ],
        },
      ],
      settings: { jpegLongEdge: 2400 },
    };

    const plan = await planIngest(request, [makeCard('v1')]);
    expect(plan.operations).toHaveLength(1);
    const meta = plan.operations[0]?.metadata;
    expect(meta).toBeDefined();
    expect(meta!.artworks[0]?.creator).toBeNull();
    expect(meta!.artworks[0]?.creators).toEqual([]);
    expect(meta!.credit).toBeNull();
    expect(meta!.copyright ?? '').not.toContain('TEKA');
  });

  it('preserves a real artistName in creator, credit, and copyright', async () => {
    const request: IngestRequest = {
      branch: 'studio',
      inputFolder: '/delivery',
      targetArchiveRoot: '/archive',
      studio: {
        year: '2025',
        photographer: '',
        credit: '',
        artistName: 'Katarzyna Kobro',
        defaultMedium: 'oil on canvas',
        defaultCopyright: '© {artist}, {year}',
      },
      batchDefaults: makeBatchDefaults({
        artistName: 'Katarzyna Kobro',
        creditTemplate: '© {artist}',
        defaultCopyright: '© {artist}, {year}',
      }),
      items: [
        {
          cardId: 'c4',
          classification: 'artwork',
          shotVariant: 'wall',
          artwork: makeArtworkEntry({
            title: 'Real Artist Work',
            heightCm: 60,
            widthCm: 40,
            dimensionsRaw: '60 × 40 cm',
          }),
        },
      ],
      settings: { jpegLongEdge: 2400 },
    };

    const plan = await planIngest(request, [makeCard('c4')]);
    expect(plan.operations).toHaveLength(1);
    const meta = plan.operations[0]?.metadata;
    expect(meta).toBeDefined();
    expect(meta!.artworks[0]?.creator).toBe('Katarzyna Kobro');
    expect(meta!.credit).toBe('© Katarzyna Kobro');
    expect(meta!.copyright).toBe('© Katarzyna Kobro, 2025');
  });
});
