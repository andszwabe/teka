import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assignRoles,
  assignVerdicts,
  cardIdFor,
  collectDelivery,
  computeDeliveryStats,
  deriveCardGroups,
  deriveCards,
  flagOutliers,
} from '../../src/core/ingest/stacking';
import type { CardGroup, StackContext, StackFile } from '../../src/core/ingest/stacking';
import { LinuxPosixAdapter } from '../../src/core/platform';
import { cleanupTempDir } from '../fixtures/helpers';
import {
  createScaledSeriesDelivery,
  createShotSeriesDelivery,
  createSiblingFoldersDelivery,
  SCALED_SERIES_NUMBERS,
  scaledSeriesName,
  THUMB_NAME,
} from './synthetic-deliveries';

const SERIES_CONTEXT:StackContext = {
  venue: 'indica gallery',
  artistName: 'Meret Oppenheim Katarzyna Kobro',
  eventTitle: 'Open Field',
};

let syntheticCount = 0;

function makeFile(partial: Partial<StackFile> = {}): StackFile {
  syntheticCount += 1;
  const name = partial.name ?? `synthetic-${syntheticCount}.jpg`;
  const rawExtension = path.extname(name);
  return {
    fsPath: `/synthetic/${name}`,
    relativePath: name,
    directorySegments: [],
    name,
    stem: rawExtension.length > 0 ? name.slice(0, name.length - rawExtension.length) : name,
    extension: rawExtension.toLowerCase(),
    family: 'raster',
    size: 1_000_000,
    mtimeMs: 0,
    width: null,
    height: null,
    dataless: false,
    device: null,
    tokens: [],
    analysisTokens: [],
    qualityHint: null,
    reducedCopy: false,
    variantLabel: null,
    verdict: 'pending',
    role: null,
    flags: [],
    ...partial,
  };
}

function makeCard(files: StackFile[], template: string): CardGroup {
  return {
    cardId: cardIdFor(template, null),
    seriesTemplate: template,
    seq: null,
    baseName: template,
    files,
  };
}

function flagsOf(cards: ReadonlyArray<CardGroup>): StackFile[] {
  return cards.flatMap((card) => card.files).filter((file) => file.flags.length > 0);
}

describe('a scaled series with one THUMB', () => {
  let root = '';
  let cards: CardGroup[] = [];
  let files: StackFile[] = [];

  beforeAll(async () => {
    root = await createScaledSeriesDelivery();
    cards = await deriveCards(root, {}, new LinuxPosixAdapter());
    files = cards.flatMap((card) => card.files);
  }, 120000);

  afterAll(() => {
    if (root) cleanupTempDir(root);
  });

  it('keeps every file on its own card, and flags only the THUMB', () => {
    expect(cards).toHaveLength(22);
    expect(files).toHaveLength(22);
    expect(flagsOf(cards).map((file) => file.name)).toEqual([THUMB_NAME]);
  });

  it('keeps the 21 series numbers, and cleans the markers out of their names', () => {
    const sequenced = cards.filter((card) => card.seq !== null);
    expect(sequenced.map((card) => card.seq)).toEqual(SCALED_SERIES_NUMBERS.map(Number));

    for (const number of ['009', '023', '046']) {
      const card = cards.find((entry) =>
        entry.files.some((file) => file.name === scaledSeriesName(number)),
      );
      expect(card?.seq).toBe(Number(number));
      expect(card?.files).toHaveLength(1);
    }

    for (const card of cards) {
      expect(card.baseName).not.toContain('scaled');
      expect(card.baseName).not.toContain('THUMB');
    }
  });

  it('keeps the THUMB copy as its own card, marked as a reduced copy', () => {
    const card = cards.find((entry) => entry.files.some((file) => file.name === THUMB_NAME));

    expect(card).toBeDefined();
    expect(card?.files).toHaveLength(1);
    expect(card?.seq).toBeNull();
    expect(card?.files[0].reducedCopy).toBe(true);
    expect(card?.baseName).toBe('FieldNotes');
  });

  it('flags the THUMB by size with its dimensions, and by series with no shared token', () => {
    const thumb = files.find((file) => file.name === THUMB_NAME);
    expect(thumb).toBeDefined();

    const codes = (thumb?.flags ?? []).map((flag) => flag.code).sort();
    expect(codes).toEqual(['OUTLIER_SERIES', 'OUTLIER_SIZE']);

    const size = (thumb?.flags ?? []).find((flag) => flag.code === 'OUTLIER_SIZE');
    expect(size?.reason).toContain('240×320');
    expect(size?.reason).toContain('thumbnail-size copy');
  });

  it('leaves all 21 series files unflagged', () => {
    const names = new Set(SCALED_SERIES_NUMBERS.map(scaledSeriesName));
    const series = files.filter((file) => names.has(file.name));
    expect(series).toHaveLength(21);
    for (const file of series) {
      expect(file.flags).toEqual([]);
    }
  });
});

describe('shot series outliers', () => {
  let root = '';
  let flaggedCards: CardGroup[] = [];
  let unflaggedCards: CardGroup[] = [];

  beforeAll(async () => {
    root = await createShotSeriesDelivery();
    flaggedCards = await deriveCards(root, SERIES_CONTEXT, new LinuxPosixAdapter());

    const plainFiles = await collectDelivery(root, new LinuxPosixAdapter());
    unflaggedCards = deriveCardGroups(plainFiles, SERIES_CONTEXT);
    await assignVerdicts(unflaggedCards);
    assignRoles(unflaggedCards);
    // Stats are still computed; only the flag application is skipped.
    computeDeliveryStats(plainFiles, unflaggedCards);
  }, 240000);

  afterAll(() => {
    if (root) cleanupTempDir(root);
  });

  it('produces zero flags on all 59 files', () => {
    const files = flaggedCards.flatMap((card) => card.files);
    expect(files).toHaveLength(59);
    expect(files.flatMap((file) => file.flags)).toEqual([]);
  });

  it('changes no card, cardId, verdict or role when the flag pass is skipped', () => {
    const signature = (cards: ReadonlyArray<CardGroup>): string[] =>
      cards
        .map(
          (card) =>
            `${card.cardId}|${card.files
              .map((file) => `${file.name}:${file.verdict}:${file.role ?? 'null'}`)
              .sort()
              .join(',')}`,
        )
        .sort();

    expect(flaggedCards).toHaveLength(unflaggedCards.length);
    expect(signature(flaggedCards)).toEqual(signature(unflaggedCards));

    const unflaggedFiles = unflaggedCards.flatMap((card) => card.files);
    expect(unflaggedFiles.flatMap((file) => file.flags)).toEqual([]);
    expect(flagsOf(flaggedCards)).toEqual([]);
  });
});

describe('sibling size folder outliers', () => {
  it('produces zero flags: the 4000px tier has larger siblings and no series reaches 60 %', async () => {
    const root = await createSiblingFoldersDelivery();
    try {
      const cards = await deriveCards(root, {}, new LinuxPosixAdapter());
      const files = cards.flatMap((card) => card.files);
      expect(files).toHaveLength(16);
      expect(files.flatMap((file) => file.flags)).toEqual([]);
    } finally {
      cleanupTempDir(root);
    }
  }, 120000);
});

describe('OUTLIER_DEVICE on a synthetic delivery', () => {
  it('flags exactly the Nikon and names both devices with their counts', () => {
    const canonFiles = Array.from({ length: 10 }, (_, index) =>
      makeFile({
        name: `canon-${index}.jpg`,
        device: { make: 'Canon', model: 'EOS 5D Mark IV' },
      }),
    );
    const nikon = makeFile({
      name: 'nikon.jpg',
      device: { make: 'Nikon', model: 'Z6' },
    });
    const files = [...canonFiles, nikon];
    const cards = files.map((file, index) => makeCard([file], `synthetic_device_${index}`));

    flagOutliers(cards, files, computeDeliveryStats(files, cards));

    for (const file of canonFiles) {
      expect(file.flags).toEqual([]);
    }
    expect(nikon.flags).toHaveLength(1);
    expect(nikon.flags[0].code).toBe('OUTLIER_DEVICE');
    expect(nikon.flags[0].reason).toContain('10 of 11');
    expect(nikon.flags[0].reason).toContain('Canon EOS 5D Mark IV');
    expect(nikon.flags[0].reason).toContain('Nikon Z6');
  });

  it('does not fire below the five-device gate', () => {
    const files = [
      ...Array.from({ length: 3 }, (_, index) =>
        makeFile({
          name: `small-canon-${index}.jpg`,
          device: { make: 'Canon', model: 'EOS 5D Mark IV' },
        }),
      ),
      makeFile({ name: 'small-nikon.jpg', device: { make: 'Nikon', model: 'Z6' } }),
    ];
    const cards = files.map((file, index) => makeCard([file], `synthetic_small_${index}`));

    flagOutliers(cards, files, computeDeliveryStats(files, cards));

    expect(files.flatMap((file) => file.flags)).toEqual([]);
  });
});

describe('OUTLIER_FORMAT compares format labels, not extensions', () => {
  it('does not flag a lone .jpg among .jpeg files — both are JPEG', () => {
    const jpegs = Array.from({ length: 6 }, (_, index) =>
      makeFile({ name: `frame-${index}.jpeg` }),
    );
    const jpg = makeFile({ name: 'frame-6.jpg' });
    const files = [...jpegs, jpg];
    const cards = files.map((file, index) => makeCard([file], `synthetic_label_${index}`));

    flagOutliers(cards, files, computeDeliveryStats(files, cards));

    expect(jpg.flags).toEqual([]);
    expect(files.flatMap((file) => file.flags)).toEqual([]);
  });

  it('flags a lone JPEG among TIFFs with a reason that is not a tautology', () => {
    // 10 TIFFs + 1 JPEG: 1 of 11 is strictly under the 10 % gate (`ownCount * 10 < rasterCount`).
    // The brief's 9 + 1 variant sits exactly on that gate (1 × 10 < 10 is false) and must stay unlisted.
    const tiffs = Array.from({ length: 10 }, (_, index) =>
      makeFile({ name: `plate-${index}.tif` }),
    );
    const jpeg = makeFile({ name: 'plate-10.jpeg' });
    const files = [...tiffs, jpeg];
    const cards = files.map((file, index) => makeCard([file], `synthetic_tiff_${index}`));

    flagOutliers(cards, files, computeDeliveryStats(files, cards));

    expect(jpeg.flags).toHaveLength(1);
    expect(jpeg.flags[0].code).toBe('OUTLIER_FORMAT');
    expect(jpeg.flags[0].reason).toBe('10 of 11 files are TIFFs; this one is a JPEG.');
    for (const tiff of tiffs) expect(tiff.flags).toEqual([]);
  });

  it('keeps the strict under-10 % gate: 1 of 10 raster files is not flagged', () => {
    const tiffs = Array.from({ length: 9 }, (_, index) =>
      makeFile({ name: `edge-${index}.tif` }),
    );
    const jpeg = makeFile({ name: 'edge-9.jpeg' });
    const files = [...tiffs, jpeg];
    const cards = files.map((file, index) => makeCard([file], `synthetic_edge_${index}`));

    flagOutliers(cards, files, computeDeliveryStats(files, cards));

    expect(files.flatMap((file) => file.flags)).toEqual([]);
  });

  it('flags nothing when every raster carries the same format label', () => {
    const files = [
      ...Array.from({ length: 6 }, (_, index) => makeFile({ name: `mixed-${index}.jpg` })),
      makeFile({ name: 'mixed-6.jpeg' }),
      makeFile({ name: 'mixed-7.JPEG' }),
    ];
    const cards = files.map((file, index) => makeCard([file], `synthetic_same_${index}`));

    flagOutliers(cards, files, computeDeliveryStats(files, cards));

    expect(files.filter((file) => file.flags.some((flag) => flag.code === 'OUTLIER_FORMAT'))).toEqual(
      [],
    );
    expect(files.flatMap((file) => file.flags)).toEqual([]);
  });

  it('never prints a format sentence that names its own format twice', () => {
    const jpegs = Array.from({ length: 12 }, (_, index) =>
      makeFile({ name: `guard-${index}.jpg` }),
    );
    const heic = makeFile({ name: 'guard-12.HEIC' });
    const png = makeFile({ name: 'guard-13.png' });
    const files = [...jpegs, heic, png];
    const cards = files.map((file, index) => makeCard([file], `synthetic_guard_${index}`));

    flagOutliers(cards, files, computeDeliveryStats(files, cards));

    const reasons = files
      .flatMap((file) => file.flags)
      .filter((flag) => flag.code === 'OUTLIER_FORMAT')
      .map((flag) => flag.reason);
    expect(reasons).toEqual([
      '12 of 14 files are JPEGs; this one is a HEIC.',
      '12 of 14 files are JPEGs; this one is a PNG.',
    ]);
    for (const reason of reasons) {
      const matches = /files are (.+?)s; this one is a (.+?)\.$/.exec(reason);
      expect(matches).not.toBeNull();
      expect(matches?.[1]).not.toBe(matches?.[2]);
    }
  });
});

describe('verdict independence on a synthetic delivery', () => {
  it('can be unverified and flagged at the same time', () => {
    const jpgs = Array.from({ length: 10 }, (_, index) =>
      makeFile({
        name: `series-${String(index + 1).padStart(2, '0')}.jpg`,
        verdict: 'verified',
      }),
    );
    const unverified = makeFile({
      name: 'corrupt.heic',
      extension: '.heic',
      verdict: 'unverified',
    });
    const files = [...jpgs, unverified];
    const cards = files.map((file, index) => makeCard([file], `synthetic_verdict_${index}`));

    flagOutliers(cards, files, computeDeliveryStats(files, cards));

    expect(unverified.verdict).toBe('unverified');
    expect(unverified.flags.map((flag) => flag.code)).toContain('OUTLIER_FORMAT');
  });
});
