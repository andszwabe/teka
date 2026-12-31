import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false }, shell: {} }));

import type { ArchiveService } from '../../src/core/archive-service';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { deriveShotId } from '../../src/core/portfolio/ids';
import { createVersion, loadMaster, loadVersion } from '../../src/core/portfolio/store';
import { websiteKitPath } from '../../src/core/website/write';
import { PortfolioService } from '../../src/electron/portfolio/service';
import { WebsiteService } from '../../src/electron/website/service';
import type {
  ArtworkSummary,
  DualLayerMetadata,
  EventSummary,
  FileRecord,
  ImageStack,
  RoutingDestination,
} from '../../src/shared/types';

interface WebsiteCatalogueJson {
  format: string;
  version: number;
  artist: { name: string };
  works: Array<{
    id: string;
    page: string;
    title: string;
    description: string | null;
    eventIds: string[];
    images: Array<{
      file: string;
      width: number;
      height: number;
      caption: string | null;
      description: string | null;
    }>;
  }>;
  events: Array<{
    id: string;
    title: string;
    description: string | null;
    workIds: string[];
  }>;
}

const CANARY_EXIF_ARTIST = 'CANARY_WEB_S2_EXIF_ARTIST';

async function writePatternJpeg(
  filePath: string,
  seed: number,
  options: { width?: number; height?: number; exifCanary?: boolean } = {},
): Promise<void> {
  const width = options.width ?? 256;
  const height = options.height ?? 256;
  const cells = 8;
  const cw = width / cells;
  const ch = height / cells;
  let state = seed >>> 0;
  const rand = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
  const grid: number[] = [];
  for (let i = 0; i < cells * cells * 3; i += 1) {
    grid.push(25 + Math.floor(rand() * 205));
  }
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const gx = Math.min(cells - 1, Math.floor(x / cw));
      const gy = Math.min(cells - 1, Math.floor(y / ch));
      const g = (gy * cells + gx) * 3;
      const idx = (y * width + x) * 3;
      raw[idx] = grid[g];
      raw[idx + 1] = grid[g + 1];
      raw[idx + 2] = grid[g + 2];
    }
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let pipe = sharp(raw, { raw: { width, height, channels: 3 } });
  if (options.exifCanary) {
    pipe = pipe.withExif({
      IFD0: { Artist: CANARY_EXIF_ARTIST },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '51/1 45/1 33/1',
        GPSLongitudeRef: 'E',
        GPSLongitude: '19/1 27/1 21/1',
      },
    });
  }
  await pipe.jpeg({ quality: 95 }).toFile(filePath);
}

function makeFileRecord(
  fileId: string,
  fsPath: string,
  vaultRoot: string,
  overrides: Partial<FileRecord> = {},
): FileRecord {
  const exists = fs.existsSync(fsPath);
  const stat = exists ? fs.statSync(fsPath) : { size: 1024, mtimeMs: 1_700_000_000_000 };
  const fileName = overrides.fileNameNfc ?? path.basename(fsPath);
  const parentDir = path.dirname(fsPath);
  return {
    fileId,
    shotKey: overrides.shotKey ?? fileId,
    rawFsPath: fsPath,
    canonicalNfcPath: fsPath,
    relativeNfcPath: path.relative(vaultRoot, fsPath).replace(/\\/g, '/'),
    parentDirNfc: parentDir,
    logicalParentDirNfc: parentDir,
    fileNameNfc: fileName,
    extension: path.extname(fileName),
    assetRole: 'work_stack',
    imageRole: 'web',
    mediaFamily: 'raster',
    pixelWidth: 256,
    pixelHeight: 256,
    stDev: 1,
    stIno: 1,
    stSize: stat.size,
    stMtimeMs: stat.mtimeMs,
    isDataless: false,
    imageDataHash: `hash-${fileId}`,
    pdq: null,
    headTailHash: null,
    xmpDocId: null,
    xmpInstanceId: null,
    stackOrder: null,
    metadataJson: null,
    indexedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeArtwork(
  invNo: string,
  title: string,
  folderPath: string | null,
  events: EventSummary[] = [],
): ArtworkSummary {
  return {
    artworkInvNo: invNo,
    title,
    creator: 'Marcel Broodthaers',
    year: '1968',
    dimensionsRaw: '40 × 30 cm',
    heightCm: 40,
    widthCm: 30,
    depthCm: null,
    medium: 'Oil on canvas',
    media: ['Oil on canvas'],
    copyright: null,
    stackCount: 1,
    folderPathNfc: folderPath,
    thumbnailFile: null,
    thumbnailVariant: null,
    events: events.map((ev) => ({
      eventId: ev.eventId,
      title: ev.title,
      year: ev.year,
      openingDate: ev.openingDate,
      closingDate: ev.closingDate,
      venue: ev.venue,
      city: ev.city,
      country: ev.country,
    })),
  } as unknown as ArtworkSummary;
}

function makeEvent(eventId: string, title: string, folderPath: string): EventSummary {
  return {
    eventId,
    title,
    year: '1968',
    openingDate: '1968-05-01',
    closingDate: '1968-06-01',
    venue: 'Example Gallery',
    city: 'Brussels',
    country: 'Belgium',
    defaultFolderPath: folderPath,
  } as unknown as EventSummary;
}

function makePhotoStack(params: {
  shotKey: string;
  invNo: string;
  files: FileRecord[];
  destinations: RoutingDestination[];
  captionExtra?: string | null;
  shotDescription?: string | null;
  shotNote?: string | null;
  photographer?: string | null;
  credit?: string | null;
  copyright?: string | null;
  keywords?: string[];
  eventId?: string | null;
}): ImageStack {
  const folder = params.files[0].logicalParentDirNfc;
  return {
    shotKey: params.shotKey,
    baseName: params.shotKey,
    displayTitle: params.shotKey,
    logicalParentDirNfc: folder,
    relativeFolderNfc: path.basename(folder),
    year: '1968',
    assetRole: 'work_stack',
    files: params.files.map((f) => ({ ...f, shotKey: params.shotKey })),
    previewFile: params.files[0],
    hasJpeg: params.files.some((f) => f.imageRole === 'web'),
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: params.files.some((f) => f.isDataless),
    totalSizeBytes: params.files.reduce((sum, f) => sum + f.stSize, 0),
    latestMtimeMs: Math.max(...params.files.map((f) => f.stMtimeMs)),
    parsed: {
      year: '1968',
      title: params.shotKey,
      dimensionsRaw: null,
      shotVariant: null,
      venue: null,
    },
    metadata: {
      assetType: 'artwork',
      artworks: [{ invNo: params.invNo }],
      destinations: params.destinations,
      captionExtra: params.captionExtra ?? null,
      shotDescription: params.shotDescription ?? null,
      shotNote: params.shotNote ?? null,
      photographer: params.photographer ?? null,
      credit: params.credit ?? null,
      copyright: params.copyright ?? null,
      keywords: params.keywords ?? [],
      eventId: params.eventId ?? null,
    } as unknown as DualLayerMetadata,
    stackOrder: null,
  };
}

function makeTextStack(file: FileRecord): ImageStack {
  return {
    shotKey: file.fileId,
    baseName: file.fileNameNfc,
    displayTitle: file.fileNameNfc,
    logicalParentDirNfc: file.parentDirNfc,
    relativeFolderNfc: path.basename(file.parentDirNfc),
    year: null,
    assetRole: 'accompanying_text',
    files: [file],
    previewFile: file,
    hasJpeg: false,
    hasMaster: false,
    hasRaw: false,
    hasCloudOnlyFiles: false,
    totalSizeBytes: file.stSize,
    latestMtimeMs: file.stMtimeMs,
    parsed: {
      year: null,
      title: file.fileNameNfc,
      dimensionsRaw: null,
      shotVariant: null,
      venue: null,
    },
    metadata: null,
    stackOrder: null,
  };
}

function readKit(vaultRoot: string): Map<string, Buffer> {
  const dir = websiteKitPath(vaultRoot);
  if (!fs.existsSync(dir)) return new Map();
  const files = fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => fs.statSync(path.join(dir, name)).isFile())
    .sort();
  return new Map(files.map((name) => [name, fs.readFileSync(path.join(dir, name))]));
}

function readCatalogue(vaultRoot: string): WebsiteCatalogueJson {
  return JSON.parse(readKit(vaultRoot).get('catalogue.json')!.toString('utf8')) as WebsiteCatalogueJson;
}

describe('S2 website kit end-to-end exclude acceptance', () => {
  let tmp: string;
  let vaultRoot: string;
  let cacheDir: string;
  let dataDir: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-s2-website-'));
    vaultRoot = path.join(tmp, 'vault');
    cacheDir = path.join(tmp, 'cache');
    dataDir = path.join(tmp, 'data');
    fs.mkdirSync(vaultRoot, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function makeServices(params: {
    getArtworks: () => ArtworkSummary[];
    getEvents?: () => EventSummary[];
    getStacks: () => ImageStack[];
    getTexts?: () => Map<string, string>;
    artistProfile?: Record<string, unknown>;
  }) {
    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: dataDir,
    });
    const archive = {
      getOpenVaultRoot: () => vaultRoot,
      getPlatform: () => platform,
      assertVaultWritable: async () => undefined,
      getExifTool: () => undefined,
      listArtworks: () => params.getArtworks(),
      listEvents: () => params.getEvents?.() ?? [],
      listStacks: () => params.getStacks(),
      getArtistProfile: () => params.artistProfile ?? { artistName: 'Marcel Broodthaers' },
      getUserProfile: () => ({ displayName: 'Marcel Broodthaers' }),
      readTextSnippet: async (fileId: string) => {
        const content = params.getTexts?.().get(fileId);
        return content !== undefined ? { content } : null;
      },
    } as unknown as ArchiveService;
    return {
      portfolioService: new PortfolioService(archive),
      websiteService: new WebsiteService(archive),
    };
  }

  it('covers per-photo Website mark -> leave out photo & work -> version hide -> un-publish/re-mark -> include again', async () => {
    const evSharedDir = path.join(vaultRoot, 'events', 'shared');
    const evOnly2Dir = path.join(vaultRoot, 'events', 'only2');
    const evShared = makeEvent('ev_shared', 'Shared Show', evSharedDir);
    const evOnly2 = makeEvent('ev_only_2', 'Work Two Only Show', evOnly2Dir);

    const w1Dir = path.join(vaultRoot, 'works', 'w1');
    const w2Dir = path.join(vaultRoot, 'works', 'w2');
    const w3Dir = path.join(vaultRoot, 'works', 'w3');

    const imgA1 = path.join(w1Dir, 'a1.jpg');
    const imgA2 = path.join(w1Dir, 'a2.jpg');
    const imgA3 = path.join(w1Dir, 'a3.jpg');
    const imgB1 = path.join(w2Dir, 'b1.jpg');
    const imgB2 = path.join(w2Dir, 'b2.jpg');
    const imgC1 = path.join(w3Dir, 'c1.jpg');
    const imgC2 = path.join(w3Dir, 'c2.jpg');

    for (const [i, fsPath] of [imgA1, imgA2, imgA3, imgB1, imgB2, imgC1, imgC2].entries()) {
      await writePatternJpeg(fsPath, 200 + i * 31, { width: 128, height: 96 });
    }

    const artworks = [
      makeArtwork('INV-0001', 'Work One', w1Dir, [evShared]),
      makeArtwork('INV-0002', 'Work Two', w2Dir, [evShared, evOnly2]),
      makeArtwork('INV-0003', 'Work Three', w3Dir),
    ];

    let destA1: RoutingDestination[] = ['website'];
    let destA3: RoutingDestination[] = ['portfolio'];
    const buildStacks = (): ImageStack[] => [
      makePhotoStack({
        shotKey: 'sk-a1',
        invNo: 'INV-0001',
        files: [makeFileRecord('a1', imgA1, vaultRoot, { imageDataHash: 'h-a1' })],
        destinations: destA1,
        captionExtra: 'CAP_A1',
      }),
      makePhotoStack({
        shotKey: 'sk-a2',
        invNo: 'INV-0001',
        files: [makeFileRecord('a2', imgA2, vaultRoot, { imageDataHash: 'h-a2' })],
        destinations: [],
        captionExtra: 'CAP_A2',
      }),
      makePhotoStack({
        shotKey: 'sk-a3',
        invNo: 'INV-0001',
        files: [makeFileRecord('a3', imgA3, vaultRoot, { imageDataHash: 'h-a3' })],
        destinations: destA3,
        captionExtra: 'CAP_A3',
      }),
      makePhotoStack({
        shotKey: 'sk-b1',
        invNo: 'INV-0002',
        files: [makeFileRecord('b1', imgB1, vaultRoot, { imageDataHash: 'h-b1' })],
        destinations: ['website'],
        captionExtra: 'CAP_B1',
      }),
      makePhotoStack({
        shotKey: 'sk-b2',
        invNo: 'INV-0002',
        files: [makeFileRecord('b2', imgB2, vaultRoot, { imageDataHash: 'h-b2' })],
        destinations: ['website'],
        captionExtra: 'CAP_B2',
      }),
      makePhotoStack({
        shotKey: 'sk-c1',
        invNo: 'INV-0003',
        files: [makeFileRecord('c1', imgC1, vaultRoot, { imageDataHash: 'h-c1' })],
        destinations: ['website'],
        captionExtra: 'CAP_C1',
      }),
      makePhotoStack({
        shotKey: 'sk-c2',
        invNo: 'INV-0003',
        files: [makeFileRecord('c2', imgC2, vaultRoot, { imageDataHash: 'h-c2' })],
        destinations: [],
        captionExtra: 'CAP_C2',
      }),
    ];

    const idA1 = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-a1' }])!;
    const idA3 = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-a3' }])!;
    const idB1 = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-b1' }])!;
    const idB2 = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-b2' }])!;
    const idC1 = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-c1' }])!;

    const { portfolioService, websiteService } = makeServices({
      getArtworks: () => artworks,
      getEvents: () => [evShared, evOnly2],
      getStacks: buildStacks,
    });

    // 1. Initial export: flagging a1 publishes ONLY a1 (never a2 or a3).
    const r1 = await websiteService.export();
    expect(r1).toMatchObject({ workCount: 3, imageCount: 4 });
    const c1 = readCatalogue(vaultRoot);
    expect(c1.works.map((w) => w.id)).toEqual(['INV-0001', 'INV-0002', 'INV-0003']);
    expect(c1.works.flatMap((w) => w.images.map((i) => i.file)).sort()).toEqual(
      [`images/${idA1}.jpg`, `images/${idB1}.jpg`, `images/${idB2}.jpg`, `images/${idC1}.jpg`].sort(),
    );
    expect(c1.events.map((e) => e.id).sort()).toEqual(['ev_only_2', 'ev_shared']);

    // 2. Leave out b1 in Master -> b1 gone, b2 stays.
    const loaded = await portfolioService.load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(
      (await portfolioService.saveMaster({ ...loaded.data.master.data, excludedShots: [idB1] })).ok,
    ).toBe(true);

    const r2 = await websiteService.export();
    expect(r2).toMatchObject({ workCount: 3, imageCount: 3 });
    expect(readKit(vaultRoot).has(`images/${idB1}.jpg`)).toBe(false);
    expect(readKit(vaultRoot).get('works/INV-0002.md')!.toString('utf8')).toContain(idB2);
    expect(readKit(vaultRoot).get('works/INV-0002.md')!.toString('utf8')).not.toContain(idB1);

    // 3. Hide b2 in full-portfolio while gallery-cut keeps it visible.
    createVersion(vaultRoot, { id: 'gallery-cut', name: 'Gallery Cut' });
    expect(
      (await portfolioService.saveVersion({ ...loaded.data.versions[0].data, hiddenShots: [idB2] })).ok,
    ).toBe(true);

    // Default export unions all saved versions -> INV-0002 and ev_only_2 disappear.
    const r3 = await websiteService.export();
    expect(r3).toMatchObject({ workCount: 2, imageCount: 2 });
    const c3 = readCatalogue(vaultRoot);
    expect(c3.works.map((w) => w.id)).toEqual(['INV-0001', 'INV-0003']);
    expect(c3.events.map((e) => e.id)).toEqual(['ev_shared']);
    expect(readKit(vaultRoot).has('works/INV-0002.md')).toBe(false);
    expect(readKit(vaultRoot).has(`images/${idB2}.jpg`)).toBe(false);

    // Explicit versionId: 'gallery-cut' keeps INV-0002 (b2 only) and ev_only_2, still excluding b1.
    const r3Gallery = await websiteService.export({ versionId: 'gallery-cut' });
    expect(r3Gallery).toMatchObject({ workCount: 3, imageCount: 3 });
    const c3Gallery = readCatalogue(vaultRoot);
    expect(c3Gallery.works.find((w) => w.id === 'INV-0002')?.images.map((i) => i.file)).toEqual([
      `images/${idB2}.jpg`,
    ]);
    expect(c3Gallery.events.map((e) => e.id).sort()).toEqual(['ev_only_2', 'ev_shared']);

    // 4. Leave out INV-0003 in Master -> INV-0003 and c1 disappear.
    const mNow = loadMaster(vaultRoot)!;
    expect(
      (await portfolioService.saveMaster({ ...mNow.data, excludedWorks: ['INV-0003'] })).ok,
    ).toBe(true);
    const r4 = await websiteService.export();
    expect(r4).toMatchObject({ workCount: 1, imageCount: 1 });
    expect(readCatalogue(vaultRoot).works.map((w) => w.id)).toEqual(['INV-0001']);
    expect(readKit(vaultRoot).has('works/INV-0003.md')).toBe(false);
    expect(readKit(vaultRoot).has(`images/${idC1}.jpg`)).toBe(false);

    // 5. Un-publish a1 (keep only 'portfolio') -> empty kit, while Portfolio still shows INV-0001 & a1.
    destA1 = ['portfolio'];
    const r5 = await websiteService.export();
    expect(r5).toMatchObject({ workCount: 0, imageCount: 0 });
    expect([...readKit(vaultRoot).keys()].sort()).toEqual(['README-FOR-AI.md', 'catalogue.json']);
    expect(readCatalogue(vaultRoot).works).toEqual([]);
    expect(readCatalogue(vaultRoot).events).toEqual([]);

    const previewAfterUnpublish = await portfolioService.preview({ versionId: 'full-portfolio' });
    expect(previewAfterUnpublish.ok).toBe(true);
    if (!previewAfterUnpublish.ok) return;
    expect(previewAfterUnpublish.data.html).toContain('CAP_A1');
    expect(previewAfterUnpublish.data.html).toContain('Work One');

    // 6. Re-mark ONLY a3 for website -> only a3 publishes for INV-0001.
    destA3 = ['website'];
    const r6 = await websiteService.export();
    expect(r6).toMatchObject({ workCount: 1, imageCount: 1 });
    expect(readCatalogue(vaultRoot).works[0].images.map((i) => i.file)).toEqual([
      `images/${idA3}.jpg`,
    ]);

    // 7. Include everything again -> INV-0001 (a3), INV-0002 (b1, b2 + ev_only_2), INV-0003 (c1).
    const mReset = loadMaster(vaultRoot)!;
    const vReset = loadVersion(vaultRoot, 'full-portfolio')!;
    expect(
      (await portfolioService.saveMaster({ ...mReset.data, excludedShots: [], excludedWorks: [] })).ok,
    ).toBe(true);
    expect(
      (await portfolioService.saveVersion({ ...vReset.data, hiddenShots: [] })).ok,
    ).toBe(true);

    const r7 = await websiteService.export();
    expect(r7).toMatchObject({ workCount: 3, imageCount: 4 });
    const c7 = readCatalogue(vaultRoot);
    expect(c7.works.map((w) => w.id)).toEqual(['INV-0001', 'INV-0002', 'INV-0003']);
    expect(c7.works.flatMap((w) => w.images.map((i) => i.file)).sort()).toEqual(
      [`images/${idA3}.jpg`, `images/${idB1}.jpg`, `images/${idB2}.jpg`, `images/${idC1}.jpg`].sort(),
    );
    expect(c7.events.map((e) => e.id).sort()).toEqual(['ev_only_2', 'ev_shared']);
    const kitText = Buffer.concat([...readKit(vaultRoot).values()]).toString('utf8');
    for (const unmarked of ['CAP_A1', 'CAP_A2', 'CAP_C2']) {
      expect(kitText).not.toContain(unmarked);
    }
  });

  it('keeps edited, renamed, moved no-ID excluded photos out of the kit and ignores unpublishable cloud-only files', async () => {
    const mediaDir = path.join(vaultRoot, 'works', 'w1');
    const movedDir = path.join(vaultRoot, 'moved');
    const w2Dir = path.join(vaultRoot, 'works', 'w2');
    const pExc = path.join(mediaDir, 'exc.jpg');
    const pHid = path.join(mediaDir, 'hid.jpg');
    const pVis = path.join(mediaDir, 'vis.jpg');
    const pW2 = path.join(w2Dir, 'w2_only.jpg');
    await writePatternJpeg(pExc, 17);
    await writePatternJpeg(pHid, 2029);
    await writePatternJpeg(pVis, 88881);
    await writePatternJpeg(pW2, 99999);

    let stacks: ImageStack[] = [
      makePhotoStack({
        shotKey: 'sk-exc',
        invNo: 'INV-0001',
        files: [makeFileRecord('f-exc', pExc, vaultRoot, { imageDataHash: 'h-exc-1', xmpDocId: null, pdq: null })],
        destinations: ['website'],
      }),
      makePhotoStack({
        shotKey: 'sk-hid',
        invNo: 'INV-0001',
        files: [makeFileRecord('f-hid', pHid, vaultRoot, { imageDataHash: 'h-hid-1', xmpDocId: null, pdq: null })],
        destinations: ['website'],
      }),
      makePhotoStack({
        shotKey: 'sk-vis',
        invNo: 'INV-0001',
        files: [makeFileRecord('f-vis', pVis, vaultRoot, { imageDataHash: 'h-vis-1', xmpDocId: null, pdq: null })],
        destinations: ['website'],
      }),
      makePhotoStack({
        shotKey: 'sk-w2',
        invNo: 'INV-0002',
        files: [makeFileRecord('f-w2', pW2, vaultRoot, { imageDataHash: 'h-w2-1', xmpDocId: null, pdq: null })],
        destinations: ['website'],
      }),
    ];
    const artworks = [
      makeArtwork('INV-0001', 'Work One', mediaDir),
      makeArtwork('INV-0002', 'Work Two', w2Dir),
    ];

    const idExc = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-exc-1' }])!;
    const idHid = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-hid-1' }])!;
    const idVis = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-vis-1' }])!;
    const idW2 = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-w2-1' }])!;

    const { portfolioService, websiteService } = makeServices({
      getArtworks: () => artworks,
      getStacks: () => stacks,
    });

    const loaded = await portfolioService.load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(
      (await portfolioService.saveMaster({ ...loaded.data.master.data, excludedShots: [idExc, idW2] })).ok,
    ).toBe(true);
    expect(
      (await portfolioService.saveVersion({ ...loaded.data.versions[0].data, hiddenShots: [idHid] })).ok,
    ).toBe(true);

    // Edit pixels, rename, and move all excluded/hidden photos; keep IDs and pdq null.
    fs.mkdirSync(movedDir, { recursive: true });
    const pExc2 = path.join(movedDir, 'exc_edited.jpg');
    const pHid2 = path.join(movedDir, 'hid_edited.jpg');
    const pW2_2 = path.join(movedDir, 'w2_edited.jpg');
    await sharp(pExc).modulate({ brightness: 1.07, saturation: 1.15 }).jpeg({ quality: 82 }).toFile(pExc2);
    await sharp(pHid).modulate({ brightness: 0.94, saturation: 1.1 }).jpeg({ quality: 82 }).toFile(pHid2);
    await sharp(pW2).modulate({ brightness: 1.05, saturation: 1.12 }).jpeg({ quality: 82 }).toFile(pW2_2);

    stacks = [
      makePhotoStack({
        shotKey: 'sk-exc-moved',
        invNo: 'INV-0001',
        files: [makeFileRecord('f-exc-2', pExc2, vaultRoot, { imageDataHash: 'h-exc-2', xmpDocId: null, pdq: null })],
        destinations: ['website'],
      }),
      makePhotoStack({
        shotKey: 'sk-hid-moved',
        invNo: 'INV-0001',
        files: [makeFileRecord('f-hid-2', pHid2, vaultRoot, { imageDataHash: 'h-hid-2', xmpDocId: null, pdq: null })],
        destinations: ['website'],
      }),
      makePhotoStack({
        shotKey: 'sk-vis',
        invNo: 'INV-0001',
        files: [makeFileRecord('f-vis', pVis, vaultRoot, { imageDataHash: 'h-vis-1', xmpDocId: null, pdq: null })],
        destinations: ['website'],
      }),
      // Work Two's only photo was edited after exclusion -> whole work must stay out.
      makePhotoStack({
        shotKey: 'sk-w2-moved',
        invNo: 'INV-0002',
        files: [makeFileRecord('f-w2-2', pW2_2, vaultRoot, { imageDataHash: 'h-w2-2', xmpDocId: null, pdq: null })],
        destinations: ['website'],
      }),
      // Unmarked cloud-only photo must NOT block export.
      makePhotoStack({
        shotKey: 'sk-cloud-unmarked',
        invNo: 'INV-0001',
        files: [
          makeFileRecord('f-cloud-u', '/nonexistent/cloud_unmarked.jpg', vaultRoot, {
            isDataless: true,
            imageDataHash: 'h-cloud-u',
          }),
        ],
        destinations: ['portfolio'],
      }),
    ];

    const res = await websiteService.export();
    expect(res).toMatchObject({ workCount: 1, imageCount: 1 });
    const cat = readCatalogue(vaultRoot);
    expect(cat.works.map((w) => w.id)).toEqual(['INV-0001']);
    expect(cat.works[0].images.map((i) => i.file)).toEqual([`images/${idVis}.jpg`]);
    expect(readKit(vaultRoot).has('works/INV-0002.md')).toBe(false);

    // Cloud-only photo that WOULD be published stops export and preserves the previous kit.
    const before = readKit(vaultRoot);
    stacks = [
      ...stacks,
      makePhotoStack({
        shotKey: 'sk-cloud-pub',
        invNo: 'INV-0001',
        files: [
          makeFileRecord('f-cloud-p', '/nonexistent/cloud_pub.jpg', vaultRoot, {
            isDataless: true,
            imageDataHash: 'h-cloud-p',
          }),
        ],
        destinations: ['website'],
      }),
    ];
    await expect(websiteService.export()).rejects.toThrow(/stored in the cloud/);
    expect(readKit(vaultRoot)).toEqual(before);
  });

  it('never leaks private-text or EXIF canaries into the website kit', async () => {
    const wIncDir = path.join(vaultRoot, 'works', 'inc');
    const wOutDir = path.join(vaultRoot, 'works', 'out');
    const sharedDir = path.join(vaultRoot, 'works', 'shared');
    const evDir = path.join(vaultRoot, 'events', 'ev');
    const pInc = path.join(wIncDir, 'inc.jpg');
    const pUnm = path.join(wIncDir, 'unm.jpg');
    const pExc = path.join(wIncDir, 'exc.jpg');
    const pHid = path.join(wIncDir, 'hid.jpg');
    const pOut = path.join(wOutDir, 'out.jpg');
    for (const [i, p] of [pInc, pUnm, pExc, pHid, pOut].entries()) {
      await writePatternJpeg(p, 700 + i * 53, { exifCanary: true });
    }

    const texts = new Map<string, string>();
    const textStacks: ImageStack[] = [];
    const addText = (folder: string, name: string, content: string): void => {
      const fsPath = path.join(folder, name);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(fsPath, content, 'utf8');
      const file = makeFileRecord(`t-${texts.size}`, fsPath, vaultRoot, {
        fileNameNfc: name,
        assetRole: 'accompanying_text',
        imageRole: 'other',
      });
      texts.set(file.fileId, content);
      textStacks.push(makeTextStack(file));
    };

    addText(wIncDir, 'opis.txt', 'PUBLIC_WEB_WORK_OPIS');
    addText(wIncDir, 'contract.txt', 'CANARY_CONTRACT');
    addText(path.join(wIncDir, 'notes'), 'description.txt', 'CANARY_NESTED_DESC');
    addText(sharedDir, 'opis.txt', 'CANARY_SHARED_OPIS');
    addText(wOutDir, 'opis.txt', 'CANARY_OUT_WORK_OPIS');
    addText(evDir, 'opis.txt', 'PUBLIC_WEB_EVENT_OPIS');
    addText(evDir, 'agreement.md', 'CANARY_EVENT_AGREEMENT');

    const ev = makeEvent('ev_pub', 'Public Show', evDir);
    const artworks = [
      makeArtwork('INV-0001', 'Included Work', wIncDir, [ev]),
      makeArtwork('INV-0002', 'CANARY_OUT_WORK_TITLE', wOutDir),
    ];
    const stacks: ImageStack[] = [
      makePhotoStack({
        shotKey: 'sk-inc',
        invNo: 'INV-0001',
        files: [makeFileRecord('f-inc', pInc, vaultRoot, { imageDataHash: 'h-web-inc' })],
        destinations: ['website'],
        captionExtra: 'PUBLIC_WEB_CAPTION',
        shotDescription: 'PUBLIC_WEB_DESC',
        shotNote: 'CANARY_SHOT_NOTE',
        photographer: 'CANARY_PHOTOGRAPHER',
        credit: 'CANARY_CREDIT',
        copyright: 'CANARY_COPYRIGHT',
        keywords: ['CANARY_KEYWORD'],
        eventId: 'ev_pub',
      }),
      makePhotoStack({
        shotKey: 'sk-unm',
        invNo: 'INV-0001',
        files: [makeFileRecord('f-unm', pUnm, vaultRoot, { imageDataHash: 'h-web-unm' })],
        destinations: ['portfolio'],
        captionExtra: 'CANARY_UNMARKED_CAPTION',
        shotDescription: 'CANARY_UNMARKED_DESC',
      }),
      makePhotoStack({
        shotKey: 'sk-exc',
        invNo: 'INV-0001',
        files: [makeFileRecord('f-exc', pExc, vaultRoot, { imageDataHash: 'h-web-exc' })],
        destinations: ['website'],
        captionExtra: 'CANARY_EXC_CAPTION',
      }),
      makePhotoStack({
        shotKey: 'sk-hid',
        invNo: 'INV-0001',
        files: [makeFileRecord('f-hid', pHid, vaultRoot, { imageDataHash: 'h-web-hid' })],
        destinations: ['website'],
        captionExtra: 'CANARY_HID_CAPTION',
      }),
      makePhotoStack({
        shotKey: 'sk-out',
        invNo: 'INV-0002',
        files: [makeFileRecord('f-out', pOut, vaultRoot, { imageDataHash: 'h-web-out' })],
        destinations: ['website'],
        captionExtra: 'CANARY_OUT_CAPTION',
      }),
      ...textStacks,
    ];

    const idExc = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-web-exc' }])!;
    const idHid = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-web-hid' }])!;
    const idInc = deriveShotId([{ imageRole: 'web', imageDataHash: 'h-web-inc' }])!;

    const { portfolioService, websiteService } = makeServices({
      getArtworks: () => artworks,
      getEvents: () => [ev],
      getStacks: () => stacks,
      getTexts: () => texts,
      artistProfile: {
        artistName: 'Marcel Broodthaers',
        email: 'CANARY_EMAIL@example.invalid',
        representedGallery: 'CANARY_GALLERY',
        birthDate: 'CANARY_BIRTH',
        privateNotes: 'CANARY_PRIVATE_NOTES',
      },
    });

    const loaded = await portfolioService.load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(
      (await portfolioService.saveMaster({ ...loaded.data.master.data, excludedShots: [idExc], excludedWorks: ['INV-0002'] })).ok,
    ).toBe(true);
    expect(
      (await portfolioService.saveVersion({ ...loaded.data.versions[0].data, hiddenShots: [idHid] })).ok,
    ).toBe(true);

    const res = await websiteService.export();
    expect(res).toMatchObject({ workCount: 1, imageCount: 1 });
    const kit = readKit(vaultRoot);
    const allBytes = Buffer.concat([...kit.values()]).toString('latin1');

    for (const canary of [
      'CANARY_CONTRACT',
      'CANARY_NESTED_DESC',
      'CANARY_SHARED_OPIS',
      'CANARY_OUT_WORK_OPIS',
      'CANARY_OUT_WORK_TITLE',
      'CANARY_EVENT_AGREEMENT',
      'CANARY_SHOT_NOTE',
      'CANARY_PHOTOGRAPHER',
      'CANARY_CREDIT',
      'CANARY_COPYRIGHT',
      'CANARY_KEYWORD',
      'CANARY_UNMARKED_CAPTION',
      'CANARY_UNMARKED_DESC',
      'CANARY_EXC_CAPTION',
      'CANARY_HID_CAPTION',
      'CANARY_OUT_CAPTION',
      'CANARY_EMAIL',
      'CANARY_GALLERY',
      'CANARY_BIRTH',
      'CANARY_PRIVATE_NOTES',
      CANARY_EXIF_ARTIST,
      tmp,
    ]) {
      expect(allBytes, `Website kit leaked ${canary}`).not.toContain(canary);
    }

    for (const expected of [
      'PUBLIC_WEB_WORK_OPIS',
      'PUBLIC_WEB_EVENT_OPIS',
      'PUBLIC_WEB_CAPTION',
      'PUBLIC_WEB_DESC',
    ]) {
      expect(allBytes).toContain(expected);
    }

    const meta = await sharp(kit.get(`images/${idInc}.jpg`)!).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
  });

  it('exports a 100-work smoke kit with mixed marks and exclusions cleanly', async () => {
    const sharedDir = path.join(vaultRoot, 'works', 'smoke');
    const sourceJpg = path.join(sharedDir, 'base.jpg');
    await writePatternJpeg(sourceJpg, 4242, { width: 96, height: 72 });

    const artworks: ArtworkSummary[] = [];
    const stacks: ImageStack[] = [];
    const excludedWorks: string[] = [];
    const excludedShots: string[] = [];

    for (let i = 1; i <= 100; i += 1) {
      const id = `INV-${String(i).padStart(4, '0')}`;
      artworks.push(makeArtwork(id, `Smoke Work ${i}`, null));
      const markedHash = `sm-m-${i}`;
      const unmarkedHash = `sm-u-${i}`;
      stacks.push(
        makePhotoStack({
          shotKey: `sm-sk-m-${i}`,
          invNo: id,
          files: [makeFileRecord(`sm-f-m-${i}`, sourceJpg, vaultRoot, { imageDataHash: markedHash })],
          destinations: ['website'],
          captionExtra: `MARKED_${i}`,
        }),
        makePhotoStack({
          shotKey: `sm-sk-u-${i}`,
          invNo: id,
          files: [makeFileRecord(`sm-f-u-${i}`, sourceJpg, vaultRoot, { imageDataHash: unmarkedHash })],
          destinations: ['portfolio'],
          captionExtra: `UNMARKED_${i}`,
        }),
      );
      if (i <= 10) excludedWorks.push(id);
      if (i > 10 && i <= 20) {
        excludedShots.push(deriveShotId([{ imageRole: 'web', imageDataHash: markedHash }])!);
      }
    }

    const { portfolioService, websiteService } = makeServices({
      getArtworks: () => artworks,
      getStacks: () => stacks,
    });
    const loaded = await portfolioService.load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(
      (await portfolioService.saveMaster({ ...loaded.data.master.data, excludedWorks, excludedShots })).ok,
    ).toBe(true);

    const result = await websiteService.export();
    expect(result).toMatchObject({ workCount: 80, imageCount: 80 });
    const cat = readCatalogue(vaultRoot);
    expect(cat.works).toHaveLength(80);
    for (const wId of excludedWorks) {
      expect(cat.works.some((w) => w.id === wId)).toBe(false);
    }
    const kitFiles = new Set(readKit(vaultRoot).keys());
    for (const shotId of excludedShots) {
      expect(kitFiles.has(`images/${shotId}.jpg`)).toBe(false);
    }
    const catText = readKit(vaultRoot).get('catalogue.json')!.toString('utf8');
    for (let i = 1; i <= 100; i += 1) {
      expect(catText).not.toContain(`"UNMARKED_${i}"`);
    }
  }, 60_000);
});
