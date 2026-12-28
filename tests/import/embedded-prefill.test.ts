import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArchiveService } from '../../src/core/archive-service';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { commitImport } from '../../src/core/import-session/commit';
import { confirmImport } from '../../src/core/import-session/copy';
import { planImport } from '../../src/core/import-session/plan';
import {
  createSession,
  decideShot,
  describeShot,
  getSession,
  setSource,
  setStage,
} from '../../src/core/import-session/service';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  cardDraftFromSession,
  cardDraftToDescribePatch,
  hydrateDraftsFromSession,
} from '../../src/shared/card-draft-session';
import type { ImportContext } from '../../src/shared/import-context';
import {
  applyFieldToOtherShots,
  buildIngestItemDecisions,
  createDefaultBatchDefaults,
  createInitialCardDraft,
  otherShotsToChange,
  syncDraftsWithBatchDefaults,
  updateCardDraft,
  type CardDraft,
} from '../../src/shared/ingest-draft';
import type { BatchIngestDefaults, EmbeddedFileFields, IngestCard } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

const CONTEXT: ImportContext = {
  captureType: 'studio',
  photographer: 'Batch Photographer',
  eventName: '',
  credit: '',
  year: '2026',
  venue: '',
  city: '',
  country: '',
  curator: [],
  untitledWord: 'untitled',
  withArtists: [],
  artistName: 'Marcel Broodthaers',
};

function makeCard(cardId: string, embedded?: EmbeddedFileFields): IngestCard {
  return {
    cardId,
    baseName: cardId,
    seq: 1,
    seriesTemplate: cardId,
    files: [
      {
        rawFsPath: `/incoming/${cardId}.jpg`,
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
    previewFsPath: `/incoming/${cardId}.jpg`,
    hasJpeg: true,
    hasDerivative: false,
    hasMaster: true,
    hasRaw: false,
    flags: [],
  };
}

function defaultsWith(patch: Partial<BatchIngestDefaults> = {}): BatchIngestDefaults {
  return { ...createDefaultBatchDefaults(), year: '2026', ...patch };
}

const RIGHTS: EmbeddedFileFields = {
  photographer: 'Delivered Photographer',
  credit: 'Delivered Credit',
  copyright: 'Delivered Notice',
};

describe('A headless import starts from what the files already say (S6-13)', () => {
  let root: string;
  let engine: PersistentExifToolEngine;

  beforeAll(() => {
    root = createTempDir('teka-embedded-prefill-');
    engine = new PersistentExifToolEngine({ maxWorkers: 1 });
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(root);
  });

  it('prefills the fields, writes an edit, removes a cleared value and names each change', async () => {
    const vault = path.join(root, 'vault');
    const delivery = path.join(root, 'delivery');
    fs.mkdirSync(vault, { recursive: true });
    fs.mkdirSync(delivery, { recursive: true });
    for (const [i, title] of ['Moules rouges', 'Grande casserole'].entries()) {
      const blank = path.join(root, `blank_${i}.jpg`);
      const color = i === 0 ? { r: 200, g: 40, b: 30 } : { r: 40, g: 80, b: 200 };
      fs.writeFileSync(blank, await makeJpegBuffer(240 + i, 180, color));
      await engine.writeMetadataToStaging(blank, path.join(delivery, `shot_00${i + 1}.jpg`), [
        '-XMP-dc:Creator=Delivered Photographer',
        '-IPTC:By-line=Delivered Photographer',
        '-XMP-photoshop:Credit=Delivered Credit',
        '-IPTC:Credit=Delivered Credit',
        '-XMP-dc:Rights=Delivered Notice',
        '-IPTC:CopyrightNotice=Delivered Notice',
        `-XMP-dc:Title=${title}`,
      ]);
    }

    const importsRoot = path.join(vault, 'imports');
    const { id } = createSession({ vault, branch: 'studio', context: CONTEXT });
    setStage(importsRoot, id, 'context');
    setStage(importsRoot, id, 'source');
    setSource(importsRoot, id, delivery, 'folder');
    setStage(importsRoot, id, 'summary');
    await confirmImport(importsRoot, id);
    setStage(importsRoot, id, 'copy');
    setStage(importsRoot, id, 'classify');

    const cards = await deriveSessionCards(importsRoot, id);
    expect(cards).toHaveLength(2);
    const drafts = hydrateDraftsFromSession(
      cards,
      defaultsWith({ captureType: 'studio', photographer: 'Batch Photographer' }),
      getSession(importsRoot, id).shots,
    );
    for (const card of cards) {
      expect(drafts[card.cardId]).toMatchObject({
        photographer: 'Delivered Photographer',
        credit: 'Delivered Credit',
        copyright: 'Delivered Notice',
      });
      decideShot(importsRoot, id, card.cardId, 'artwork');
    }
    const edited = cards.find((card) => drafts[card.cardId].workTitle === 'Grande casserole');
    if (!edited) throw new Error('The delivered title did not reach the form.');
    describeShot(importsRoot, id, edited.cardId, {
      photographer: 'Edited Photographer',
      copyright: '',
    });
    setStage(importsRoot, id, 'describe');

    const { summary, planId } = await planImport(importsRoot, id);
    expect(summary.failedCards).toEqual([]);
    expect(summary.fileChanges?.map(({ field, before, after }) => [field, before, after])).toEqual([
      ['Photographer', 'Delivered Photographer', 'Edited Photographer'],
      ['Copyright', 'Delivered Notice', ''],
    ]);
    await commitImport(importsRoot, id, planId);

    const svc = new ArchiveService(
      createDefaultPlatformAdapter({
        cacheBaseDirOverride: path.join(root, 'cache'),
        configBaseDirOverride: path.join(root, 'config'),
      }),
      engine,
    );
    try {
      await svc.openArchive(vault);
      const metadataOf = (title: string) =>
        svc.listStacks({}).find((stack) => stack.metadata?.artworks[0]?.title === title)?.metadata;
      expect(metadataOf('Moules rouges')).toMatchObject({
        photographer: 'Delivered Photographer',
        credit: 'Delivered Credit',
        copyright: 'Delivered Notice',
      });
      expect(metadataOf('Grande casserole')).toMatchObject({
        photographer: 'Edited Photographer',
        credit: 'Delivered Credit',
        copyright: null,
      });
    } finally {
      await svc.closeArchive();
    }
  });
});

describe('Which value a field starts with', () => {
  it('fills work and photo facts from the file, over the defaults', () => {
    const card = makeCard('a', {
      ...RIGHTS,
      workTitle: 'Moules rouges',
      year: '1965',
      dimensions: { heightCm: 40, widthCm: 30, depthCm: null },
      shotNote: 'The crate',
    });
    const draft = createInitialCardDraft(defaultsWith({ photographer: 'Batch' }), card);
    expect(draft).toMatchObject({
      ...RIGHTS,
      workTitle: 'Moules rouges',
      year: '1965',
      heightStr: '40',
      widthStr: '30',
      depthStr: '',
      shotNote: 'The crate',
    });
  });

  it('lets the event of the first step win, and fills only what that step left blank', () => {
    const card = makeCard('a', {
      event: { title: 'Another Show', eventYear: '2019' },
      curator: ['Delivered Curator'],
    });
    const inEvent = defaultsWith({ captureType: 'exhibition', eventName: 'Quiet Room' });
    const draft = createInitialCardDraft(inEvent, card);
    expect(draft.eventName).toBe('Quiet Room');
    expect(draft.curator).toEqual(['Delivered Curator']);

    const named = syncDraftsWithBatchDefaults({ a: draft }, [card], {
      ...inEvent,
      curator: ['Step Curator'],
    });
    expect(named.a.curator).toEqual(['Step Curator']);

    const studio = createInitialCardDraft(defaultsWith({ captureType: 'studio' }), card);
    expect(studio.eventName).toBe('Another Show');
    const [decision] = buildIngestItemDecisions(
      [card],
      { a: { ...studio, classification: 'other' } },
      [],
      defaultsWith({ captureType: 'studio' }),
    );
    expect(decision).toMatchObject({ eventName: 'Another Show', eventYear: '2019' });
  });

  it('sends a cleared field as blank, and clears a note the file carries', () => {
    const card = makeCard('a', { ...RIGHTS, shotNote: 'The crate' });
    const defaults = defaultsWith();
    let drafts: Record<string, CardDraft> = {
      a: { ...createInitialCardDraft(defaults, card), classification: 'other' },
    };
    drafts = updateCardDraft(drafts, 'a', { photographer: '', credit: '', copyright: '', shotNote: '' }, [
      'photographer',
      'credit',
      'copyright',
    ]);
    const [decision] = buildIngestItemDecisions([card], drafts, [], defaults);
    expect(decision).toMatchObject({ photographer: '', credit: '', copyright: '', shotNote: null });
  });
});

describe('Saved shots', () => {
  const card = makeCard('a', { ...RIGHTS, year: '1965' });
  const defaults = defaultsWith();

  it('round-trips an edited and a cleared value', () => {
    const drafts = updateCardDraft(
      { a: { ...createInitialCardDraft(defaults, card), classification: 'artwork' } },
      'a',
      { photographer: 'Edited Photographer', copyright: '' },
      ['photographer', 'copyright'],
    );
    const restored = cardDraftFromSession(
      defaults,
      { classification: 'artwork', describe: cardDraftToDescribePatch(drafts.a) },
      card,
    );
    expect(restored).toEqual(drafts.a);
  });

  it('loads a form saved before this change and fills only the untouched fields', () => {
    const old = updateCardDraft({ a: createInitialCardDraft(defaults) }, 'a', { year: '1999' }, [
      'year',
    ]).a;
    const describePatch = cardDraftToDescribePatch(old);
    delete describePatch.copyright;
    const restored = cardDraftFromSession(
      defaults,
      { classification: 'artwork', describe: describePatch },
      card,
    );
    expect(restored).toMatchObject({ ...RIGHTS, year: '1999' });
  });

  it('leaves an archived shot as it was recorded', () => {
    const describePatch = cardDraftToDescribePatch(createInitialCardDraft(defaults));
    delete describePatch.copyright;
    const restored = cardDraftFromSession(
      defaults,
      {
        classification: 'artwork',
        describe: describePatch,
        committedAt: '2026-12-01T10:00:00.000Z',
      },
      card,
    );
    expect(restored.photographer).toBe('');
  });
});

describe('Changing a field for all other shots', () => {
  const defaults = defaultsWith();
  const start = (): Record<string, CardDraft> => {
    const drafts: Record<string, CardDraft> = {};
    for (const cardId of ['a', 'b', 'c', 'archived', 'rejected']) {
      drafts[cardId] = {
        ...createInitialCardDraft(defaults, makeCard(cardId, RIGHTS)),
        classification: cardId === 'rejected' ? 'exclude' : 'artwork',
      };
    }
    drafts.archived.committedAt = '2026-12-01T10:00:00.000Z';
    return updateCardDraft(drafts, 'a', { photographer: 'Edited Photographer' }, ['photographer']);
  };

  it('an edit alone changes one shot', () => {
    const drafts = start();
    expect(drafts.a.photographer).toBe('Edited Photographer');
    expect(drafts.b.photographer).toBe('Delivered Photographer');
    expect(otherShotsToChange(drafts, 'a', 'photographer')).toEqual(['b', 'c']);
  });

  it('applies to every other shot that is still open, and to nothing else in them', () => {
    const before = start();
    const after = applyFieldToOtherShots(before, 'a', 'photographer', () => 'Recomputed');
    for (const cardId of ['b', 'c']) {
      expect(after[cardId]).toMatchObject({
        photographer: 'Edited Photographer',
        credit: 'Delivered Credit',
        copyright: 'Delivered Notice',
        dirtyFields: { photographer: true },
      });
    }
    expect(after.archived).toBe(before.archived);
    expect(after.rejected).toBe(before.rejected);
    expect(otherShotsToChange(after, 'a', 'photographer')).toEqual([]);
  });

  it('recomputes only a credit line nobody decided, and repeats a cleared value too', () => {
    const plain = createInitialCardDraft(defaults);
    const drafts = updateCardDraft(
      { a: plain, b: plain },
      'a',
      { photographer: 'Edited Photographer', copyright: '' },
      ['photographer', 'copyright'],
    );
    const named = applyFieldToOtherShots(drafts, 'a', 'photographer', (d) => `© ${d.photographer}`);
    expect(named.b.credit).toBe('© Edited Photographer');
    const cleared = applyFieldToOtherShots(drafts, 'a', 'copyright');
    expect(cleared.b).toMatchObject({ copyright: '', dirtyFields: { copyright: true } });
  });
});
