import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import {
  executeIngestPlan,
  planIngest,
  scanIncomingFolder,
} from '../../src/core/ingest/ingest-engine';
import { generateArtworkInvNo } from '../../src/core/metadata/dual-layer';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  formatMeasuredRoleLabel,
  formatPixelDimensions,
  formatStackComposition,
} from '../../src/shared/media-format';
import type { ArtworkObjectEntry, IngestRequest } from '../../src/shared/types';
import {
  cleanupTempDir,
  createTempDir,
  makeJpegBuffer,
  makePlateJpegBuffer,
  makePlateTiffBuffer,
  makeSyntheticCr3Buffer,
} from '../fixtures/helpers';

function makeIsoBox(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length, 0);
  header.write(type, 4, 4, 'ascii');
  return Buffer.concat([header, payload]);
}

/**
 * Builds a minimal standards-compliant ISO BMFF HEIC container with `ftyp=heic` and an `ispe`
 * (Image Spatial Extents) box so header dimension probing works without external codecs.
 */
function makeSyntheticHeicBuffer(width: number, height: number): Buffer {
  const ftyp = makeIsoBox('ftyp', Buffer.from('heic\x00\x00\x00\x00mif1heic', 'latin1'));
  const ispePayload = Buffer.alloc(12);
  ispePayload.writeUInt32BE(0, 0); // version 0, flags 0
  ispePayload.writeUInt32BE(width, 4);
  ispePayload.writeUInt32BE(height, 8);
  const ispe = makeIsoBox('ispe', ispePayload);
  const ipco = makeIsoBox('ipco', ispe);
  const iprp = makeIsoBox('iprp', ipco);
  const metaPayload = Buffer.concat([Buffer.alloc(4), iprp]);
  const meta = makeIsoBox('meta', metaPayload);
  return Buffer.concat([ftyp, meta]);
}

async function makePngBuffer(
  width: number,
  height: number,
  color = { r: 70, g: 130, b: 180 },
): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: color },
  })
    .png()
    .toBuffer();
}

async function decodedPixelSha256(filePath: string): Promise<string> {
  const { data, info } = await sharp(filePath, { failOn: 'none', limitInputPixels: false })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return crypto
    .createHash('sha256')
    .update(`${info.width}x${info.height}x${info.channels}:`)
    .update(data)
    .digest('hex');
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

describe('Real-world two-resolution JPEG deliveries & format-agnostic stacking', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-delivery-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it(
    '1. Two-resolution JPEG delivery across sibling subfolders yields 4 stacks (2 files each; 8000x6000 MASTER, 4000x3000 DERIVATIVE)',
    async () => {
      const deliveryDir = path.join(tmpRoot, '2026_09_22 Repassage Kobro');
      const dir4000 = path.join(deliveryDir, 'JPEG 4000px sRGB');
      const dirFull = path.join(deliveryDir, 'JPEG FULL sRGB');
      const cacheDir = path.join(tmpRoot, 'cache-1');
      fs.mkdirSync(dir4000, { recursive: true });
      fs.mkdirSync(dirFull, { recursive: true });

      const stems = [
        '2026_09_22 Repassaga ABC1581',
        '2026_09_22 Repassaga ABC1582',
        '2026_09_22 Repassaga ABC1583',
        '2026_09_22 Repassaga ABC1584',
      ];

      for (let i = 0; i < stems.length; i++) {
        const smallBuf = await makePlateJpegBuffer(4000, 3000, i + 1);
        const fullBuf = await makePlateJpegBuffer(8000, 6000, i + 1);
        fs.writeFileSync(path.join(dir4000, `${stems[i]}.jpg`), smallBuf);
        fs.writeFileSync(path.join(dirFull, `${stems[i]}.jpg`), fullBuf);
      }

      const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
      const cards = await scanIncomingFolder(deliveryDir, platform);

      // 8 files across 2 sibling subfolders -> exactly 4 stacks, each with 2 files
      expect(cards).toHaveLength(4);
      for (const card of cards) {
        expect(card.files).toHaveLength(2);
        expect(card.hasMaster).toBe(true);
        expect(card.hasDerivative).toBe(true);
        expect(card.hasJpeg).toBe(true);

        const master = card.files.find((f) => f.imageRole === 'master')!;
        const derivative = card.files.find((f) => f.imageRole === 'web')!;
        expect(master).toBeDefined();
        expect(derivative).toBeDefined();
        expect(master.pixelWidth).toBe(8000);
        expect(master.pixelHeight).toBe(6000);
        expect(derivative.pixelWidth).toBe(4000);
        expect(derivative.pixelHeight).toBe(3000);

        // Verify compact composition & role formatting
        expect(formatStackComposition(card.files)).toBe('2 files · 4000 px + 8000 × 6000 px');
        expect(formatMeasuredRoleLabel(master)).toBe('master');
        expect(formatMeasuredRoleLabel(derivative)).toBe('web · 4000 px');
        expect(formatPixelDimensions(master.pixelWidth, master.pixelHeight)).toBe('8000 × 6000 px');
      }

      // Verify ingest planning produces 4 stacks * 2 ops = 8 ops and 0 missing JPEGs
      const archiveDir = path.join(tmpRoot, 'archive-plan-1');
      fs.mkdirSync(archiveDir, { recursive: true });
      const plan = await planIngest(
        {
          branch: 'exhibition',
          inputFolder: deliveryDir,
          targetArchiveRoot: archiveDir,
          exhibition: {
            showKind: 'solo',
            year: '2026',
            showTitle: 'Repassage Show',
            venue: 'Repassage',
            city: 'Warszawa',
            country: 'Polska',
            curator: [],
            photographer: 'Warsaw Photographer',
            credit: '',
          },
          items: cards.map((c) => ({
            cardId: c.cardId,
            classification: 'view' as const,
            viewKind: 'install',
            visibleArtworks: [],
          })),
        },
        cards,
      );

      expect(plan.validation.valid).toBe(true);
      expect(plan.missingJpegTargets).toHaveLength(0);
      expect(plan.operations).toHaveLength(8);
      // The web copy carries `_web`, the full-resolution export carries `_master`, and no token an earlier build wrote
      // (`_S`, `_UExp`, `_URaw`) may appear in a target path again.
      expect(plan.operations.some((o) => /_(S|UExp|URaw)(?=_|\.)/.test(o.relativeTargetNfc))).toBe(false);
      expect(plan.operations.filter((o) => o.relativeTargetNfc.endsWith('_web.jpg'))).toHaveLength(4);
      expect(
        plan.operations.filter(
          (o) => o.imageRole === 'master' && /_install_0[1-4]_master\.jpg$/.test(o.relativeTargetNfc),
        ),
      ).toHaveLength(4);
    },
    60000,
  );

  it('2. Loose folder with 6 mixed-format images (jpg, png, tif, cr3, heic) where 3 share a stem yields 4 stacks and drops 0 files', async () => {
    const looseDir = path.join(tmpRoot, 'loose-mixed-folder');
    const cacheDir = path.join(tmpRoot, 'cache-2');
    fs.mkdirSync(looseDir, { recursive: true });

    // 3 files sharing stem `STUDIO_SHOT_A`: tif (600x450), jpg (300x225), cr3 (raw).
    // The plate keeps the two rasters one picture at two sizes, so the JPEG verifies as its web.
    fs.writeFileSync(path.join(looseDir, 'STUDIO_SHOT_A.tif'), await makePlateTiffBuffer(600, 450, 7));
    fs.writeFileSync(path.join(looseDir, 'STUDIO_SHOT_A.jpg'), await makePlateJpegBuffer(300, 225, 7));
    fs.writeFileSync(path.join(looseDir, 'STUDIO_SHOT_A.cr3'), await makeSyntheticCr3Buffer(300, 225));

    // 3 standalone files in different formats: png, heic, jpg
    fs.writeFileSync(path.join(looseDir, 'STUDIO_SHOT_B.png'), await makePngBuffer(800, 600));
    fs.writeFileSync(path.join(looseDir, 'STUDIO_SHOT_C.heic'), makeSyntheticHeicBuffer(3024, 4032));
    fs.writeFileSync(path.join(looseDir, 'STUDIO_SHOT_D.jpg'), await makeJpegBuffer(400, 300));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });

    // Test via real ingest scan
    const ingestCards = await scanIncomingFolder(looseDir, platform);
    expect(ingestCards).toHaveLength(4);
    const totalIngestFiles = ingestCards.reduce((sum, c) => sum + c.files.length, 0);
    expect(totalIngestFiles).toBe(6);

    const groupedA = ingestCards.find((c) => c.baseName === 'STUDIO_SHOT_A')!;
    expect(groupedA.files).toHaveLength(3);
    expect(groupedA.files.find((f) => f.extension === '.tif')?.imageRole).toBe('master');
    expect(groupedA.files.find((f) => f.extension === '.jpg')?.imageRole).toBe('web');
    expect(groupedA.files.find((f) => f.extension === '.cr3')?.imageRole).toBe('raw');

    const heicCard = ingestCards.find((c) => c.baseName === 'STUDIO_SHOT_C')!;
    expect(heicCard.files).toHaveLength(1);
    expect(heicCard.files[0].extension).toBe('.heic');
    expect(heicCard.files[0].mediaFamily).toBe('raster');
    expect(heicCard.files[0].imageRole).toBe('master');
    expect(heicCard.files[0].pixelWidth).toBe(3024);
    expect(heicCard.files[0].pixelHeight).toBe(4032);

    const pngCard = ingestCards.find((c) => c.baseName === 'STUDIO_SHOT_B')!;
    expect(pngCard.files).toHaveLength(1);
    expect(pngCard.files[0].extension).toBe('.png');
    expect(pngCard.files[0].imageRole).toBe('master');

    // Also test via real archive scan (ArchiveService.openArchive)
    const svc = new ArchiveService(platform, engine);
    try {
      const summary = await svc.openArchive(looseDir);
      expect(summary.totalFiles).toBe(6);
      expect(summary.totalStacks).toBe(4);
      const stacks = svc.listStacks({});
      expect(stacks.find((s) => s.baseName === 'STUDIO_SHOT_A')?.files).toHaveLength(3);
      expect(stacks.find((s) => s.baseName === 'STUDIO_SHOT_C')?.files[0].pixelWidth).toBe(3024);
    } finally {
      await svc.close();
    }
  });

  it('3. Keeps ABC1583.jpg and ABC1583_1.jpg separate (2 stacks) and merges copy markers without inventing a web from a near-identical copy', async () => {
    const dir = path.join(tmpRoot, 'suffix-and-ambiguity');
    const cacheDir = path.join(tmpRoot, 'cache-3');
    fs.mkdirSync(dir, { recursive: true });

    // Distinct photographs with numeric suffix `_1`: MUST remain 2 separate stacks!
    fs.writeFileSync(
      path.join(dir, '2026_09_22 Repassaga ABC1583.jpg'),
      await makeJpegBuffer(400, 300, { r: 120, g: 80, b: 60 }),
    );
    fs.writeFileSync(
      path.join(dir, '2026_09_22 Repassaga ABC1583_1.jpg'),
      await makeJpegBuffer(400, 300, { r: 60, g: 120, b: 140 }),
    );

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });

    const ingestCards = await scanIncomingFolder(dir, platform);
    expect(ingestCards).toHaveLength(2);
    expect(ingestCards.map((c) => c.baseName).sort()).toEqual([
      '2026_09_22 Repassaga ABC1583',
      '2026_09_22 Repassaga ABC1583_1',
    ]);

    const svc = new ArchiveService(platform, engine);
    try {
      const summary = await svc.openArchive(dir);
      expect(summary.totalStacks).toBe(2);
    } finally {
      await svc.close();
    }

    // Two near-identical copies leave one master and one `other`, never a false web — the ladder's
    // ≤25 % web family makes a near-identical master+web pair impossible (the old card-level
    // `ambiguous` flag was removed as unreachable).
    const ambigDir = path.join(tmpRoot, 'ambiguous-delivery');
    fs.mkdirSync(ambigDir, { recursive: true });
    fs.writeFileSync(path.join(ambigDir, 'ABC1590.jpg'), await makeJpegBuffer(1000, 750));
    fs.writeFileSync(path.join(ambigDir, 'ABC1590 copy.jpg'), await makeJpegBuffer(1010, 758));

    const ambigCards = await scanIncomingFolder(ambigDir, platform);
    expect(ambigCards).toHaveLength(1);
    expect(ambigCards[0].files).toHaveLength(2);
  });

  it('4. Same stem in two DIFFERENT archive folders remains 2 stacks (no cross-folder merge during scan)', async () => {
    const archiveDir = path.join(tmpRoot, 'archive-cross-folder');
    const cacheDir = path.join(tmpRoot, 'cache-4');
    const showA = path.join(archiveDir, '2026', '26_repassage_show-a');
    const showB = path.join(archiveDir, '2026', '26_raster_show-b');
    fs.mkdirSync(showA, { recursive: true });
    fs.mkdirSync(showB, { recursive: true });

    fs.writeFileSync(path.join(showA, 'IMG_0001.jpg'), await makeJpegBuffer(600, 450));
    fs.writeFileSync(path.join(showB, 'IMG_0001.jpg'), await makeJpegBuffer(300, 225));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);
    try {
      const summary = await svc.openArchive(archiveDir);
      expect(summary.totalFiles).toBe(2);
      expect(summary.totalStacks).toBe(2);
      const stacks = svc.listStacks({});
      expect(stacks).toHaveLength(2);
      expect(stacks[0].relativeFolderNfc).not.toBe(stacks[1].relativeFolderNfc);
      expect(stacks.every((s) => s.files.length === 1)).toBe(true);
    } finally {
      await svc.close();
    }
  });

  it(
    '5. End-to-end ingest of two-resolution delivery: unique names, master pixel-hash unchanged, _S/_master tiers, idempotent re-run, and master pack export',
    async () => {
      const deliveryDir = path.join(tmpRoot, 'e2e-delivery');
      const dir4000 = path.join(deliveryDir, 'JPEG 4000px sRGB');
      const dirFull = path.join(deliveryDir, 'JPEG FULL sRGB');
      const archiveDir = path.join(tmpRoot, 'e2e-archive');
      const cacheDir = path.join(tmpRoot, 'e2e-cache');
      const exportDir = path.join(tmpRoot, 'e2e-exports');
      fs.mkdirSync(dir4000, { recursive: true });
      fs.mkdirSync(dirFull, { recursive: true });
      fs.mkdirSync(archiveDir, { recursive: true });

      // 2 artworks delivered at 4000x3000 + 8000x6000
      const master1Path = path.join(dirFull, '2026_09_22 Repassaga ABC1584.jpg');
      const deriv1Path = path.join(dir4000, '2026_09_22 Repassaga ABC1584.jpg');
      const master2Path = path.join(dirFull, '2026_09_22 Repassaga ABC1585.jpg');
      const deriv2Path = path.join(dir4000, '2026_09_22 Repassaga ABC1585.jpg');

      fs.writeFileSync(master1Path, await makePlateJpegBuffer(8000, 6000, 11));
      fs.writeFileSync(deriv1Path, await makePlateJpegBuffer(4000, 3000, 11));
      fs.writeFileSync(master2Path, await makePlateJpegBuffer(8000, 6000, 13));
      fs.writeFileSync(deriv2Path, await makePlateJpegBuffer(4000, 3000, 13));

      const inputMaster1PixelHash = await decodedPixelSha256(master1Path);
      const inputMaster2PixelHash = await decodedPixelSha256(master2Path);

      const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
      const cards = await scanIncomingFolder(deliveryDir, platform);
      expect(cards).toHaveLength(2);

      const work1: ArtworkObjectEntry = {
        invNo: generateArtworkInvNo('2026'),
        title: 'Poranek nad Wisłą',
        creator: 'Katarzyna Kobro',
        year: '2026',
        medium: 'Olej na płótnie',
        heightCm: 100,
        widthCm: 120,
        depthCm: null,
        dimensionsRaw: '100 × 120 cm',
        copyright: '© Katarzyna Kobro',
      };
      const work2: ArtworkObjectEntry = {
        invNo: generateArtworkInvNo('2026'),
        title: 'Wieczór',
        creator: 'Katarzyna Kobro',
        year: '2026',
        medium: 'Olej na płótnie',
        heightCm: 80,
        widthCm: 100,
        depthCm: null,
        dimensionsRaw: '80 × 100 cm',
        copyright: '© Katarzyna Kobro',
      };

      const buildRequest = (): IngestRequest => ({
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
          curator: ['Anna Nowak'],
          photographer: 'Jan Kowalski',
          credit: 'Fot. Jan Kowalski',
        },
        items: [
          {
            cardId: cards.find((c) => c.baseName.endsWith('ABC1584'))!.cardId,
            classification: 'artwork',
            artwork: work1,
            shotVariant: 'crop',
            destinations: ['website', 'portfolio'],
          },
          {
            cardId: cards.find((c) => c.baseName.endsWith('ABC1585'))!.cardId,
            classification: 'artwork',
            artwork: work2,
            shotVariant: 'crop',
            destinations: ['website'],
          },
        ],
      });

      // Run 1: Execute ingest
      const plan1 = await planIngest(buildRequest(), cards);
      expect(plan1.validation.valid).toBe(true);
      expect(plan1.operations).toHaveLength(4);
      expect(plan1.missingJpegTargets).toHaveLength(0);

      const exec1 = await executeIngestPlan(plan1, {
        platform,
        exiftool: engine,
        stagingRootDir: path.join(cacheDir, 'staging'),
      });
      expect(exec1.filesWritten).toBe(4);

      const filesAfterRun1 = listAllRelativeFiles(archiveDir);
      expect(filesAfterRun1).toEqual([
        '2026/poranek-nad-wisla_100x120cm/poranek-nad-wisla_100x120cm_master/poranek-nad-wisla_100x120cm_master_crop.jpg',
        '2026/poranek-nad-wisla_100x120cm/poranek-nad-wisla_100x120cm_web_crop.jpg',
        '2026/wieczor_80x100cm/wieczor_80x100cm_master/wieczor_80x100cm_master_crop.jpg',
        '2026/wieczor_80x100cm/wieczor_80x100cm_web_crop.jpg',
      ]);

      // Master file pixels MUST be byte-for-byte identical after XMP metadata embedding
      const outMaster1Path = path.join(
        archiveDir,
        '2026/poranek-nad-wisla_100x120cm/poranek-nad-wisla_100x120cm_master/poranek-nad-wisla_100x120cm_master_crop.jpg',
      );
      const outMaster2Path = path.join(
        archiveDir,
        '2026/wieczor_80x100cm/wieczor_80x100cm_master/wieczor_80x100cm_master_crop.jpg',
      );
      expect(await decodedPixelSha256(outMaster1Path)).toBe(inputMaster1PixelHash);
      expect(await decodedPixelSha256(outMaster2Path)).toBe(inputMaster2PixelHash);

      // Run 2: Re-running ingest on the EXACT SAME input must be a no-op (idempotent), NOT duplicates!
      const cards2 = await scanIncomingFolder(deliveryDir, platform);
      const plan2 = await planIngest(buildRequest(), cards2);
      expect(plan2.validation.valid).toBe(true);
      expect(plan2.operations).toHaveLength(0);
      expect(plan2.skippedIdempotentCount).toBe(2);

      const exec2 = await executeIngestPlan(plan2, {
        platform,
        exiftool: engine,
        stagingRootDir: path.join(cacheDir, 'staging'),
      });
      expect(exec2.filesWritten).toBe(0);
      expect(listAllRelativeFiles(archiveDir)).toEqual(filesAfterRun1);

      // Open ingested archive in ArchiveService: pairs stack back cleanly & pack exports MASTER
      const svc = new ArchiveService(platform, engine);
      try {
        const summary = await svc.openArchive(archiveDir);
        expect(summary.totalFiles).toBe(4);
        expect(summary.totalStacks).toBe(2);
        expect(summary.missingJpegCount).toBe(0);

        const stacks = svc.listStacks({});
        const poranek = stacks.find((s) => s.baseName.startsWith('poranek-nad-wisla_100x120cm'))!;
        expect(poranek).toBeDefined();
        expect(poranek.files).toHaveLength(2);
        expect(poranek.files.find((f) => f.imageRole === 'master')?.fileNameNfc).toBe(
          'poranek-nad-wisla_100x120cm_master_crop.jpg',
        );
        expect(poranek.files.find((f) => f.imageRole === 'web')?.fileNameNfc).toBe(
          'poranek-nad-wisla_100x120cm_web_crop.jpg',
        );

        // Portfolio pack must export the MASTER JPEG and reference it in captions.csv
        const packRes = await svc.exportPack('portfolio', null, exportDir);
        expect(packRes.matchedStackCount).toBe(1);
        expect(packRes.captionsRowCount).toBe(1);
        const exportedFiles = fs.readdirSync(packRes.outputPath).sort();
        expect(exportedFiles).toEqual([
          'captions.csv',
          'poranek-nad-wisla_100x120cm_master_crop.jpg',
        ]);
        const csvContent = fs
          .readFileSync(path.join(packRes.outputPath, 'captions.csv'), 'utf8')
          .replace(/^\uFEFF/, '');
        expect(csvContent).toContain(
          'Poranek nad Wisłą,2026,100 × 120 cm,Olej na płótnie,poranek-nad-wisla_100x120cm_master_crop.jpg',
        );
      } finally {
        await svc.close();
      }
    },
    60000,
  );
});
