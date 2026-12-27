import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { runImportCommand } from '../../src/core/import-session/commands';
import { commitImport } from '../../src/core/import-session/commit';
import { confirmImport } from '../../src/core/import-session/copy';
import { planImport } from '../../src/core/import-session/plan';
import {
  createSession,
  decideShot,
  describeShot,
  setSource,
  setStage,
} from '../../src/core/import-session/service';
import { buildDualLayerWritePlan } from '../../src/core/metadata/dual-layer';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { parseDualLayerMetadata } from '../../src/core/metadata/reader';
import { buildArtworkFolderName, buildOtherFilename } from '../../src/core/naming/engine';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { classifyAssetRole } from '../../src/core/scanner/classify';
import {
  cardDraftClassification,
  cardDraftFromSession,
} from '../../src/shared/card-draft-session';
import type { ImportContext } from '../../src/shared/import-context';
import {
  createDefaultBatchDefaults,
  createInitialCardDraft,
  isCardDraftComplete,
  sessionArtworksFromDrafts,
} from '../../src/shared/ingest-draft';
import {
  CONFIGURABLE_REQUIRED_FIELDS,
  getMissingRequiredFieldsForDraft,
  getMissingRequiredFieldsForStack,
} from '../../src/shared/required-fields';
import type { DualLayerMetadata } from '../../src/shared/types';
import { buildDetailsMetadata, type DetailsFormState } from '../../src/shared/work-draft';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: '',
  eventName: 'Quiet Room',
  credit: '',
  year: '2026',
  venue: 'Example Gallery',
  city: '',
  country: '',
  curator: [],
  untitledWord: 'untitled',
  withArtists: [],
  artistName: 'Marcel Broodthaers',
};

const ALL_REQUIRED = CONFIGURABLE_REQUIRED_FIELDS.map((field) => field.key);

/** The Details form as the panel fills it for a shot that names no work. */
function detailsForm(meta: DualLayerMetadata, patch: Partial<DetailsFormState>): DetailsFormState {
  return {
    assetType: meta.assetType,
    title: 'A label shown in the panel',
    creators: [],
    year: '2026',
    heightStr: '',
    widthStr: '',
    depthStr: '',
    mediumParts: [],
    artworkTypesList: [],
    shotVariant: 'wall',
    visibleWorks: [],
    eventTitle: meta.eventTitle ?? '',
    openingDate: '',
    closingDate: '',
    eventKind: 'gallery',
    eventParticipants: [],
    participantsEdited: false,
    venue: meta.venue ?? '',
    city: '',
    country: '',
    countryCode: null,
    curator: '',
    photographer: '',
    credit: '',
    copyright: '',
    destinations: [],
    captionExtra: '',
    ...patch,
  };
}

describe('Other: neither a work nor a view of an event', () => {
  let root: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    root = createTempDir('teka-other-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(root);
  });

  async function importOthers(name: string, branch: 'event' | 'studio') {
    const vault = path.join(root, name, 'vault');
    const delivery = path.join(root, name, 'delivery');
    fs.mkdirSync(vault, { recursive: true });
    fs.mkdirSync(delivery, { recursive: true });
    for (const [i, color] of [
      { r: 200, g: 40, b: 30 },
      { r: 40, g: 80, b: 200 },
    ].entries()) {
      fs.writeFileSync(
        path.join(delivery, `shot_00${i + 1}.jpg`),
        await makeJpegBuffer(240 + i, 180, color),
      );
    }
    const importsRoot = path.join(vault, 'imports');
    const { id } = createSession({
      vault,
      branch,
      context: branch === 'event' ? CONTEXT : { ...CONTEXT, eventName: '', venue: '' },
    });
    setStage(importsRoot, id, 'context');
    setStage(importsRoot, id, 'source');
    setSource(importsRoot, id, delivery, 'folder');
    setStage(importsRoot, id, 'summary');
    await confirmImport(importsRoot, id);
    setStage(importsRoot, id, 'copy');
    setStage(importsRoot, id, 'classify');
    const cards = await deriveSessionCards(importsRoot, id);
    expect(cards).toHaveLength(2);
    for (const card of cards) decideShot(importsRoot, id, card.cardId, 'other');
    describeShot(importsRoot, id, cards[0].cardId, { shotNote: 'The crate' });
    setStage(importsRoot, id, 'describe');

    const { summary, planId } = await planImport(importsRoot, id);
    expect(summary).toMatchObject({ artworks: 0, views: 0, others: 2, missingMetadata: [] });
    expect(summary.failedCards).toEqual([]);
    await commitImport(importsRoot, id, planId);

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(root, name, 'cache'),
      configBaseDirOverride: path.join(root, name, 'config'),
    });
    const svc = new ArchiveService(platform, engine);
    await svc.openArchive(vault);
    return svc;
  }

  for (const { branch, folder, stem } of [
    {
      branch: 'event' as const,
      folder: '2026/26_example-gallery_quiet-room/other',
      stem: '26_quiet-room_other',
    },
    { branch: 'studio' as const, folder: '2026/other', stem: '26_other' },
  ]) {
    it(`a headless ${branch} import files them under ${folder}/, and a save keeps the type`, async () => {
      const svc = await importOthers(branch, branch);
      try {
        const stacks = svc.listStacks({});
        expect(stacks.map((s) => s.baseName).sort()).toEqual([`${stem}_01`, `${stem}_02`]);
        for (const stack of stacks) {
          expect(stack.relativeFolderNfc).toBe(folder);
          expect(stack.assetRole).toBe('other');
          expect(stack.files.map((f) => f.assetRole)).toEqual(stack.files.map(() => 'other'));
          expect(stack.metadata).toMatchObject({
            assetType: 'other',
            shotVariant: null,
            artworks: [],
            eventTitle: branch === 'event' ? 'Quiet Room' : null,
          });
          expect(getMissingRequiredFieldsForStack(stack, ALL_REQUIRED)).toEqual([]);
        }
        expect(stacks.filter((s) => s.metadata?.shotNote === 'The crate')).toHaveLength(1);

        // Never a work, and in an event neither a work nor a view.
        expect(svc.listArtworks()).toEqual([]);
        expect(svc.listEvents()).toMatchObject(
          branch === 'event'
            ? [{ title: 'Quiet Room', artworkCount: 0, viewCount: 0, stackCount: 2 }]
            : [],
        );

        const target = stacks[0];
        await svc.saveStackMetadata(
          target.shotKey,
          buildDetailsMetadata(detailsForm(target.metadata!, { shotNote: 'Seen from the door' }), {
            metadata: target.metadata,
            dimensionsRawFallback: null,
          }),
        );
        await svc.batchSaveStackMetadata([target.shotKey], { photographer: 'Marcel Broodthaers' });
        const saved = svc.listStacks({}).find((s) => s.shotKey === target.shotKey);
        expect(saved?.assetRole).toBe('other');
        expect(saved?.metadata?.photographer).toBe('Marcel Broodthaers');
        for (const file of saved!.files) {
          const onDisk = parseDualLayerMetadata(await engine.readRawTags(file.rawFsPath));
          expect(onDisk).toMatchObject({
            assetType: 'other',
            shotVariant: null,
            artworks: [],
            shotNote: 'Seen from the door',
          });
        }
        expect(svc.listArtworks()).toEqual([]);

        await expect(
          svc.batchSaveStackMetadata([target.shotKey], {
            assignArtwork: {
              invNo: 'TK-26-0001',
              title: 'Fog',
              creator: null,
              year: null,
              medium: null,
              heightCm: null,
              widthCm: null,
              depthCm: null,
              dimensionsRaw: null,
              copyright: null,
            },
          }),
        ).rejects.toThrow(/classified as Other/);
      } finally {
        await svc.closeArchive();
      }
    }, 600000);
  }

  it('an untagged photo placed in other/ stays Other when it is saved', async () => {
    const vault = path.join(root, 'loose', 'vault');
    const file = path.join(vault, '2026', 'other', 'crate.jpg');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const blank = path.join(root, 'loose', 'blank.jpg');
    fs.writeFileSync(blank, await makeJpegBuffer(240, 180));
    // Another program named the photographer; nothing says what the photo is.
    await engine.writeMetadataToStaging(blank, file, [], { 'XMP-dc:Creator': ['Meret Oppenheim'] });

    const platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(root, 'loose', 'cache'),
      configBaseDirOverride: path.join(root, 'loose', 'config'),
    });
    const svc = new ArchiveService(platform, engine);
    try {
      await svc.openArchive(vault);
      const [stack] = svc.listStacks({});
      expect(stack.assetRole).toBe('other');
      expect(stack.metadata?.assetType).toBe('other');
      await svc.batchSaveStackMetadata([stack.shotKey], { credit: 'Example Gallery' });
      const onDisk = parseDualLayerMetadata(await engine.readRawTags(file));
      expect(onDisk).toMatchObject({
        assetType: 'other',
        artworks: [],
        photographer: 'Meret Oppenheim',
        credit: 'Example Gallery',
      });
    } finally {
      await svc.closeArchive();
    }
  });

  it('the folder and the name are both enough to recognise it', () => {
    const roleOf = (relativeFolderNfc: string, baseStemNfc: string) =>
      classifyAssetRole({
        baseStemNfc,
        extension: '.jpg',
        mediaFamily: 'raster',
        logicalFolderNameNfc: path.posix.basename(relativeFolderNfc),
        relativeFolderNfc,
      });
    const event = '2026/26_example-gallery_quiet-room';
    expect(roleOf(`${event}/other`, 'crate')).toBe('other');
    expect(roleOf('2026/other', 'crate')).toBe('other');
    expect(roleOf(event, '26_quiet-room_other_01')).toBe('other');
    expect(roleOf('somewhere', '26_other_01')).toBe('other');

    expect(roleOf(event, 'crate')).toBe('exhibition_view');
    expect(roleOf('2026/fog_40x30cm', 'fog_40x30cm_crop_other_01')).toBe('work_stack');
    expect(roleOf('2026/fog_40x30cm/other', 'crate')).toBe('unclassified_media');
  });

  it('no artwork folder is ever the one Other files go to', () => {
    expect(buildArtworkFolderName({ title: 'Other' })).toBe('other-work');
    expect(buildArtworkFolderName({ title: 'Other', heightCm: 40, widthCm: 30 })).toBe(
      'other_40x30cm',
    );
    const name = { year: '2026', sequence: 2, extension: '.JPG', tier: 'web' as const };
    expect(buildOtherFilename({ ...name, showTitle: null })).toBe('26_other_02_web.jpg');
    expect(buildOtherFilename({ ...name, showTitle: 'Quiet Room' })).toBe(
      '26_quiet-room_other_02_web.jpg',
    );
  });

  it('writes no works, variant or stand-in caption', () => {
    const { args, jsonPayload } = buildDualLayerWritePlan({
      assetType: 'other',
      shotVariant: 'wall',
      artworks: [
        {
          invNo: 'TK-26-0001',
          title: 'Fog',
          creator: null,
          year: null,
          medium: null,
          heightCm: null,
          widthCm: null,
          depthCm: null,
          dimensionsRaw: null,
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
    });
    expect(jsonPayload['XMP-teka:AssetType']).toBe('other');
    for (const tag of [
      'XMP-iptcExt:ArtworkOrObject',
      'XMP-teka:ShotVariant',
      'XMP-dc:Title',
      'XMP-dc:Description',
    ]) {
      expect(jsonPayload).not.toHaveProperty([tag]);
    }
    expect(args).toEqual(
      expect.arrayContaining(['-XMP-iptcExt:ArtworkOrObject=', '-XMP-teka:ShotVariant=']),
    );
  });

  it('a draft needs nothing, survives the session record and offers no work', () => {
    const defaults = createDefaultBatchDefaults();
    const draft = {
      ...createInitialCardDraft(defaults),
      classification: 'other' as const,
      workTitle: 'Typed before the decision',
      artworkInvNo: 'TK-26-0001',
    };
    expect(getMissingRequiredFieldsForDraft(draft, ALL_REQUIRED)).toEqual([]);
    expect(isCardDraftComplete(draft)).toBe(true);
    expect(sessionArtworksFromDrafts({ a: draft }, defaults)).toEqual([]);
    const classification = cardDraftClassification('other');
    expect(classification).toBe('other');
    expect(cardDraftFromSession(defaults, { classification, describe: {} }).classification).toBe(
      'other',
    );
  });

  it('decideShot accepts it as a headless verb', async () => {
    const vault = path.join(root, 'verb');
    fs.mkdirSync(vault, { recursive: true });
    const importsRoot = path.join(vault, 'imports');
    const { id } = createSession({ vault, branch: 'studio', context: CONTEXT });
    const reply = await runImportCommand('decideShot', {
      importsRoot,
      sessionId: id,
      cardId: 'card-1',
      cls: 'other',
    });
    expect(reply).toMatchObject({ ok: true });
  });
});
