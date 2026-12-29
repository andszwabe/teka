import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  deriveArtworkTitleFromBaseName,
  executeIngestPlan,
  planIngest,
  scanIncomingFolder,
} from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { ArtworkObjectEntry, IngestRequest } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

/**
 * Metadata is optional at ingest time. A card without a work entry, without dimensions, or without a
 * title must still produce a valid plan — with warnings — so the artist can commit now and finish the
 * details later in the Describe stage.
 */
describe('Forgiving ingest metadata', () => {
  let tmpRoot = '';
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-forgiving-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  function baseRequest(deliveryDir: string, archiveDir: string, items: IngestRequest['items']): IngestRequest {
    return {
      branch: 'exhibition',
      inputFolder: deliveryDir,
      targetArchiveRoot: archiveDir,
      exhibition: {
        showKind: 'solo',
        year: '2026',
        showTitle: 'Repassage',
        venue: 'Galeria Repassage',
        city: 'Warszawa',
        country: 'Polska',
        curator: [],
        photographer: 'Jan Kowalski',
        credit: 'Fot. Jan Kowalski',
      },
      items,
    };
  }

  async function buildDelivery(name: string): Promise<{ deliveryDir: string; archiveDir: string; platform: ReturnType<typeof createDefaultPlatformAdapter> }> {
    const deliveryDir = path.join(tmpRoot, `${name}-delivery`);
    const archiveDir = path.join(tmpRoot, `${name}-archive`);
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(
      path.join(deliveryDir, '2026_09_22 Repassaga ABC1595.jpg'),
      await makeJpegBuffer(1200, 900, { r: 40, g: 90, b: 140 }),
    );
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, `${name}-cache`),
    });
    return { deliveryDir, archiveDir, platform };
  }

  it('derives a readable title from a photographer filename', () => {
    expect(deriveArtworkTitleFromBaseName('2026_09_22 Repassaga ABC1595')).toBe('Repassaga ABC1595');
    expect(deriveArtworkTitleFromBaseName('2026-09-22 Repassage ABC _XYZ7028')).toBe('Repassage ABC XYZ7028');
    expect(deriveArtworkTitleFromBaseName('Światło_nad_wodą')).toBe('Światło nad wodą');
    expect(deriveArtworkTitleFromBaseName('')).toBe('Untitled');
  });

  it('plans and commits a card with NO artwork entry, warning instead of blocking', async () => {
    const { deliveryDir, archiveDir, platform } = await buildDelivery('no-artwork');
    const cards = await scanIncomingFolder(deliveryDir, platform);
    expect(cards).toHaveLength(1);

    const plan = await planIngest(
      baseRequest(deliveryDir, archiveDir, [
        {
          cardId: cards[0].cardId,
          classification: 'artwork',
          shotVariant: 'wall',
          destinations: ['website'],
        },
      ]),
      cards,
    );

    expect(plan.validation.valid).toBe(true);
    expect(plan.operations).toHaveLength(1);
    expect(plan.warnings ?? []).toEqual(
      expect.arrayContaining([expect.stringMatching(/without dimensions/i)]),
    );
    // A card with no title is named by the untitled scheme, not by the camera filename: `2026_09_22
    // Repassaga ABC1595.jpg` is a delivery artefact, not the name of the work.
    const rel = plan.operations[0].relativeTargetNfc;
    expect(rel).not.toMatch(/undefined|NaN/);
    expect(rel).toMatch(/untitled-\(\d{4}-\d{2}-\d{2}\)-01/);
    expect(rel).not.toMatch(/Repassaga-ABC1595/i);
    expect(rel).not.toMatch(/\d+x\d+cm/);

    const result = await executeIngestPlan(plan, {
      platform,
      exiftool: engine,
      stagingRootDir: path.join(tmpRoot, 'no-artwork-cache', 'staging'),
    });
    expect(result.filesWritten).toBe(1);
  }, 60_000);

  it('warns about missing dimensions but keeps them when supplied, and clears the warning afterwards', async () => {
    const { deliveryDir, archiveDir, platform } = await buildDelivery('dims');
    const cards = await scanIncomingFolder(deliveryDir, platform);

    const incomplete: ArtworkObjectEntry = {
      invNo: '',
      title: 'Bez wymiarów',
      creator: 'Katarzyna Kobro',
      year: '2026',
      medium: 'Olej na płótnie',
      heightCm: null,
      widthCm: null,
      depthCm: null,
      dimensionsRaw: null,
      copyright: null,
    };

    const planA = await planIngest(
      baseRequest(deliveryDir, archiveDir, [
        { cardId: cards[0].cardId, classification: 'artwork', artwork: incomplete },
      ]),
      cards,
    );
    expect(planA.validation.valid).toBe(true);
    expect(planA.warnings?.some((w) => /without dimensions/i.test(w))).toBe(true);
    expect(planA.operations[0].relativeTargetNfc).toMatch(/bez-wymiarow\//);

    const complete: ArtworkObjectEntry = { ...incomplete, heightCm: 100, widthCm: 120 };
    const planB = await planIngest(
      baseRequest(deliveryDir, archiveDir, [
        { cardId: cards[0].cardId, classification: 'artwork', artwork: complete },
      ]),
      cards,
    );
    expect(planB.validation.valid).toBe(true);
    expect(planB.warnings ?? []).toHaveLength(0);
    expect(planB.operations[0].relativeTargetNfc).toMatch(/bez-wymiarow_100x120cm\//);
  }, 60_000);
});
