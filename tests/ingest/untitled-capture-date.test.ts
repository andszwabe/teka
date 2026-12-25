import { describe, expect, it } from 'vitest';
import { planIngest } from '../../src/core/ingest/ingest-engine';
import { generateArtworkInvNo } from '../../src/core/metadata/write-plan';
import type { IngestCard, IngestRequest } from '../../src/shared/types';

/**
 * D-99: the date inside an untitled name is the day the work was photographed, not the day it was imported. A work shot
 * on 4 May and imported on 10 July is `untitled-(2026-05-04)-01`, and when nothing carries a capture date the import date
 * is the fallback rather than no date at all.
 */
describe('Untitled naming uses the capture date', () => {
  function cardWith(capturedAtIso: string | null): IngestCard {
    return {
      cardId: 'card-1',
      baseName: 'DSC01234',
      previewFsPath: '/delivery/DSC01234.jpg',
      hasJpeg: true,
      hasDerivative: false,
      hasMaster: false,
      hasRaw: false,
      seq: null,
      seriesTemplate: 'DSC01234',
      flags: [],
      files: [
        {
          rawFsPath: '/delivery/DSC01234.jpg',
          fileNameNfc: 'DSC01234.jpg',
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
          capturedAtIso,
        },
      ],
    };
  }

  function request(items: IngestRequest['items']): IngestRequest {
    return {
      branch: 'studio',
      inputFolder: '/delivery',
      targetArchiveRoot: '/archive',
      studio: {
        year: '2026',
        photographer: 'Marta Nowak',
        credit: '',
        artistName: 'Katarzyna Kobro',
        defaultMedium: 'oil on canvas',
        defaultCopyright: '',
      },
      items,
      settings: { jpegLongEdge: 2400 },
    };
  }

  function untitledItem(): IngestRequest['items'][number] {
    return {
      cardId: 'card-1',
      classification: 'artwork',
      shotVariant: 'crop',
      artwork: {
        invNo: generateArtworkInvNo('2026'),
        title: '',
        creator: 'Katarzyna Kobro',
        year: '2026',
        medium: 'oil on canvas',
        heightCm: 40,
        widthCm: 30,
        depthCm: null,
        dimensionsRaw: '40 × 30 cm',
        copyright: null,
      },
    };
  }

  it('names the work after the day it was shot, not the day of the import', async () => {
    const plan = await planIngest(request([untitledItem()]), [cardWith('2026-05-04')], [], {
      now: () => '2026-07-10T09:00:00.000Z',
    });
    const targets = plan.operations.map((op) => op.targetPath).join('\n');
    expect(targets).toContain('untitled-(2026-05-04)-01');
    expect(targets).not.toContain('untitled-(2026-07-10)');
  });

  it('falls back to the import date when no file carries a capture date', async () => {
    const plan = await planIngest(request([untitledItem()]), [cardWith(null)], [], {
      now: () => '2026-07-10T09:00:00.000Z',
    });
    const targets = plan.operations.map((op) => op.targetPath).join('\n');
    expect(targets).toContain('untitled-(2026-07-10)-01');
  });

  it('keeps the counter present from 01', async () => {
    const plan = await planIngest(request([untitledItem()]), [cardWith('2026-05-04')], [], {
      now: () => '2026-07-10T09:00:00.000Z',
    });
    const folder = plan.operations[0]?.targetPath ?? '';
    expect(folder).toMatch(/untitled-\(2026-05-04\)-01/);
  });
});
