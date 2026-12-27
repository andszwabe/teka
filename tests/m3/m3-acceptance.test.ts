import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import {
  executeIngestPlan,
  planIngest,
  scanIncomingFolder,
} from '../../src/core/ingest/ingest-engine';
import { generateArtworkInvNo, parseDualLayerMetadata } from '../../src/core/metadata/dual-layer';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { ArtworkObjectEntry, IngestRequest } from '../../src/shared/types';
import {
  cleanupTempDir,
  createTempDir,
  makePlateJpegBuffer,
  makePlateTiffBuffer,
  makeSyntheticCr3Buffer,
} from '../fixtures/helpers';

function snapshotDirectoryHashes(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  function walk(curr: string): void {
    for (const entry of fs.readdirSync(curr, { withFileTypes: true })) {
      const full = path.join(curr, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(dir, full).replace(/\\/g, '/');
        out[rel] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      }
    }
  }
  walk(dir);
  return out;
}

function listAllRelativeFiles(dir: string): string[] {
  const out: string[] = [];
  function walk(curr: string): void {
    if (!fs.existsSync(curr)) return;
    for (const entry of fs.readdirSync(curr, { withFileTypes: true })) {
      const full = path.join(curr, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(path.relative(dir, full).replace(/\\/g, '/'));
    }
  }
  walk(dir);
  return out.sort();
}

describe('Milestone 3 Acceptance Criteria — Guided Ingest (Branch A & B)', () => {
  let rootTmp: string;
  let archiveDir: string;
  let cacheDir: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    rootTmp = createTempDir('teka-m3-');
    archiveDir = path.join(rootTmp, 'archive');
    cacheDir = path.join(rootTmp, 'os-cache');
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(rootTmp);
  });

  it('Branch A (Exhibition): ingests messy photographer folder with Polish titles, group-show exclusions, TIFF+JPEG pairs, and texts while leaving input untouched', async () => {
    const incomingDir = path.join(rootTmp, 'wetransfer-repassage-drop');
    fs.mkdirSync(incomingDir, { recursive: true });

    // Same plate at two sizes: the JPEG is the share copy and content-verifies against the TIFF.
    const jpgBuf = await makePlateJpegBuffer(120, 90, 3);
    const tifBuf = await makePlateTiffBuffer(240, 180, 3);

    // Messy photographer delivery:
    // 1) Artwork shot delivered as TIFF + JPEG pair
    fs.writeFileSync(path.join(incomingDir, 'DSC_0101.TIF'), tifBuf);
    fs.writeFileSync(path.join(incomingDir, 'DSC_0101.JPG'), jpgBuf);
    // 2) Second detail shot of the SAME artwork (JPEG only)
    fs.writeFileSync(path.join(incomingDir, 'DSC_0102.jpg'), jpgBuf);
    // 3) Exhibition installation view (TIFF + JPEG pair)
    fs.writeFileSync(path.join(incomingDir, 'DSC_0201.tif'), tifBuf);
    fs.writeFileSync(path.join(incomingDir, 'DSC_0201.jpg'), jpgBuf);
    // 4) Other artist's work in group show -> Excluded
    fs.writeFileSync(path.join(incomingDir, 'DSC_0999_other_artist.jpg'), jpgBuf);

    const inputBefore = snapshotDirectoryHashes(incomingDir);
    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });

    const cards = await scanIncomingFolder(incomingDir, platform);
    expect(cards.length).toBe(4);
    expect(cards.find((c) => c.baseName === 'DSC_0101')?.files.length).toBe(2);

    const work1: ArtworkObjectEntry = {
      invNo: generateArtworkInvNo('2026'),
      title: 'Światło nad wodą',
      creator: 'Katarzyna Kobro',
      year: '2026',
      medium: 'Olej na płótnie',
      heightCm: 100,
      widthCm: 120,
      depthCm: null,
      dimensionsRaw: '100 × 120 cm',
      copyright: '© Katarzyna Kobro',
    };

    const request: IngestRequest = {
      branch: 'exhibition',
      inputFolder: incomingDir,
      targetArchiveRoot: archiveDir,
      exhibition: {
        showKind: 'group',
        year: '2026',
        showTitle: 'Ciche ogrody w Łodzi',
        venue: 'Galeria Repassage',
        city: 'Warszawa',
        country: 'Polska',
        curator: ['Małgorzata Żebrowska'],
        photographer: 'Ugo Mulas',
        credit: 'Fot. Ugo Mulas',
        exhibitionText: 'Tekst wystawy o świetle, kolorze i przestrzeni galerii.',
        exhibitionTextAuthor: ['Małgorzata Żebrowska'],
        pressRelease: 'Informacja prasowa — Galeria Repassage zaprasza na wystawę.',
        pressReleaseAuthor: 'Biuro Prasowe Repassage',
        textFormat: 'md',
      },
      items: [
        {
          cardId: cards.find((c) => c.baseName === 'DSC_0101')!.cardId,
          classification: 'artwork',
          artwork: work1,
          shotVariant: 'crop',
          destinations: ['website'],
        },
        {
          cardId: cards.find((c) => c.baseName === 'DSC_0102')!.cardId,
          classification: 'artwork',
          artwork: work1,
          shotVariant: 'detail',
          destinations: ['instagram'],
        },
        {
          cardId: cards.find((c) => c.baseName === 'DSC_0201')!.cardId,
          classification: 'view',
          viewKind: 'install',
          visibleArtworks: [work1],
          destinations: ['press'],
        },
        {
          cardId: cards.find((c) => c.seq === 999)!.cardId,
          classification: 'exclude',
        },
      ],
    };

    const plan = await planIngest(request, cards);
    expect(plan.validation.valid).toBe(true);
    expect(plan.excludedCount).toBe(1);

    await executeIngestPlan(plan, {
      platform,
      exiftool: engine,
      stagingRootDir: path.join(cacheDir, 'staging'),
    });

    const archiveFiles = listAllRelativeFiles(archiveDir);
    // Sorted as a file browser sorts: the tier words now order master before web, where `_S` used to come first.
    expect(archiveFiles).toEqual([
      '2026/26_galeria-repassage_ciche-ogrody-w-lodzi/26_ciche-ogrody-w-lodzi_install_01_master.tif',
      '2026/26_galeria-repassage_ciche-ogrody-w-lodzi/26_ciche-ogrody-w-lodzi_install_01_web.jpg',
      '2026/26_galeria-repassage_ciche-ogrody-w-lodzi/texts/exhibition-text.md',
      '2026/26_galeria-repassage_ciche-ogrody-w-lodzi/texts/press-release.md',
      '2026/swiatlo-nad-woda_100x120cm/swiatlo-nad-woda_100x120cm_master/swiatlo-nad-woda_100x120cm_master_crop.tif',
      '2026/swiatlo-nad-woda_100x120cm/swiatlo-nad-woda_100x120cm_master/swiatlo-nad-woda_100x120cm_master_detail.jpg',
      '2026/swiatlo-nad-woda_100x120cm/swiatlo-nad-woda_100x120cm_web_crop.jpg',
    ]);

    // Zero sidecars on Masters/JPEGs
    expect(archiveFiles.some((f) => f.endsWith('.xmp'))).toBe(false);

    // Exhibition text has author header & UTF-8 content
    const exText = fs.readFileSync(
      path.join(archiveDir, '2026/26_galeria-repassage_ciche-ogrody-w-lodzi/texts/exhibition-text.md'),
      'utf8',
    );
    expect(exText).toContain('Author: Małgorzata Żebrowska');
    expect(exText).toContain('Ciche ogrody w Łodzi');

    // Verify embedded XMP links artwork to exhibition via Iptc4xmpExt:Event
    const artworkTags = await engine.readRawTags(
      path.join(
        archiveDir,
        '2026/swiatlo-nad-woda_100x120cm/swiatlo-nad-woda_100x120cm_master/swiatlo-nad-woda_100x120cm_master_crop.tif',
      ),
    );
    const artworkMeta = parseDualLayerMetadata(artworkTags);
    expect(artworkMeta.eventTitle).toBe('Ciche ogrody w Łodzi');
    expect(artworkMeta.artworks[0].invNo).toBe(work1.invNo);
    expect(artworkMeta.artworks[0].title).toBe('Światło nad wodą');

    // Verify input photographer folder is 100% UNTOUCHED
    const inputAfter = snapshotDirectoryHashes(incomingDir);
    expect(inputAfter).toEqual(inputBefore);
  });

  it('Branch B (Studio): merges new variants & RAWs into existing YYYY/<title>_<dims>/ without filename collisions or touching input', async () => {
    const studioDrop = path.join(rootTmp, 'studio-shoot-nov');
    fs.mkdirSync(studioDrop, { recursive: true });

    const jpgBuf = await makePlateJpegBuffer(100, 80, 5);
    const tifBuf = await makePlateTiffBuffer(200, 160, 5);
    const cr3Buf = await makeSyntheticCr3Buffer(200, 160);

    // Another crop shot of the SAME painting (collides with existing _crop.tif/.jpg -> must auto-sequence!)
    // Plus a self-shot RAW that must route into _raw/ untouched!
    fs.writeFileSync(path.join(studioDrop, 'IMG_7701.tif'), tifBuf);
    fs.writeFileSync(path.join(studioDrop, 'IMG_7701.jpg'), jpgBuf);
    fs.writeFileSync(path.join(studioDrop, 'IMG_7701.cr3'), cr3Buf);

    const inputBefore = snapshotDirectoryHashes(studioDrop);
    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const cards = await scanIncomingFolder(studioDrop, platform);
    expect(cards.length).toBe(1);
    expect(cards[0].files.length).toBe(3);

    const request: IngestRequest = {
      branch: 'studio',
      inputFolder: studioDrop,
      targetArchiveRoot: archiveDir,
      studio: {
        year: '2026',
        photographer: 'Katarzyna Kobro',
        credit: 'Fot. Katarzyna Kobro',
        artistName: 'Katarzyna Kobro',
        defaultMedium: 'Olej na płótnie',
        defaultCopyright: '© Katarzyna Kobro',
      },
      items: [
        {
          cardId: cards[0].cardId,
          classification: 'artwork',
          artwork: {
            invNo: generateArtworkInvNo('2026'),
            title: 'Światło nad wodą',
            creator: 'Katarzyna Kobro',
            year: '2026',
            medium: 'Olej na płótnie',
            heightCm: 100,
            widthCm: 120,
            depthCm: null,
            dimensionsRaw: '100 × 120 cm',
            copyright: '© Katarzyna Kobro',
          },
          shotVariant: 'crop',
          destinations: ['website'],
        },
      ],
    };

    const plan = await planIngest(request, cards);
    expect(plan.validation.valid).toBe(true);

    await executeIngestPlan(plan, {
      platform,
      exiftool: engine,
      stagingRootDir: path.join(cacheDir, 'staging'),
    });

    const workDir = path.join(archiveDir, '2026', 'swiatlo-nad-woda_100x120cm');
    const filesInWork = listAllRelativeFiles(workDir);

    // Original _crop.tif/.jpg MUST still exist untouched, and new delivery cleanly gets _crop_01
    expect(filesInWork).toContain('swiatlo-nad-woda_100x120cm_web_crop.jpg');
    expect(filesInWork).toContain('swiatlo-nad-woda_100x120cm_master/swiatlo-nad-woda_100x120cm_master_crop.tif');
    expect(filesInWork).toContain('swiatlo-nad-woda_100x120cm_web_crop_01.jpg');
    expect(filesInWork).toContain('swiatlo-nad-woda_100x120cm_master/swiatlo-nad-woda_100x120cm_master_crop_01.tif');
    // The camera original is not archived at all (D-94) — and it is still byte-for-byte what the camera wrote.
    expect(filesInWork.some((f) => f.includes('_raw/'))).toBe(false);
    const srcRawSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(studioDrop, 'IMG_7701.cr3')))
      .digest('hex');
    expect(srcRawSha).toBe(inputBefore['IMG_7701.cr3']);

    // Input studio folder 100% untouched
    expect(snapshotDirectoryHashes(studioDrop)).toEqual(inputBefore);

    // ArchiveService indexes the freshly ingested archive cleanly
    const svc = new ArchiveService(platform, engine);
    try {
      const summary = await svc.openArchive(archiveDir);
      expect(summary.totalStacks).toBeGreaterThanOrEqual(6);
      expect(svc.listArtworks().some((a) => a.title === 'Światło nad wodą')).toBe(true);
    } finally {
      await svc.close();
    }
  });
});
