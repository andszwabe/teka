import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanBaseName, collectDelivery, deriveCardGroups } from '../../src/core/ingest/stacking';
import type { CardGroup, StackFile } from '../../src/core/ingest/stacking';
import { LinuxPosixAdapter } from '../../src/core/platform';
import { cleanupTempDir } from '../fixtures/helpers';
import {
  createSiblingFoldersDelivery,
  SIBLING_FILE_NAMES,
  SIBLING_FULL_FOLDER,
  SIBLING_SIZED_FOLDER,
} from './synthetic-deliveries';

const PLAIN_NAME = '2026_09_16 Repassage ABC _XYZ7008.jpg';
const SUFFIXED_NAME = '2026_09_22 Repassaga ABC1583_1.jpg';

describe('one delivery in two sibling size folders', () => {
  let root = '';
  let files: StackFile[] = [];
  let cards: CardGroup[] = [];

  beforeAll(async () => {
    root = await createSiblingFoldersDelivery();
    files = await collectDelivery(root, new LinuxPosixAdapter());
    cards = deriveCardGroups(files, {});
  }, 120000);

  afterAll(() => {
    if (root) cleanupTempDir(root);
  });

  function cardHolding(name: string): CardGroup | undefined {
    return cards.find((card) => card.files.some((file) => file.name === name));
  }

  it('derives 8 cards of 2 files', () => {
    expect(files).toHaveLength(16);
    expect(cards).toHaveLength(SIBLING_FILE_NAMES.length);
    for (const card of cards) {
      expect(card.files).toHaveLength(2);
    }
  });

  it('pairs the same-named files from the two sibling folders on one card', () => {
    const card = cardHolding(PLAIN_NAME);

    expect(card).toBeDefined();
    expect(card?.files).toHaveLength(2);
    const directories = new Set(card?.files.map((file) => file.directorySegments.join('/')));
    expect(directories).toEqual(new Set([SIBLING_FULL_FOLDER, SIBLING_SIZED_FOLDER]));
  });

  it('keeps ABC1583_1 out of the sequence, on its own card', () => {
    const card = cardHolding(SUFFIXED_NAME);

    expect(card).toBeDefined();
    expect(card?.seq).toBeNull();
    expect(card?.files).toHaveLength(2);
    expect(card?.seriesTemplate).toBe('2026_09_22_repassaga_abc1583_1');
  });

  it('reads the tier from the directories, because the names carry none', () => {
    for (const file of files) {
      if (file.directorySegments.join('/') === SIBLING_FULL_FOLDER) {
        expect(file.tokens).not.toContain('FULL');
        expect(file.qualityHint).toBe('high');
      } else {
        expect(file.qualityHint).toBe('sized');
      }
    }
  });

  it('keeps the trailing words as the name, because no slot makes them a variant', () => {
    expect(new Set(cards.map((card) => card.baseName)).size).toBe(8);

    for (const card of cards) {
      const stems = new Set(card.files.map((file) => file.stem));
      expect(stems.size).toBe(1);
      for (const file of card.files) {
        expect(cleanBaseName(file.stem, file.variantLabel)).toBe(card.baseName);
      }
    }

    expect(cardHolding(PLAIN_NAME)?.baseName).toContain('XYZ7008');
    expect(cardHolding(SUFFIXED_NAME)?.baseName).toContain('ABC1583');
    expect(files.every((file) => file.variantLabel === null)).toBe(true);
  });
});
