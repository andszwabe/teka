import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { commitImport } from '../../src/core/import-session/commit';
import { confirmImport } from '../../src/core/import-session/copy';
import { fileChangeLines } from '../../src/core/import-session/file-changes';
import { getPlannedImport, planImport } from '../../src/core/import-session/plan';
import {
  createSession,
  decideShot,
  describeShot,
  getSession,
  setSource,
  setStage,
} from '../../src/core/import-session/service';
import { PersistentExifToolEngine, type RawTagRecord } from '../../src/core/metadata/exiftool-adapter';
import { embeddedFileFields } from '../../src/core/metadata/embedded-fields';
import { parseDualLayerMetadata } from '../../src/core/metadata/reader';
import { buildDualLayerWritePlan } from '../../src/core/metadata/write-plan';
import { writeVaultProfile } from '../../src/core/profile/vault-profile';
import { imageDataHash } from '../../src/core/provenance/identity';
import {
  cardDraftFromSession,
  cardDraftToDescribePatch,
  hydrateDraftsFromSession,
} from '../../src/shared/card-draft-session';
import { cardEmbeddedFields } from '../../src/shared/embedded-fields';
import type { ImportContext } from '../../src/shared/import-context';
import {
  buildIngestItemDecisions,
  buildTitleCandidates,
  createDefaultBatchDefaults,
  createInitialCardDraft,
  sessionArtworksFromDrafts,
  type CardDraft,
} from '../../src/shared/ingest-draft';
import type {
  ArtistProfile,
  ArtworkObjectEntry,
  EmbeddedFileFields,
  IngestCard,
  IngestOperation,
} from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

const ARTIST: ArtistProfile = {
  artistName: 'Marcel Broodthaers',
  defaultMedium: '',
  defaultCopyright: '',
  defaultCity: '',
  defaultCountry: '',
};

function contextFor(captureType: 'studio' | 'exhibition'): ImportContext {
  const inEvent = captureType === 'exhibition';
  return {
    captureType,
    photographer: '',
    eventName: inEvent ? 'Example Show' : '',
    credit: '',
    year: '2026',
    venue: inEvent ? 'Example Gallery' : '',
    city: '',
    country: '',
    curator: [],
    untitledWord: 'untitled',
    withArtists: [],
    artistName: 'Marcel Broodthaers',
  };
}

function makeWork(patch: Partial<ArtworkObjectEntry>): ArtworkObjectEntry {
  return {
    invNo: '',
    title: 'Red Mussels',
    creator: null,
    year: null,
    medium: null,
    heightCm: null,
    widthCm: null,
    depthCm: null,
    dimensionsRaw: null,
    copyright: null,
    ...patch,
  };
}

function makeCard(cardId: string, embedded?: EmbeddedFileFields): IngestCard {
  const fsPath = `/incoming/${cardId}.jpg`;
  return {
    cardId,
    baseName: cardId,
    seq: null,
    seriesTemplate: cardId,
    files: [
      {
        rawFsPath: fsPath,
        fileNameNfc: `${cardId}.jpg`,
        extension: '.jpg',
        imageRole: 'master',
        mediaFamily: 'raster',
        pixelWidth: 2400,
        pixelHeight: 1600,
        stSize: 1_000_000,
        isDataless: false,
        verdict: 'verified',
        qualityHint: 'high',
        reducedCopy: false,
        variantLabel: null,
        flags: [],
        ...(embedded ? { embedded } : {}),
      },
    ],
    previewFsPath: fsPath,
    hasJpeg: true,
    hasDerivative: false,
    hasMaster: true,
    hasRaw: false,
    flags: [],
  };
}

function archivedJpegs(vault: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'imports' || entry.name === '.teka') continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(fullPath);
      else if (/\.jpe?g$/i.test(entry.name)) found.push(fullPath);
    }
  };
  walk(vault);
  return found;
}

let root: string;
let engine: PersistentExifToolEngine;

beforeAll(() => {
  root = createTempDir('teka-prefill-gaps-');
  engine = new PersistentExifToolEngine({ maxWorkers: 1 });
});

afterAll(async () => {
  await engine.close();
  cleanupTempDir(root);
});

/** Delivers the given files, tagged as asked, and takes the import to classify. */
async function startImport(input: {
  name: string;
  captureType: 'studio' | 'exhibition';
  secondLanguage: string | null;
  files: Record<string, string[]>;
}): Promise<{ vault: string; importsRoot: string; id: string; cards: IngestCard[] }> {
  const vault = path.join(root, input.name, 'vault');
  const delivery = path.join(root, input.name, 'delivery');
  fs.mkdirSync(vault, { recursive: true });
  fs.mkdirSync(delivery, { recursive: true });
  writeVaultProfile(
    vault,
    {
      schemaVersion: 2,
      displayName: 'Marcel Broodthaers',
      role: 'artist',
      mainLanguage: 'en',
      secondLanguage: input.secondLanguage,
      artistProfile: ARTIST,
    },
    ARTIST,
  );
  for (const [i, [fileName, args]] of Object.entries(input.files).entries()) {
    const blank = path.join(root, input.name, `blank_${i}.jpg`);
    const color = i === 0 ? { r: 200, g: 40, b: 30 } : { r: 40, g: 80, b: 200 };
    fs.writeFileSync(blank, await makeJpegBuffer(240 + i, 180, color));
    await engine.writeMetadataToStaging(blank, path.join(delivery, fileName), args);
  }

  const importsRoot = path.join(vault, 'imports');
  const { id } = createSession({
    vault,
    branch: input.captureType === 'studio' ? 'studio' : 'event',
    context: contextFor(input.captureType),
  });
  setStage(importsRoot, id, 'context');
  setStage(importsRoot, id, 'source');
  setSource(importsRoot, id, delivery, 'folder');
  setStage(importsRoot, id, 'summary');
  await confirmImport(importsRoot, id);
  setStage(importsRoot, id, 'copy');
  setStage(importsRoot, id, 'classify');
  return { vault, importsRoot, id, cards: await deriveSessionCards(importsRoot, id) };
}

describe('Visible works without an inventory number (S6-20)', () => {
  it('are read by title, and a work with only a number is kept for the review', () => {
    const fields = embeddedFileFields(
      {
        'XMP-teka:AssetType': 'view',
        'XMP-iptcExt:ArtworkOrObject': [
          { AOTitle: 'Red Mussels', AODateCreated: '1965:01:01' },
          { AOTitle: 'White Cabinet', AOSourceInvNo: 'EX-1' },
          { AOSourceInvNo: 'EX-9' },
        ],
      } as unknown as RawTagRecord,
      'room',
    );
    expect(fields?.visibleWorks?.map((work) => [work.invNo, work.title, work.year])).toEqual([
      ['', 'Red Mussels', '1965'],
      ['EX-1', 'White Cabinet', null],
    ]);
    expect(fields?.untitledVisibleWorks).toEqual(['EX-9']);
  });

  it('give the same work the same key in every file, and different years different keys', () => {
    const defaults = createDefaultBatchDefaults();
    const visibleWorks = [makeWork({ year: '1965' }), makeWork({ year: '1980' })];
    const [first, second] = ['a', 'b'].map((id) =>
      createInitialCardDraft(defaults, makeCard(id, { visibleWorks })),
    );
    expect(first.visibleArtworkInvNos).toHaveLength(2);
    expect(new Set(first.visibleArtworkInvNos).size).toBe(2);
    expect(second.visibleArtworkInvNos).toEqual(first.visibleArtworkInvNos);
    expect(sessionArtworksFromDrafts({ a: first, b: second }, defaults)).toHaveLength(2);
  });

  it('take the number of a work described in the same import, and do not hide it', () => {
    const defaults = createDefaultBatchDefaults();
    const cards = [
      makeCard('view', { visibleWorks: [makeWork({ year: '1965' })] }),
      makeCard('work'),
    ];
    const drafts: Record<string, CardDraft> = {
      view: { ...createInitialCardDraft(defaults, cards[0]), classification: 'view' },
      work: {
        ...createInitialCardDraft(defaults, cards[1]),
        classification: 'artwork',
        artworkInvNo: 'TK-26-LINKED',
        workTitle: 'Red Mussels',
        year: '1965',
        dirtyFields: { year: true },
      },
    };
    const candidates = buildTitleCandidates(sessionArtworksFromDrafts(drafts, defaults), []);
    const [view, work] = buildIngestItemDecisions(cards, drafts, candidates, defaults);
    expect(view.visibleArtworks?.map((entry) => entry.invNo)).toEqual(['TK-26-LINKED']);
    expect(work.artwork?.invNo).toBe('TK-26-LINKED');
  });

  it('share one number with a work planned later, and the review names what is removed', async () => {
    const { importsRoot, id, cards } = await startImport({
      name: 'visible',
      captureType: 'exhibition',
      secondLanguage: null,
      files: {
        'a_room.jpg': [
          '-XMP-teka:AssetType=view',
          '-XMP-iptcExt:ArtworkOrObject=[{AOTitle=Red Mussels,AODateCreated=1965},{AOTitle=Red Mussels,AODateCreated=1980},{AOSourceInvNo=EX-9}]',
        ],
        'b_work.jpg': ['-XMP-dc:Title=Red Mussels'],
      },
    });
    const room = cards.find((card) => card.files[0].fileNameNfc === 'a_room.jpg');
    const work = cards.find((card) => card.files[0].fileNameNfc === 'b_work.jpg');
    if (!room || !work) throw new Error('The delivery did not derive two shots.');
    decideShot(importsRoot, id, room.cardId, 'view');
    decideShot(importsRoot, id, work.cardId, 'artwork');
    describeShot(importsRoot, id, work.cardId, { year: '1965' });
    setStage(importsRoot, id, 'describe');

    const { planId, summary } = await planImport(importsRoot, id);
    expect(summary.failedCards).toEqual([]);
    const operations = getPlannedImport(planId)?.operations ?? [];
    const worksOf = (cardId: string) =>
      operations.find((op) => op.cardId === cardId)?.metadata?.artworks ?? [];
    const visible = worksOf(room.cardId);
    expect(visible.map((entry) => [entry.title, entry.year])).toEqual([
      ['Red Mussels', '1965'],
      ['Red Mussels', '1980'],
    ]);
    for (const entry of visible) {
      expect(entry.invNo).toBeTruthy();
      expect(entry.invNo).not.toContain('::');
    }
    expect(visible[0].invNo).not.toBe(visible[1].invNo);
    expect(worksOf(work.cardId)[0]?.invNo).toBe(visible[0].invNo);
    expect(
      summary.fileChanges
        ?.filter((line) => line.field === 'Works visible')
        .map((line) => [line.before, line.after]),
    ).toEqual([['EX-9', '']]);
  }, 120000);

  it('are listed in the review when the user removes them', () => {
    const card = makeCard('room', {
      visibleWorks: [
        makeWork({ year: '1965' }),
        makeWork({ year: '1980' }),
        makeWork({ invNo: 'EX-1', title: 'White Cabinet' }),
      ],
      untitledVisibleWorks: ['EX-9'],
    });
    const operation = {
      cardId: 'room',
      metadata: {
        assetType: 'view',
        artworks: [makeWork({ invNo: 'TK-26-A', year: '1965' })],
        destinations: [],
      },
    } as unknown as IngestOperation;
    expect(fileChangeLines([card], [operation], () => 'shot 001')).toEqual([
      {
        shot: 'shot 001',
        field: 'Works visible',
        before: 'Red Mussels (1980), White Cabinet, EX-9',
        after: '',
      },
    ]);
  });
});

describe('Visible works of a shot the user classifies as a view (S6-23)', () => {
  const list =
    '-XMP-iptcExt:ArtworkOrObject=[{AOTitle=Red Mussels,AODateCreated=1965},{AOTitle=White Cabinet,AOSourceInvNo=EX-1},{AOSourceInvNo=EX-9}]';

  it('come from a file without a view tag, and the review names what is removed', async () => {
    const { importsRoot, id, cards } = await startImport({
      name: 'untagged-view',
      captureType: 'exhibition',
      secondLanguage: null,
      files: { 'a_room.jpg': [list], 'b_work.jpg': [list] },
    });
    const room = cards.find((card) => card.files[0].fileNameNfc === 'a_room.jpg');
    const work = cards.find((card) => card.files[0].fileNameNfc === 'b_work.jpg');
    if (!room || !work) throw new Error('The delivery did not derive two shots.');
    decideShot(importsRoot, id, room.cardId, 'view');
    decideShot(importsRoot, id, work.cardId, 'artwork');

    const drafts = hydrateDraftsFromSession(
      cards,
      createDefaultBatchDefaults(),
      getSession(importsRoot, id).shots,
    );
    expect(drafts[room.cardId].visibleArtworkInvNos).toHaveLength(2);
    expect(drafts[room.cardId].createdWorks?.map((entry) => [entry.title, entry.year])).toEqual([
      ['Red Mussels', '1965'],
      ['White Cabinet', null],
    ]);
    expect(drafts[work.cardId]).toMatchObject({
      workTitle: 'Red Mussels',
      visibleArtworkInvNos: [],
      createdWorks: [],
    });

    setStage(importsRoot, id, 'describe');
    const { planId, summary } = await planImport(importsRoot, id);
    expect(summary.failedCards).toEqual([]);
    const planned = getPlannedImport(planId)?.operations.find((op) => op.cardId === room.cardId);
    expect(planned?.metadata?.artworks.map((entry) => entry.title)).toEqual([
      'Red Mussels',
      'White Cabinet',
    ]);
    expect(
      summary.fileChanges?.map(({ field, before, after }) => [field, before, after]),
    ).toEqual([['Works visible', 'EX-9', '']]);
  }, 120000);

  it('are read as before from a file with its view tag', () => {
    const fields = embeddedFileFields(
      {
        'XMP-teka:AssetType': 'view',
        'XMP-iptcExt:ArtworkOrObject': [{ AOTitle: 'Red Mussels' }],
      } as unknown as RawTagRecord,
      'room',
    );
    expect(fields?.visibleWorks).toHaveLength(1);
    expect(fields).not.toHaveProperty('asView');
  });

  it('are filled in once, also in a form saved before the shot was classified', () => {
    const defaults = createDefaultBatchDefaults();
    const card = makeCard('room', {
      workTitle: 'Red Mussels',
      year: '1965',
      asView: { visibleWorks: [makeWork({ year: '1965' })], untitledVisibleWorks: ['EX-9'] },
    });
    const reload = (classification: 'view' | 'artwork' | 'other', draft: CardDraft): CardDraft =>
      cardDraftFromSession(
        defaults,
        { classification, describe: cardDraftToDescribePatch(draft) },
        card,
      );
    const undecided = createInitialCardDraft(defaults, card);
    expect(undecided.visibleArtworkInvNos).toEqual([]);
    expect(reload('artwork', undecided).visibleArtworkInvNos).toEqual([]);
    expect(reload('other', undecided).visibleArtworkInvNos).toEqual([]);

    const view = reload('view', undecided);
    expect(view.visibleArtworkInvNos).toHaveLength(1);
    expect(reload('view', { ...view, visibleArtworkInvNos: [] }).visibleArtworkInvNos).toEqual([]);

    const agentCleared = cardDraftFromSession(
      defaults,
      { classification: 'view', describe: { visibleArtworkInvNos: [] } },
      card,
    );
    expect(agentCleared.visibleArtworkInvNos).toEqual([]);
  });

  it('are all listed in the review when the user removes them', () => {
    const card = makeCard('room', {
      workTitle: 'Red Mussels',
      year: '1965',
      asView: { visibleWorks: [makeWork({ year: '1965' })], untitledVisibleWorks: ['EX-9'] },
    });
    const operation = (assetType: 'view' | 'other'): IngestOperation =>
      ({
        cardId: 'room',
        metadata: { assetType, artworks: [], destinations: [] },
      }) as unknown as IngestOperation;
    expect(fileChangeLines([card], [operation('view')], () => 'shot 001')).toEqual([
      { shot: 'shot 001', field: 'Works visible', before: 'Red Mussels (1965), EX-9', after: '' },
    ]);
    expect(
      fileChangeLines([card], [operation('other')], () => 'shot 001').map((line) => line.field),
    ).toEqual(['Title', 'Year']);
  });
});

describe('Photographer and copyright from EXIF (S6-23)', () => {
  it('fill the form only without an XMP value, and a cleared field removes the EXIF tag', async () => {
    const { vault, importsRoot, id, cards } = await startImport({
      name: 'exif-rights',
      captureType: 'studio',
      secondLanguage: null,
      files: {
        'shot_001.jpg': [
          '-XMP-dc:Title=Red Mussels',
          '-EXIF:Artist=Camera Owner',
          '-EXIF:Copyright=Camera Notice',
        ],
        'shot_002.jpg': [
          '-XMP-dc:Title=White Cabinet',
          '-EXIF:Artist=Camera Owner',
          '-XMP-dc:Creator=Delivered Photographer',
        ],
      },
    });
    const drafts = hydrateDraftsFromSession(
      cards,
      createDefaultBatchDefaults(),
      getSession(importsRoot, id).shots,
    );
    const cardOf = (title: string): IngestCard => {
      const card = cards.find((entry) => drafts[entry.cardId].workTitle === title);
      if (!card) throw new Error(`No shot is titled ${title}.`);
      return card;
    };
    const exifOnly = cardOf('Red Mussels');
    const both = cardOf('White Cabinet');
    expect(drafts[exifOnly.cardId]).toMatchObject({
      photographer: 'Camera Owner',
      copyright: 'Camera Notice',
    });
    expect(drafts[both.cardId].photographer).toBe('Delivered Photographer');
    expect(cardEmbeddedFields(both)).not.toHaveProperty('exif');

    for (const card of cards) decideShot(importsRoot, id, card.cardId, 'artwork');
    describeShot(importsRoot, id, exifOnly.cardId, { photographer: '' });
    setStage(importsRoot, id, 'describe');
    const { planId, summary } = await planImport(importsRoot, id);
    expect(summary.fileChanges?.map(({ field, before, after }) => [field, before, after])).toEqual([
      ['Photographer', 'Camera Owner', ''],
    ]);
    const targetOf = (card: IngestCard): string => {
      const op = getPlannedImport(planId)?.operations.find(
        (entry) => entry.cardId === card.cardId && entry.action === 'embed_and_copy',
      );
      if (!op) throw new Error('The import planned no embedded copy.');
      return op.targetPath;
    };
    const exifOnlyTarget = targetOf(exifOnly);
    const bothTarget = targetOf(both);
    await commitImport(importsRoot, id, planId);

    const cleared = await engine.readRawTags(exifOnlyTarget);
    expect(cleared['XMP-dc:Creator']).toBeUndefined();
    expect(cleared['IPTC:By-line']).toBeUndefined();
    expect(cleared['IFD0:Artist']).toBeUndefined();
    expect(cleared['XMP-dc:Rights']).toBe('Camera Notice');
    expect(cleared['IFD0:Copyright']).toBeUndefined();
    const kept = await engine.readRawTags(bothTarget);
    expect([kept['XMP-dc:Creator']].flat()).toEqual(['Delivered Photographer']);
    expect(kept['IFD0:Artist']).toBeUndefined();

    const delivered = path.join(path.dirname(vault), 'delivery', 'shot_001.jpg');
    const pixels = await imageDataHash(delivered);
    expect(pixels).toBeTruthy();
    expect(await imageDataHash(exifOnlyTarget)).toBe(pixels);
  }, 120000);

  it('remove EXIF Artist and Copyright whenever import writes XMP, keeping pixels identical', async () => {
    const { vault, importsRoot, id, cards } = await startImport({
      name: 'exif-one-answer',
      captureType: 'studio',
      secondLanguage: null,
      files: {
        'shot_001.jpg': [
          '-XMP-dc:Title=Kept Work',
          '-EXIF:Artist=Camera Owner',
          '-EXIF:Copyright=Camera Notice',
          '-XMP-tiff:Artist=TIFF Artist',
        ],
        'shot_002.jpg': [
          '-XMP-dc:Title=Replaced Work',
          '-EXIF:Artist=Old Owner',
          '-EXIF:Copyright=Old Notice',
        ],
        'shot_003.jpg': [
          '-XMP-dc:Title=Cleared Work',
          '-EXIF:Artist=Old Owner',
          '-EXIF:Copyright=Old Notice',
        ],
        'shot_004.jpg': ['-XMP-dc:Title=No EXIF Work'],
        'shot_005.jpg': [
          '-XMP-dc:Title=Photographer Only',
          '-EXIF:Artist=Only Photographer',
        ],
        'shot_006.jpg': [
          '-XMP-dc:Title=Copyright Only',
          '-EXIF:Copyright=Only Notice',
        ],
      },
    });
    const drafts = hydrateDraftsFromSession(
      cards,
      createDefaultBatchDefaults(),
      getSession(importsRoot, id).shots,
    );
    const cardOf = (title: string): IngestCard => {
      const card = cards.find((entry) => drafts[entry.cardId].workTitle === title);
      if (!card) throw new Error(`No shot is titled ${title}.`);
      return card;
    };
    const keptCard = cardOf('Kept Work');
    const replacedCard = cardOf('Replaced Work');
    const clearedCard = cardOf('Cleared Work');
    const noExifCard = cardOf('No EXIF Work');
    const photographerOnlyCard = cardOf('Photographer Only');
    const copyrightOnlyCard = cardOf('Copyright Only');

    for (const card of cards) decideShot(importsRoot, id, card.cardId, 'artwork');
    describeShot(importsRoot, id, replacedCard.cardId, {
      photographer: 'New Photographer',
      copyright: 'New Notice',
    });
    describeShot(importsRoot, id, clearedCard.cardId, {
      photographer: '',
      copyright: '',
    });
    setStage(importsRoot, id, 'describe');

    const { planId } = await planImport(importsRoot, id);
    const opOf = (card: IngestCard): IngestOperation => {
      const op = getPlannedImport(planId)?.operations.find(
        (entry) => entry.cardId === card.cardId && entry.action === 'embed_and_copy',
      );
      if (!op || !op.sourcePath) throw new Error('The import planned no embedded copy.');
      return op;
    };
    const ops = {
      kept: opOf(keptCard),
      replaced: opOf(replacedCard),
      cleared: opOf(clearedCard),
      noExif: opOf(noExifCard),
      photographerOnly: opOf(photographerOnlyCard),
      copyrightOnly: opOf(copyrightOnlyCard),
    };
    const beforePixels = {
      kept: await imageDataHash(ops.kept.sourcePath!),
      replaced: await imageDataHash(ops.replaced.sourcePath!),
      cleared: await imageDataHash(ops.cleared.sourcePath!),
      noExif: await imageDataHash(ops.noExif.sourcePath!),
      photographerOnly: await imageDataHash(ops.photographerOnly.sourcePath!),
      copyrightOnly: await imageDataHash(ops.copyrightOnly.sourcePath!),
    };
    await commitImport(importsRoot, id, planId);

    const tagsOf = async (op: IngestOperation): Promise<RawTagRecord> =>
      engine.readRawTags(op.targetPath);

    const keptTags = await tagsOf(ops.kept);
    expect([keptTags['XMP-dc:Creator']].flat()).toEqual(['Camera Owner']);
    expect(keptTags['IPTC:By-line']).toBe('Camera Owner');
    expect(keptTags['IFD0:Artist']).toBeUndefined();
    expect(keptTags['XMP-dc:Rights']).toBe('Camera Notice');
    expect(keptTags['IPTC:CopyrightNotice']).toBe('Camera Notice');
    expect(keptTags['IFD0:Copyright']).toBeUndefined();
    expect(keptTags['XMP-tiff:Artist']).toBe('TIFF Artist');

    const replacedTags = await tagsOf(ops.replaced);
    expect([replacedTags['XMP-dc:Creator']].flat()).toEqual(['New Photographer']);
    expect(replacedTags['IFD0:Artist']).toBeUndefined();
    expect(replacedTags['XMP-dc:Rights']).toBe('New Notice');
    expect(replacedTags['IFD0:Copyright']).toBeUndefined();

    const clearedTags = await tagsOf(ops.cleared);
    expect(clearedTags['XMP-dc:Creator']).toBeUndefined();
    expect(clearedTags['IPTC:By-line']).toBeUndefined();
    expect(clearedTags['IFD0:Artist']).toBeUndefined();
    expect(clearedTags['XMP-dc:Rights']).toBeUndefined();
    expect(clearedTags['IPTC:CopyrightNotice']).toBeUndefined();
    expect(clearedTags['IFD0:Copyright']).toBeUndefined();

    const noExifTags = await tagsOf(ops.noExif);
    expect(noExifTags['XMP-dc:Creator']).toBeUndefined();
    expect(noExifTags['XMP-dc:Rights']).toBeUndefined();
    expect(noExifTags['IFD0:Artist']).toBeUndefined();
    expect(noExifTags['IFD0:Copyright']).toBeUndefined();

    const photogTags = await tagsOf(ops.photographerOnly);
    expect([photogTags['XMP-dc:Creator']].flat()).toEqual(['Only Photographer']);
    expect(photogTags['IFD0:Artist']).toBeUndefined();
    expect(photogTags['XMP-dc:Rights']).toBeUndefined();
    expect(photogTags['IFD0:Copyright']).toBeUndefined();

    const copyTags = await tagsOf(ops.copyrightOnly);
    expect(copyTags['XMP-dc:Creator']).toBeUndefined();
    expect(copyTags['IFD0:Artist']).toBeUndefined();
    expect(copyTags['XMP-dc:Rights']).toBe('Only Notice');
    expect(copyTags['IFD0:Copyright']).toBeUndefined();

    expect(archivedJpegs(vault).length).toBeGreaterThanOrEqual(6);
    for (const key of Object.keys(ops) as Array<keyof typeof ops>) {
      expect(beforePixels[key]).toBeTruthy();
      expect(await imageDataHash(ops[key].targetPath)).toBe(beforePixels[key]);
    }
  }, 120000);

  it('ignore blank EXIF text, and give way to XMP in another file of the shot', () => {
    expect(
      embeddedFileFields({ 'IFD0:Artist': '   ', 'IFD0:Copyright': '' } as RawTagRecord, 'a'),
    ).toBeNull();
    const card = makeCard('a', { exif: { photographer: 'Camera Owner', copyright: 'Notice' } });
    const web = {
      ...card.files[0],
      imageRole: 'web' as const,
      embedded: { photographer: 'Delivered Photographer' },
    };
    expect(cardEmbeddedFields({ ...card, files: [...card.files, web] })).toEqual({
      photographer: 'Delivered Photographer',
      copyright: 'Notice',
      exif: { copyright: 'Notice' },
    });
  });

  it('are left alone by a save in the vault, and a file with neither gets neither', async () => {
    const meta = parseDualLayerMetadata({});
    const write = async (
      name: string,
      tags: string[],
      clearExifRights: boolean,
    ): Promise<RawTagRecord> => {
      const blank = path.join(root, `${name}-blank.jpg`);
      const source = path.join(root, `${name}-source.jpg`);
      const target = path.join(root, `${name}-target.jpg`);
      fs.writeFileSync(blank, await makeJpegBuffer(240, 180));
      await engine.writeMetadataToStaging(blank, source, ['-EXIF:Make=Example', ...tags]);
      const plan = buildDualLayerWritePlan(meta, { clearExifRights });
      await engine.writeMetadataToStaging(source, target, plan.args, plan.jsonPayload);
      expect(await imageDataHash(target)).toBe(await imageDataHash(source));
      return engine.readRawTags(target);
    };
    const saved = await write('saved', ['-EXIF:Artist=Camera Owner'], false);
    expect(saved['IFD0:Artist']).toBe('Camera Owner');

    const neither = await write('neither', [], true);
    expect(neither['IFD0:Make']).toBe('Example');
    expect(neither['IFD0:Artist']).toBeUndefined();
    expect(neither['IFD0:Copyright']).toBeUndefined();

    const undecidedPlan = buildDualLayerWritePlan(meta, {
      clearExifRights: true,
      keepEmbedded: ['photographer', 'copyright'],
    });
    expect(undecidedPlan.args).not.toContain('-EXIF:Artist=');
    expect(undecidedPlan.args).not.toContain('-EXIF:Copyright=');
  }, 120000);
});

describe('The title in the second language (S6-20)', () => {
  const titled = (title: string, polish: string): string[] => [
    `-XMP-dc:Title=${title}`,
    `-XMP-dc:Title-pl=${polish}`,
    '-XMP-dc:Title-de=Deutscher Titel',
  ];
  const files = {
    'shot_001.jpg': titled('Red Mussels', 'Czerwone muszle'),
    'shot_002.jpg': titled('White Cabinet', 'Biała szafa'),
  };

  it('is prefilled, kept when untouched, and removed from the file when cleared', async () => {
    const { vault, importsRoot, id, cards } = await startImport({
      name: 'two-languages',
      captureType: 'studio',
      secondLanguage: 'pl',
      files,
    });
    const drafts = hydrateDraftsFromSession(
      cards,
      createDefaultBatchDefaults(),
      getSession(importsRoot, id).shots,
    );
    expect(
      cards.map(({ cardId }) => [drafts[cardId].titleSecondary, drafts[cardId].titleSecondaryLang]),
    ).toEqual([
      ['Czerwone muszle', 'pl'],
      ['Biała szafa', 'pl'],
    ]);
    for (const card of cards) decideShot(importsRoot, id, card.cardId, 'artwork');
    describeShot(importsRoot, id, cards[1].cardId, { titleSecondary: '' });
    setStage(importsRoot, id, 'describe');

    const { planId, summary } = await planImport(importsRoot, id);
    expect(summary.fileChanges?.map(({ field, before, after }) => [field, before, after])).toEqual([
      ['Title in Polish', 'Biała szafa', ''],
    ]);
    await commitImport(importsRoot, id, planId);

    const titles = new Map<unknown, unknown>();
    for (const file of archivedJpegs(vault)) {
      const raw = await engine.readRawTags(file);
      titles.set(raw['XMP-dc:Title'], raw['XMP-dc:Title-pl']);
      expect(raw['XMP-dc:Title-de']).toBe('Deutscher Titel');
    }
    expect(titles).toEqual(
      new Map<unknown, unknown>([
        ['Red Mussels', 'Czerwone muszle'],
        ['White Cabinet', undefined],
      ]),
    );
  }, 120000);

  it('is neither shown nor touched in a vault with one language', async () => {
    const { vault, importsRoot, id, cards } = await startImport({
      name: 'one-language',
      captureType: 'studio',
      secondLanguage: null,
      files,
    });
    for (const card of cards) {
      expect(card.files[0].embedded).not.toHaveProperty('titleSecondary');
      expect(createInitialCardDraft(createDefaultBatchDefaults(), card)).toMatchObject({
        titleSecondary: '',
        titleSecondaryLang: null,
      });
      decideShot(importsRoot, id, card.cardId, 'artwork');
    }
    setStage(importsRoot, id, 'describe');
    const { planId, summary } = await planImport(importsRoot, id);
    expect(summary.fileChanges ?? []).toEqual([]);
    await commitImport(importsRoot, id, planId);

    const archived = archivedJpegs(vault);
    expect(archived.length).toBeGreaterThan(0);
    const polish = new Set<unknown>();
    for (const file of archived) polish.add((await engine.readRawTags(file))['XMP-dc:Title-pl']);
    expect(polish).toEqual(new Set(['Czerwone muszle', 'Biała szafa']));
  }, 120000);

  it('stays cleared after a reload, while a form that never had it is filled in', () => {
    const defaults = createDefaultBatchDefaults();
    const card = makeCard('a', { titleSecondary: 'Czerwone muszle', titleSecondaryLang: 'pl' });
    const reload = (draft: CardDraft): CardDraft =>
      cardDraftFromSession(
        defaults,
        { classification: 'artwork', describe: cardDraftToDescribePatch(draft) },
        card,
      );
    const cleared = reload({ ...createInitialCardDraft(defaults, card), titleSecondary: '' });
    expect(cleared).toMatchObject({ titleSecondary: '', titleSecondaryLang: 'pl' });
    const undecided = reload(createInitialCardDraft(defaults));
    expect(undecided).toMatchObject({
      titleSecondary: 'Czerwone muszle',
      titleSecondaryLang: 'pl',
    });
  });
});
