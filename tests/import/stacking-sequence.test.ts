import { describe, expect, it } from 'vitest';
import { deriveCardGroups } from '../../src/core/ingest/stacking';
import type { StackFile } from '../../src/core/ingest/stacking';

function syntheticFile(relativePath: string): StackFile {
  const segments = relativePath.split('/');
  const name = segments[segments.length - 1];
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot).toLowerCase() : '';

  return {
    fsPath: `/delivery/${relativePath}`,
    relativePath,
    directorySegments: segments.slice(0, -1),
    name,
    stem,
    extension,
    family: 'raster',
    size: 1,
    mtimeMs: 1,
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
  };
}

describe('E3 sequence slots and cards', () => {
  it('turns 001-028 seen across two quality families into 28 shot keys', () => {
    const paths: string[] = [];
    for (let shot = 1; shot <= 28; shot += 1) {
      const number = String(shot).padStart(3, '0');
      paths.push(`hr/H Shot ${number}.jpg`, `web/H Shot ${number}.jpg`);
    }
    const cards = deriveCardGroups(paths.map(syntheticFile), {});

    expect(cards).toHaveLength(28);
    expect(cards.map((card) => card.seq)).toEqual(
      Array.from({ length: 28 }, (_, index) => index + 1),
    );
    for (const card of cards) {
      expect(card.files).toHaveLength(2);
      expect(new Set(card.files.map((file) => file.directorySegments[0]))).toEqual(
        new Set(['hr', 'web']),
      );
    }
  });

  it('keeps a single distinct value verbatim in the key', () => {
    const cards = deriveCardGroups(
      [
        syntheticFile('Repassage/ABC1583_1.jpg'),
        syntheticFile('Web/ABC1583_1.jpg'),
      ],
      {},
    );

    expect(cards).toHaveLength(1);
    expect(cards[0].seq).toBeNull();
    expect(cards[0].seriesTemplate).toBe('abc1583_1');
    expect(cards[0].files).toHaveLength(2);
  });

  it('vetoes a 1900-2100 year run and keeps the values verbatim', () => {
    const cards = deriveCardGroups(
      ['2021', '2022', '2023', '2024'].map((year) => syntheticFile(`Repassage_${year}.jpg`)),
      {},
    );

    expect(cards).toHaveLength(4);
    expect(cards.every((card) => card.seq === null)).toBe(true);
    expect(cards.map((card) => card.seriesTemplate)).toEqual([
      'repassage_2021',
      'repassage_2022',
      'repassage_2023',
      'repassage_2024',
    ]);
  });

  it('accepts a sparse span without a contiguity test', () => {
    const values = [
      '001', '002', '004', '006', '009', '011', '013', '015', '017', '019', '022',
      '024', '026', '028', '030', '033', '036', '039', '042', '044', '046',
    ];
    const cards = deriveCardGroups(
      values.map((value) => syntheticFile(`Doc_${value}.jpg`)),
      {},
    );

    expect(cards).toHaveLength(values.length);
    expect(cards.map((card) => card.seq)).toEqual(values.map((value) => Number(value)));
  });

  it('rejects a slot whose values are not uniformly written', () => {
    const cards = deriveCardGroups(
      ['1', '02', '003'].map((value) => syntheticFile(`Shot_${value}.jpg`)),
      {},
    );

    expect(cards).toHaveLength(3);
    expect(cards.every((card) => card.seq === null)).toBe(true);
    expect(cards.map((card) => card.seriesTemplate)).toEqual(['shot_003', 'shot_02', 'shot_1']);
  });

  it('turns trailing tokens into a variant label without splitting the card', () => {
    const paths: string[] = [];
    for (let shot = 1; shot <= 9; shot += 1) {
      const number = String(shot).padStart(3, '0');
      paths.push(`hr/H Shot ${number}.jpg`, `web/H Shot ${number}.jpg`);
    }
    paths.push('hr/H Shot 009 fixed shadow.jpg');

    const files = paths.map(syntheticFile);
    const cards = deriveCardGroups(files, {});

    expect(cards).toHaveLength(9);
    const shot009 = cards.find((card) => card.seq === 9);
    expect(shot009).toBeDefined();
    expect(shot009?.files).toHaveLength(3);

    const variant = files.find((file) => file.relativePath.endsWith('fixed shadow.jpg'));
    expect(variant?.variantLabel).toBe('fixed shadow');
    expect(shot009?.files).toContain(variant);
    expect(shot009?.baseName).toBe('H Shot 009');
  });
});
