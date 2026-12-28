import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  executeIngestPlan,
  planIngest,
  scanIncomingFolder,
} from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine, type RawTagRecord } from '../../src/core/metadata/exiftool-adapter';
import { parseDualLayerMetadata } from '../../src/core/metadata/reader';
import { buildDualLayerWritePlan } from '../../src/core/metadata/write-plan';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { IngestItemDecision, IngestRequest } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

/** An undecided field must not strip what a delivered file carries; a field decided blank must. */
describe('Embedded creator and rights through an import', () => {
  let engine: PersistentExifToolEngine;
  let root: string;
  let runs = 0;

  beforeAll(() => {
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
    root = createTempDir('teka-embedded-rights-');
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(root);
  });

  async function importTagged(
    photographer: string,
    copyright: string,
    decided: Pick<IngestItemDecision, 'photographer' | 'copyright'> = {},
  ): Promise<RawTagRecord> {
    const runDir = path.join(root, `run-${(runs += 1)}`);
    const deliveryDir = path.join(runDir, 'delivery');
    const archiveDir = path.join(runDir, 'archive');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    const blank = path.join(runDir, 'blank.jpg');
    fs.writeFileSync(blank, await makeJpegBuffer(1200, 900));
    await engine.writeMetadataToStaging(blank, path.join(deliveryDir, 'shot.jpg'), [
      '-XMP-dc:Creator=Delivered Photographer',
      '-IPTC:By-line=Delivered Photographer',
      '-XMP-dc:Rights=Delivered Notice',
      '-IPTC:CopyrightNotice=Delivered Notice',
    ]);

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(runDir, 'cache'),
    });
    const cards = await scanIncomingFolder(deliveryDir, platform);
    expect(cards).toHaveLength(1);
    const request: IngestRequest = {
      branch: 'studio',
      inputFolder: deliveryDir,
      targetArchiveRoot: archiveDir,
      studio: {
        year: '2026',
        photographer,
        credit: '',
        artistName: 'Marcel Broodthaers',
        defaultMedium: '',
        defaultCopyright: copyright,
      },
      items: [
        {
          cardId: cards[0].cardId,
          classification: 'artwork',
          shotVariant: 'crop',
          ...decided,
          artwork: {
            invNo: 'TK-26-RGHT',
            title: 'Moules rouges',
            creator: 'Marcel Broodthaers',
            year: '1965',
            medium: null,
            heightCm: 40,
            widthCm: 30,
            depthCm: null,
            dimensionsRaw: '40 × 30 cm',
            copyright: null,
          },
        },
      ],
    };
    const plan = await planIngest(request, cards);
    const op = plan.operations.find((candidate) => candidate.action === 'embed_and_copy');
    if (!op) throw new Error('The import planned no embedded copy.');
    await executeIngestPlan(plan, {
      platform,
      exiftool: engine,
      stagingRootDir: path.join(runDir, 'cache', 'staging'),
    });
    return engine.readRawTags(op.targetPath);
  }

  it('removes them when the shot itself says blank', async () => {
    const raw = await importTagged('Batch Photographer', 'Batch Notice', {
      photographer: '',
      copyright: '',
    });
    expect(raw['XMP-dc:Creator']).toBeUndefined();
    expect(raw['IPTC:By-line']).toBeUndefined();
    expect(raw['XMP-dc:Rights']).toBeUndefined();
    expect(raw['IPTC:CopyrightNotice']).toBeUndefined();
  });

  it('keeps the delivered values when nobody decided the fields', async () => {
    const raw = await importTagged('', '');
    expect([raw['XMP-dc:Creator']].flat()).toEqual(['Delivered Photographer']);
    expect(raw['IPTC:By-line']).toBe('Delivered Photographer');
    expect(raw['XMP-dc:Rights']).toBe('Delivered Notice');
    expect(raw['IPTC:CopyrightNotice']).toBe('Delivered Notice');
  });

  it('replaces them when the fields are typed', async () => {
    const raw = await importTagged('Typed Photographer', 'Typed Notice');
    expect([raw['XMP-dc:Creator']].flat()).toEqual(['Typed Photographer']);
    expect(raw['IPTC:By-line']).toBe('Typed Photographer');
    expect(raw['XMP-dc:Rights']).toBe('Typed Notice');
    expect(raw['IPTC:CopyrightNotice']).toBe('Typed Notice');
  });

  it('keeps pre-existing destinations through import and a subsequent save', async () => {
    const runDir = path.join(root, `run-${(runs += 1)}`);
    const deliveryDir = path.join(runDir, 'delivery');
    const archiveDir = path.join(runDir, 'archive');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    const blank = path.join(runDir, 'blank.jpg');
    fs.writeFileSync(blank, await makeJpegBuffer(1200, 900));
    await engine.writeMetadataToStaging(blank, path.join(deliveryDir, 'shot.jpg'), [
      '-XMP-teka:Destinations=',
      '-XMP-teka:Destinations+=website',
      '-XMP-teka:Destinations+=press',
    ]);

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(runDir, 'cache'),
    });
    const cards = await scanIncomingFolder(deliveryDir, platform);
    expect(cards).toHaveLength(1);
    const request: IngestRequest = {
      branch: 'studio',
      inputFolder: deliveryDir,
      targetArchiveRoot: archiveDir,
      studio: {
        year: '2026',
        photographer: '',
        credit: '',
        artistName: 'Marcel Broodthaers',
        defaultMedium: '',
        defaultCopyright: '',
      },
      items: [
        {
          cardId: cards[0].cardId,
          classification: 'artwork',
          shotVariant: 'crop',
          destinations: [],
          artwork: {
            invNo: 'TK-26-DEST',
            title: 'Moules rouges',
            creator: 'Marcel Broodthaers',
            year: '1965',
            medium: null,
            heightCm: 40,
            widthCm: 30,
            depthCm: null,
            dimensionsRaw: '40 × 30 cm',
            copyright: null,
          },
        },
      ],
    };
    const plan = await planIngest(request, cards);
    const op = plan.operations.find((candidate) => candidate.action === 'embed_and_copy');
    if (!op) throw new Error('The import planned no embedded copy.');
    await executeIngestPlan(plan, {
      platform,
      exiftool: engine,
      stagingRootDir: path.join(runDir, 'cache', 'staging'),
    });

    const afterImport = await engine.readRawTags(op.targetPath);
    expect([afterImport['XMP-teka:Destinations']].flat()).toEqual(['website', 'press']);

    const parsed = parseDualLayerMetadata(afterImport);
    expect(parsed.destinations).toEqual(['website', 'press']);
    const savePlan = buildDualLayerWritePlan({ ...parsed, shotNote: 'Saved note' });
    const savedPath = path.join(runDir, 'saved.jpg');
    await engine.writeMetadataToStaging(
      op.targetPath,
      savedPath,
      savePlan.args,
      savePlan.jsonPayload,
    );
    const afterSave = await engine.readRawTags(savedPath);
    expect([afterSave['XMP-teka:Destinations']].flat()).toEqual(['website', 'press']);
  });
});
