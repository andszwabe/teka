import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { exportInventoryCsv } from '../../src/core/export/exporter';
import { executeIngestPlan, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { createDefaultBatchDefaults, createInitialCardDraft } from '../../src/shared/ingest-draft';
import {
  mergeMediumParts,
  parseMediumInput,
  parseMediumParts,
  renderMediumParts,
} from '../../src/shared/medium-parts';
import { getMissingRequiredFieldsForDraft } from '../../src/shared/required-fields';
import { depthFieldIsOptionalHint } from '../../src/shared/vocabularies';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('Medium as composable segments, depth always present, profile defaults, and CSV', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-vocab-media-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('keeps depth present and editable for a painting, and never makes it required', () => {
    // The depth field is never hidden by artwork type; a flat type only shows the quiet `optional` hint.
    expect(depthFieldIsOptionalHint([])).toBe(true);
    expect(depthFieldIsOptionalHint(['painting'])).toBe(true);
    expect(depthFieldIsOptionalHint(['painting', 'work_on_paper'])).toBe(true);
    expect(depthFieldIsOptionalHint(['sculpture'])).toBe(false);

    // A painting is not required to carry depth unless `requiredFields` explicitly asks for it.
    const draft = {
      ...createInitialCardDraft({
        captureType: 'studio',
        photographer: '',
        eventName: '',
        credit: '',
        year: '2026',
        defaultMedia: [],
      }),
      classification: 'artwork' as const,
      workTitle: 'Obraz',
      artworkTypes: ['painting'],
      heightStr: '40',
      widthStr: '30',
      depthStr: '',
    };
    expect(
      getMissingRequiredFieldsForDraft(draft, ['title', 'dimensions', 'medium']),
    ).not.toContain('depth');
    expect(getMissingRequiredFieldsForDraft(draft, ['depth'])).toContain('depth');
  });

  it('accepts material and support from both spellings and renders `oil, charcoal on canvas`', () => {
    expect(parseMediumInput('canvas')).toEqual([{ role: 'support', text: 'canvas' }]);
    expect(parseMediumInput('on canvas')).toEqual([{ role: 'support', text: 'canvas' }]);
    expect(parseMediumInput('charcoal')).toEqual([{ role: 'material', text: 'charcoal' }]);
    expect(
      renderMediumParts(
        mergeMediumParts([
          ...parseMediumInput('oil'),
          ...parseMediumInput('charcoal'),
          ...parseMediumInput('on canvas'),
        ]),
      ),
    ).toBe('oil, charcoal on canvas');

    // `oil on canvas` in one input yields both segments.
    expect(parseMediumInput('oil on canvas')).toEqual([
      { role: 'material', text: 'oil' },
      { role: 'support', text: 'canvas' },
    ]);
  });

  it('splits a legacy single medium into material + support but keeps a free-form string whole', () => {
    expect(parseMediumParts('Oil on canvas')).toEqual([
      { role: 'material', text: 'oil' },
      { role: 'support', text: 'canvas' },
    ]);
    expect(parseMediumParts('Archival pigment print')).toEqual([
      { role: 'material', text: 'Archival pigment print' },
    ]);
    expect(parseMediumParts('Olej na płótnie')).toEqual([
      { role: 'material', text: 'Olej na płótnie' },
    ]);
  });

  it('persists composable medium segments through files -> EXIF -> SQLite and prints the rendered string in captions.csv', async () => {
    const deliveryDir = path.join(tmpRoot, 'delivery');
    const archiveDir = path.join(tmpRoot, 'archive');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const stagingDir = path.join(tmpRoot, 'staging');
    const exportDir = path.join(archiveDir, '_exports');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    fs.writeFileSync(path.join(deliveryDir, 'IMG_01.jpg'), await makeJpegBuffer(300, 200));
    fs.writeFileSync(path.join(deliveryDir, 'IMG_02.jpg'), await makeJpegBuffer(300, 200));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      const savedProfile = svc.saveArtistProfile({
        artistName: 'Katarzyna Kobro',
        defaultMedium: 'oil, acrylic on canvas',
        defaultMedia: ['oil, acrylic on canvas'],
        defaultMediumParts: [
          { role: 'material', text: 'oil' },
          { role: 'material', text: 'acrylic' },
          { role: 'support', text: 'canvas' },
        ],
        defaultTypes: ['painting'],
        defaultCopyright: '© Katarzyna Kobro',
        defaultCity: 'Warszawa',
        defaultCountry: 'Polska',
      });
      expect(savedProfile.defaultMedium).toBe('oil, acrylic on canvas');
      expect(savedProfile.defaultMedia).toEqual(['oil, acrylic on canvas']);
      expect(savedProfile.defaultMediumParts).toEqual([
        { role: 'material', text: 'oil' },
        { role: 'material', text: 'acrylic' },
        { role: 'support', text: 'canvas' },
      ]);
      expect(savedProfile.defaultTypes).toEqual(['painting']);

      const batchDefaults = createDefaultBatchDefaults(svc.getArtistProfile());
      expect(batchDefaults.defaultMediumParts).toEqual(savedProfile.defaultMediumParts);

      await svc.openArchive(archiveDir);
      const cards = await scanIncomingFolder(deliveryDir, platform);
      expect(cards).toHaveLength(2);

      // Card 0: two materials + one support, a flat type, and a real depth on a painting.
      // Card 1: a legacy single medium string, which must split into material + support.
      const planHandle = await svc.planIngest({
        branch: 'studio',
        inputFolder: deliveryDir,
        targetArchiveRoot: archiveDir,
        batchDefaults,
        items: [
          {
            cardId: cards[0].cardId,
            classification: 'artwork',
            shotVariant: 'crop',
            destinations: ['website'],
            artwork: {
              invNo: 'TK-26-MED01',
              title: 'Dwie techniki',
              creator: 'Katarzyna Kobro',
              year: '2026',
              medium: null,
              mediumParts: [
                { role: 'material', text: 'oil' },
                { role: 'material', text: 'charcoal' },
                { role: 'support', text: 'canvas' },
              ],
              artworkType: 'painting',
              artworkTypes: ['painting'],
              heightCm: 100,
              widthCm: 120,
              depthCm: 5,
              dimensionsRaw: null,
              copyright: null,
            },
          },
          {
            cardId: cards[1].cardId,
            classification: 'artwork',
            shotVariant: 'crop',
            destinations: ['website'],
            artwork: {
              invNo: 'TK-26-MED02',
              title: 'Legacy medium',
              creator: 'Katarzyna Kobro',
              year: '2026',
              medium: 'Oil on canvas',
              artworkType: 'painting',
              artworkTypes: ['painting'],
              heightCm: 40,
              widthCm: 30,
              depthCm: null,
              dimensionsRaw: null,
              copyright: null,
            },
          },
        ],
      });
      const plan = svc.getPendingIngestPlan(planHandle.planId);
      if (!plan) throw new Error('pending ingest plan evicted');
      expect(plan.validation.valid).toBe(true);
      await executeIngestPlan(plan, { platform, exiftool: engine, stagingRootDir: stagingDir });

      // Cold reopen from SQLite + EXIF rescan
      await svc.closeArchive();
      await svc.openArchive(archiveDir);

      const works = svc.listArtworks();
      const flatWork = works.find((w) => w.artworkInvNo === 'TK-26-MED01')!;
      expect(flatWork.medium).toBe('oil, charcoal on canvas');
      expect(flatWork.media).toEqual(['oil, charcoal on canvas']);
      expect(flatWork.mediumParts).toEqual([
        { role: 'material', text: 'oil' },
        { role: 'material', text: 'charcoal' },
        { role: 'support', text: 'canvas' },
      ]);
      expect(flatWork.artworkType).toBe('painting');
      expect(flatWork.artworkTypes).toEqual(['painting']);
      // Depth on a painting persists like any other value; formatting follows `40 × 30 × 120 cm`.
      expect(flatWork.depthCm).toBe(5);
      expect(flatWork.dimensionsRaw).toBe('100 × 120 × 5 cm');

      const legacyWork = works.find((w) => w.artworkInvNo === 'TK-26-MED02')!;
      expect(legacyWork.medium).toBe('oil on canvas');
      expect(legacyWork.mediumParts).toEqual([
        { role: 'material', text: 'oil' },
        { role: 'support', text: 'canvas' },
      ]);

      // Export pack captions.csv & inventory CSV both print the rendered medium string
      const packRes = await svc.exportPack('website', null, exportDir, false);
      const captionsCsv = fs.readFileSync(path.join(packRes.outputPath, 'captions.csv'), 'utf8');
      expect(captionsCsv).toContain('oil, charcoal on canvas');

      const invCsvPath = path.join(exportDir, 'inventory.csv');
      await exportInventoryCsv(svc.listStacks({}), invCsvPath);
      const invCsv = fs.readFileSync(invCsvPath, 'utf8');
      expect(invCsv).toContain('oil, charcoal on canvas');
    } finally {
      await svc.close();
    }
  }, 60_000);
});
