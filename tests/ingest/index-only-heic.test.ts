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
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { parseDualLayerMetadata } from '../../src/core/metadata/dual-layer';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('S4-12a: HEIC/HEIF read-only master with _web.jpg metadata and AVIF/WebP embedded ingest', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-s4-12a-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('imports an .heic-named file (JPEG bytes) as a read-only master with thumbnail and _web.jpg metadata', async () => {
    const incomingDir = path.join(tmpRoot, 'heic-incoming');
    const archiveDir = path.join(tmpRoot, 'heic-archive');
    const cacheDir = path.join(tmpRoot, 'heic-cache');
    fs.mkdirSync(incomingDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    const srcBytes = await makeJpegBuffer(200, 150, { r: 60, g: 110, b: 170 });
    const srcHeicPath = path.join(incomingDir, 'STUDIO_HEIC_01.heic');
    fs.writeFileSync(srcHeicPath, srcBytes);

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const cards = await scanIncomingFolder(incomingDir, platform);
    expect(cards).toHaveLength(1);
    const card = cards[0];
    expect(card.files).toHaveLength(1);
    expect(card.files[0].imageRole).toBe('master');
    expect(card.warnings).toBeUndefined();

    const request = {
      branch: 'studio' as const,
      inputFolder: incomingDir,
      targetArchiveRoot: archiveDir,
      studio: {
        year: '2026',
        photographer: 'Katarzyna Kobro',
        credit: 'Fot. Katarzyna Kobro',
        artistName: 'Katarzyna Kobro',
        defaultMedium: 'Oil on canvas',
        defaultCopyright: '© Katarzyna Kobro',
      },
      items: [
        {
          cardId: card.cardId,
          classification: 'artwork' as const,
          artwork: {
            invNo: '',
            title: 'HEIC Index Work',
            creator: 'Katarzyna Kobro',
            year: '2026',
            medium: 'Oil on canvas',
            heightCm: 50,
            widthCm: 40,
            depthCm: null,
            dimensionsRaw: '50 × 40 cm',
            copyright: null,
          },
          shotVariant: 'wall',
        },
      ],
    };

    const plan = await planIngest(request, cards);
    expect(plan.validation.valid).toBe(true);
    expect(plan.warnings?.some((w) => /vault index|index-only/i.test(w)) ?? false).toBe(false);
    const heicOp = plan.operations.find((op) => op.sourcePath === srcHeicPath && op.action === 'copy_readonly');
    expect(heicOp).toBeDefined();
    expect(heicOp?.action).toBe('copy_readonly');
    expect(heicOp?.metadata).toBeUndefined();
    expect(plan.operations.some((op) => op.action === 'embed_and_copy' && op.sourcePath === srcHeicPath)).toBe(false);

    const jpegOp = plan.operations.find((op) => op.action === 'generate_jpeg');
    expect(jpegOp).toBeDefined();
    expect(jpegOp?.metadata?.artworks[0]?.title).toBe('HEIC Index Work');

    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      await svc.scanIncomingFolder(incomingDir);
      const handle = await svc.planIngest(request);
      expect(handle.summary.warnings?.some((w) => /vault index|index-only/i.test(w)) ?? false).toBe(false);
      const execResult = await svc.executeIngest(handle.planId);
      expect(execResult.filesWritten).toBeGreaterThanOrEqual(1);

      const targetHeicPath = heicOp!.targetPath;
      expect(fs.existsSync(targetHeicPath)).toBe(true);
      expect(fs.readFileSync(targetHeicPath)).toEqual(srcBytes);

      const stacks = svc.listStacks({});
      expect(stacks).toHaveLength(1);
      const heicFile = stacks[0].files.find((f) => f.extension === '.heic');
      expect(heicFile).toBeDefined();
      expect(heicFile?.imageRole).toBe('master');
      expect(heicFile?.imageDataHash).toBeTruthy();
      expect(heicFile?.metadataJson).toBeNull();

      const webFile = stacks[0].files.find((f) => f.extension === '.jpg' && f.imageRole === 'web');
      expect(webFile).toBeDefined();
      expect(webFile?.metadataJson).toContain('HEIC Index Work');
      expect(stacks[0].metadata?.derivedFrom?.filePath).toBe(path.basename(targetHeicPath));
      expect(stacks[0].metadata?.artworks[0]?.title).toBe('HEIC Index Work');

      const artworks = svc.listArtworks();
      expect(artworks.some((a) => a.title === 'HEIC Index Work')).toBe(true);

      const thumb = await svc.getThumbnail(heicFile!.fileId, 'grid');
      expect(thumb.status).toBe('ready');
      if (thumb.status === 'ready') {
        expect(thumb.mimeType).toBe('image/jpeg');
        expect(fs.existsSync(thumb.path)).toBe(true);
        expect(fs.statSync(thumb.path).size).toBeGreaterThan(0);
      }
    } finally {
      await svc.close();
    }
  }, 60_000);

  it('rejects an unreadable/corrupt .heic file naming the file and plain reason', async () => {
    const incomingDir = path.join(tmpRoot, 'broken-incoming');
    const archiveDir = path.join(tmpRoot, 'broken-archive');
    const cacheDir = path.join(tmpRoot, 'broken-cache');
    fs.mkdirSync(incomingDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    fs.writeFileSync(path.join(incomingDir, 'BROKEN_01.heic'), Buffer.from('not-an-image'));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const cards = await scanIncomingFolder(incomingDir, platform);
    expect(cards).toHaveLength(1);

    const plan = await planIngest(
      {
        branch: 'studio',
        inputFolder: incomingDir,
        targetArchiveRoot: archiveDir,
        items: [
          {
            cardId: cards[0].cardId,
            classification: 'artwork',
            artwork: {
              invNo: '',
              title: 'Broken Work',
              creator: 'Katarzyna Kobro',
              year: '2026',
              medium: 'Oil',
              heightCm: 20,
              widthCm: 20,
              depthCm: null,
              dimensionsRaw: '20 × 20 cm',
              copyright: null,
            },
            shotVariant: 'wall',
          },
        ],
      },
      cards,
    );

    const execResult = await executeIngestPlan(plan, {
      platform,
      exiftool: engine,
      stagingRootDir: path.join(cacheDir, 'staging'),
    });
    expect(execResult.filesWritten).toBe(0);
    expect(execResult.committedCardIds).toEqual([]);
    expect(execResult.failedCards).toHaveLength(1);
    expect(execResult.failedCards?.[0].cardId).toBe(cards[0].cardId);
    expect(execResult.failedCards?.[0].reason).toMatch(/BROKEN_01\.heic:/);
    expect(fs.readdirSync(archiveDir)).toEqual([]);
  }, 60_000);

  it('embeds XMP metadata directly inside .webp and .avif masters during ingest', async () => {
    const incomingDir = path.join(tmpRoot, 'embed-incoming');
    const archiveDir = path.join(tmpRoot, 'embed-archive');
    const cacheDir = path.join(tmpRoot, 'embed-cache');
    fs.mkdirSync(incomingDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    const rgb = Buffer.alloc(160 * 120 * 3, 95);
    await sharp(rgb, { raw: { width: 160, height: 120, channels: 3 } })
      .webp()
      .toFile(path.join(incomingDir, 'WORK_WEBP.webp'));
    await sharp(rgb, { raw: { width: 160, height: 120, channels: 3 } })
      .avif()
      .toFile(path.join(incomingDir, 'WORK_AVIF.avif'));

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const cards = await scanIncomingFolder(incomingDir, platform);
    expect(cards).toHaveLength(2);
    expect(cards.every((c) => c.warnings === undefined)).toBe(true);

    const plan = await planIngest(
      {
        branch: 'studio',
        inputFolder: incomingDir,
        targetArchiveRoot: archiveDir,
        studio: {
          year: '2026',
          photographer: 'Katarzyna Kobro',
          credit: 'Fot. Katarzyna Kobro',
          artistName: 'Katarzyna Kobro',
          defaultMedium: 'Oil',
          defaultCopyright: '© Katarzyna Kobro',
        },
        items: cards.map((c, idx) => ({
          cardId: c.cardId,
          classification: 'artwork',
          artwork: {
            invNo: '',
            title: idx === 0 ? 'Embedded WebP Work' : 'Embedded AVIF Work',
            creator: 'Katarzyna Kobro',
            year: '2026',
            medium: 'Oil',
            heightCm: 30,
            widthCm: 40,
            depthCm: null,
            dimensionsRaw: '30 × 40 cm',
            copyright: null,
          },
          shotVariant: 'wall',
        })),
      },
      cards,
    );

    const webpOp = plan.operations.find((op) => op.sourcePath?.endsWith('WORK_WEBP.webp'));
    const avifOp = plan.operations.find((op) => op.sourcePath?.endsWith('WORK_AVIF.avif'));
    expect(webpOp?.action).toBe('embed_and_copy');
    expect(avifOp?.action).toBe('embed_and_copy');

    const res = await executeIngestPlan(plan, {
      platform,
      exiftool: engine,
      stagingRootDir: path.join(cacheDir, 'staging'),
    });
    expect(res.filesWritten).toBeGreaterThanOrEqual(2);

    const webpTags = await engine.readRawTags(webpOp!.targetPath);
    const avifTags = await engine.readRawTags(avifOp!.targetPath);
    expect(parseDualLayerMetadata(webpTags).artworks[0]?.title).toBe(
      webpOp!.metadata!.artworks[0].title,
    );
    expect(parseDualLayerMetadata(avifTags).artworks[0]?.title).toBe(
      avifOp!.metadata!.artworks[0].title,
    );
  }, 60_000);
});
