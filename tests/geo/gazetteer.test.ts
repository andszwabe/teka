import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import {
  countryForCity,
  nearestCity,
  searchCities,
} from '../../src/core/geo/gazetteer';
import { planIngest, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { generateArtworkInvNo } from '../../src/core/metadata/dual-layer';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { createDefaultBatchDefaults } from '../../src/shared/ingest-draft';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('Task 3: Offline gazetteer, GPS city detection & country derivation', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-geo-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  async function writeJpegWithGps(
    filePath: string,
    lat: number,
    lon: number,
  ): Promise<void> {
    const tmpSrc = `${filePath}.src.jpg`;
    fs.writeFileSync(tmpSrc, await makeJpegBuffer(640, 480));
    const latRef = lat >= 0 ? 'N' : 'S';
    const lonRef = lon >= 0 ? 'E' : 'W';
    await engine.writeMetadataToStaging(tmpSrc, filePath, [
      `-EXIF:GPSLatitude=${Math.abs(lat)}`,
      `-EXIF:GPSLatitudeRef=${latRef}`,
      `-EXIF:GPSLongitude=${Math.abs(lon)}`,
      `-EXIF:GPSLongitudeRef=${lonRef}`,
      '-EXIF:DateTimeOriginal=2026:07:10 12:00:00',
    ]);
    fs.rmSync(tmpSrc, { force: true });
  }

  it('derives PL/Poland for Warszawa (alias) and Krakow (accent-insensitive)', () => {
    const warszawa = countryForCity('Warszawa');
    expect(warszawa.countryCode).toBe('PL');
    expect(warszawa.countryName).toBe('Poland');
    expect(warszawa.ambiguous).toBe(false);

    const krakow = countryForCity('Krakow');
    expect(krakow.countryCode).toBe('PL');
    expect(krakow.countryName).toBe('Poland');
    expect(krakow.ambiguous).toBe(false);

    const searchKrak = searchCities('krak', 5);
    expect(searchKrak.some((c) => c.countryCode === 'PL' && c.city === 'Kraków')).toBe(true);

    const searchWwa = searchCities('Warszawa', 5);
    expect(searchWwa[0]).toMatchObject({ city: 'Warsaw', countryCode: 'PL', countryName: 'Poland' });
  });

  it('handles ambiguous multi-country cities: profile country wins when matched, else highest population', () => {
    // Cambridge exists in GB (145k), CA (129k), US (110k), NZ (15k)
    const defaultPick = countryForCity('Cambridge');
    expect(defaultPick.ambiguous).toBe(true);
    expect(defaultPick.countryCode).toBe('GB');
    expect(defaultPick.countryName).toBe('United Kingdom');
    expect(defaultPick.candidates.length).toBeGreaterThanOrEqual(3);

    const profileUs = countryForCity('Cambridge', 'United States');
    expect(profileUs.ambiguous).toBe(true);
    expect(profileUs.countryCode).toBe('US');
    expect(profileUs.countryName).toBe('United States');

    const profileCa = countryForCity('Cambridge', 'CA');
    expect(profileCa.ambiguous).toBe(true);
    expect(profileCa.countryCode).toBe('CA');
    expect(profileCa.countryName).toBe('Canada');

    // Springfield in GeoNames cities15000 (all 10 US cities -> highest population in US)
    const springfield = countryForCity('Springfield');
    expect(springfield.countryCode).toBe('US');
    expect(springfield.countryName).toBe('United States');
  });

  it('nearestCity resolves Warsaw within 60 km and returns null in open sea', () => {
    const warsaw = nearestCity(52.23, 21.01, 60);
    expect(warsaw).not.toBeNull();
    expect(warsaw!.city).toBe('Warsaw');
    expect(warsaw!.countryCode).toBe('PL');
    expect(warsaw!.countryName).toBe('Poland');
    expect(warsaw!.distanceKm).toBeLessThan(5);

    const openSea = nearestCity(0, -30, 60);
    expect(openSea).toBeNull();
  });

  it('extracts GPS from real EXIF on disk during prepareIncomingSource and ignores open-sea coordinates', async () => {
    const warsawDelivery = path.join(tmpRoot, 'gps-warsaw');
    const seaDelivery = path.join(tmpRoot, 'gps-sea');
    fs.mkdirSync(warsawDelivery, { recursive: true });
    fs.mkdirSync(seaDelivery, { recursive: true });

    await writeJpegWithGps(path.join(warsawDelivery, 'W_01.jpg'), 52.23, 21.01);
    await writeJpegWithGps(path.join(seaDelivery, 'S_01.jpg'), 0, -30);

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache-gps'),
      configBaseDirOverride: path.join(tmpRoot, 'config-gps'),
    });
    const svc = new ArchiveService(platform, engine);
    try {
      const warsawSummary = await svc.prepareIncomingSource(warsawDelivery, 'folder');
      expect(warsawSummary.detectedCity).toBe('Warsaw');
      expect(warsawSummary.detectedCountryCode).toBe('PL');
      expect(warsawSummary.detectedCountryName).toBe('Poland');
      expect(warsawSummary.detectedGps).not.toBeNull();

      const seaSummary = await svc.prepareIncomingSource(seaDelivery, 'folder');
      expect(seaSummary.detectedCity).toBeNull();
      expect(seaSummary.detectedCountryCode).toBeNull();
      expect(seaSummary.detectedCountryName).toBeNull();
    } finally {
      await svc.close();
    }
  });

  it('unknown city Xyzow leaves country empty and never blocks planIngest', async () => {
    const unknown = countryForCity('Xyzow');
    expect(unknown.countryCode).toBeNull();
    expect(unknown.countryName).toBeNull();
    expect(unknown.ambiguous).toBe(false);

    const deliveryDir = path.join(tmpRoot, 'xyzow-delivery');
    const archiveDir = path.join(tmpRoot, 'xyzow-archive');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(path.join(deliveryDir, 'IMG_1.jpg'), await makeJpegBuffer(800, 600));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache-xyz'),
      configBaseDirOverride: path.join(tmpRoot, 'config-xyz'),
    });
    const cards = await scanIncomingFolder(deliveryDir, platform);
    const plan = await planIngest(
      {
        branch: 'exhibition',
        inputFolder: deliveryDir,
        targetArchiveRoot: archiveDir,
        batchDefaults: {
          ...createDefaultBatchDefaults(),
          eventName: 'Unknown City Show',
          venue: 'Galeria X',
          year: '2026',
          city: 'Xyzow',
          country: '',
          countryCode: null,
        },
        items: [{ cardId: cards[0].cardId, classification: 'view' }],
      },
      cards,
    );

    expect(plan.validation.valid).toBe(true);
    expect(plan.operations).toHaveLength(1);
    expect(plan.operations[0].metadata?.city).toBe('Xyzow');
    expect(plan.operations[0].metadata?.country).toBeNull();
  });

  it('ArchiveService.searchCities merges cities already in the archive with the gazetteer and uses profile country for ambiguous names', async () => {
    const archiveDir = path.join(tmpRoot, 'archive-cities');
    const showDir = path.join(archiveDir, '2026', '26_repassage_wystawa');
    fs.mkdirSync(showDir, { recursive: true });
    const imgPath = path.join(showDir, '26_wystawa_install_01.jpg');
    fs.writeFileSync(imgPath, await makeJpegBuffer(320, 240));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache-cities'),
      configBaseDirOverride: path.join(tmpRoot, 'config-cities'),
    });
    const svc = new ArchiveService(platform, engine);
    try {
      svc.saveArtistProfile({
        artistName: 'Test Artist',
        defaultMedium: 'Oil',
        defaultCopyright: '',
        defaultCity: '',
        defaultCountry: 'Canada',
      });
      await svc.openArchive(archiveDir);
      const stack = svc.listStacks({})[0];
      await svc.saveStackMetadata(stack.shotKey, {
        assetType: 'view',
        shotVariant: 'install',
        artworks: [
          {
            invNo: generateArtworkInvNo('2026'),
            title: 'Work',
            creator: 'Test Artist',
            year: '2026',
            medium: 'Oil',
            heightCm: null,
            widthCm: null,
            depthCm: null,
            dimensionsRaw: null,
            copyright: null,
          },
        ],
        eventTitle: 'Local Fest',
        eventYear: '2026',
        eventKind: 'gallery',
        showKind: 'solo',
        venue: 'Custom Hall',
        city: 'Małogoszcz-Nowa',
        country: 'Poland',
        countryCode: 'PL',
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

      const archiveMatches = svc.searchCities('Małog', 5);
      expect(archiveMatches[0]).toMatchObject({
        city: 'Małogoszcz-Nowa',
        source: 'archive',
      });

      // Profile defaultCountry = Canada resolves Cambridge to CA
      const derivedCambridge = svc.deriveCountryForCity('Cambridge');
      expect(derivedCambridge.countryCode).toBe('CA');
      expect(derivedCambridge.countryName).toBe('Canada');
      expect(derivedCambridge.ambiguous).toBe(true);

      // Empty query returns archive cities first, then default art-hub cities
      const emptyQueryHits = svc.searchCities('', 6);
      expect(emptyQueryHits.length).toBeGreaterThan(1);
      expect(emptyQueryHits[0]).toMatchObject({ city: 'Małogoszcz-Nowa', source: 'archive' });
      expect(emptyQueryHits.some((h) => h.city === 'Warsaw' && h.source === 'gazetteer')).toBe(
        true,
      );

      // No-match query returns [] cleanly
      expect(svc.searchCities('Zzznowhere', 8)).toEqual([]);
    } finally {
      await svc.close();
    }
  });
});
