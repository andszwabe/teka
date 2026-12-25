import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { executeIngestPlan, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  DEFAULT_CREDIT_TEMPLATE,
  PHOTO_CREDIT_HELP_TEXT,
  VENUE_CREDIT_TEMPLATE,
  resolveCredit,
  resolveCreditTemplate,
} from '../../src/shared/credit';
import { createDefaultBatchDefaults } from '../../src/shared/ingest-draft';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('Photo credit (as published) derives from the ARTIST profile, venue-aware', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-photo-credit-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('resolves artist, venue, photographer fallback and never invents a credit', () => {
    expect(DEFAULT_CREDIT_TEMPLATE).toBe('© {artist}');
    expect(VENUE_CREDIT_TEMPLATE).toBe('© {artist}, courtesy of {venue}');
    expect(PHOTO_CREDIT_HELP_TEXT).toContain('Credit Line');

    expect(resolveCredit({ artistName: 'Katarzyna Kobro' })).toBe('© Katarzyna Kobro');
    expect(resolveCredit({ artistName: 'Katarzyna Kobro', venue: 'Galeria X' })).toBe(
      '© Katarzyna Kobro, courtesy of Galeria X',
    );
    // Explicit custom template
    expect(
      resolveCredit({
        artistName: 'Katarzyna Kobro',
        venue: 'Galeria X',
        template: '{artist} / {gallery}',
      }),
    ).toBe('Katarzyna Kobro / Galeria X');

    // Artist unknown -> photographer fallback
    expect(resolveCredit({ photographer: 'Jan Kowalski' })).toBe('© Jan Kowalski');
    // Both unknown -> nothing
    expect(resolveCredit({})).toBe('');
    expect(resolveCredit({ artistName: '   ', photographer: '' })).toBe('');

    // Template resolution: null/undefined use defaults, explicit empty stays empty
    expect(resolveCreditTemplate(undefined)).toBe('© {artist}');
    expect(resolveCreditTemplate(null)).toBe('© {artist}');
    expect(resolveCreditTemplate(undefined, { venue: 'Galeria X' })).toBe(
      '© {artist}, courtesy of {venue}',
    );
    expect(resolveCreditTemplate(null, { venue: 'Galeria X' })).toBe(
      '© {artist}, courtesy of {venue}',
    );
    expect(resolveCreditTemplate('')).toBe('');
    expect(resolveCreditTemplate('', { venue: 'Galeria X' })).toBe('');
    expect(resolveCreditTemplate('   ', { venue: 'Galeria X' })).toBe('');
    expect(
      resolveCredit({
        template: '',
        artistName: 'Katarzyna Kobro',
        photographer: 'Jan Kowalski',
        venue: 'Galeria X',
      }),
    ).toBe('');
    expect(
      resolveCredit({
        template: '   ',
        artistName: 'Katarzyna Kobro',
        photographer: 'Jan Kowalski',
        venue: 'Galeria X',
      }),
    ).toBe('');
    expect(
      resolveCredit({
        template: null,
        artistName: 'Katarzyna Kobro',
        venue: 'Galeria X',
      }),
    ).toBe('© Katarzyna Kobro, courtesy of Galeria X');
  });

  it('prefills the artist credit, the venue variant, respects an explicit value, and never writes an empty credit', async () => {
    const deliveryDir = path.join(tmpRoot, 'delivery');
    const archiveDir = path.join(tmpRoot, 'archive');
    const cacheDir = path.join(tmpRoot, 'cache');
    const configDir = path.join(tmpRoot, 'config');
    const stagingDir = path.join(tmpRoot, 'staging');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    for (let i = 1; i <= 3; i += 1) {
      fs.writeFileSync(path.join(deliveryDir, `IMG_0${i}.jpg`), await makeJpegBuffer(300, 200));
    }

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      svc.saveArtistProfile({
        artistName: 'Katarzyna Kobro',
        defaultMedium: 'oil on canvas',
        defaultCreditTemplate: DEFAULT_CREDIT_TEMPLATE,
        defaultCopyright: '© Katarzyna Kobro',
        defaultCity: '',
        defaultCountry: '',
      });

      await svc.openArchive(archiveDir);
      const cards = await scanIncomingFolder(deliveryDir, platform);
      expect(cards).toHaveLength(3);

      const makeArtwork = (invNo: string, title: string) => ({
        invNo,
        title,
        creator: 'Katarzyna Kobro',
        year: '2026',
        medium: 'oil on canvas',
        artworkType: 'painting',
        artworkTypes: ['painting'],
        heightCm: 80,
        widthCm: 100,
        depthCm: null,
        dimensionsRaw: '80 × 100 cm',
        copyright: '© Katarzyna Kobro',
      });

      const planHandle = await svc.planIngest({
        branch: 'mixed',
        inputFolder: deliveryDir,
        targetArchiveRoot: archiveDir,
        batchDefaults: {
          ...createDefaultBatchDefaults(svc.getArtistProfile()),
          captureType: 'exhibition',
          year: '2026',
          eventName: 'Ciche ogrody',
          venue: 'Galeria Repassage',
          photographer: 'Jan Kowalski',
          credit: '',
        },
        items: [
          {
            // Exhibition card -> venue-aware courtesy line
            cardId: cards[0].cardId,
            classification: 'artwork',
            shotVariant: 'crop',
            cardBranch: 'exhibition',
            artwork: makeArtwork('TK-26-CRD1', 'W ogrodzie'),
          },
          {
            // Studio card (no venue) -> plain artist credit; explicit value wins
            cardId: cards[1].cardId,
            classification: 'artwork',
            shotVariant: 'crop',
            cardBranch: 'studio',
            artwork: makeArtwork('TK-26-CRD2', 'W pracowni'),
            credit: '© K. Kobro, courtesy of Studio',
          },
          {
            // Studio card, no venue -> plain artist credit
            cardId: cards[2].cardId,
            classification: 'artwork',
            shotVariant: 'crop',
            cardBranch: 'studio',
            artwork: makeArtwork('TK-26-CRD3', 'Bez wystawy'),
          },
        ],
      });
      const plan = svc.getPendingIngestPlan(planHandle.planId);
      if (!plan) throw new Error('pending ingest plan evicted');
      expect(plan.validation.valid).toBe(true);
      await executeIngestPlan(plan, { platform, exiftool: engine, stagingRootDir: stagingDir });
      await svc.rescanArchive();

      const stacks = svc.listStacks({});
      const byInv = (inv: string) =>
        stacks.find((s) => s.metadata?.artworks[0]?.invNo === inv)!;

      expect(byInv('TK-26-CRD1').metadata?.credit).toBe(
        '© Katarzyna Kobro, courtesy of Galeria Repassage',
      );
      expect(byInv('TK-26-CRD2').metadata?.credit).toBe(
        '© K. Kobro, courtesy of Studio',
      );
      expect(byInv('TK-26-CRD3').metadata?.credit).toBe('© Katarzyna Kobro');

      const raw1 = await engine.readRawTags(byInv('TK-26-CRD1').files[0].rawFsPath);
      expect(raw1['XMP-photoshop:Credit']).toBe('© Katarzyna Kobro, courtesy of Galeria Repassage');
      expect(typeof raw1['IPTC:Credit']).toBe('string');
      // Creator stays the photographer; Copyright Notice stays the rights holder.
      expect(raw1['XMP-dc:Creator']).toEqual(['Jan Kowalski']);
      expect(raw1['IPTC:CopyrightNotice']).toBe('© Katarzyna Kobro');
    } finally {
      await svc.close();
    }
  }, 90_000);

  it('falls back to © photographer when the artist is unknown and writes nothing when both are unknown', async () => {
    const deliveryDir = path.join(tmpRoot, 'anon-delivery');
    const archiveDir = path.join(tmpRoot, 'anon-archive');
    const cacheDir = path.join(tmpRoot, 'anon-cache');
    const configDir = path.join(tmpRoot, 'anon-config');
    const stagingDir = path.join(tmpRoot, 'anon-staging');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    fs.writeFileSync(path.join(deliveryDir, 'A_01.jpg'), await makeJpegBuffer(300, 200));
    fs.writeFileSync(path.join(deliveryDir, 'A_02.jpg'), await makeJpegBuffer(300, 200));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });
    const svc = new ArchiveService(platform, engine);
    try {
      // No artist name anywhere: gallerist role, blank display name, blank profile artist.
      svc.saveUserProfile({ displayName: '', role: 'gallerist' });
      svc.saveArtistProfile({
        artistName: '',
        defaultMedium: '',
        defaultCreditTemplate: DEFAULT_CREDIT_TEMPLATE,
        defaultCopyright: '',
        defaultCity: '',
        defaultCountry: '',
      });

      await svc.openArchive(archiveDir);
      const cards = await scanIncomingFolder(deliveryDir, platform);
      const makeArtwork = (invNo: string, title: string) => ({
        invNo,
        title,
        creator: null,
        year: '2026',
        medium: null,
        heightCm: null,
        widthCm: null,
        depthCm: null,
        dimensionsRaw: null,
        copyright: null,
      });

      const planHandle = await svc.planIngest({
        branch: 'studio',
        inputFolder: deliveryDir,
        targetArchiveRoot: archiveDir,
        batchDefaults: {
          ...createDefaultBatchDefaults({ artistName: '' }),
          captureType: 'studio',
          year: '2026',
          credit: '',
        },
        items: [
          {
            cardId: cards[0].cardId,
            classification: 'artwork',
            shotVariant: 'crop',
            artwork: makeArtwork('TK-26-ANON1', 'Bez artysty'),
            photographer: 'Jan Kowalski',
          },
          {
            cardId: cards[1].cardId,
            classification: 'artwork',
            shotVariant: 'crop',
            artwork: makeArtwork('TK-26-ANON2', 'Bez nikogo'),
            photographer: '',
          },
        ],
      });
      const plan = svc.getPendingIngestPlan(planHandle.planId);
      if (!plan) throw new Error('pending ingest plan evicted');
      expect(plan.validation.valid).toBe(true);
      await executeIngestPlan(plan, { platform, exiftool: engine, stagingRootDir: stagingDir });
      await svc.rescanArchive();

      const stacks = svc.listStacks({});
      const fallbackStack = stacks.find((s) => s.metadata?.artworks[0]?.invNo === 'TK-26-ANON1')!;
      const emptyStack = stacks.find((s) => s.metadata?.artworks[0]?.invNo === 'TK-26-ANON2')!;

      expect(fallbackStack.metadata?.credit).toBe('© Jan Kowalski');
      expect(emptyStack.metadata?.credit).toBeNull();

      const rawEmpty = await engine.readRawTags(emptyStack.files[0].rawFsPath);
      expect(rawEmpty['XMP-photoshop:Credit']).toBeUndefined();
      expect(rawEmpty['IPTC:Credit']).toBeUndefined();
    } finally {
      await svc.close();
    }
  }, 90_000);

  it('preserves an intentionally saved empty credit line across reopen and ingest', async () => {
    const deliveryDir = path.join(tmpRoot, 'empty-credit-delivery');
    const archiveDir = path.join(tmpRoot, 'empty-credit-archive');
    const cacheDir = path.join(tmpRoot, 'empty-credit-cache');
    const configDir = path.join(tmpRoot, 'empty-credit-config');
    const stagingDir = path.join(tmpRoot, 'empty-credit-staging');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });

    fs.writeFileSync(path.join(deliveryDir, 'IMG_01.jpg'), await makeJpegBuffer(300, 200));

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: cacheDir,
      configBaseDirOverride: configDir,
    });

    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(archiveDir);
      svc.saveArtistProfile({
        artistName: 'Katarzyna Kobro',
        defaultMedium: 'oil on canvas',
        defaultCreditLine: '',
        defaultCopyright: '© Katarzyna Kobro',
        defaultCity: '',
        defaultCountry: '',
      });
      await svc.flushVaultVocabulary();
    } finally {
      await svc.close();
    }

    const svcReopened = new ArchiveService(platform, engine);
    try {
      await svcReopened.openArchive(archiveDir);
      expect(svcReopened.getArtistProfile().defaultCreditLine).toBe('');

      const defaults = svcReopened.getIngestDefaults();
      expect(defaults.defaultCreditLine).toBe('');
      expect(defaults.creditTemplate).toBe('');

      expect(
        resolveCreditTemplate(defaults.defaultCreditLine, {
          artistName: 'Katarzyna Kobro',
          venue: 'Galeria Repassage',
        }),
      ).toBe('');
      expect(
        resolveCredit({
          template: defaults.defaultCreditLine,
          artistName: 'Katarzyna Kobro',
          photographer: 'Jan Kowalski',
          venue: 'Galeria Repassage',
        }),
      ).toBe('');

      const cards = await scanIncomingFolder(deliveryDir, platform);
      expect(cards).toHaveLength(1);

      const planHandle = await svcReopened.planIngest({
        branch: 'exhibition',
        inputFolder: deliveryDir,
        targetArchiveRoot: archiveDir,
        batchDefaults: {
          ...createDefaultBatchDefaults(svcReopened.getArtistProfile()),
          captureType: 'exhibition',
          year: '2026',
          eventName: 'Ciche ogrody',
          venue: 'Galeria Repassage',
          photographer: 'Jan Kowalski',
          credit: '',
        },
        items: [
          {
            cardId: cards[0].cardId,
            classification: 'artwork',
            shotVariant: 'crop',
            cardBranch: 'exhibition',
            artwork: {
              invNo: 'TK-26-EMPTY1',
              title: 'Bez kredytu',
              creator: 'Katarzyna Kobro',
              year: '2026',
              medium: 'oil on canvas',
              artworkType: 'painting',
              artworkTypes: ['painting'],
              heightCm: 80,
              widthCm: 100,
              depthCm: null,
              dimensionsRaw: '80 × 100 cm',
              copyright: '© Katarzyna Kobro',
            },
          },
        ],
      });
      const plan = svcReopened.getPendingIngestPlan(planHandle.planId);
      if (!plan) throw new Error('pending ingest plan evicted');
      expect(plan.validation.valid).toBe(true);
      await executeIngestPlan(plan, { platform, exiftool: engine, stagingRootDir: stagingDir });
      await svcReopened.rescanArchive();

      const stacks = svcReopened.listStacks({});
      const emptyStack = stacks.find((s) => s.metadata?.artworks[0]?.invNo === 'TK-26-EMPTY1')!;
      expect(emptyStack.metadata?.credit).toBeNull();

      const rawEmpty = await engine.readRawTags(emptyStack.files[0].rawFsPath);
      expect(rawEmpty['XMP-photoshop:Credit']).toBeUndefined();
      expect(rawEmpty['IPTC:Credit']).toBeUndefined();

      svcReopened.saveIngestDefaults({ creditTemplate: '© Vault Override' });
      svcReopened.saveIngestDefaults({ creditTemplate: '' });
      await svcReopened.flushVaultVocabulary();
    } finally {
      await svcReopened.close();
    }

    const svcThird = new ArchiveService(platform, engine);
    try {
      await svcThird.openArchive(archiveDir);
      const thirdDefaults = svcThird.getIngestDefaults();
      expect(thirdDefaults.defaultCreditLine).toBe('');
      expect(thirdDefaults.creditTemplate).toBe('');
    } finally {
      await svcThird.close();
    }
  }, 90_000);
});
