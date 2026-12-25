import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assignRoles,
  collectDelivery,
  deriveCardGroups,
  deriveCards,
  openPdqCache,
  selectPrimaryFrame,
  verifyCard,
} from '../../src/core/ingest/stacking';
import type { CardGroup, StackContext, StackFile } from '../../src/core/ingest/stacking';
import { LinuxPosixAdapter } from '../../src/core/platform';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';
import { createShotSeriesDelivery } from './synthetic-deliveries';

const CONTEXT: StackContext = { venue: 'indica gallery' };

const PLATE_SIZE = 96;
const PLATE_BLOCK = 8;

function seededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state;
  };
}

/**
 * A low-frequency block plate, upscaled with nearest-neighbour so the same plate at any two
 * resolutions survives the 64×64 PDQ feed identically. Two different seeds are two different
 * pictures, and the block edges keep PDQ quality high.
 */
async function writePlate(
  filePath: string,
  width: number,
  height: number,
  seed: number,
  quality = 95,
): Promise<void> {
  const blocks = PLATE_SIZE / PLATE_BLOCK;
  const random = seededRng(seed);
  const colours: Array<[number, number, number]> = [];
  for (let index = 0; index < blocks * blocks; index += 1) {
    colours.push([random() % 256, random() % 256, random() % 256]);
  }

  const raw = Buffer.alloc(PLATE_SIZE * PLATE_SIZE * 3);
  for (let y = 0; y < PLATE_SIZE; y += 1) {
    for (let x = 0; x < PLATE_SIZE; x += 1) {
      const colour = colours[Math.floor(y / PLATE_BLOCK) * blocks + Math.floor(x / PLATE_BLOCK)];
      const offset = (y * PLATE_SIZE + x) * 3;
      raw[offset] = colour[0];
      raw[offset + 1] = colour[1];
      raw[offset + 2] = colour[2];
    }
  }

  await sharp(raw, { raw: { width: PLATE_SIZE, height: PLATE_SIZE, channels: 3 } })
    .resize(width, height, { kernel: 'nearest' })
    .jpeg({ quality })
    .toFile(filePath);
}

function fileNamed(card: CardGroup | undefined, name: string): StackFile {
  const file = card?.files.find((candidate) => candidate.name === name);
  if (!file) throw new Error(`Missing ${name} on the card`);
  return file;
}

describe('content verification of synthetic cards', () => {
  let dir = '';
  let cards: CardGroup[] = [];

  beforeAll(async () => {
    dir = createTempDir('teka-verdicts-');
    const write = (name: string, width: number, height: number, seed: number, quality = 95) =>
      writePlate(path.join(dir, name), width, height, seed, quality);

    // 001 — the same picture at two resolutions.
    await write('shot_001.jpg', 800, 600, 7);
    await write('Web_shot_001.jpg', 400, 300, 7);
    // 002 — one picture, two compression levels.
    await write('shot_002.jpg', 800, 600, 11);
    await write('Web_shot_002.jpg', 800, 600, 11, 60);
    // 003 — two different pictures at identical dimensions.
    await write('shot_003.jpg', 800, 600, 13);
    await write('Web_shot_003.jpg', 800, 600, 17);
    // 004 — a 5 % crop on every side: the aspect is unchanged, the content moves.
    await write('shot_004.jpg', 800, 600, 19);
    await sharp(path.join(dir, 'shot_004.jpg'))
      .extract({ left: 40, top: 30, width: 720, height: 540 })
      .jpeg({ quality: 95 })
      .toFile(path.join(dir, 'Web_shot_004.jpg'));
    // 005 — one picture and one file no decoder can open.
    await write('shot_005.jpg', 800, 600, 23);
    fs.writeFileSync(path.join(dir, 'Web_shot_005.jpg'), Buffer.from('not a jpeg at all'));
    // 006 — a divergent file that is also the largest and carries a re-edit label.
    await write('shot_006.jpg', 800, 600, 29);
    await write('Hr_shot_006 fixed.jpg', 1000, 750, 31);

    cards = await deriveCards(dir, CONTEXT, new LinuxPosixAdapter());
  }, 120000);

  afterAll(() => {
    if (dir) cleanupTempDir(dir);
  });

  it('puts every synthetic file on one of six cards', () => {
    expect(cards).toHaveLength(6);
    expect(cards.flatMap((card) => card.files)).toHaveLength(12);
  });

  it('verifies the same source at two resolutions', () => {
    const card = cards.find((candidate) => candidate.seq === 1);
    expect(card?.files.every((file) => file.verdict === 'verified')).toBe(true);
    expect(fileNamed(card, 'shot_001.jpg').role).toBe('master');
    expect(fileNamed(card, 'Web_shot_001.jpg').role).toBe('web');
  });

  it('verifies a recompressed copy', () => {
    const card = cards.find((candidate) => candidate.seq === 2);
    expect(card?.files.map((file) => file.verdict)).toEqual(['verified', 'verified']);
  });

  it('flags a different picture at the same dimensions as divergent', () => {
    const card = cards.find((candidate) => candidate.seq === 3);
    const verdicts = Object.fromEntries(
      (card?.files ?? []).map((file) => [file.name, file.verdict]),
    );
    expect(Object.values(verdicts).sort()).toEqual(['divergent', 'verified']);
    const divergent = card?.files.find((file) => file.verdict === 'divergent');
    expect(divergent?.role).toBe('other');
  });

  it('flags a 5 % crop as divergent even though the aspect holds', () => {
    const card = cards.find((candidate) => candidate.seq === 4);
    const cropped = fileNamed(card, 'Web_shot_004.jpg');
    expect(cropped.width).toBe(720);
    expect(cropped.height).toBe(540);
    expect(cropped.verdict).toBe('divergent');
  });

  it('leaves an undecodable file unverified and on its card', () => {
    const card = cards.find((candidate) => candidate.seq === 5);
    const broken = fileNamed(card, 'Web_shot_005.jpg');
    expect(broken.verdict).toBe('unverified');
    expect(broken.pdq).toBeNull();
    expect(card?.files).toHaveLength(2);
    expect(broken.role).toBe('other');
    expect(fileNamed(card, 'shot_005.jpg').role).toBe('master');
  });

  it('never gives a divergent file the master or web role, even when it is the largest', () => {
    const card = cards.find((candidate) => candidate.seq === 6);
    const divergent = fileNamed(card, 'Hr_shot_006 fixed.jpg');
    expect(divergent.verdict).toBe('divergent');
    expect(divergent.role).toBe('other');
    expect(fileNamed(card, 'shot_006.jpg').role).toBe('master');
    expect(card?.files.some((file) => file.role === 'web')).toBe(false);
  });
});

describe('verdicts are confined to one card', () => {
  let root = '';
  let cards: CardGroup[] = [];

  beforeAll(async () => {
    root = await createShotSeriesDelivery();
    cards = await deriveCards(root, CONTEXT, new LinuxPosixAdapter());
  }, 120000);

  afterAll(() => {
    if (root) cleanupTempDir(root);
  });

  it('exposes a per-card function that receives exactly one card', () => {
    // The optional cache is a defaulted parameter, so the declared arity is the card alone.
    expect(verifyCard.length).toBe(1);
    expect(selectPrimaryFrame.length).toBe(1);
  });

  it('verifies shots 011 and 012 against their own primaries, one card at a time', async () => {
    const pipeline011 = cards.find((card) => card.seq === 11);
    const pipeline012 = cards.find((card) => card.seq === 12);
    if (!pipeline011 || !pipeline012) throw new Error('missing cards 011/012');
    expect(pipeline011.files).toHaveLength(2);
    expect(pipeline012.files).toHaveLength(2);

    const named = deriveCardGroups(
      await collectDelivery(root, new LinuxPosixAdapter()),
      CONTEXT,
    );
    const card011 = named.find((card) => card.seq === 11);
    const card012 = named.find((card) => card.seq === 12);
    if (!card011 || !card012) throw new Error('missing name-only cards 011/012');

    // Name-only derivation knows nothing about content yet.
    expect(card011.files.every((file) => file.verdict === 'pending')).toBe(true);

    await verifyCard(card011);
    expect(card011.files.every((file) => file.verdict === 'verified')).toBe(true);
    // The neighbour was not handed to the call: its files still say `pending`.
    expect(card012.files.every((file) => file.verdict === 'pending')).toBe(true);

    await verifyCard(card012);
    assignRoles([card011, card012]);

    // Each card keeps its own roles: nothing from 012 leaks into 011.
    const rolesOf = (card: CardGroup): string[] =>
      card.files
        .map((file) => `${file.role}:${file.name}`)
        .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    expect(card011.files.map((file) => file.role).sort()).toEqual(['master', 'web']);
    expect(card012.files.map((file) => file.role).sort()).toEqual(['master', 'web']);
    expect(rolesOf(card011)).toEqual(rolesOf(pipeline011));
    expect(rolesOf(card012)).toEqual(rolesOf(pipeline012));
  }, 180000);
});

describe('the PDQ cache', () => {
  let dir = '';
  let cacheDir = '';
  let cards: CardGroup[] = [];

  beforeAll(async () => {
    dir = createTempDir('teka-pdq-cache-');
    cacheDir = createTempDir('teka-pdq-cache-db-');
    await writePlate(path.join(dir, 'shot_001.jpg'), 800, 600, 101);
    await writePlate(path.join(dir, 'Web_shot_001.jpg'), 400, 300, 101);
    cards = await deriveCards(dir, CONTEXT, new LinuxPosixAdapter(), { cacheDir });
  }, 120000);

  afterAll(() => {
    if (dir) cleanupTempDir(dir);
    if (cacheDir) cleanupTempDir(cacheDir);
  });

  it('hits on the same validity key and misses on a changed size or mtime', () => {
    const cache = openPdqCache(cacheDir);
    const file = cards[0]?.files[0];
    if (!file?.pdq) throw new Error('expected a measured file');

    const hit = cache.get(file.fsPath, file.size, file.mtimeMs);
    expect(hit?.quality).toBe(file.pdq.quality);
    expect(hit?.pdq).toHaveLength(32);

    expect(cache.get(file.fsPath, file.size + 1, file.mtimeMs)).toBeNull();
    expect(cache.get(file.fsPath, file.size, file.mtimeMs + 1000)).toBeNull();
    cache.close();
  });

  it('gives identical verdicts and roles on a warm cache', async () => {
    const again = await deriveCards(dir, CONTEXT, new LinuxPosixAdapter(), { cacheDir });
    const signature = (input: ReadonlyArray<CardGroup>): string[] =>
      input
        .map(
          (card) =>
            `${card.cardId}|${card.files
              .map((file) => `${file.role}:${file.verdict}:${file.name}`)
              .sort()
              .join(',')}`,
        )
        .sort();
    expect(signature(again)).toEqual(signature(cards));
  }, 120000);
});
