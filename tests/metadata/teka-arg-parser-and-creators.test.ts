import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CacheDb } from '../../src/core/db/database';
import { buildPeopleSummaries } from '../../src/core/db/queries';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { parseTekaWritePlanArg } from '../../src/core/metadata/namespace';
import { assertKnownTekaWritePlan } from '../../src/core/metadata/write-plan';
import {
  extractExpectedTekaFromWritePlan,
  MetadataValidationError,
  verifyStagedMetadataFile,
} from '../../src/core/metadata/write-verify';
import { VaultVocabularyService } from '../../src/core/vocab/vault-vocabulary';
import type { ArtworkSummary, DualLayerMetadata, FileRecord } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

describe('REL-2: parseTekaWritePlanArg & -= write-plan/verify coherence', () => {
  let tmpRoot: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-rel2-args-');
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  it('parses =, +=, -=, empty values, and operator-containing values, while returning null for non-teka args', () => {
    expect(parseTekaWritePlanArg('-XMP-teka:AssetType=artwork')).toEqual({
      property: 'AssetType',
      operator: '=',
      value: 'artwork',
    });
    expect(parseTekaWritePlanArg('-XMP-teka:Destinations+=website')).toEqual({
      property: 'Destinations',
      operator: '+=',
      value: 'website',
    });
    expect(parseTekaWritePlanArg('-XMP-teka:Destinations-=press')).toEqual({
      property: 'Destinations',
      operator: '-=',
      value: 'press',
    });
    expect(parseTekaWritePlanArg('-XMP-teka:AssetType=')).toEqual({
      property: 'AssetType',
      operator: '=',
      value: '',
    });
    expect(parseTekaWritePlanArg('-XMP-teka:Destinations-=')).toEqual({
      property: 'Destinations',
      operator: '-=',
      value: '',
    });
    expect(parseTekaWritePlanArg('-XMP-teka:ImportSession=a+=b')).toEqual({
      property: 'ImportSession',
      operator: '=',
      value: 'a+=b',
    });
    expect(parseTekaWritePlanArg('-XMP-teka:MatchEvidence=x=1')).toEqual({
      property: 'MatchEvidence',
      operator: '=',
      value: 'x=1',
    });
    expect(parseTekaWritePlanArg('-XMP-teka:ImportSession=a-=b')).toEqual({
      property: 'ImportSession',
      operator: '=',
      value: 'a-=b',
    });

    expect(parseTekaWritePlanArg('-XMP-dc:Subject-=press')).toBeNull();
    expect(parseTekaWritePlanArg('-charset')).toBeNull();
    expect(parseTekaWritePlanArg('XMP-teka:AssetType=artwork')).toBeNull();
    expect(parseTekaWritePlanArg('-XMP-teka:Destinations')).toBeNull();
  });

  it('keeps assertKnownTekaWritePlan and extractExpectedTekaFromWritePlan aligned across =, +=, and -=', () => {
    const removalArgs = ['-XMP-teka:Destinations-=press'];
    expect(() => assertKnownTekaWritePlan(undefined, removalArgs)).not.toThrow();
    expect(extractExpectedTekaFromWritePlan(undefined, removalArgs)).toEqual({
      Destinations: { absent: ['press'] },
    });

    const unknownRemoval = ['-XMP-teka:NotARegisteredProp-=press'];
    expect(() => assertKnownTekaWritePlan(undefined, unknownRemoval)).toThrow();
    expect(() => extractExpectedTekaFromWritePlan(undefined, unknownRemoval)).toThrow();

    expect(() =>
      assertKnownTekaWritePlan(undefined, ['-XMP-teka:NotARegisteredProp']),
    ).toThrow();

    expect(
      extractExpectedTekaFromWritePlan(undefined, [
        '-XMP-teka:Destinations+=website',
        '-XMP-teka:Destinations-=press',
      ]),
    ).toEqual({
      Destinations: { absent: ['press'], include: ['website'] },
    });

    expect(
      extractExpectedTekaFromWritePlan(undefined, [
        '-XMP-teka:Destinations-=press',
        '-XMP-teka:Destinations+=press',
      ]),
    ).toEqual({
      Destinations: { absent: [], include: ['press'] },
    });

    expect(
      extractExpectedTekaFromWritePlan(undefined, [
        '-XMP-teka:Destinations=',
        '-XMP-teka:Destinations+=website',
        '-XMP-teka:Destinations+=press',
        '-XMP-teka:Destinations-=press',
      ]),
    ).toEqual({
      Destinations: ['website'],
    });
  });

  it('round-trips -= through ExifTool staging and verifyStagedMetadataFile (and fails when removed value remains)', async () => {
    const seedPath = path.join(tmpRoot, 'seed.jpg');
    const stagedInitialPath = path.join(tmpRoot, 'initial.jpg');
    const stagedRemovedPath = path.join(tmpRoot, 'removed-press.jpg');
    const stagedAllRemovedPath = path.join(tmpRoot, 'removed-all.jpg');

    fs.writeFileSync(seedPath, await makeJpegBuffer(120, 90));
    await engine.writeMetadataToStaging(seedPath, stagedInitialPath, [
      '-charset',
      'utf8',
      '-charset',
      'filename=utf8',
      '-XMP-teka:AssetType=artwork',
      '-XMP-teka:Destinations=',
      '-XMP-teka:Destinations+=website',
      '-XMP-teka:Destinations+=press',
    ]);

    const removePressArgs = [
      '-charset',
      'utf8',
      '-charset',
      'filename=utf8',
      '-XMP-teka:Destinations-=press',
    ];
    expect(() => assertKnownTekaWritePlan(undefined, removePressArgs)).not.toThrow();
    const expectedAfterPressRemoval = extractExpectedTekaFromWritePlan(undefined, removePressArgs);

    await engine.writeMetadataToStaging(stagedInitialPath, stagedRemovedPath, removePressArgs);
    const verified = await verifyStagedMetadataFile({
      stagedPath: stagedRemovedPath,
      originalPath: stagedInitialPath,
      exiftool: engine,
      expectedTeka: expectedAfterPressRemoval,
    });
    expect(verified.rawTags['XMP-teka:Destinations']).toEqual(['website']);

    await expect(
      verifyStagedMetadataFile({
        stagedPath: stagedInitialPath,
        originalPath: stagedInitialPath,
        exiftool: engine,
        expectedTeka: expectedAfterPressRemoval,
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof MetadataValidationError && err.stage === 'teka_readback',
    );

    // Removing the last remaining value removes the tag (actual === undefined), which must still verify.
    const removeWebsiteArgs = [
      '-charset',
      'utf8',
      '-charset',
      'filename=utf8',
      '-XMP-teka:Destinations-=website',
    ];
    expect(() => assertKnownTekaWritePlan(undefined, removeWebsiteArgs)).not.toThrow();
    const expectedAfterAllRemoved = extractExpectedTekaFromWritePlan(undefined, removeWebsiteArgs);

    await engine.writeMetadataToStaging(stagedRemovedPath, stagedAllRemovedPath, removeWebsiteArgs);
    const verifiedEmpty = await verifyStagedMetadataFile({
      stagedPath: stagedAllRemovedPath,
      originalPath: stagedRemovedPath,
      exiftool: engine,
      expectedTeka: expectedAfterAllRemoved,
    });
    expect(verifiedEmpty.rawTags['XMP-teka:Destinations']).toBeUndefined();
  });
});

describe('REL-2: resolveCreators normalization across db, queries, and vocabulary', () => {
  let tmpRoot: string;

  beforeAll(() => {
    tmpRoot = createTempDir('teka-rel2-creators-');
  });

  afterAll(() => {
    cleanupTempDir(tmpRoot);
  });

  const rawCreators = ['  Katarzyna Kobro  ', 'katarzyna kobro', 'Jo\u0301zef Kowalski', '   '];
  const expectedNormalized = ['Katarzyna Kobro', 'J\u00f3zef Kowalski'];

  it('normalizes, trims, and case-deduplicates creators in CacheDb, buildPeopleSummaries, and VaultVocabularyService', () => {
    const cacheDir = path.join(tmpRoot, 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const db = new CacheDb(path.join(cacheDir, 'index.sqlite'), cacheDir);

    try {
      const meta: DualLayerMetadata = {
        assetType: 'artwork',
        shotVariant: 'crop',
        artworks: [
          {
            invNo: 'TK-26-REL201',
            title: 'Coherence Study',
            creator: rawCreators[0],
            creators: rawCreators,
            year: '2026',
            medium: 'Oil on canvas',
            heightCm: 40,
            widthCm: 50,
            depthCm: null,
            dimensionsRaw: '40 x 50 cm',
            copyright: null,
          },
        ],
        eventTitle: null,
        venue: null,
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
      };

      const fileRecord: FileRecord = {
        fileId: 'file-rel2-1',
        rawFsPath: '/archive/2026/Coherence Study/coherence-study_master.tif',
        canonicalNfcPath: '/archive/2026/Coherence Study/coherence-study_master.tif',
        relativeNfcPath: '2026/Coherence Study/coherence-study_master.tif',
        parentDirNfc: '/archive/2026/Coherence Study',
        logicalParentDirNfc: '/archive/2026/Coherence Study',
        fileNameNfc: 'coherence-study_master.tif',
        extension: '.tif',
        shotKey: '2026/Coherence Study/coherence-study',
        assetRole: 'work_stack',
        imageRole: 'master',
        stDev: 1,
        stIno: 1,
        stSize: 1024,
        stMtimeMs: 1700000000000,
        isDataless: false,
        imageDataHash: 'hash-rel2-1',
        pdq: null,
        headTailHash: 'ht-rel2-1',
        xmpDocId: null,
        xmpInstanceId: null,
        metadataJson: JSON.stringify(meta),
        indexedAt: 1700000000000,
      };

      const metaMap = new Map<string, DualLayerMetadata>([[fileRecord.canonicalNfcPath, meta]]);
      db.syncScannedFiles([fileRecord], metaMap);
      db.rebuildDerivedIndexes();

      const rows = db.getAllArtworkRows();
      expect(rows).toHaveLength(1);
      expect(rows[0].creator).toBe('Katarzyna Kobro');
      expect(JSON.parse(rows[0].creators_json ?? '[]')).toEqual(expectedNormalized);

      const suggestions = db.getArchiveSuggestionPool();
      expect(suggestions.people).toEqual(['J\u00f3zef Kowalski', 'Katarzyna Kobro']);

      const artworkSummaries: ArtworkSummary[] = [
        {
          artworkInvNo: 'TK-26-REL201',
          title: 'Coherence Study',
          creators: rawCreators,
          creator: rawCreators[0],
          year: '2026',
          dimensionsRaw: '40 x 50 cm',
          heightCm: 40,
          widthCm: 50,
          depthCm: null,
          medium: 'Oil on canvas',
          copyright: null,
          stackCount: 1,
          folderPathNfc: '/archive/2026/Coherence Study',
        },
      ];
      const people = buildPeopleSummaries({
        artworkSummaries,
        eventSummaries: [],
        eventParticipants: [],
      });
      expect(people.map((p) => p.name).sort()).toEqual(['J\u00f3zef Kowalski', 'Katarzyna Kobro']);

      const vaultDir = path.join(tmpRoot, 'vault');
      fs.mkdirSync(vaultDir, { recursive: true });
      const vocab = new VaultVocabularyService({ debounceMs: 5000 });
      vocab.openVault(vaultDir);
      vocab.recordFromMetadata(meta);
      const personSuggestions = vocab
        .suggest('person', '', 20)
        .filter((s) => s.source !== 'seed')
        .map((s) => s.value)
        .sort();
      expect(personSuggestions).toEqual(['J\u00f3zef Kowalski', 'Katarzyna Kobro']);
      vocab.closeVault();
    } finally {
      db.close();
    }
  });
});
