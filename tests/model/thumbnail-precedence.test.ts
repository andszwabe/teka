import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { resolveArtworkThumbnail } from '../../src/core/db/queries';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { FileRecord } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

function makeDummyFile(id: string, name: string, width: number, height: number): FileRecord {
  return {
    fileId: id,
    rawFsPath: `/tmp/${name}`,
    canonicalNfcPath: `/tmp/${name}`,
    relativeNfcPath: name,
    parentDirNfc: '/tmp',
    logicalParentDirNfc: '/tmp',
    fileNameNfc: name,
    extension: '.jpg',
    shotKey: `tmp::${name}`,
    assetRole: 'work_stack',
    imageRole: 'web',
    mediaFamily: 'raster',
    pixelWidth: width,
    pixelHeight: height,
    stDev: 1,
    stIno: 1,
    stSize: width * height,
    stMtimeMs: 1000,
    isDataless: false,
    imageDataHash: null,
    pdq: null,
    headTailHash: null,
    xmpDocId: null,
    xmpInstanceId: null,
    metadataJson: null,
    indexedAt: 1000,
  };
}

describe('Model: Artwork thumbnail precedence (Crop -> Wall -> View; Detail NEVER)', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-model-thumb-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('enforces pure thumbnail precedence and largest-raster fallback for unknown variants', () => {
    const detail = makeDummyFile('d', 'detail.jpg', 4000, 3000);
    const smallUnknown = makeDummyFile('u1', 'u1.jpg', 800, 600);
    const largeUnknown = makeDummyFile('u2', 'u2.jpg', 3000, 2000);
    const view = makeDummyFile('v', 'view.jpg', 1200, 900);
    const wall = makeDummyFile('w', 'wall.jpg', 1200, 900);
    const crop = makeDummyFile('c', 'crop.jpg', 1000, 1000);

    // 1. Detail only -> NEVER returns detail as thumbnail; marks missingDisplayShot = true
    expect(resolveArtworkThumbnail([{ file: detail, shotVariant: 'detail' }])).toEqual({
      thumbnailFile: null,
      thumbnailVariant: null,
      missingDisplayShot: true,
    });

    // 2. Detail + unknown-variant rasters -> skips detail, picks largest unknown raster, marks missingDisplayShot = true
    expect(
      resolveArtworkThumbnail([
        { file: detail, shotVariant: 'detail' },
        { file: smallUnknown, shotVariant: null },
        { file: largeUnknown, shotVariant: null },
      ]),
    ).toEqual({
      thumbnailFile: largeUnknown,
      thumbnailVariant: null,
      missingDisplayShot: true,
    });

    // 3. View only (+ detail) -> view wins
    expect(
      resolveArtworkThumbnail([
        { file: detail, shotVariant: 'detail' },
        { file: view, shotVariant: 'view' },
      ]),
    ).toEqual({
      thumbnailFile: view,
      thumbnailVariant: 'view',
      missingDisplayShot: false,
    });

    // 4. Wall + View (+ detail) -> wall wins
    expect(
      resolveArtworkThumbnail([
        { file: detail, shotVariant: 'detail' },
        { file: view, shotVariant: 'view' },
        { file: wall, shotVariant: 'wall' },
      ]),
    ).toEqual({
      thumbnailFile: wall,
      thumbnailVariant: 'wall',
      missingDisplayShot: false,
    });

    // 5. Crop + Wall + View + Detail -> crop wins
    expect(
      resolveArtworkThumbnail([
        { file: detail, shotVariant: 'detail' },
        { file: view, shotVariant: 'view' },
        { file: wall, shotVariant: 'wall' },
        { file: crop, shotVariant: 'crop' },
      ]),
    ).toEqual({
      thumbnailFile: crop,
      thumbnailVariant: 'crop',
      missingDisplayShot: false,
    });
  });

  it('resolves thumbnail precedence end-to-end across real scanned and XMP-tagged files', async () => {
    const archiveDir = path.join(tmpRoot, 'archive');
    const cacheDir = path.join(tmpRoot, 'cache');

    // Work 1: detail ONLY
    const dir1 = path.join(archiveDir, '2026', '26_detail-only_50x60cm');
    fs.mkdirSync(dir1, { recursive: true });
    fs.writeFileSync(
      path.join(dir1, '26_detail-only_50x60cm_detail_01.jpg'),
      await makeJpegBuffer(200, 150),
    );

    // Work 2: crop + wall
    const dir2 = path.join(archiveDir, '2026', '26_crop-and-wall_80x100cm');
    fs.mkdirSync(dir2, { recursive: true });
    fs.writeFileSync(
      path.join(dir2, '26_crop-and-wall_80x100cm_wall.jpg'),
      await makeJpegBuffer(200, 150),
    );
    fs.writeFileSync(
      path.join(dir2, '26_crop-and-wall_80x100cm_crop.jpg'),
      await makeJpegBuffer(200, 150),
    );

    // Work 3: wall + view (view via XMP)
    const dir3 = path.join(archiveDir, '2026', '26_wall-and-view_90x120cm');
    const dirView = path.join(archiveDir, '2026', '26_repassage_pokaz');
    fs.mkdirSync(dir3, { recursive: true });
    fs.mkdirSync(dirView, { recursive: true });
    fs.writeFileSync(
      path.join(dir3, '26_wall-and-view_90x120cm_wall.jpg'),
      await makeJpegBuffer(200, 150),
    );
    fs.writeFileSync(
      path.join(dirView, '26_pokaz_install_01.jpg'),
      await makeJpegBuffer(200, 150),
    );

    const platform = createDefaultPlatformAdapter({ cacheBaseDirOverride: cacheDir });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      const wallWork = svc.listArtworks().find((a) => a.title.toLowerCase().includes('wall and view'))!;
      const viewStack = svc.listStacks({}).find((s) => s.baseName === '26_pokaz_install_01')!;

      // Tag view to link Work 3 + a 4th view-only work
      await svc.saveStackMetadata(viewStack.shotKey, {
        assetType: 'view',
        shotVariant: 'install',
        artworks: [
          {
            invNo: wallWork.artworkInvNo,
            title: wallWork.title,
            creator: null,
            year: '2026',
            medium: null,
            heightCm: 90,
            widthCm: 120,
            depthCm: null,
            dimensionsRaw: '90 × 120 cm',
            copyright: null,
          },
          {
            invNo: 'TK-26-VIEWONLY',
            title: 'View Only Work',
            creator: null,
            year: '2026',
            medium: null,
            heightCm: null,
            widthCm: null,
            depthCm: null,
            dimensionsRaw: null,
            copyright: null,
          },
        ],
        eventTitle: 'Pokaz',
        eventYear: '2026',
        venue: 'Repassage',
        city: null,
        country: null,
        curator: null,
        photographer: null,
        credit: null,
        copyright: null,
        destinations: [],
        autoGeneratedJpeg: false,
        captionExtra: null,
        documentId: null,
        instanceId: null,
      });

      const works = svc.listArtworks();
      const detailOnly = works.find((a) => a.title.toLowerCase().includes('detail only'))!;
      expect(detailOnly.thumbnailFile).toBeNull();
      expect(detailOnly.missingDisplayShot).toBe(true);

      const cropAndWall = works.find((a) => a.title.toLowerCase().includes('crop and wall'))!;
      expect(cropAndWall.thumbnailVariant).toBe('crop');
      expect(cropAndWall.thumbnailFile?.fileNameNfc).toContain('_crop.jpg');
      expect(cropAndWall.missingDisplayShot).toBe(false);

      const wallAndView = works.find((a) => a.artworkInvNo === wallWork.artworkInvNo)!;
      expect(wallAndView.thumbnailVariant).toBe('wall');
      expect(wallAndView.thumbnailFile?.fileNameNfc).toContain('_wall.jpg');
      expect(wallAndView.missingDisplayShot).toBe(false);

      const viewOnly = works.find((a) => a.artworkInvNo === 'TK-26-VIEWONLY')!;
      expect(viewOnly.thumbnailVariant).toBe('view');
      expect(viewOnly.thumbnailFile?.fileNameNfc).toBe('26_pokaz_install_01.jpg');
      expect(viewOnly.missingDisplayShot).toBe(false);
    } finally {
      await svc.close();
    }
  });
});
