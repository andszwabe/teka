import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { executeIngestPlan, planIngest, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { parseDualLayerMetadata } from '../../src/core/metadata/reader';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { generateArtworkInvNo } from '../../src/core/metadata/write-plan';
import type { IngestRequest } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

/**
 * D-102: the embedded title is a label too. Renaming an artwork rewrites `dc:Title` (and its IPTC mirror, through the same
 * dual-layer write plan every other metadata write uses) in the files of the work — and the work's inventory number is what
 * identifies it, so the rewrite cannot depend on the folder name it is leaving.
 */
describe('Renaming an artwork rewrites the embedded title', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;
  let archiveDir: string;
  let folder: string;

  beforeAll(async () => {
    tmpRoot = createTempDir('teka-rename-titles-');
    archiveDir = path.join(tmpRoot, 'vault');
    const deliveryDir = path.join(tmpRoot, 'delivery');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(deliveryDir, 'obraz_01.jpg'), await makeJpegBuffer(400, 300));

    engine = new PersistentExifToolEngine({ maxWorkers: 2 });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache'),
    });
    const cards = await scanIncomingFolder(deliveryDir, platform);
    const request: IngestRequest = {
      branch: 'studio',
      inputFolder: deliveryDir,
      targetArchiveRoot: archiveDir,
      studio: {
        year: '2026',
        photographer: 'Marta Nowak',
        credit: '',
        artistName: 'Katarzyna Kobro',
        defaultMedium: 'oil on canvas',
        defaultCopyright: '',
      },
      items: [
        {
          cardId: cards[0].cardId,
          classification: 'artwork',
          shotVariant: 'crop',
          artwork: {
            invNo: generateArtworkInvNo('2026'),
            title: 'Nowy obraz',
            creator: 'Katarzyna Kobro',
            year: '2026',
            medium: 'oil on canvas',
            heightCm: 40,
            widthCm: 30,
            depthCm: null,
            dimensionsRaw: '40 × 30 cm',
            copyright: null,
          },
        },
      ],
      settings: { jpegLongEdge: 2400 },
    };

    const plan = await planIngest(request, cards);
    await executeIngestPlan(plan, {
      platform,
      exiftool: engine,
      stagingRootDir: path.join(tmpRoot, 'staging'),
    });

    const yearDir = path.join(archiveDir, '2026');
    folder = path.join(yearDir, fs.readdirSync(yearDir).find((n) => n.startsWith('nowy-obraz'))!);
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('writes the new title into every file, and keeps the inventory number', async () => {
    const service = new ArchiveService(
      createDefaultPlatformAdapter({ cacheBaseDirOverride: path.join(tmpRoot, 'cache') }),
      engine,
    );
    await service.openArchive(archiveDir);

    const firstImage = (dir: string): string => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          try {
            return firstImage(full);
          } catch {
            continue;
          }
        }
        if (/\.(jpe?g|tiff?)$/i.test(entry.name)) return full;
      }
      throw new Error(`no image under ${dir}`);
    };

    const before = await engine.readRawTags(firstImage(folder));
    const invNo = parseDualLayerMetadata(before).artworks[0]?.invNo;
    expect(invNo).toBeTruthy();

    await service.renameArtwork({ artworkInvNo: invNo, folderPath: folder }, 'Ciche ogrody');

    const renamed = path.join(archiveDir, '2026', 'ciche-ogrody_40x30cm');
    expect(fs.existsSync(renamed)).toBe(true);

    const after = parseDualLayerMetadata(await engine.readRawTags(firstImage(renamed)));
    expect(after.artworks[0]?.title).toBe('Ciche ogrody');
    // Identity is not a label: the inventory number cannot move with the name.
    expect(after.artworks[0]?.invNo).toBe(invNo);

    await service.close();
  }, 60_000);
});
