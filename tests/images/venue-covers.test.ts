import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { resolveArchiveCachePaths } from '../../src/core/db/paths';
import { executeIngestPlan, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import type { FsEntryStat, PlatformAdapter } from '../../src/core/platform/types';
import { readOrCreateVaultId } from '../../src/core/vault/vault-id';
import { enqueueVenueCoverAuto } from '../../src/core/images/venue-cover-resolver';
import { FunctionalImageStore } from '../../src/core/images/functional-image-store';
import type { ArtworkObjectEntry } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

function makeArtwork(invNo: string, title: string, year = '2026'): ArtworkObjectEntry {
  return {
    invNo,
    title,
    creator: 'Marcel Broodthaers',
    year,
    medium: 'Oil on canvas',
    artworkType: 'painting',
    heightCm: 100,
    widthCm: 80,
    depthCm: null,
    dimensionsRaw: '100 × 80 cm',
    copyright: '© Marcel Broodthaers',
  };
}

describe('Venue covers end-to-end (ArchiveService + FunctionalImageStore)', () => {
  let engine: PersistentExifToolEngine;
  const temps: string[] = [];

  beforeAll(() => {
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
  });

  afterEach(() => {
    while (temps.length > 0) {
      cleanupTempDir(temps.pop()!);
    }
  });

  function setupDirs() {
    const root = createTempDir('teka-venue-cover-');
    temps.push(root);
    const archiveDir = path.join(root, 'vault');
    const cacheDir = path.join(root, 'cache');
    const dataDir = path.join(root, 'data');
    const stagingDir = path.join(root, 'staging');
    fs.mkdirSync(archiveDir, { recursive: true });
    return { root, archiveDir, cacheDir, dataDir, stagingDir };
  }

  function makeToggleablePlatform(
    cacheDir: string,
    dataDir: string,
    datalessMatcher?: (rawPath: string) => boolean,
  ): PlatformAdapter {
    const base = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: dataDir,
    });
    if (!datalessMatcher) return base;
    return {
      platformName: base.platformName,
      getCacheBaseDir: () => base.getCacheBaseDir(),
      getDataBaseDir: () => base.getDataBaseDir(),
      getConfigBaseDir: () => base.getConfigBaseDir(),
      disableDatalessMaterializationForThread: () => base.disableDatalessMaterializationForThread(),
      coordinatedReplace: (s, t) => base.coordinatedReplace(s, t),
      coordinatedMove: (s, d) => base.coordinatedMove(s, d),
      async statEntry(rawFsPath: string): Promise<FsEntryStat> {
        const st = await base.statEntry(rawFsPath);
        if (datalessMatcher(rawFsPath)) return { ...st, isDataless: true };
        return st;
      },
    };
  }

  async function ingestExhibition(params: {
    svc: ArchiveService;
    platform: PlatformAdapter;
    archiveDir: string;
    stagingDir: string;
    dropDir: string;
    year: string;
    showTitle: string;
    venue: string;
    city?: string;
    country?: string;
    items: Array<{
      fileName: string;
      color: { r: number; g: number; b: number };
      visibleArtworks: ArtworkObjectEntry[];
      stackOrder?: number;
    }>;
  }) {
    fs.mkdirSync(params.dropDir, { recursive: true });
    for (const item of params.items) {
      fs.writeFileSync(
        path.join(params.dropDir, item.fileName),
        await makeJpegBuffer(400, 300, item.color),
      );
    }
    const cards = await scanIncomingFolder(params.dropDir, params.platform);
    const byName = new Map(cards.map((c) => [c.files[0].fileNameNfc, c]));

    const planHandle = await params.svc.planIngest({
      branch: 'exhibition',
      inputFolder: params.dropDir,
      targetArchiveRoot: params.archiveDir,
      exhibition: {
        eventKind: 'gallery',
        showKind: 'solo',
        year: params.year,
        showTitle: params.showTitle,
        venue: params.venue,
        city: params.city ?? 'Brussels',
        country: params.country ?? 'Belgium',
        curator: [],
        photographer: 'Example Photo',
        credit: 'Example Photo',
      },
      items: params.items.map((item) => ({
        cardId: byName.get(item.fileName)!.cardId,
        classification: 'view' as const,
        viewKind: 'install',
        visibleArtworks: item.visibleArtworks,
      })),
    });
    const plan = params.svc.getPendingIngestPlan(planHandle.planId);
    if (!plan) throw new Error('missing plan');
    expect(plan.validation.valid).toBe(true);
    await executeIngestPlan(plan, {
      platform: params.platform,
      exiftool: engine,
      stagingRootDir: params.stagingDir,
    });
    await params.svc.rescanArchive();
  }

  function coverDirFor(archiveDir: string, cacheDir: string, dataDir: string): string {
    const vaultId = readOrCreateVaultId(archiveDir);
    const paths = resolveArchiveCachePaths(cacheDir, archiveDir, {
      dataBaseDir: dataDir,
      vaultId,
    });
    return path.join(paths.imagesDir, 'venues');
  }

  it('picks shot with most artworks across venue events ignoring manual stackOrder, does not auto-refresh, and refreshes on demand', async () => {
    const { root, archiveDir, cacheDir, dataDir, stagingDir } = setupDirs();
    const platform = makeToggleablePlatform(cacheDir, dataDir);
    const svc = new ArchiveService(platform, engine);
    const w1 = makeArtwork('TK-26-V01', 'Alpha');
    const w2 = makeArtwork('TK-26-V02', 'Beta');
    const w3 = makeArtwork('TK-26-V03', 'Gamma');
    const w4 = makeArtwork('TK-26-V04', 'Delta');

    try {
      await svc.openArchive(archiveDir);
      await ingestExhibition({
        svc,
        platform,
        archiveDir,
        stagingDir,
        dropDir: path.join(root, 'drop-1'),
        year: '2025',
        showTitle: 'First Show',
        venue: 'Example Gallery',
        items: [
          { fileName: '01_narrow.jpg', color: { r: 220, g: 20, b: 20 }, visibleArtworks: [w1] },
          { fileName: '02_wide.jpg', color: { r: 20, g: 200, b: 40 }, visibleArtworks: [w1, w2, w3] },
        ],
      });

      // Even if user puts the 1-artwork shot FIRST in manual stack order, auto cover picks the 3-artwork shot.
      const venuesDir = coverDirFor(archiveDir, cacheDir, dataDir);
      expect(venuesDir.startsWith(archiveDir)).toBe(false);
      const index1 = JSON.parse(fs.readFileSync(path.join(venuesDir, 'index.json'), 'utf8'));
      const venue1 = svc.listVenues()[0];
      expect(venue1.cover?.fileName).toBe('Example-Gallery_cover.jpg');
      expect(venue1.cover?.origin).toBe('auto');
      expect(venue1.cover?.missing).toBe(false);

      const coverPath = path.join(venuesDir, 'Example-Gallery_cover.jpg');
      expect(svc.getFunctionalImageFile('venues', 'Example-Gallery_cover.jpg')).toEqual({
        status: 'ready',
        path: coverPath,
        mimeType: 'image/jpeg',
      });
      expect(svc.getFunctionalImageFile('venues', '../escape.jpg')).toEqual({
        status: 'forbidden',
      });
      expect(svc.getFunctionalImageFile('other', 'x.jpg')).toEqual({
        status: 'forbidden',
      });
      const coverMeta = await sharp(coverPath).metadata();
      expect(coverMeta.format).toBe('jpeg');
      expect(coverMeta.width).toBe(900);
      expect(coverMeta.height).toBe(600);
      expect(coverMeta.exif).toBeUndefined();
      expect(coverMeta.xmp).toBeUndefined();

      const firstEntry = index1.entries[venue1.venueKey];
      const firstFile = svc.getFileById(firstEntry.source.fileId);
      expect(firstFile?.fileNameNfc).toContain('02');

      // Flip manual order so the 1-artwork shot is order 1, delete cover, rescan -> still picks 3-artwork shot.
      const shots = svc.listStacks({});
      const narrowShot = shots.find((s) => s.files.some((f) => f.fileNameNfc.includes('01')));
      const wideShot = shots.find((s) => s.files.some((f) => f.fileNameNfc.includes('02')));
      expect(narrowShot && wideShot).toBeTruthy();
      await svc.reorderStacks([narrowShot!.shotKey, wideShot!.shotKey]);

      fs.rmSync(coverPath);
      await svc.rescanArchive();
      const rebuiltEntry = JSON.parse(fs.readFileSync(path.join(venuesDir, 'index.json'), 'utf8'))
        .entries[venue1.venueKey];
      expect(svc.getFileById(rebuiltEntry.source.fileId)?.fileNameNfc).toContain('02');

      // Add a SECOND event at the same venue with 4 artworks. One-time rule: rescan does NOT replace existing cover!
      await ingestExhibition({
        svc,
        platform,
        archiveDir,
        stagingDir,
        dropDir: path.join(root, 'drop-2'),
        year: '2026',
        showTitle: 'Second Show',
        venue: 'Example Gallery',
        items: [
          {
            fileName: '01_huge.jpg',
            color: { r: 20, g: 40, b: 220 },
            visibleArtworks: [w1, w2, w3, w4],
          },
        ],
      });
      const afterSecond = JSON.parse(fs.readFileSync(path.join(venuesDir, 'index.json'), 'utf8'))
        .entries[venue1.venueKey];
      expect(afterSecond.source.fileId).toBe(firstEntry.source.fileId);

      // Manual Refresh DOES re-search across all events and pick the 4-artwork blue shot!
      const refreshRes = await svc.refreshVenueCover(venue1.venueKey);
      expect(refreshRes.ok).toBe(true);
      expect(refreshRes.cover?.origin).toBe('auto');
      const afterRefresh = JSON.parse(fs.readFileSync(path.join(venuesDir, 'index.json'), 'utf8'))
        .entries[venue1.venueKey];
      expect(afterRefresh.source.fileId).not.toBe(firstEntry.source.fileId);
      const { data: px } = await sharp(coverPath).raw().toBuffer({ resolveWithObject: true });
      expect(px[2]).toBeGreaterThan(px[0] + 100); // strongly blue
    } finally {
      await svc.close();
    }
  });

  it('supports manual TEKA & disk picks, blocks unconfirmed refresh, processes disk image, and recovers missing files gracefully', async () => {
    const { root, archiveDir, cacheDir, dataDir, stagingDir } = setupDirs();
    const platform = makeToggleablePlatform(cacheDir, dataDir);
    const svc = new ArchiveService(platform, engine);
    const w1 = makeArtwork('TK-26-M01', 'One');
    const w2 = makeArtwork('TK-26-M02', 'Two');

    try {
      await svc.openArchive(archiveDir);
      await ingestExhibition({
        svc,
        platform,
        archiveDir,
        stagingDir,
        dropDir: path.join(root, 'drop-m'),
        year: '2026',
        showTitle: 'Manual Show',
        venue: 'Galeria Łódzka',
        city: 'Łódź',
        country: 'Poland',
        items: [
          { fileName: '01_red.jpg', color: { r: 220, g: 20, b: 20 }, visibleArtworks: [w1] },
          { fileName: '02_green.jpg', color: { r: 20, g: 200, b: 20 }, visibleArtworks: [w1, w2] },
        ],
      });

      const venue = svc.listVenues()[0];
      expect(venue.name).toBe('Galeria Łódzka');
      expect(venue.cover?.fileName).toBe('Galeria-Lodzka_cover.jpg');
      const venuesDir = coverDirFor(archiveDir, cacheDir, dataDir);
      const coverPath = path.join(venuesDir, 'Galeria-Lodzka_cover.jpg');

      // Manual pick from TEKA (the 1-artwork red photo)
      const candidates = svc.listVenueCoverCandidates(venue.venueKey);
      expect(candidates.length).toBeGreaterThanOrEqual(2);
      const redCandidate = candidates.find((c) => c.artworkCount === 1);
      expect(redCandidate).toBeTruthy();
      const tekaRes = await svc.setVenueCoverFromTeka(venue.venueKey, redCandidate!.fileId);
      expect(tekaRes.ok).toBe(true);
      expect(tekaRes.cover?.origin).toBe('teka');

      // Rescan never replaces manual TEKA choice.
      await svc.rescanArchive();
      expect(svc.listVenues()[0].cover?.origin).toBe('teka');

      // Refresh without force asks for confirmation.
      const unforced = await svc.refreshVenueCover(venue.venueKey);
      expect(unforced.ok).toBe(false);
      expect(unforced.requiresConfirmation).toBe(true);

      // Missing manual TEKA cover file on disk rebuilds from recorded vault photo keeping origin=teka.
      fs.rmSync(coverPath);
      await svc.rescanArchive();
      const afterTekaRebuild = svc.listVenues()[0];
      expect(afterTekaRebuild.cover?.origin).toBe('teka');
      expect(afterTekaRebuild.cover?.missing).toBe(false);
      expect(fs.existsSync(coverPath)).toBe(true);

      // Pick from disk: 1200x1200 purple PNG processed into 900x600 metadata-free JPEG at stable name.
      const diskPng = path.join(root, 'my-custom-cover.png');
      fs.writeFileSync(
        diskPng,
        await sharp({
          create: { width: 1200, height: 1200, channels: 4, background: { r: 150, g: 30, b: 190, alpha: 1 } },
        })
          .withMetadata({ exif: { IFD0: { Artist: 'Marcel Broodthaers' } } })
          .png()
          .toBuffer(),
      );
      const diskRes = await svc.setVenueCoverFromDisk(venue.venueKey, diskPng);
      expect(diskRes.ok).toBe(true);
      expect(diskRes.cover?.origin).toBe('disk');
      expect(diskRes.cover?.fileName).toBe('Galeria-Lodzka_cover.jpg');
      const diskMeta = await sharp(coverPath).metadata();
      expect(diskMeta.format).toBe('jpeg');
      expect(diskMeta.width).toBe(900);
      expect(diskMeta.height).toBe(600);
      expect(diskMeta.exif).toBeUndefined();

      // Unreadable disk file fails with plain message and keeps existing cover intact.
      const badFile = path.join(root, 'notes.txt');
      fs.writeFileSync(badFile, 'not a picture');
      const badRes = await svc.setVenueCoverFromDisk(venue.venueKey, badFile);
      expect(badRes.ok).toBe(false);
      expect(badRes.reason).toBe('UNREADABLE_IMAGE');
      expect(badRes.message).toMatch(/could not read/i);
      expect(svc.listVenues()[0].cover?.origin).toBe('disk');

      // A damaged or newer record of covers is left alone, and so is every picture.
      const indexPath = path.join(venuesDir, 'index.json');
      const goodIndex = fs.readFileSync(indexPath, 'utf8');
      const manualJpeg = fs.readFileSync(coverPath);
      const newerIndex = JSON.stringify({ ...JSON.parse(goodIndex), schemaVersion: 2 });
      for (const bad of ['{ torn', 'null', '{}', newerIndex]) {
        fs.writeFileSync(indexPath, bad);
        await svc.rescanArchive();
        expect(svc.listVenues()[0].cover).toBeUndefined();
        for (const res of [
          await svc.refreshVenueCover(venue.venueKey, { force: true }),
          await svc.setVenueCoverFromTeka(venue.venueKey, redCandidate!.fileId),
          await svc.setVenueCoverFromDisk(venue.venueKey, diskPng),
        ]) {
          expect(res.ok).toBe(false);
          expect(res.reason).toBe('UNREADABLE_INDEX');
          expect(res.message).toMatch(/changed nothing/);
        }
        expect(fs.readFileSync(indexPath, 'utf8')).toBe(bad);
        expect(fs.readFileSync(coverPath).equals(manualJpeg)).toBe(true);
      }
      fs.writeFileSync(indexPath, goodIndex);

      // Delete manual disk cover file -> rescan must NOT overwrite choice; marks missing + returns fallbackFileId!
      fs.rmSync(coverPath);
      await svc.rescanArchive();
      const afterDiskMissing = svc.listVenues()[0];
      expect(afterDiskMissing.cover?.origin).toBe('disk');
      expect(afterDiskMissing.cover?.missing).toBe(true);
      expect(afterDiskMissing.cover?.fileName).toBeNull();
      expect(afterDiskMissing.cover?.fallbackFileId).toBeTruthy();
      expect(fs.existsSync(coverPath)).toBe(false);

      // Force refresh replaces manual choice with auto.
      const forced = await svc.refreshVenueCover(venue.venueKey, { force: true });
      expect(forced.ok).toBe(true);
      expect(forced.cover?.origin).toBe('auto');
      expect(forced.cover?.missing).toBe(false);
      expect(fs.existsSync(coverPath)).toBe(true);
    } finally {
      await svc.close();
    }
  });

  it('skips Drive-only photos and upgrades automatically once downloaded', async () => {
    const { root, archiveDir, cacheDir, dataDir, stagingDir } = setupDirs();
    let hideWideShot = false;
    const platform = makeToggleablePlatform(cacheDir, dataDir, (rawPath) =>
      hideWideShot && path.basename(rawPath).includes('02'),
    );
    const svc = new ArchiveService(platform, engine);
    const w1 = makeArtwork('TK-26-C01', 'Cloud One');
    const w2 = makeArtwork('TK-26-C02', 'Cloud Two');
    const w3 = makeArtwork('TK-26-C03', 'Cloud Three');

    try {
      await svc.openArchive(archiveDir);
      await ingestExhibition({
        svc,
        platform,
        archiveDir,
        stagingDir,
        dropDir: path.join(root, 'drop-cloud'),
        year: '2026',
        showTitle: 'Cloud Show',
        venue: 'Example Gallery',
        items: [
          { fileName: '01_local.jpg', color: { r: 220, g: 30, b: 30 }, visibleArtworks: [w1] },
          { fileName: '02_cloud.jpg', color: { r: 20, g: 200, b: 40 }, visibleArtworks: [w1, w2, w3] },
        ],
      });

      // Remove auto cover, hide the 3-artwork shot as Drive-only, and rescan.
      const venuesDir = coverDirFor(archiveDir, cacheDir, dataDir);
      const coverPath = path.join(venuesDir, 'Example-Gallery_cover.jpg');
      fs.rmSync(coverPath);
      fs.rmSync(path.join(venuesDir, 'index.json'));
      hideWideShot = true;
      await svc.rescanArchive();

      const venue1 = svc.listVenues()[0];
      const entryWhileCloud = JSON.parse(fs.readFileSync(path.join(venuesDir, 'index.json'), 'utf8'))
        .entries[venue1.venueKey];
      expect(entryWhileCloud.pendingRetry).toBe(true);
      expect(svc.getFileById(entryWhileCloud.source.fileId)?.fileNameNfc).toContain('01');

      // Now the Drive-only 3-artwork shot becomes local; next rescan upgrades automatically!
      hideWideShot = false;
      await svc.rescanArchive();
      const entryAfterDownload = JSON.parse(
        fs.readFileSync(path.join(venuesDir, 'index.json'), 'utf8'),
      ).entries[venue1.venueKey];
      expect(entryAfterDownload.pendingRetry).toBeUndefined();
      expect(svc.getFileById(entryAfterDownload.source.fileId)?.fileNameNfc).toContain('02');
    } finally {
      await svc.close();
    }
  });

  it('keeps cover and renames file safely when a venue is renamed via correctEvent', async () => {
    const { root, archiveDir, cacheDir, dataDir, stagingDir } = setupDirs();
    const platform = makeToggleablePlatform(cacheDir, dataDir);
    const svc = new ArchiveService(platform, engine);
    const w1 = makeArtwork('TK-26-R01', 'Rename Work');

    try {
      await svc.openArchive(archiveDir);
      await ingestExhibition({
        svc,
        platform,
        archiveDir,
        stagingDir,
        dropDir: path.join(root, 'drop-ren'),
        year: '2026',
        showTitle: 'Rename Show',
        venue: 'Old Gallery',
        items: [
          { fileName: '01_view.jpg', color: { r: 200, g: 120, b: 30 }, visibleArtworks: [w1] },
        ],
      });

      const oldVenue = svc.listVenues()[0];
      const diskPng = path.join(root, 'custom.png');
      fs.writeFileSync(
        diskPng,
        await sharp({
          create: { width: 500, height: 400, channels: 3, background: { r: 10, g: 120, b: 200 } },
        })
          .png()
          .toBuffer(),
      );
      await svc.setVenueCoverFromDisk(oldVenue.venueKey, diskPng);

      const venuesDir = coverDirFor(archiveDir, cacheDir, dataDir);
      expect(fs.existsSync(path.join(venuesDir, 'Old-Gallery_cover.jpg'))).toBe(true);

      const eventId = oldVenue.events[0].eventId;
      await svc.correctEvent(eventId, { venue: 'Café Müller' });

      const venuesAfter = svc.listVenues();
      expect(venuesAfter).toHaveLength(1);
      expect(venuesAfter[0].name).toBe('Café Müller');
      expect(venuesAfter[0].cover?.origin).toBe('disk');
      expect(venuesAfter[0].cover?.fileName).toBe('Cafe-Muller_cover.jpg');
      expect(venuesAfter[0].cover?.missing).toBe(false);
      expect(fs.existsSync(path.join(venuesDir, 'Cafe-Muller_cover.jpg'))).toBe(true);
      expect(fs.existsSync(path.join(venuesDir, 'Old-Gallery_cover.jpg'))).toBe(false);
    } finally {
      await svc.close();
    }
  });

  it('serializes cover writes with deferred promises so manual picks win over in-flight auto reconciles', async () => {
    const { root, archiveDir, cacheDir, dataDir, stagingDir } = setupDirs();
    const platform = makeToggleablePlatform(cacheDir, dataDir);
    const svc = new ArchiveService(platform, engine);
    const w1 = makeArtwork('TK-26-Q01', 'Queue One');

    const deferred = () => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };

    try {
      await svc.openArchive(archiveDir);
      await ingestExhibition({
        svc,
        platform,
        archiveDir,
        stagingDir,
        dropDir: path.join(root, 'drop-queue'),
        year: '2026',
        showTitle: 'Queue Show',
        venue: 'Example Gallery',
        items: [
          { fileName: '01_green.jpg', color: { r: 20, g: 200, b: 40 }, visibleArtworks: [w1] },
        ],
      });

      const venue = svc.listVenues()[0];
      const venuesDir = coverDirFor(archiveDir, cacheDir, dataDir);
      const indexPath = path.join(venuesDir, 'index.json');
      const coverPath = path.join(venuesDir, 'Example-Gallery_cover.jpg');

      // Prepare a distinct bright-red manual image from disk.
      const manualRedPath = path.join(root, 'manual-red.png');
      fs.writeFileSync(
        manualRedPath,
        await sharp({
          create: { width: 600, height: 400, channels: 3, background: { r: 230, g: 20, b: 20 } },
        })
          .png()
          .toBuffer(),
      );

      // Remove existing auto cover so the next auto reconcile performs processAndWriteJpeg.
      fs.rmSync(coverPath);
      fs.rmSync(indexPath);

      const store = (svc as unknown as { venueCoverStore: FunctionalImageStore }).venueCoverStore;
      const realWrite = store.processAndWriteJpeg.bind(store);
      const autoStarted = deferred();
      const releaseAuto = deferred();
      let interceptedFirst = false;

      store.processAndWriteJpeg = async (sourcePath, fileName, opts) => {
        if (!interceptedFirst && path.basename(sourcePath).includes('01')) {
          interceptedFirst = true;
          autoStarted.resolve();
          await releaseAuto.promise;
        }
        return realWrite(sourcePath, fileName, opts);
      };

      // 1. Start auto reconcile and pause inside auto's JPEG write.
      const autoPromise = svc.reconcileVenueCovers();
      await autoStarted.promise;

      // 2. Trigger manual disk pick while auto is in-flight.
      let manualSettled = false;
      const manualPromise = svc.setVenueCoverFromDisk(venue.venueKey, manualRedPath).then((res) => {
        manualSettled = true;
        return res;
      });

      // Manual must wait until auto's in-flight write completes.
      await new Promise((r) => setTimeout(r, 40));
      expect(manualSettled).toBe(false);

      // Release auto; manual should now run immediately after and overwrite with red.
      releaseAuto.resolve();
      const [, manualRes] = await Promise.all([autoPromise, manualPromise]);
      expect(manualRes.ok).toBe(true);
      expect(manualRes.cover?.origin).toBe('disk');
      expect(manualRes.cover?.revision).toBe(2);

      // Verify index.json matches the red JPEG actually written to disk.
      const indexAfter1 = JSON.parse(fs.readFileSync(indexPath, 'utf8')).entries[venue.venueKey];
      expect(indexAfter1.origin).toBe('disk');
      expect(indexAfter1.revision).toBe(2);
      const { data: px1 } = await sharp(coverPath).raw().toBuffer({ resolveWithObject: true });
      expect(px1[0]).toBeGreaterThan(px1[1] + 100);

      // 3. Reverse direction: pause manual write and fire 4 concurrent auto reconciles.
      const manualStarted = deferred();
      const releaseManual = deferred();
      const secondManualBlue = path.join(root, 'manual-blue.png');
      fs.writeFileSync(
        secondManualBlue,
        await sharp({
          create: { width: 600, height: 400, channels: 3, background: { r: 20, g: 30, b: 230 } },
        })
          .png()
          .toBuffer(),
      );
      store.processAndWriteJpeg = async (sourcePath, fileName, opts) => {
        if (sourcePath === secondManualBlue) {
          manualStarted.resolve();
          await releaseManual.promise;
        }
        return realWrite(sourcePath, fileName, opts);
      };

      const manualBluePromise = svc.setVenueCoverFromDisk(venue.venueKey, secondManualBlue);
      await manualStarted.promise;

      const burstAutos = [
        svc.reconcileVenueCovers(),
        svc.reconcileVenueCovers(),
        svc.reconcileVenueCovers(),
        svc.reconcileVenueCovers(),
      ];
      releaseManual.resolve();
      const [blueRes] = await Promise.all([manualBluePromise, ...burstAutos]);
      expect(blueRes.ok).toBe(true);

      const indexAfter2 = JSON.parse(fs.readFileSync(indexPath, 'utf8')).entries[venue.venueKey];
      expect(indexAfter2.origin).toBe('disk');
      expect(indexAfter2.revision).toBe(3);
      const { data: px2 } = await sharp(coverPath).raw().toBuffer({ resolveWithObject: true });
      expect(px2[2]).toBeGreaterThan(px2[0] + 100);

      store.processAndWriteJpeg = realWrite;

      // 4. Verify auto coalescing executes at most twice for a burst of 5 calls.
      const queueStore = new FunctionalImageStore(path.join(root, 'coalesce-images'), 'venues');
      const gate = deferred();
      let runs = 0;
      const calls = Array.from({ length: 5 }, () =>
        enqueueVenueCoverAuto(queueStore, async () => {
          runs += 1;
          await gate.promise;
        }),
      );
      await new Promise((r) => setTimeout(r, 10));
      gate.resolve();
      await Promise.all(calls);
      expect(runs).toBeLessThanOrEqual(2);
    } finally {
      await svc.close();
    }
  });
});
