import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assignRoles,
  assignVerdicts,
  cleanBaseName,
  collectDelivery,
  deriveCardGroups,
  deriveCards,
} from '../../src/core/ingest/stacking';
import type { CardGroup, StackContext, StackFile } from '../../src/core/ingest/stacking';
import { scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { LinuxPosixAdapter } from '../../src/core/platform';
import { cleanupTempDir } from '../fixtures/helpers';
import {
  createPolishNamesDelivery,
  createShotSeriesDelivery,
  POLISH_STEMS,
  SERIES_FILE_COUNT,
  SERIES_SHOT_COUNT,
  SERIES_STEM,
} from './synthetic-deliveries';

const CONTEXT: StackContext = {
  venue: 'indica gallery',
  artistName: 'Meret Oppenheim Katarzyna Kobro',
  eventTitle: 'Open Field',
};

function lastNumber(file: StackFile): number | null {
  const numbers = file.analysisTokens.filter((token) => /^\d+$/.test(token));
  return numbers.length === 0 ? null : Number(numbers[numbers.length - 1]);
}

describe('a shot series delivered as Web_/Hr_ pairs with re-edits', () => {
  let root = '';
  let files: StackFile[] = [];
  let cards: CardGroup[] = [];

  beforeAll(async () => {
    root = await createShotSeriesDelivery();
    files = await collectDelivery(root, new LinuxPosixAdapter());
    cards = deriveCardGroups(files, CONTEXT);
    await assignVerdicts(cards);
    assignRoles(cards);
  }, 120000);

  afterAll(() => {
    if (root) cleanupTempDir(root);
  });

  it('collects all 59 jpegs and puts every one on a card', () => {
    expect(files).toHaveLength(SERIES_FILE_COUNT);
    expect(files.every((file) => file.family === 'raster')).toBe(true);
    expect(cards.reduce((total, card) => total + card.files.length, 0)).toBe(SERIES_FILE_COUNT);
  });

  it('derives 28 shot cards', () => {
    expect(cards).toHaveLength(SERIES_SHOT_COUNT);
    expect(cards.map((card) => card.seq)).toEqual(
      Array.from({ length: SERIES_SHOT_COUNT }, (_, index) => index + 1),
    );
  });

  it('gives every card one sequence value per member', () => {
    for (const card of cards) {
      expect(card.seq).not.toBeNull();
      const values = new Set(card.files.map((file) => lastNumber(file)));
      expect(values).toEqual(new Set([card.seq]));
    }
  });

  it('groups the re-edit files onto their shot cards', () => {
    const sizes = new Map(cards.map((card) => [card.seq, card.files.length]));
    expect(sizes.get(9)).toBe(3);
    expect(sizes.get(13)).toBe(4);
    for (const [seq, count] of sizes) {
      if (seq === 9 || seq === 13) continue;
      expect(count).toBe(2);
    }
  });

  it('cleans the card base name once, and every member agrees with it', () => {
    const shot009 = cards.find((card) => card.seq === 9);
    expect(shot009?.baseName).toBe(`${SERIES_STEM}_009`);
    expect(shot009?.baseName.replace(/_/g, ' ')).toBe(
      'Open Field Meret Oppenheim Katarzyna Kobro indica gallery 009',
    );

    const shot013 = cards.find((card) => card.seq === 13);
    const words = (shot013?.baseName ?? '').toLowerCase().split(/[_\-\s]+/);
    for (const word of ['fuxed', 'shadow', 'ss']) {
      expect(words).not.toContain(word);
    }

    for (const card of cards) {
      for (const file of card.files) {
        expect(cleanBaseName(file.stem, file.variantLabel)).toBe(card.baseName);
      }
    }
  });

  it('labels the re-edits as variants', () => {
    const variantFor = (suffix: string): string | null =>
      files.find((file) => file.name.endsWith(suffix))?.variantLabel ?? null;

    expect(variantFor('009 fixed shadow.jpg')).toBe('fixed shadow');
    expect(variantFor('013 fuxed shadow.jpg')).toBe('fuxed shadow');
    expect(variantFor('013 fuxed shadow ss.jpg')).toBe('fuxed shadow ss');
    expect(variantFor('009.jpg')).toBeNull();
  });

  it('leaves verdicts and roles pending until the content pass runs', async () => {
    const named = deriveCardGroups(await collectDelivery(root, new LinuxPosixAdapter()), CONTEXT);
    for (const card of named) {
      for (const file of card.files) {
        expect(file.verdict).toBe('pending');
        expect(file.role).toBeNull();
        expect(file.flags).toHaveLength(0);
      }
    }
  }, 120000);

  it('verifies every raster except the 013 ss file', () => {
    for (const file of files) {
      const expected = file.name.endsWith('fuxed shadow ss.jpg') ? 'divergent' : 'verified';
      expect(file.verdict, file.name).toBe(expected);
    }
  });

  it('archives 28 masters and 28 web files and keeps 3 rasters', () => {
    expect(files.filter((file) => file.role === 'master')).toHaveLength(28);
    expect(files.filter((file) => file.role === 'web')).toHaveLength(28);

    const kept = files
      .filter((file) => file.role === 'other')
      .map((file) => file.name)
      .sort();
    expect(kept).toEqual(
      [
        `Hr_${SERIES_STEM}_009.jpg`,
        `Hr_${SERIES_STEM}_013.jpg`,
        `Hr_${SERIES_STEM}_013 fuxed shadow ss.jpg`,
      ].sort(),
    );
  });

  it('archives the re-edit on 009 and 013 as the master', () => {
    const masterOf = (seq: number): StackFile | undefined =>
      cards.find((card) => card.seq === seq)?.files.find((file) => file.role === 'master');

    expect(masterOf(9)?.name).toBe(`Hr_${SERIES_STEM}_009 fixed shadow.jpg`);
    expect(masterOf(13)?.name).toBe(`Hr_${SERIES_STEM}_013 fuxed shadow.jpg`);
  });

  it('gives every card exactly one master and one web, never two of one role and extension', () => {
    for (const card of cards) {
      expect(card.files.filter((file) => file.role === 'master')).toHaveLength(1);
      expect(card.files.filter((file) => file.role === 'web')).toHaveLength(1);

      const archived = card.files.filter((file) => file.role === 'master' || file.role === 'web');
      const keys = archived.map((file) => `${file.role}:${file.extension}`);
      expect(new Set(keys).size).toBe(keys.length);

      for (const file of archived) {
        expect(file.extension).toBe('.jpg');
        expect(cleanBaseName(file.stem, file.variantLabel)).toBe(card.baseName);
      }
    }
  });

  it('derives identical card ids and roles for two full runs', async () => {
    const roleSignature = (input: ReadonlyArray<CardGroup>): string[] =>
      input
        .map(
          (card) =>
            `${card.cardId}|${card.files
              .map((file) => `${file.role}:${file.name}`)
              .sort()
              .join(',')}`,
        )
        .sort();

    const first = await deriveCards(root, CONTEXT, new LinuxPosixAdapter());
    const second = await deriveCards(root, CONTEXT, new LinuxPosixAdapter());

    expect(roleSignature(first)).toEqual(roleSignature(second));
    expect(roleSignature(first)).toEqual(roleSignature(cards));
  }, 180000);

  it('scans through the app to the same 28 cards as the pipeline', async () => {
    const platform = new LinuxPosixAdapter();
    const appCards = await scanIncomingFolder(root, platform, CONTEXT);
    const derived = await deriveCards(root, CONTEXT, platform);

    expect(appCards).toHaveLength(28);
    expect(appCards.map((card) => card.cardId).sort()).toEqual(
      derived.map((card) => card.cardId).sort(),
    );

    const derivedFiles = new Map(
      derived.flatMap((card) => card.files).map((file) => [file.fsPath, file]),
    );
    for (const card of appCards) {
      for (const file of card.files) {
        const source = derivedFiles.get(file.rawFsPath);
        expect(source).toBeDefined();
        expect(file.verdict).toBe(source?.verdict);
        expect(file.qualityHint).toBe(source?.qualityHint);
        expect(file.variantLabel).toBe(source?.variantLabel);
        expect(file.flags).toEqual(source?.flags);
        expect(file.imageRole).toBe(source?.role ?? 'other');
      }
      expect(card.flags).toEqual(
        card.files.flatMap((file) =>
          file.flags.map((flag) => ({ ...flag, fsPath: file.rawFsPath })),
        ),
      );
    }

    const card009 = appCards.find((card) => card.seq === 9);
    const master009 = card009?.files.find((file) => file.imageRole === 'master');
    expect(master009?.rawFsPath.endsWith('009 fixed shadow.jpg')).toBe(true);
    expect(master009?.variantLabel).toBe('fixed shadow');

    const card014 = appCards.find((card) => card.seq === 14);
    expect(card014?.previewFsPath).toBeTruthy();
    expect(path.basename(card014?.previewFsPath ?? '')).toContain('Web_');
  }, 240000);
});

describe('Polish names delivered in both Unicode spellings', () => {
  let root = '';
  let cards: CardGroup[] = [];

  beforeAll(async () => {
    root = await createPolishNamesDelivery();
    cards = deriveCardGroups(await collectDelivery(root, new LinuxPosixAdapter()), {});
  }, 120000);

  afterAll(() => {
    if (root) cleanupTempDir(root);
  });

  it('puts the NFC and the NFD spelling of one name on one card', () => {
    expect(cards.map((card) => card.seq)).toEqual([1, 2, 3]);
    expect(cards.map((card) => card.baseName)).toEqual(POLISH_STEMS);
    for (const card of cards) {
      expect(card.files.map((file) => file.extension).sort()).toEqual(['.jpg', '.png']);
    }
  });

  it('reads every name as NFC and takes the tier from the folder', () => {
    for (const file of cards.flatMap((card) => card.files)) {
      expect(file.name).toBe(file.name.normalize('NFC'));
      expect(file.qualityHint).toBe(file.directorySegments[0] === 'full' ? 'high' : 'low');
    }
  });
});
