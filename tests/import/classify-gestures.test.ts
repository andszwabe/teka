import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { runImportCommand } from '../../src/core/import-session/commands';
import { confirmImport, type CopyResult } from '../../src/core/import-session/copy';
import {
  createSession,
  decideShot,
  describeShot,
  getSession,
  joinShots,
  pickMaster,
  setSource,
  splitShot,
} from '../../src/core/import-session/service';
import type { SessionRecord } from '../../src/core/import-session/types';
import { deriveCards, type StackContext } from '../../src/core/ingest/stacking';
import { LinuxPosixAdapter } from '../../src/core/platform';
import {
  cardDraftClassification,
  cardDraftFromSession,
  cardDraftToDescribePatch,
  hydrateDraftsFromSession,
} from '../../src/shared/card-draft-session';
import {
  countUndecidedCards,
  createDefaultBatchDefaults,
  createInitialCardDraft,
  findFirstIncompleteCardIndex,
} from '../../src/shared/ingest-draft';
import { IMPORT_EDITED_DIR, type ImportContext } from '../../src/shared/import-context';
import type { IngestCard } from '../../src/shared/types';
import { createShotSeriesDelivery } from './synthetic-deliveries';

const CONTEXT: StackContext = {
  venue: 'indica gallery',
  artistName: 'Meret Oppenheim Katarzyna Kobro',
  eventTitle: 'Open Field',
};

const DATE = '2026-05-04T10:00:00.000Z';

function importContext(): ImportContext {
  return {
    captureType: 'exhibition',
    photographer: 'Anna Nowak',
    eventName: 'Open Field',
    credit: '',
    year: '2026',
    venue: 'indica gallery',
    city: 'Warsaw',
    country: 'Poland',
    curator: [],
    untitledWord: 'untitled',
    withArtists: [],
    artistName: 'Meret Oppenheim Katarzyna Kobro',
  };
}

interface SeriesSession {
  vault: string;
  importsRoot: string;
  record: SessionRecord;
  copy: CopyResult;
}

const tmpDirs: string[] = [];
let deliveryRoot = '';

beforeAll(async () => {
  deliveryRoot = await createShotSeriesDelivery();
  tmpDirs.push(deliveryRoot);
}, 120000);

async function seriesSession(): Promise<SeriesSession> {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-classify-vault-'));
  tmpDirs.push(vault);
  const record = createSession({
    vault,
    branch: 'event',
    context: importContext(),
    dateIso: DATE,
  });
  const importsRoot = path.join(vault, 'imports');
  setSource(importsRoot, record.id, deliveryRoot, 'folder');
  const copy = await confirmImport(importsRoot, record.id);
  return { vault, importsRoot, record: getSession(importsRoot, record.id), copy };
}

function rawRecord(session: SeriesSession): SessionRecord {
  const sessionDir = path.join(session.importsRoot, session.record.folderName);
  return JSON.parse(fs.readFileSync(path.join(sessionDir, 'session.json'), 'utf8')) as SessionRecord;
}

function byCardId(cards: readonly IngestCard[], cardId: string): IngestCard {
  const card = cards.find((candidate) => candidate.cardId === cardId);
  if (!card) throw new Error(`Missing card ${cardId}`);
  return card;
}

afterAll(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('classify decisions through the session record', () => {
  let session: SeriesSession;
  let cards: IngestCard[];

  beforeAll(async () => {
    session = await seriesSession();
    cards = await deriveSessionCards(session.importsRoot, session.record.id);
  }, 240000);

  it('derives the same 28 card ids as the delivery with the same context', async () => {
    const fromDelivery = await deriveCards(deliveryRoot, CONTEXT, new LinuxPosixAdapter());
    expect(cards).toHaveLength(28);
    expect(cards.map((card) => card.cardId).sort()).toEqual(
      fromDelivery.map((card) => card.cardId).sort(),
    );
  }, 240000);

  it('decides artwork, view and reject through the headless verb and reads them back', async () => {
    const choices: Array<['artwork' | 'view' | 'reject', number]> = [
      ['artwork', 0],
      ['view', 1],
      ['reject', 2],
    ];
    for (const [classification, index] of choices) {
      const cardId = cards[index].cardId;
      const reply = await runImportCommand('decideShot', {
        importsRoot: session.importsRoot,
        sessionId: session.record.id,
        cardId,
        cls: classification,
      });
      expect(reply.ok).toBe(true);
    }

    // kill -9 shape: the returned objects are discarded; only `session.json` is consulted.
    const reread = getSession(session.importsRoot, session.record.id);
    expect(reread.shots[cards[0].cardId].classification).toBe('artwork');
    expect(reread.shots[cards[1].cardId].classification).toBe('view');
    expect(reread.shots[cards[2].cardId].classification).toBe('reject');

    const rederived = await deriveSessionCards(session.importsRoot, session.record.id);
    expect(rederived.map((card) => card.cardId)).toEqual(cards.map((card) => card.cardId));
  }, 240000);

  it('takes a decision back through the headless verb', async () => {
    const cardId = cards[3].cardId;
    for (const [cls, stored] of [
      ['artwork', 'artwork'],
      ['undecided', null],
    ]) {
      const reply = await runImportCommand('decideShot', {
        importsRoot: session.importsRoot,
        sessionId: session.record.id,
        cardId,
        cls,
      });
      expect(reply.ok).toBe(true);
      const reread = getSession(session.importsRoot, session.record.id);
      expect(reread.shots[cardId].classification).toBe(stored);
    }
  });

  it('merges describeShot patches instead of replacing the describe object', () => {
    const cardId = cards[0].cardId;
    describeShot(session.importsRoot, session.record.id, cardId, { workTitle: 'Światło' });
    describeShot(session.importsRoot, session.record.id, cardId, { medium: 'oil on canvas' });

    const reread = rawRecord(session);
    expect(reread.shots[cardId].describe.workTitle).toBe('Światło');
    expect(reread.shots[cardId].describe.medium).toBe('oil on canvas');
  });

  it('round-trips every CardDraft field through the describe patch', () => {
    const defaults = createDefaultBatchDefaults();
    const draft = createInitialCardDraft(defaults);
    draft.classification = 'artwork';
    draft.workTitle = 'Brzask';
    draft.year = '2026';
    draft.heightStr = '80';
    draft.widthStr = '100';
    draft.depthStr = '5';
    draft.medium = 'oil on canvas';
    draft.media = ['oil on canvas'];
    draft.mediumParts = [
      { role: 'material', text: 'oil' },
      { role: 'support', text: 'canvas' },
    ];
    draft.artworkType = 'painting';
    draft.artworkTypes = ['painting'];
    draft.viewKind = 'Installation view';
    draft.visibleArtworkInvNos = ['TK-26-0001'];
    draft.captionExtra = 'right wall';
    draft.photographer = 'Anna Nowak';
    draft.credit = '© Katarzyna Kobro';
    draft.eventName = 'Open Field';
    draft.venue = 'indica gallery';
    draft.city = 'Warsaw';
    draft.country = 'Poland';
    draft.countryCode = 'PL';
    draft.curator = ['Maria Nowak', 'Lis, Ewa'];
    draft.dirtyFields = { year: true, medium: true };
    draft.autofilledFields = { workTitle: true };
    draft.autofilledChips = { media: ['oil'], artworkTypes: ['painting'] };

    const round = cardDraftFromSession(defaults, {
      classification: cardDraftClassification(draft.classification),
      describe: cardDraftToDescribePatch(draft),
    });

    expect(round).toEqual(draft);
  });
});

describe('split and join overrides', () => {
  let session: SeriesSession;
  let base: IngestCard;

  beforeAll(async () => {
    session = await seriesSession();
    const cards = await deriveSessionCards(session.importsRoot, session.record.id);
    const shot = cards.find((card) => card.seq === 9);
    if (!shot) throw new Error('Missing shot 009');
    base = shot;
    // The sweep is over: every derived card has a decision. Only the cards a split creates are
    // left undecided, which is exactly what the describe gate must still catch.
    for (const card of cards) {
      decideShot(session.importsRoot, session.record.id, card.cardId, 'artwork');
      describeShot(session.importsRoot, session.record.id, card.cardId, {
        workTitle: `Work ${card.cardId.slice(0, 4)}`,
      });
    }
  }, 240000);

  it('applies splits after derivation in creation order and ignores an unknown base card', async () => {
    const [firstMove, secondMove] = base.files;
    splitShot(session.importsRoot, session.record.id, {
      baseCardId: base.cardId,
      cardId: 'card_split_first',
      fsPaths: [firstMove.rawFsPath],
    });
    splitShot(session.importsRoot, session.record.id, {
      baseCardId: base.cardId,
      cardId: 'card_split_second',
      fsPaths: [secondMove.rawFsPath],
    });
    splitShot(session.importsRoot, session.record.id, {
      baseCardId: 'card_not_in_this_delivery',
      cardId: 'card_ignored',
      fsPaths: [firstMove.rawFsPath],
    });

    const cards = await deriveSessionCards(session.importsRoot, session.record.id);
    expect(cards).toHaveLength(30);

    const baseNow = byCardId(cards, base.cardId);
    expect(baseNow.files.map((file) => file.rawFsPath)).toEqual([base.files[2].rawFsPath]);

    const first = byCardId(cards, 'card_split_first');
    const second = byCardId(cards, 'card_split_second');
    expect(first.files.map((file) => file.rawFsPath)).toEqual([firstMove.rawFsPath]);
    expect(second.files.map((file) => file.rawFsPath)).toEqual([secondMove.rawFsPath]);
    expect(first.seq).toBeNull();
    expect(second.seq).toBeNull();
    expect(cards.some((card) => card.cardId === 'card_ignored')).toBe(false);

    // Both splits land immediately after the base card. The record applies them in creation order,
    // inserting each at base + 1, so the later split sits first and pushes the earlier one down.
    const baseIdx = cards.findIndex((card) => card.cardId === base.cardId);
    expect(cards[baseIdx + 1].cardId).toBe('card_split_second');
    expect(cards[baseIdx + 2].cardId).toBe('card_split_first');

    // The split card has no decision in the record, so the describe gate still sees it.
    const drafts = hydrateDraftsFromSession(
      cards,
      createDefaultBatchDefaults(),
      getSession(session.importsRoot, session.record.id).shots,
    );
    expect(countUndecidedCards(cards, drafts)).toBe(2);
    const firstIncomplete = findFirstIncompleteCardIndex(cards, drafts);
    expect([first.cardId, second.cardId]).toContain(cards[firstIncomplete].cardId);
  }, 240000);

  it('joins a split card back into its base and drops the empty card', async () => {
    joinShots(session.importsRoot, session.record.id, {
      fromCardId: 'card_split_first',
      intoCardId: base.cardId,
    });

    const cards = await deriveSessionCards(session.importsRoot, session.record.id);
    expect(cards).toHaveLength(29);
    expect(cards.some((card) => card.cardId === 'card_split_first')).toBe(false);
    const baseNow = byCardId(cards, base.cardId);
    expect(baseNow.files).toHaveLength(2);
  }, 240000);
});

describe('join re-pairs the merged card', () => {
  let session: SeriesSession;

  beforeAll(async () => {
    session = await seriesSession();
    const cards = await deriveSessionCards(session.importsRoot, session.record.id);
    for (const card of cards) {
      decideShot(session.importsRoot, session.record.id, card.cardId, 'artwork');
    }
  }, 240000);

  it('resolves exactly one master and one web after two cards are joined', async () => {
    const before = await deriveSessionCards(session.importsRoot, session.record.id);
    const simple = before.filter(
      (card) =>
        card.files.length === 2 &&
        card.files.filter((file) => file.imageRole === 'master').length === 1 &&
        card.files.filter((file) => file.imageRole === 'web').length === 1,
    );
    expect(simple.length).toBeGreaterThanOrEqual(2);

    const into = simple[0];
    const from = simple[1];
    joinShots(session.importsRoot, session.record.id, {
      fromCardId: from.cardId,
      intoCardId: into.cardId,
    });

    const after = await deriveSessionCards(session.importsRoot, session.record.id);
    const merged = byCardId(after, into.cardId);
    expect(after.some((card) => card.cardId === from.cardId)).toBe(false);
    expect(merged.files).toHaveLength(4);
    expect(merged.files.filter((file) => file.imageRole === 'master')).toHaveLength(1);
    expect(merged.files.filter((file) => file.imageRole === 'web')).toHaveLength(1);
    expect(merged.files.filter((file) => file.imageRole === 'other')).toHaveLength(2);

    const slots = merged.files
      .filter((file) => file.imageRole === 'master' || file.imageRole === 'web')
      .map(
        (file) =>
          `${file.imageRole === 'web' ? 'web' : 'master'}:${file.extension.toLowerCase()}`,
      );
    expect(new Set(slots).size).toBe(slots.length);
  }, 300000);
});

describe('master swap on card 009', () => {
  let session: SeriesSession;

  beforeAll(async () => {
    session = await seriesSession();
  }, 240000);

  it('changes the archived master and keeps the 56 archived / 3 kept totals', async () => {
    const before = await deriveSessionCards(session.importsRoot, session.record.id);
    const card009 = before.find((card) => card.seq === 9);
    if (!card009) throw new Error('Missing shot 009');
    const masterBefore = card009.files.find((file) => file.imageRole === 'master');
    const candidate = card009.files.find((file) => file.imageRole === 'other');
    if (!masterBefore || !candidate) throw new Error('009 has no second master candidate');

    expect(card009.files).toHaveLength(3);
    pickMaster(session.importsRoot, session.record.id, card009.cardId, candidate.rawFsPath);

    const after = await deriveSessionCards(session.importsRoot, session.record.id);
    const cardAfter = after.find((card) => card.cardId === card009.cardId);
    if (!cardAfter) throw new Error('Missing re-derived shot 009');
    const masterAfter = cardAfter.files.find((file) => file.imageRole === 'master');

    expect(masterAfter?.rawFsPath).toBe(candidate.rawFsPath);
    expect(masterAfter?.rawFsPath).not.toBe(masterBefore.rawFsPath);

    const allFiles = after.flatMap((card) => card.files);
    expect(allFiles.filter((file) => file.imageRole === 'master')).toHaveLength(28);
    expect(allFiles.filter((file) => file.imageRole === 'web')).toHaveLength(28);
    expect(allFiles.filter((file) => file.imageRole === 'other')).toHaveLength(3);
    expect(
      after
        .flatMap((card) => card.files)
        .filter((file) => file.imageRole === 'master' || file.imageRole === 'web'),
    ).toHaveLength(56);
  }, 300000);
});

describe('split edge cases', () => {
  // These two share one session and run in declaration order, like the describes above.
  let session: SeriesSession;
  let initialCards: IngestCard[];

  beforeAll(async () => {
    session = await seriesSession();
    initialCards = await deriveSessionCards(session.importsRoot, session.record.id);
  }, 240000);

  it('replaces the base card in place when every file moves out', async () => {
    // Pins P2-SPLIT-CARD "Design": a card left with zero files disappears, it is not appended.
    const base = initialCards.find((card) => card.seq === 9);
    if (!base) throw new Error('Missing shot 009');
    expect(base.files.length).toBeGreaterThanOrEqual(2);

    // Every derived card is decided, so the only undecided card afterwards is the one the split creates.
    for (const card of initialCards) {
      decideShot(session.importsRoot, session.record.id, card.cardId, 'artwork');
    }

    const movedPaths = base.files.map((file) => file.rawFsPath);
    splitShot(session.importsRoot, session.record.id, {
      baseCardId: base.cardId,
      cardId: 'card_split_all_files',
      fsPaths: movedPaths,
    });

    const cards = await deriveSessionCards(session.importsRoot, session.record.id);
    expect(cards).toHaveLength(initialCards.length);
    expect(cards.some((card) => card.cardId === base.cardId)).toBe(false);

    const replacement = byCardId(cards, 'card_split_all_files');
    expect(replacement.files.map((file) => file.rawFsPath)).toEqual(movedPaths);
    // In place, exactly where the base card stood: replaced, not appended to the end.
    expect(cards.indexOf(replacement)).toBe(
      initialCards.findIndex((card) => card.cardId === base.cardId),
    );

    // Pins P2-SPLIT-CARD "Drafts": the new card starts undecided, so the gate still blocks.
    const shots = getSession(session.importsRoot, session.record.id).shots;
    expect(shots[replacement.cardId]).toBeUndefined();
    const drafts = hydrateDraftsFromSession(cards, createDefaultBatchDefaults(), shots);
    expect(drafts[replacement.cardId].classification).toBe('unassigned');
    expect(countUndecidedCards(cards, drafts)).toBe(1);
  }, 240000);

  it('ignores a split that names a path outside the base card, and moves only the real file in a mixed split', async () => {
    // Pins P2-SPLIT-CARD "Design": an override naming files not in the card is ignored, never an error.
    const before = await deriveSessionCards(session.importsRoot, session.record.id);
    const base = before.find((card) => card.seq !== null && card.files.length >= 2);
    if (!base) throw new Error('Missing a card with at least two files');
    const realFile = base.files[0];
    const foreignPath = path.join(
      session.importsRoot,
      session.record.folderName,
      IMPORT_EDITED_DIR,
      'not-in-this-card.jpg',
    );
    expect(fs.existsSync(foreignPath)).toBe(false);
    expect(base.files.some((file) => file.rawFsPath === foreignPath)).toBe(false);

    splitShot(session.importsRoot, session.record.id, {
      baseCardId: base.cardId,
      cardId: 'card_split_foreign_only',
      fsPaths: [foreignPath],
    });

    const ignored = await deriveSessionCards(session.importsRoot, session.record.id);
    expect(ignored).toHaveLength(before.length);
    expect(ignored.some((card) => card.cardId === 'card_split_foreign_only')).toBe(false);
    expect(byCardId(ignored, base.cardId).files.map((file) => file.rawFsPath)).toEqual(
      base.files.map((file) => file.rawFsPath),
    );
    // Ignored at apply time but kept in the record, so resuming another delivery does not lose it.
    expect(rawRecord(session).splits.map((split) => split.cardId)).toContain(
      'card_split_foreign_only',
    );

    splitShot(session.importsRoot, session.record.id, {
      baseCardId: base.cardId,
      cardId: 'card_split_mixed',
      fsPaths: [realFile.rawFsPath, foreignPath],
    });

    const mixed = await deriveSessionCards(session.importsRoot, session.record.id);
    expect(mixed).toHaveLength(before.length + 1);
    expect(byCardId(mixed, 'card_split_mixed').files.map((file) => file.rawFsPath)).toEqual([
      realFile.rawFsPath,
    ]);
    expect(byCardId(mixed, base.cardId).files.map((file) => file.rawFsPath)).toEqual(
      base.files
        .filter((file) => file.rawFsPath !== realFile.rawFsPath)
        .map((file) => file.rawFsPath),
    );
    expect(
      mixed.flatMap((card) => card.files).some((file) => file.rawFsPath === foreignPath),
    ).toBe(false);
    expect(mixed.flatMap((card) => card.files)).toHaveLength(
      before.flatMap((card) => card.files).length,
    );
  }, 240000);
});
