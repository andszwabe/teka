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
  joinShots,
  setSource,
  splitShot,
} from '../../src/core/import-session/service';
import type { ImportContext } from '../../src/shared/import-context';
import type { IngestCard } from '../../src/shared/types';
import {
  cleanupTempDir,
  createTempDir,
  makePlateJpegBuffer,
  makePlateTiffBuffer,
} from '../fixtures/helpers';

/**
 * P-30: a split used to leave the roles of the un-split card in place, so a card could end up with
 * no master, plan zero writes, and disappear from the archive without a word.
 */

const CONTEXT: ImportContext = {
  captureType: 'exhibition',
  photographer: '',
  eventName: 'Example Show',
  credit: '',
  year: '2026',
  venue: 'Example Gallery',
  city: 'Brussels',
  country: 'Belgium',
  curator: '',
  untitledWord: 'untitled',
  withArtists: [],
  artistName: 'Marcel Broodthaers',
};

const MASTER = 'IMG_3003_extra.tif';
const WEB = 'IMG_3003_small.jpg';
const DIVERGENT = 'IMG_3003_unlike.jpg';
const SPLIT_ID = 'card_split_3003';

const tempRoots: string[] = [];

afterAll(() => {
  for (const dir of tempRoots.splice(0)) cleanupTempDir(dir);
});

interface OneCardSession {
  importsRoot: string;
  id: string;
  card: IngestCard;
}

/**
 * The card under test holds three files: a master, its web copy, and a different frame under the
 * same number. Two more shots are delivered because a number only counts as a sequence once the
 * delivery has three distinct values; without them each file would be its own card.
 */
async function oneCardSession(): Promise<OneCardSession> {
  const root = createTempDir('teka-split-roles-');
  tempRoots.push(root);
  const delivery = path.join(root, 'delivery');
  const vault = path.join(root, 'vault');
  fs.mkdirSync(delivery, { recursive: true });
  fs.mkdirSync(vault, { recursive: true });
  fs.writeFileSync(path.join(delivery, MASTER), await makePlateTiffBuffer(900, 700, 303));
  fs.writeFileSync(path.join(delivery, WEB), await makePlateJpegBuffer(450, 350, 303));
  fs.writeFileSync(path.join(delivery, DIVERGENT), await makePlateJpegBuffer(900, 700, 919));
  fs.writeFileSync(path.join(delivery, 'IMG_1001.jpg'), await makePlateJpegBuffer(900, 700, 101));
  fs.writeFileSync(path.join(delivery, 'IMG_2002.jpg'), await makePlateJpegBuffer(900, 700, 202));

  const { id } = createSession({
    vault,
    branch: 'event',
    context: CONTEXT,
    dateIso: '2026-05-04T10:00:00.000Z',
  });
  const importsRoot = path.join(vault, 'imports');
  setSource(importsRoot, id, delivery, 'folder');
  await confirmImport(importsRoot, id);

  const cards = await deriveSessionCards(importsRoot, id);
  expect(cards).toHaveLength(3);
  const card = cards.find((c) => c.seq === 3003);
  if (!card) throw new Error('Expected a derived card for seq 3003');
  const roles = Object.fromEntries(card.files.map((f) => [f.fileNameNfc, f.imageRole]));
  expect(roles).toEqual({ [MASTER]: 'master', [WEB]: 'web', [DIVERGENT]: 'other' });
  return { importsRoot, id, card };
}

function splitOff(session: OneCardSession, fileName: string): void {
  const file = session.card.files.find((f) => f.fileNameNfc === fileName);
  if (!file) throw new Error(`${fileName} is not on the card`);
  splitShot(session.importsRoot, session.id, {
    baseCardId: session.card.cardId,
    cardId: SPLIT_ID,
    fsPaths: [file.rawFsPath],
  });
}

/**
 * Plans every card as a titled artwork and returns the master sources by card id, leaving out the
 * two shots that no split or join touches.
 */
async function plannedMasters(session: OneCardSession): Promise<Record<string, string[]>> {
  const cards = await deriveSessionCards(session.importsRoot, session.id);
  cards.forEach((card, index) => {
    decideShot(session.importsRoot, session.id, card.cardId, 'artwork');
    describeShot(session.importsRoot, session.id, card.cardId, { workTitle: `Work ${index + 1}` });
  });
  const { planId } = await planImport(session.importsRoot, session.id);
  const plan = getPlannedImport(planId);
  if (!plan) throw new Error('The plan handle did not resolve to a stored plan');
  return Object.fromEntries(
    cards.filter((card) => card.seq !== 1001 && card.seq !== 2002).map((card) => [
      card.cardId,
      plan.operations
        .filter((op) => op.cardId === card.cardId && op.imageRole === 'master')
        .map((op) => path.basename(op.sourcePath ?? '')),
    ]),
  );
}

describe('P-30: both sides of a split keep a master', () => {
  it.each([
    { moved: MASTER, baseMaster: WEB },
    { moved: WEB, baseMaster: MASTER },
    { moved: DIVERGENT, baseMaster: MASTER },
  ])('splitting off $moved archives both cards', async ({ moved, baseMaster }) => {
    const session = await oneCardSession();
    splitOff(session, moved);
    expect(await plannedMasters(session)).toEqual({
      [session.card.cardId]: [baseMaster],
      [SPLIT_ID]: [moved],
    });
  }, 120000);

  it('joining the split card back leaves exactly one master', async () => {
    const session = await oneCardSession();
    splitOff(session, DIVERGENT);
    joinShots(session.importsRoot, session.id, {
      fromCardId: SPLIT_ID,
      intoCardId: session.card.cardId,
    });
    expect(await plannedMasters(session)).toEqual({ [session.card.cardId]: [MASTER] });
  }, 120000);
});
