import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanBaseName, deriveCards } from '../../src/core/ingest/stacking';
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

function plateRaw(seed: number): Buffer {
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
  return raw;
}

async function writePlate(
  filePath: string,
  width: number,
  height: number,
  seed: number,
  quality = 95,
): Promise<void> {
  await sharp(plateRaw(seed), { raw: { width: PLATE_SIZE, height: PLATE_SIZE, channels: 3 } })
    .resize(width, height, { kernel: 'cubic' })
    .jpeg({ quality })
    .toFile(filePath);
}

/** A smaller frame exported from an existing one, the way a real delivery produces its web file. */
async function exportResized(
  sourcePath: string,
  filePath: string,
  width: number,
  height: number,
  quality = 95,
): Promise<void> {
  await sharp(sourcePath).resize(width, height).jpeg({ quality }).toFile(filePath);
}

/** A photographic-size source: the plate plus per-pixel noise that survives a 64×64 downsample. */
async function writeNoisyPlate(
  filePath: string,
  width: number,
  height: number,
  seed: number,
  quality: number,
): Promise<void> {
  const base = await sharp(plateRaw(seed), {
    raw: { width: PLATE_SIZE, height: PLATE_SIZE, channels: 3 },
  })
    .resize(width, height, { kernel: 'nearest' })
    .raw()
    .toBuffer();
  const noise = seededRng(seed + 1);
  const noisy = Buffer.from(base);
  for (let index = 0; index < noisy.length; index += 1) {
    const delta = (noise() % 81) - 40;
    noisy[index] = Math.max(0, Math.min(255, noisy[index] + delta));
  }
  await sharp(noisy, { raw: { width, height, channels: 3 } })
    .jpeg({ quality })
    .toFile(filePath);
}

function fileNamed(card: CardGroup | undefined, name: string): StackFile {
  const file = card?.files.find((candidate) => candidate.name === name);
  if (!file) throw new Error(`Missing ${name} on the card`);
  return file;
}

function cardContaining(cards: ReadonlyArray<CardGroup>, name: string): CardGroup {
  const card = cards.find((candidate) => candidate.files.some((file) => file.name === name));
  if (!card) throw new Error(`Missing card for ${name}`);
  return card;
}

describe('the re-edit wins the master slot (D-133 Q-1)', () => {
  describe('on a full shot series', () => {
    let root = '';
    let cards: CardGroup[] = [];

    beforeAll(async () => {
      root = await createShotSeriesDelivery();
      cards = await deriveCards(root, CONTEXT, new LinuxPosixAdapter());
    }, 120000);

    afterAll(() => {
      if (root) cleanupTempDir(root);
    });

    it('archives the re-edit of shot 009 and keeps the plain Hr file', () => {
      const card = cards.find((candidate) => candidate.seq === 9);
      if (!card) throw new Error('missing card 009');
      const master = card.files.find((file) => file.role === 'master');
      expect(master?.name.endsWith('indica_gallery_009 fixed shadow.jpg')).toBe(true);
      expect(master?.verdict).toBe('verified');
      expect(master?.variantLabel).toBe('fixed shadow');

      const plain = card.files.find(
        (file) => file.name.startsWith('Hr_') && file.name.endsWith('indica_gallery_009.jpg'),
      );
      expect(plain?.role).toBe('other');
      expect(plain?.hintConflict).toBe(true);

      expect(cleanBaseName(master!.stem, master!.variantLabel)).toBe(card.baseName);
      expect(card.baseName).not.toContain('fixed');
      expect(card.baseName).not.toContain('shadow');
    });

    it('archives the re-edit of shot 013 and keeps the plain Hr file and the ss file', () => {
      const card = cards.find((candidate) => candidate.seq === 13);
      if (!card) throw new Error('missing card 013');
      const master = card.files.find((file) => file.role === 'master');
      expect(master?.name.endsWith('indica_gallery_013 fuxed shadow.jpg')).toBe(true);
      expect(master?.verdict).toBe('verified');
      expect(master?.variantLabel).toBe('fuxed shadow');

      const plain = card.files.find(
        (file) => file.name.startsWith('Hr_') && file.name.endsWith('indica_gallery_013.jpg'),
      );
      expect(plain?.role).toBe('other');

      const ss = card.files.find((file) => file.name.endsWith('fuxed shadow ss.jpg'));
      expect(ss?.verdict).toBe('divergent');
      expect(ss?.role).toBe('other');

      expect(cleanBaseName(master!.stem, master!.variantLabel)).toBe(card.baseName);
      const words = card.baseName.toLowerCase().split(/[_\-\s]+/);
      for (const word of ['fuxed', 'shadow', 'ss']) {
        expect(words).not.toContain(word);
      }
    });
  });

  describe('on synthetic pairs', () => {
    let dir = '';
    let caseB: CardGroup;
    let caseC: CardGroup;
    let caseD: CardGroup;
    let caseE: CardGroup;

    beforeAll(async () => {
      dir = createTempDir('teka-reedit-');
      const adapter = new LinuxPosixAdapter();

      // (b) smaller AND older re-edit — only the label can make it the master.
      const bDir = path.join(dir, 'b');
      fs.mkdirSync(bDir);
      await writeNoisyPlate(path.join(bDir, 'shot_a_001.jpg'), 4000, 3000, 41, 92);
      await writeNoisyPlate(path.join(bDir, 'shot_a_001 fixed shadow.jpg'), 4000, 3000, 41, 85);
      await writePlate(path.join(bDir, 'shot_a_002.jpg'), 200, 150, 43);
      await writePlate(path.join(bDir, 'shot_a_003.jpg'), 200, 150, 47);
      const older = new Date('2026-01-01T10:00:00Z');
      const newer = new Date(older.getTime() + 60 * 60 * 1000);
      fs.utimesSync(path.join(bDir, 'shot_a_001 fixed shadow.jpg'), older, older);
      fs.utimesSync(path.join(bDir, 'shot_a_001.jpg'), newer, newer);
      caseB = cardContaining(
        await deriveCards(bDir, CONTEXT, adapter),
        'shot_a_001.jpg',
      );

      // (c) a re-edit of the web file takes the web slot and never the master.
      const cDir = path.join(dir, 'c');
      fs.mkdirSync(cDir);
      await writePlate(path.join(cDir, 'shot_b_001.jpg'), 6000, 4000, 53);
      await exportResized(
        path.join(cDir, 'shot_b_001.jpg'),
        path.join(cDir, 'Web_shot_b_001.jpg'),
        1800,
        1200,
      );
      await exportResized(
        path.join(cDir, 'Web_shot_b_001.jpg'),
        path.join(cDir, 'Web_shot_b_001 fixed.jpg'),
        1800,
        1200,
      );
      await writePlate(path.join(cDir, 'shot_b_002.jpg'), 200, 150, 59);
      await writePlate(path.join(cDir, 'shot_b_003.jpg'), 200, 150, 61);
      caseC = cardContaining(
        await deriveCards(cDir, CONTEXT, adapter),
        'shot_b_001.jpg',
      );

      // (d) a labelled re-edit outside the 5 % band cannot outrank the larger plain file.
      const dDir = path.join(dir, 'd');
      fs.mkdirSync(dDir);
      await writePlate(path.join(dDir, 'shot_c_001.jpg'), 4800, 3600, 67);
      await exportResized(
        path.join(dDir, 'shot_c_001.jpg'),
        path.join(dDir, 'shot_c_001 fixed.jpg'),
        4000,
        3000,
      );
      await writePlate(path.join(dDir, 'shot_c_002.jpg'), 200, 150, 71);
      await writePlate(path.join(dDir, 'shot_c_003.jpg'), 200, 150, 73);
      caseD = cardContaining(
        await deriveCards(dDir, CONTEXT, adapter),
        'shot_c_001.jpg',
      );

      // (e) a re-edit at the master's exact pixels never leaks into the web slot.
      const eDir = path.join(dir, 'e');
      fs.mkdirSync(eDir);
      await writePlate(path.join(eDir, 'shot_d_001.jpg'), 6000, 4000, 79);
      await exportResized(
        path.join(eDir, 'shot_d_001.jpg'),
        path.join(eDir, 'shot_d_001 fixed.jpg'),
        6000,
        4000,
      );
      await exportResized(
        path.join(eDir, 'shot_d_001.jpg'),
        path.join(eDir, 'Web_shot_d_001.jpg'),
        1800,
        1200,
      );
      await writePlate(path.join(eDir, 'shot_d_002.jpg'), 200, 150, 83);
      await writePlate(path.join(eDir, 'shot_d_003.jpg'), 200, 150, 89);
      caseE = cardContaining(
        await deriveCards(eDir, CONTEXT, adapter),
        'shot_d_001.jpg',
      );
    }, 180000);

    afterAll(() => {
      if (dir) cleanupTempDir(dir);
    });

    it('keeps the re-edit as master when it is smaller in bytes and older', () => {
      const plain = fileNamed(caseB, 'shot_a_001.jpg');
      const reedit = fileNamed(caseB, 'shot_a_001 fixed shadow.jpg');

      // The case is only discriminating if the plain file wins every later rung.
      expect(plain.size).toBeGreaterThan(5_000_000);
      expect(reedit.size).toBeLessThan(plain.size);
      expect(reedit.size).toBeGreaterThan(4_000_000);
      expect(plain.mtimeMs - reedit.mtimeMs).toBeCloseTo(60 * 60 * 1000, 0);
      expect(reedit.verdict).toBe('verified');

      expect(reedit.role).toBe('master');
      expect(plain.role).toBe('other');
    });

    it('sends a re-edit of the web file to the web slot, leaving the master untouched', () => {
      const master = fileNamed(caseC, 'shot_b_001.jpg');
      const plainWeb = fileNamed(caseC, 'Web_shot_b_001.jpg');
      const reedit = fileNamed(caseC, 'Web_shot_b_001 fixed.jpg');

      expect(master.role).toBe('master');
      expect(master.width).toBe(6000);
      expect(reedit.role).toBe('web');
      expect(plainWeb.role).toBe('other');
    });

    it('does not let a label rescue a re-edit outside the 5 % area band', () => {
      const plain = fileNamed(caseD, 'shot_c_001.jpg');
      const reedit = fileNamed(caseD, 'shot_c_001 fixed.jpg');

      expect(plain.width).toBe(4800);
      expect(reedit.variantLabel).toBe('fixed');
      expect(plain.role).toBe('master');
      expect(reedit.role).toBe('other');
    });

    it('never lets a master-sized re-edit fall into the web slot', () => {
      const plain = fileNamed(caseE, 'shot_d_001.jpg');
      const reedit = fileNamed(caseE, 'shot_d_001 fixed.jpg');
      const web = fileNamed(caseE, 'Web_shot_d_001.jpg');

      expect(reedit.role).toBe('master');
      expect(plain.role).toBe('other');
      expect(web.role).toBe('web');
      expect(web.width).toBe(1800);
    });
  });
});
