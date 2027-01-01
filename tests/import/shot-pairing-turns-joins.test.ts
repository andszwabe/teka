import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveSessionCards } from '../../src/core/import-session/cards';
import { runImportCommand } from '../../src/core/import-session/commands';
import { confirmImport } from '../../src/core/import-session/copy';
import {
  createSession,
  joinShots,
  markShotsCommitted,
  setStage,
  transitionCommitStage,
} from '../../src/core/import-session/service';
import { deriveCards, type CardGroup } from '../../src/core/ingest/stacking';
import { LinuxPosixAdapter } from '../../src/core/platform';
import type { ImportContext } from '../../src/shared/import-context';
import type { IngestCard } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makePlateJpegBuffer } from '../fixtures/helpers';

const tempRoots: string[] = [];

afterAll(() => {
  for (const dir of tempRoots.splice(0)) cleanupTempDir(dir);
});

describe('quarter-turned copies', () => {
  let cards: CardGroup[] = [];

  beforeAll(async () => {
    const dir = createTempDir('teka-turns-');
    tempRoots.push(dir);
    const landscape = await makePlateJpegBuffer(800, 600, 303);
    const portrait = await sharp(landscape).rotate(90).jpeg({ quality: 95 }).toBuffer();
    const small = (source: Buffer, angle: number, width: number, height: number) =>
      sharp(source)
        .rotate(angle)
        .toBuffer()
        .then((turned) => sharp(turned).resize(width, height).jpeg({ quality: 95 }).toBuffer());
    const write = (name: string, data: Buffer) => fs.writeFileSync(path.join(dir, name), data);

    write('shot_001.jpg', landscape);
    write('Web_shot_001.jpg', await small(landscape, 90, 300, 400));
    write('shot_002.jpg', landscape);
    write('Web_shot_002.jpg', await small(landscape, 270, 300, 400));
    write('shot_003.jpg', portrait);
    write('Web_shot_003.jpg', await small(portrait, 90, 400, 300));
    write('shot_004.jpg', portrait);
    write('Web_shot_004.jpg', await small(portrait, 270, 400, 300));
    // Stored sideways with an orientation tag, beside a copy with the turn baked into the pixels.
    write('shot_005.jpg', await sharp(landscape).withMetadata({ orientation: 6 }).toBuffer());
    write('Web_shot_005.jpg', await small(landscape, 90, 300, 400));
    // Stretched into the other shape without being turned.
    write('shot_006.jpg', landscape);
    write(
      'Web_shot_006.jpg',
      await sharp(landscape).resize(300, 400, { fit: 'fill' }).jpeg().toBuffer(),
    );

    cards = await deriveCards(dir, {}, new LinuxPosixAdapter());
  }, 120000);

  const webOf = (seq: number) =>
    cards.find((card) => card.seq === seq)?.files.find((file) => file.name.startsWith('Web_'));

  it.each([
    [1, 'landscape turned 90'],
    [2, 'landscape turned 270'],
    [3, 'portrait turned 90'],
    [4, 'portrait turned 270'],
    [5, 'orientation tag against baked pixels'],
  ])('verifies shot %i: %s', (seq) => {
    expect(webOf(seq)?.verdict).toBe('verified');
    expect(webOf(seq)?.role).toBe('web');
  });

  it('still rejects a stretched copy that was not turned', () => {
    expect(webOf(6)?.verdict).toBe('divergent');
  });
});

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: '',
  eventName: 'Example Show',
  credit: '',
  year: '2026',
  venue: 'Example Gallery',
  city: 'Brussels',
  country: 'Belgium',
  curator: [],
  untitledWord: 'untitled',
  withArtists: [],
  artistName: 'Marcel Broodthaers',
};

const TARGET = 'IMG_3003.jpg';
const SMALL_COPY = 'IMG_1001.jpg';
const RECOMPRESSED = 'IMG_5005.jpg';
const DIFFERENT = 'IMG_2002.jpg';
const BROKEN = 'IMG_4004.jpg';

async function joinSession() {
  const root = createTempDir('teka-joins-');
  tempRoots.push(root);
  const delivery = path.join(root, 'delivery');
  const vault = path.join(root, 'vault');
  fs.mkdirSync(delivery);
  fs.mkdirSync(vault);
  const write = (name: string, data: Buffer) => fs.writeFileSync(path.join(delivery, name), data);
  const target = await makePlateJpegBuffer(900, 700, 303);
  write(TARGET, target);
  write(SMALL_COPY, await makePlateJpegBuffer(450, 350, 303));
  write(RECOMPRESSED, await sharp(target).jpeg({ quality: 60 }).toBuffer());
  // Larger than the target, so a verdict carried over from its own card would hand it the master.
  write(DIFFERENT, await makePlateJpegBuffer(1800, 1400, 919));
  write(BROKEN, Buffer.from('not a jpeg at all'));

  const { id } = createSession({
    vault,
    branch: 'event',
    context: CONTEXT,
    dateIso: '2026-05-04T10:00:00.000Z',
  });
  const importsRoot = path.join(vault, 'imports');
  await runImportCommand('setSource', {
    importsRoot,
    sessionId: id,
    sourcePath: delivery,
    kind: 'folder',
  });
  await confirmImport(importsRoot, id);

  const cards = await deriveSessionCards(importsRoot, id);
  const cardOf = (name: string): IngestCard => {
    const card = cards.find((c) => c.files.some((f) => f.fileNameNfc === name));
    if (!card) throw new Error(`No card for ${name}`);
    return card;
  };
  const join = (verb: 'joinShots' | 'unjoinShots', name: string) =>
    runImportCommand(verb, {
      importsRoot,
      sessionId: id,
      fromCardId: cardOf(name).cardId,
      intoCardId: cardOf(TARGET).cardId,
    });
  return { importsRoot, id, cards, cardOf, join };
}

function outcome(cards: IngestCard[]): Record<string, string> {
  return Object.fromEntries(
    cards.flatMap((card) =>
      card.files.map((f) => [f.fileNameNfc, `${card.cardId}:${f.imageRole}:${f.verdict}`]),
    ),
  );
}

describe('joined files are checked against the card they join', () => {
  it('judges identical, similar, different and unreadable files, and undoes cleanly', async () => {
    const session = await joinSession();
    expect(session.cards).toHaveLength(5);
    const before = outcome(session.cards);
    const target = session.cardOf(TARGET).cardId;

    for (const name of [SMALL_COPY, RECOMPRESSED, DIFFERENT, BROKEN]) {
      expect((await session.join('joinShots', name)).ok).toBe(true);
    }
    const joined = outcome(await deriveSessionCards(session.importsRoot, session.id));
    expect(joined).toEqual({
      [TARGET]: `${target}:master:verified`,
      [SMALL_COPY]: `${target}:web:verified`,
      [RECOMPRESSED]: `${target}:other:verified`,
      [DIFFERENT]: `${target}:other:divergent`,
      [BROKEN]: `${target}:other:unverified`,
    });

    for (const name of [SMALL_COPY, RECOMPRESSED, DIFFERENT, BROKEN]) {
      expect((await session.join('unjoinShots', name)).ok).toBe(true);
    }
    expect(outcome(await deriveSessionCards(session.importsRoot, session.id))).toEqual(before);
    await expect(session.join('unjoinShots', SMALL_COPY)).resolves.toMatchObject({
      ok: false,
      code: 'JOIN_NOT_FOUND',
    });

    await session.join('joinShots', DIFFERENT);
    const again = outcome(await deriveSessionCards(session.importsRoot, session.id));
    expect(again[DIFFERENT]).toBe(`${target}:other:divergent`);
    expect(again[TARGET]).toBe(`${target}:master:verified`);
  }, 120000);

  it('refuses to join into, or separate from, an archived shot and changes nothing', async () => {
    const session = await joinSession();
    const { importsRoot, id } = session;
    const target = session.cardOf(TARGET).cardId;
    await session.join('joinShots', SMALL_COPY);
    setStage(importsRoot, id, 'context');
    setStage(importsRoot, id, 'source');
    setStage(importsRoot, id, 'summary');
    setStage(importsRoot, id, 'copy');
    setStage(importsRoot, id, 'classify');
    setStage(importsRoot, id, 'describe');
    setStage(importsRoot, id, 'review');
    transitionCommitStage(importsRoot, id, 'commit');
    markShotsCommitted(importsRoot, id, [target]);
    transitionCommitStage(importsRoot, id, 'describe');
    const before = await deriveSessionCards(importsRoot, id);

    await expect(session.join('joinShots', DIFFERENT)).resolves.toMatchObject({
      ok: false,
      code: 'SHOT_ARCHIVED',
    });
    await expect(session.join('unjoinShots', SMALL_COPY)).resolves.toMatchObject({
      ok: false,
      code: 'SHOT_ARCHIVED',
    });
    expect(() =>
      joinShots(importsRoot, id, {
        fromCardId: session.cardOf(DIFFERENT).cardId,
        intoCardId: target,
      }),
    ).toThrow(/already in your archive/);
    expect(await deriveSessionCards(importsRoot, id)).toEqual(before);
  }, 120000);

  it('refuses to move files out of an archived shot into a pending one', async () => {
    const session = await joinSession();
    const { importsRoot, id } = session;
    const source = session.cardOf(SMALL_COPY).cardId;
    const target = session.cardOf(TARGET).cardId;
    setStage(importsRoot, id, 'context');
    setStage(importsRoot, id, 'source');
    setStage(importsRoot, id, 'summary');
    setStage(importsRoot, id, 'copy');
    setStage(importsRoot, id, 'classify');
    setStage(importsRoot, id, 'describe');
    setStage(importsRoot, id, 'review');
    transitionCommitStage(importsRoot, id, 'commit');
    markShotsCommitted(importsRoot, id, [source]);
    transitionCommitStage(importsRoot, id, 'describe');
    const before = await deriveSessionCards(importsRoot, id);

    await expect(
      runImportCommand('joinShots', {
        importsRoot,
        sessionId: id,
        fromCardId: source,
        intoCardId: target,
      }),
    ).resolves.toMatchObject({ ok: false, code: 'SHOT_ARCHIVED' });
    expect(await deriveSessionCards(importsRoot, id)).toEqual(before);
  }, 120000);

  it('refuses to undo a join in a chain that ends at an archived shot', async () => {
    const session = await joinSession();
    const { importsRoot, id } = session;
    const small = session.cardOf(SMALL_COPY).cardId;
    const target = session.cardOf(TARGET).cardId;
    const final = session.cardOf(RECOMPRESSED).cardId;

    await session.join('joinShots', SMALL_COPY);
    const joined = await deriveSessionCards(importsRoot, id);
    const targetCard = joined.find((card) => card.files.some((f) => f.fileNameNfc === TARGET))!.cardId;
    await expect(
      runImportCommand('joinShots', {
        importsRoot,
        sessionId: id,
        fromCardId: targetCard,
        intoCardId: final,
      }),
    ).resolves.toMatchObject({ ok: true });

    const chained = await deriveSessionCards(importsRoot, id);
    const chainedFinal = chained.find((card) => card.files.some((f) => f.fileNameNfc === RECOMPRESSED))!.cardId;
    setStage(importsRoot, id, 'context');
    setStage(importsRoot, id, 'source');
    setStage(importsRoot, id, 'summary');
    setStage(importsRoot, id, 'copy');
    setStage(importsRoot, id, 'classify');
    setStage(importsRoot, id, 'describe');
    setStage(importsRoot, id, 'review');
    transitionCommitStage(importsRoot, id, 'commit');
    markShotsCommitted(importsRoot, id, [chainedFinal]);
    transitionCommitStage(importsRoot, id, 'describe');
    const before = await deriveSessionCards(importsRoot, id);

    await expect(
      runImportCommand('unjoinShots', {
        importsRoot,
        sessionId: id,
        fromCardId: small,
        intoCardId: target,
      }),
    ).resolves.toMatchObject({ ok: false, code: 'SHOT_ARCHIVED' });
    await expect(
      runImportCommand('unjoinShots', {
        importsRoot,
        sessionId: id,
        fromCardId: targetCard,
        intoCardId: final,
      }),
    ).resolves.toMatchObject({ ok: false, code: 'SHOT_ARCHIVED' });
    expect(await deriveSessionCards(importsRoot, id)).toEqual(before);
  }, 120000);
});
