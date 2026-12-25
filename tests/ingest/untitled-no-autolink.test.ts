import { describe, expect, it } from 'vitest';
import { planIngest } from '../../src/core/ingest/ingest-engine';
import type { IngestCard, IngestRequest } from '../../src/shared/types';
import type { ArtworkSummary } from '../../src/shared/types';

/**
 * D-104: the untitled word is a placeholder, not a title. Two title-less works in one delivery must never share an
 * inventory number because a matcher saw the same placeholder twice — the second one registers fresh, its own folder,
 * its own invNo. The owner's fuller untitled architecture is a deferred open issue; this is the guardrail.
 */
describe('Untitled works never auto-link onto each other', () => {
  const baseRequest: IngestRequest = {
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
    items: [],
    settings: { jpegLongEdge: 2400 },
  };

  function card(id: string): IngestCard {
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
          capturedAtIso: '2026-05-04',
        },
      ],
    };
  }

  function untitledItem(id: string): IngestRequest['items'][number] {
    return {
      cardId: id,
      classification: 'artwork',
      shotVariant: 'crop',
      artwork: {
        invNo: '',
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

  /** An existing artwork whose title is the bare untitled word — exactly what the first import leaves behind. */
  const existingUntitled: ArtworkSummary = {
    artworkInvNo: '2026.054',
    title: 'untitled',
    creator: 'Katarzyna Kobro',
    year: '2026',
    medium: 'oil on canvas',
    media: [],
    heightCm: 40,
    widthCm: 30,
    depthCm: null,
    dimensionsRaw: '40 × 30 cm',
    copyright: null,
    stackCount: 1,
    folderPathNfc: '/archive/2026/untitled-(2026-05-04)-01',
  };

  it('a second untitled work registers fresh instead of inheriting the first one', async () => {
    const plan = await planIngest(
      { ...baseRequest, items: [untitledItem('card-1'), untitledItem('card-2')] },
      [card('card-1'), card('card-2')],
      [existingUntitled],
      { now: () => '2026-07-10T09:00:00.000Z' },
    );

    const targets = plan.operations.map((op) => op.targetPath);
    const folders = new Set(
      targets
        .map((t) => t?.match(/untitled-\(2026-05-04\)-\d\d/)?.[0])
        .filter((f): f is string => Boolean(f)),
    );

    // Two works, two folders — the matcher never collapsed them onto one.
    expect(folders.size).toBe(2);
    expect([...folders].sort()).toEqual(['untitled-(2026-05-04)-01', 'untitled-(2026-05-04)-02']);
    // And nothing was filed under the existing artwork's number.
    expect(targets.join('\n')).not.toContain('2026.054');
  });
});
