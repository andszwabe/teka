import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { confirmImport } from '../../src/core/import-session/copy';
import { getPlannedImport, planImport } from '../../src/core/import-session/plan';
import {
  createSession,
  decideShot,
  describeShot,
  getSession,
  setSource,
  splitShot,
} from '../../src/core/import-session/service';
import {
  cardDraftFromSession,
  cardDraftToDescribePatch,
  hydrateDraftsFromSession,
} from '../../src/shared/card-draft-session';
import type { ImportContext } from '../../src/shared/import-context';
import { cardPrimaryFileName } from '../../src/shared/ingest-cards';
import {
  applyCandidateToDraft,
  buildIngestItemDecisions,
  createDefaultBatchDefaults,
  createInitialCardDraft,
  defaultShotNoteForCard,
  initializeCardDrafts,
  isCardDraftComplete,
  syncDraftsWithBatchDefaults,
} from '../../src/shared/ingest-draft';
import type { TitleCandidate } from '../../src/shared/title-matcher';
import type {
  IngestCard,
  IngestCardFile,
  IngestOperation,
} from '../../src/shared/types';
import {
  cleanupTempDir,
  createTempDir,
  makePlateJpegBuffer,
  makePlateTiffBuffer,
} from '../fixtures/helpers';

function makeFile(overrides: Partial<IngestCardFile> = {}): IngestCardFile {
  const fileNameNfc = overrides.fileNameNfc ?? 'IMG_0001.tif';
  const rawFsPath = overrides.rawFsPath ?? `/tmp/delivery/${fileNameNfc}`;
  return {
    rawFsPath,
    fileNameNfc,
    extension: path.extname(fileNameNfc).toLowerCase() || '.tif',
    imageRole: 'master',
    mediaFamily: 'raster',
    pixelWidth: 2000,
    pixelHeight: 1500,
    stSize: 4096,
    isDataless: false,
    verdict: 'verified',
    qualityHint: null,
    reducedCopy: false,
    variantLabel: null,
    flags: [],
    ...overrides,
  };
}

function makeCard(
  cardId: string,
  baseName: string,
  files: IngestCardFile[],
  previewFsPath: string | null = files[0]?.rawFsPath ?? null,
): IngestCard {
  return {
    cardId,
    baseName,
    seq: null,
    seriesTemplate: baseName,
    files,
    previewFsPath,
    hasJpeg: files.some((f) => f.extension === '.jpg' || f.extension === '.jpeg'),
    hasDerivative: files.some((f) => f.imageRole === 'web'),
    hasMaster: files.some((f) => f.imageRole === 'master'),
    hasRaw: files.some((f) => f.imageRole === 'raw'),
    flags: [],
  };
}

describe('GAP-11: CardDraft and session describe persistence for imageVariant and shotNote', () => {
  it('defaultShotNoteForCard handles null/undefined, master priority, and cardPrimaryFileName fallbacks', () => {
    expect(defaultShotNoteForCard()).toBe('');
    expect(defaultShotNoteForCard(null)).toBe('');
    expect(defaultShotNoteForCard(undefined)).toBe('');

    const masterFile = makeFile({
      fileNameNfc: '  IMG_1001_master.tif  ',
      imageRole: 'master',
      pixelWidth: 900,
      pixelHeight: 700,
    });
    const largerOther = makeFile({
      fileNameNfc: 'IMG_1001_huge.tif',
      imageRole: 'other',
      pixelWidth: 4000,
      pixelHeight: 3000,
    });
    const cardWithMaster = makeCard('c-master', 'IMG_1001', [largerOther, masterFile]);
    expect(cardPrimaryFileName(cardWithMaster)).toBe('  IMG_1001_master.tif  ');
    expect(defaultShotNoteForCard(cardWithMaster)).toBe('IMG_1001_master.tif');

    const smallerWeb = makeFile({
      fileNameNfc: 'IMG_1002_web.jpg',
      imageRole: 'web',
      pixelWidth: 450,
      pixelHeight: 350,
    });
    const largerOtherOnly = makeFile({
      fileNameNfc: 'IMG_1002_reedit.tif',
      imageRole: 'other',
      pixelWidth: 1800,
      pixelHeight: 1200,
    });
    const cardNoMaster = makeCard('c-largest', 'IMG_1002', [smallerWeb, largerOtherOnly]);
    expect(cardPrimaryFileName(cardNoMaster)).toBe('IMG_1002_reedit.tif');
    expect(defaultShotNoteForCard(cardNoMaster)).toBe('IMG_1002_reedit.tif');

    const unnamedLargest = makeFile({
      fileNameNfc: '',
      rawFsPath: '/tmp/delivery/unnamed.tif',
      imageRole: 'other',
      pixelWidth: 1000,
      pixelHeight: 1000,
    });
    const previewFile = makeFile({
      fileNameNfc: 'IMG_1003_preview.jpg',
      rawFsPath: '/tmp/delivery/IMG_1003_preview.jpg',
      imageRole: 'other',
      pixelWidth: 500,
      pixelHeight: 400,
    });
    const cardPreviewFallback = makeCard(
      'c-preview',
      'IMG_1003',
      [unnamedLargest, previewFile],
      previewFile.rawFsPath,
    );
    expect(cardPrimaryFileName(cardPreviewFallback)).toBe('IMG_1003_preview.jpg');
    expect(defaultShotNoteForCard(cardPreviewFallback)).toBe('IMG_1003_preview.jpg');

    const sidecarOnly = makeFile({
      fileNameNfc: 'IMG_1004.xmp',
      imageRole: 'sidecar',
      mediaFamily: 'sidecar',
      pixelWidth: null,
      pixelHeight: null,
    });
    const cardFirstFallback = makeCard('c-first', 'IMG_1004', [sidecarOnly], null);
    expect(cardPrimaryFileName(cardFirstFallback)).toBe('IMG_1004.xmp');
    expect(defaultShotNoteForCard(cardFirstFallback)).toBe('IMG_1004.xmp');

    const cardEmpty = makeCard('c-empty', 'IMG_1005_base', [], null);
    expect(cardPrimaryFileName(cardEmpty)).toBe('IMG_1005_base');
    expect(defaultShotNoteForCard(cardEmpty)).toBe('IMG_1005_base');
  });

  it('createInitialCardDraft and initializeCardDrafts pre-fill shotNote from card and leave imageVariant empty', () => {
    const defaults = createDefaultBatchDefaults({ artistName: 'Katarzyna Kobro' });

    const bare = createInitialCardDraft(defaults);
    expect(bare.imageVariant).toBe('');
    expect(bare.shotNote).toBe('');

    const card1 = makeCard('c1', 'IMG_2001', [
      makeFile({ fileNameNfc: 'IMG_2001_wall.tif', imageRole: 'master' }),
    ]);
    const card2 = makeCard('c2', 'IMG_2002', [
      makeFile({ fileNameNfc: 'IMG_2002_detail.jpg', imageRole: 'web', pixelWidth: 600, pixelHeight: 400 }),
    ]);

    const single = createInitialCardDraft(defaults, card1);
    expect(single.imageVariant).toBe('');
    expect(single.shotNote).toBe('IMG_2001_wall.tif');

    const map = initializeCardDrafts([card1, card2], defaults);
    expect(map.c1.imageVariant).toBe('');
    expect(map.c1.shotNote).toBe('IMG_2001_wall.tif');
    expect(map.c2.imageVariant).toBe('');
    expect(map.c2.shotNote).toBe('IMG_2002_detail.jpg');
  });

  it('isCardDraftComplete returns false for an artwork draft with only filename-prefilled shotNote', () => {
    const defaults = createDefaultBatchDefaults({ artistName: 'Katarzyna Kobro' });
    const card = makeCard('c1', 'IMG_3001', [
      makeFile({ fileNameNfc: 'IMG_3001_raw_scan.tif', imageRole: 'master' }),
    ]);
    const draft = {
      ...createInitialCardDraft(defaults, card),
      classification: 'artwork' as const,
      imageVariant: 'No Background',
    };
    expect(draft.shotNote).toBe('IMG_3001_raw_scan.tif');
    expect(isCardDraftComplete(draft)).toBe(false);
  });

  it('syncDraftsWithBatchDefaults preserves existing imageVariant/shotNote and pre-fills newly added cards', () => {
    const defaultsA = createDefaultBatchDefaults({ artistName: 'Katarzyna Kobro' });
    const card1 = makeCard('c1', 'IMG_4001', [
      makeFile({ fileNameNfc: 'IMG_4001.tif', imageRole: 'master' }),
    ]);
    const card2 = makeCard('c2', 'IMG_4002', [
      makeFile({ fileNameNfc: 'IMG_4002_new.tif', imageRole: 'master' }),
    ]);

    const existing = {
      c1: {
        ...createInitialCardDraft(defaultsA, card1),
        imageVariant: 'Warm Grade',
        shotNote: 'custom note for c1',
      },
    };

    const defaultsB = { ...defaultsA, photographer: 'Anna Nowak', year: '2025' };
    const synced = syncDraftsWithBatchDefaults(existing, [card1, card2], defaultsB);

    expect(synced.c1.imageVariant).toBe('Warm Grade');
    expect(synced.c1.shotNote).toBe('custom note for c1');
    expect(synced.c1.photographer).toBe('Anna Nowak');
    expect(synced.c2.imageVariant).toBe('');
    expect(synced.c2.shotNote).toBe('IMG_4002_new.tif');
  });

  it('applyCandidateToDraft preserves per-shot imageVariant and shotNote when linking a title candidate', () => {
    const defaults = createDefaultBatchDefaults({ artistName: 'Katarzyna Kobro' });
    const card = makeCard('c1', 'IMG_5001', [
      makeFile({ fileNameNfc: 'IMG_5001_cutout.tif', imageRole: 'master' }),
    ]);
    const draft = {
      ...createInitialCardDraft(defaults, card),
      classification: 'artwork' as const,
      imageVariant: 'No Background',
      shotNote: 'cutout kept separate',
    };
    const candidate: TitleCandidate = {
      invNo: 'TK-26-CAND01',
      title: 'Blue Horizon',
      creator: 'Katarzyna Kobro',
      year: '2025',
      medium: 'oil on canvas',
      media: ['oil on canvas'],
      mediumParts: [{ role: 'material', text: 'oil' }, { role: 'support', text: 'canvas' }],
      artworkType: 'painting',
      artworkTypes: ['painting'],
      heightCm: 100,
      widthCm: 80,
      depthCm: null,
      dimensionsRaw: '100 × 80 cm',
      copyright: null,
      source: 'session',
    };

    const linked = applyCandidateToDraft(draft, candidate);
    expect(linked.workTitle).toBe('Blue Horizon');
    expect(linked.artworkInvNo).toBe('TK-26-CAND01');
    expect(linked.imageVariant).toBe('No Background');
    expect(linked.shotNote).toBe('cutout kept separate');
  });

  it('round-trips through cardDraftToDescribePatch, cardDraftFromSession, and hydrateDraftsFromSession', () => {
    const defaults = createDefaultBatchDefaults({ artistName: 'Katarzyna Kobro' });
    const cardUntouched = makeCard('c-untouched', 'IMG_6001', [
      makeFile({ fileNameNfc: 'IMG_6001_untouched.tif', imageRole: 'master' }),
    ]);
    const cardEdited = makeCard('c-edited', 'IMG_6002', [
      makeFile({ fileNameNfc: 'IMG_6002_orig.tif', imageRole: 'master' }),
    ]);
    const cardCleared = makeCard('c-cleared', 'IMG_6003', [
      makeFile({ fileNameNfc: 'IMG_6003_cleared.tif', imageRole: 'master' }),
    ]);

    const editedDraft = {
      ...createInitialCardDraft(defaults, cardEdited),
      classification: 'artwork' as const,
      workTitle: 'Edited Work',
      imageVariant: 'No Background',
      shotNote: 'edited gallery cutout',
    };
    const editedPatch = cardDraftToDescribePatch(editedDraft);
    const roundTripped = cardDraftFromSession(
      defaults,
      { classification: 'artwork', describe: editedPatch },
      cardEdited,
    );
    expect(roundTripped.imageVariant).toBe('No Background');
    expect(roundTripped.shotNote).toBe('edited gallery cutout');

    const clearedDraft = {
      ...createInitialCardDraft(defaults, cardCleared),
      classification: 'artwork' as const,
      shotNote: '',
    };
    const clearedPatch = cardDraftToDescribePatch(clearedDraft);
    expect(clearedPatch.shotNote).toBe('');

    const hydrated = hydrateDraftsFromSession(
      [cardUntouched, cardEdited, cardCleared],
      defaults,
      {
        'c-untouched': {
          classification: 'artwork',
          masterPickFsPath: null,
          excludedFsPaths: [],
          describe: { workTitle: 'Untouched Note Work' },
          updatedAt: '2026-05-04T10:00:00.000Z',
        },
        'c-edited': {
          classification: 'artwork',
          masterPickFsPath: null,
          excludedFsPaths: [],
          describe: editedPatch,
          updatedAt: '2026-05-04T10:00:00.000Z',
        },
        'c-cleared': {
          classification: 'artwork',
          masterPickFsPath: null,
          excludedFsPaths: [],
          describe: clearedPatch,
          updatedAt: '2026-05-04T10:00:00.000Z',
        },
      },
    );

    expect(hydrated['c-untouched'].shotNote).toBe('IMG_6001_untouched.tif');
    expect(hydrated['c-untouched'].imageVariant).toBe('');

    expect(hydrated['c-edited'].shotNote).toBe('edited gallery cutout');
    expect(hydrated['c-edited'].imageVariant).toBe('No Background');

    expect(hydrated['c-cleared'].shotNote).toBe('');
  });

  it('buildIngestItemDecisions forwards trimmed imageVariant and shotNote on artwork and view and omits blanks', () => {
    const defaults = createDefaultBatchDefaults({ artistName: 'Katarzyna Kobro' });
    const artFilled = makeCard('art-filled', 'IMG_7001', [
      makeFile({ fileNameNfc: 'IMG_7001.tif', imageRole: 'master' }),
    ]);
    const artBlank = makeCard('art-blank', 'IMG_7002', [
      makeFile({ fileNameNfc: 'IMG_7002.tif', imageRole: 'master' }),
    ]);
    const viewFilled = makeCard('view-filled', 'IMG_7003', [
      makeFile({ fileNameNfc: 'IMG_7003.tif', imageRole: 'master' }),
    ]);
    const viewBlank = makeCard('view-blank', 'IMG_7004', [
      makeFile({ fileNameNfc: 'IMG_7004.tif', imageRole: 'master' }),
    ]);

    const drafts = {
      'art-filled': {
        ...createInitialCardDraft(defaults, artFilled),
        classification: 'artwork' as const,
        workTitle: 'Artwork One',
        imageVariant: '  No Background  ',
        shotNote: '  cutout front  ',
      },
      'art-blank': {
        ...createInitialCardDraft(defaults, artBlank),
        classification: 'artwork' as const,
        workTitle: 'Artwork Two',
        imageVariant: '   ',
        shotNote: '\t ',
      },
      'view-filled': {
        ...createInitialCardDraft(defaults, viewFilled),
        classification: 'view' as const,
        imageVariant: '  Wide Crop  ',
        shotNote: '  north wall overview  ',
      },
      'view-blank': {
        ...createInitialCardDraft(defaults, viewBlank),
        classification: 'view' as const,
        imageVariant: '',
        shotNote: '   ',
      },
    };

    const decisions = buildIngestItemDecisions(
      [artFilled, artBlank, viewFilled, viewBlank],
      drafts,
      [],
      defaults,
    );

    const byId = new Map(decisions.map((d) => [d.cardId, d]));

    expect(byId.get('art-filled')?.imageVariant).toBe('No Background');
    expect(byId.get('art-filled')?.shotNote).toBe('cutout front');

    expect('imageVariant' in (byId.get('art-blank') ?? {})).toBe(false);
    expect('shotNote' in (byId.get('art-blank') ?? {})).toBe(false);

    expect(byId.get('view-filled')?.imageVariant).toBe('Wide Crop');
    expect(byId.get('view-filled')?.shotNote).toBe('north wall overview');

    expect('imageVariant' in (byId.get('view-blank') ?? {})).toBe(false);
    expect('shotNote' in (byId.get('view-blank') ?? {})).toBe(false);
  });
});

describe('GAP-11: planImport wiring for imageVariant, filename-prefilled shotNote, and PreservedFileName', () => {
  const tempRoots: string[] = [];

  afterAll(() => {
    for (const dir of tempRoots.splice(0)) {
      cleanupTempDir(dir);
    }
  });

  const CONTEXT: ImportContext = {
    captureType: 'exhibition',
    photographer: 'Anna Nowak',
    eventName: 'Winter Salon',
    credit: '',
    year: '2026',
    venue: 'indica gallery',
    city: 'Warsaw',
    country: 'Poland',
    curator: '',
    untitledWord: 'untitled',
    withArtists: [],
    artistName: 'Katarzyna Kobro',
  };

  function opsForCard(operations: readonly IngestOperation[], cardId: string): IngestOperation[] {
    return operations.filter((op) => op.cardId === cardId);
  }

  it('plans deduplicated imageVariant paths, untouched/edited/cleared shotNote, PreservedFileName, and split cards', async () => {
    const root = createTempDir('teka-gap11-');
    tempRoots.push(root);

    const deliveryDir = path.join(root, 'delivery');
    const vaultDir = path.join(root, 'vault');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(vaultDir, { recursive: true });

    // Shot 1: master + web pair (same plate seed -> verified pair)
    fs.writeFileSync(
      path.join(deliveryDir, 'IMG_1001_no_bg.tif'),
      await makePlateTiffBuffer(900, 700, 101),
    );
    fs.writeFileSync(
      path.join(deliveryDir, 'IMG_1001_no_bg.jpg'),
      await makePlateJpegBuffer(450, 350, 101),
    );

    // Shot 2: single master
    fs.writeFileSync(
      path.join(deliveryDir, 'IMG_2002_wall.tif'),
      await makePlateTiffBuffer(900, 700, 202),
    );

    // Shot 3: 2-file card (same sequence 3003 + same plate seed -> master + web) for splitShot test
    fs.writeFileSync(
      path.join(deliveryDir, 'IMG_3003_extra.tif'),
      await makePlateTiffBuffer(900, 700, 303),
    );
    fs.writeFileSync(
      path.join(deliveryDir, 'IMG_3003_split_target.jpg'),
      await makePlateJpegBuffer(450, 350, 303),
    );

    const record = createSession({
      vault: vaultDir,
      branch: 'event',
      context: CONTEXT,
      dateIso: '2026-05-04T10:00:00.000Z',
    });
    const importsRoot = path.join(vaultDir, 'imports');
    setSource(importsRoot, record.id, deliveryDir, 'folder');
    await confirmImport(importsRoot, record.id);

    const initialCards = await deriveSessionCards(importsRoot, record.id);
    expect(initialCards).toHaveLength(3);

    const shot1 = initialCards.find((c) => c.seq === 1001);
    const shot2 = initialCards.find((c) => c.seq === 2002);
    const shot3 = initialCards.find((c) => c.seq === 3003);
    if (!shot1 || !shot2 || !shot3) {
      throw new Error('Expected derived cards for seq 1001, 2002, and 3003');
    }

    const splitTargetFile = shot3.files.find(
      (f) => f.fileNameNfc === 'IMG_3003_split_target.jpg',
    );
    if (!splitTargetFile) {
      throw new Error('Expected IMG_3003_split_target.jpg on shot 3');
    }

    const splitCardId = 'card_split_3003';
    splitShot(importsRoot, record.id, {
      baseCardId: shot3.cardId,
      cardId: splitCardId,
      fsPaths: [splitTargetFile.rawFsPath],
    });

    const cards = await deriveSessionCards(importsRoot, record.id);
    expect(cards).toHaveLength(4);
    const splitCard = cards.find((c) => c.cardId === splitCardId);
    if (!splitCard) throw new Error('Expected split card after splitShot');

    // P-30: each side of the split is its own shot, so each has its own master
    const baseAfterSplit = cards.find((c) => c.cardId === shot3.cardId);
    expect(splitCard.files.map((f) => f.imageRole)).toEqual(['master']);
    expect(baseAfterSplit?.files.map((f) => f.imageRole)).toEqual(['master']);

    for (const card of cards) {
      decideShot(importsRoot, record.id, card.cardId, 'artwork');
    }

    // Shot 1: imageVariant + edited shotNote
    describeShot(importsRoot, record.id, shot1.cardId, {
      workTitle: 'Alpha Study',
      shotVariant: 'wall',
      imageVariant: 'No Background',
      shotNote: 'cutout on white',
    });

    // Shot 2: imageVariant duplicates shotVariant; shotNote omitted (untouched)
    describeShot(importsRoot, record.id, shot2.cardId, {
      workTitle: 'Beta Wall',
      shotVariant: 'wall',
      imageVariant: 'wall',
    });

    // Shot 3 base: explicitly cleared shotNote: ''
    describeShot(importsRoot, record.id, shot3.cardId, {
      workTitle: 'Gamma Base',
      shotNote: '',
    });

    // Split card: untouched shotNote (no shotNote key)
    describeShot(importsRoot, record.id, splitCard.cardId, {
      workTitle: 'Delta Split',
    });

    const firstResult = await planImport(importsRoot, record.id);
    const firstPlan = getPlannedImport(firstResult.planId);
    if (!firstPlan) throw new Error('Expected planned import for first pass');

    // Shot 1 checks: _wall_no-background in targetPath, no shotNote in path, metadata + PreservedFileName
    const shot1Ops = opsForCard(firstPlan.operations, shot1.cardId);
    const shot1Master = shot1Ops.find((op) => op.imageRole === 'master');
    const shot1Web = shot1Ops.find((op) => op.imageRole === 'web');
    expect(shot1Master).toBeDefined();
    expect(shot1Web).toBeDefined();
    for (const op of [shot1Master!, shot1Web!]) {
      const basename = path.basename(op.targetPath);
      expect(basename).toContain('_wall_no-background');
      expect(basename.toLowerCase()).not.toContain('cutout');
      expect(op.metadata?.imageVariant).toBe('No Background');
      expect(op.metadata?.shotNote).toBe('cutout on white');
    }
    expect(shot1Master?.metadata?.preservedFileName).toBe('IMG_1001_no_bg.tif');
    expect(shot1Web?.metadata?.preservedFileName).toBe('IMG_1001_no_bg.jpg');

    // Shot 2 checks: deduplicated _wall (not _wall_wall), metadata.imageVariant === 'wall', untouched shotNote
    const shot2Ops = opsForCard(firstPlan.operations, shot2.cardId);
    const shot2Master = shot2Ops.find((op) => op.imageRole === 'master');
    expect(shot2Master).toBeDefined();
    expect(path.basename(shot2Master!.targetPath)).toContain('_wall');
    expect(path.basename(shot2Master!.targetPath)).not.toContain('_wall_wall');
    expect(shot2Master?.metadata?.imageVariant).toBe('wall');
    expect(shot2Master?.metadata?.shotNote).toBe('IMG_2002_wall.tif');
    expect(shot2Master?.metadata?.preservedFileName).toBe('IMG_2002_wall.tif');

    // Shot 3 base checks: cleared shotNote -> undefined, PreservedFileName intact
    const shot3Ops = opsForCard(firstPlan.operations, shot3.cardId);
    const shot3Master = shot3Ops.find((op) => op.imageRole === 'master');
    expect(shot3Master).toBeDefined();
    expect(shot3Master?.metadata?.shotNote).toBeUndefined();
    expect(shot3Master?.metadata?.preservedFileName).toBe('IMG_3003_extra.tif');

    // Split card checks: untouched shotNote & PreservedFileName reflect split file's incoming filename
    const splitOps = opsForCard(firstPlan.operations, splitCard.cardId);
    expect(splitOps).toHaveLength(1);
    expect(splitOps[0].imageRole).toBe('master');
    expect(splitOps[0].metadata?.shotNote).toBe('IMG_3003_split_target.jpg');
    expect(splitOps[0].metadata?.preservedFileName).toBe('IMG_3003_split_target.jpg');

    // Re-plan after editing shotNote on Shot 2 -> metadata.shotNote updates, all targetPaths stay identical
    const firstTargets = firstPlan.operations.map((op) => op.targetPath);
    describeShot(importsRoot, record.id, shot2.cardId, {
      shotNote: 'edited after first plan',
    });
    expect(getSession(importsRoot, record.id).shots[shot2.cardId].describe.shotNote).toBe(
      'edited after first plan',
    );

    const secondResult = await planImport(importsRoot, record.id);
    const secondPlan = getPlannedImport(secondResult.planId);
    if (!secondPlan) throw new Error('Expected planned import for second pass');

    expect(secondPlan.operations.map((op) => op.targetPath)).toEqual(firstTargets);
    const shot2MasterAfter = opsForCard(secondPlan.operations, shot2.cardId).find(
      (op) => op.imageRole === 'master',
    );
    expect(shot2MasterAfter?.metadata?.shotNote).toBe('edited after first plan');
    expect(shot2MasterAfter?.metadata?.preservedFileName).toBe('IMG_2002_wall.tif');
  }, 120000);
});
