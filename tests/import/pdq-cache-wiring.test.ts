import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveIncomingGroups } from '../../src/core/ingest/ingest-engine';
import { deriveCards, type CardGroup, type StackContext } from '../../src/core/ingest/stacking';
import {
  assignVerdicts,
  defaultVerdictConcurrency,
} from '../../src/core/ingest/stacking/verify';
import { LinuxPosixAdapter } from '../../src/core/platform';
import { cleanupTempDir, createTempDir } from '../fixtures/helpers';

const CONTEXT: StackContext = { venue: 'indica gallery' };

/**
 * In-flight measurement for the verdict pass. `computePdqForFile` reaches sharp only through the
 * decode helper, so wrapping the sharp constructor counts exactly one decode per raster and the
 * `toBuffer` settlement tells us when that decode leaves flight. Fixtures are drawn with the real
 * module through `vi.importActual`, so only the measured decodes pass through the counter.
 */
const decodeState = vi.hoisted(() => ({ active: 0, peak: 0, calls: 0 }));

vi.mock('sharp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sharp')>();
  const realSharp = actual.default;

  function wrap(target: object): object {
    return new Proxy(target, {
      get(obj, property, receiver) {
        const value = Reflect.get(obj, property, receiver);

        if (property === 'toBuffer') {
          return (...args: unknown[]) => {
            const result = (value as (...inner: unknown[]) => Promise<unknown>).apply(obj, args);
            return Promise.resolve(result).finally(() => {
              decodeState.active -= 1;
            });
          };
        }

        if (typeof value === 'function') {
          return (...args: unknown[]) => {
            const result = (value as (...inner: unknown[]) => unknown).apply(obj, args);
            return result === obj ? receiver : result;
          };
        }

        return value;
      },
    });
  }

  const countingSharp = (input: unknown, options?: unknown): object => {
    decodeState.active += 1;
    decodeState.calls += 1;
    decodeState.peak = Math.max(decodeState.peak, decodeState.active);
    return wrap(realSharp(input as Parameters<typeof realSharp>[0], options as never));
  };

  return { ...actual, default: countingSharp };
});

const PLATE_SIZE = 96;
const PLATE_BLOCK = 8;

function seededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state;
  };
}

async function writePlate(filePath: string, seed: number): Promise<void> {
  const { default: realSharp } = await vi.importActual<typeof import('sharp')>('sharp');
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

  await realSharp(raw, { raw: { width: PLATE_SIZE, height: PLATE_SIZE, channels: 3 } })
    .resize(128, 96, { kernel: 'nearest' })
    .jpeg({ quality: 95 })
    .toFile(filePath);
}

function signature(cards: ReadonlyArray<CardGroup>): string[] {
  return cards
    .map(
      (card) =>
        `${card.cardId}|${card.files
          .map((file) => `${file.role}:${file.verdict}:${file.name}`)
          .sort()
          .join(',')}`,
    )
    .sort();
}

beforeEach(() => {
  decodeState.active = 0;
  decodeState.peak = 0;
  decodeState.calls = 0;
});

describe('PDQ cache wiring', () => {
  let dir = '';
  let cacheDir = '';

  afterAll(() => {
    if (dir) cleanupTempDir(dir);
    if (cacheDir) cleanupTempDir(cacheDir);
  });

  it('measures every raster once and re-measures nothing on a warm cache', async () => {
    dir = createTempDir('teka-pdq-wiring-');
    cacheDir = createTempDir('teka-pdq-wiring-cache-');
    await writePlate(path.join(dir, 'shot_001.jpg'), 201);
    await writePlate(path.join(dir, 'Web_shot_001.jpg'), 201);
    await writePlate(path.join(dir, 'shot_002.jpg'), 203);
    await writePlate(path.join(dir, 'Web_shot_002.jpg'), 203);

    const platform = new LinuxPosixAdapter();

    decodeState.calls = 0;
    const first = await deriveIncomingGroups(dir, platform, CONTEXT, { cacheDir });
    expect(first.groups).toHaveLength(2);
    expect(first.groups.flatMap((card) => card.files)).toHaveLength(4);
    expect(decodeState.calls).toBe(4);

    decodeState.calls = 0;
    const second = await deriveIncomingGroups(dir, platform, CONTEXT, { cacheDir });
    expect(decodeState.calls).toBe(0);
    expect(signature(second.groups)).toEqual(signature(first.groups));
  }, 120000);

  it('bounds the pool and still gives every single-file card its verdict', async () => {
    const cardsDir = createTempDir('teka-pdq-concurrency-');
    try {
      for (let index = 1; index <= 12; index += 1) {
        await writePlate(path.join(cardsDir, `shot_${String(index).padStart(3, '0')}.jpg`), 300 + index);
      }

      const platform = new LinuxPosixAdapter();
      const configured = 3;

      decodeState.calls = 0;
      const bounded = await deriveIncomingGroups(cardsDir, platform, CONTEXT, {
        concurrency: configured,
      });
      expect(bounded.groups).toHaveLength(12);
      expect(decodeState.calls).toBe(12);
      expect(decodeState.peak).toBeLessThanOrEqual(configured);
      expect(decodeState.peak).toBeGreaterThanOrEqual(2);

      decodeState.calls = 0;
      decodeState.peak = 0;
      const defaulted = await deriveIncomingGroups(cardsDir, platform, CONTEXT);
      const limit = defaultVerdictConcurrency();
      expect(limit).toBeGreaterThanOrEqual(2);
      expect(limit).toBeLessThanOrEqual(6);
      expect(decodeState.peak).toBeLessThanOrEqual(limit);
      expect(decodeState.peak).toBeGreaterThanOrEqual(2);

      for (const card of defaulted.groups) {
        expect(card.files.length).toBeGreaterThan(0);
        for (const file of card.files) {
          expect(file.verdict).not.toBe('pending');
          expect(file.verdict).toBeDefined();
        }
      }
    } finally {
      cleanupTempDir(cardsDir);
    }
  }, 120000);

  it('gives the same verdicts through the pooled pass as through a one-at-a-time pass', async () => {
    const cardsDir = createTempDir('teka-pdq-sequential-');
    try {
      for (let index = 1; index <= 6; index += 1) {
        await writePlate(path.join(cardsDir, `shot_${String(index).padStart(3, '0')}.jpg`), 400 + index);
        await writePlate(path.join(cardsDir, `Web_shot_${String(index).padStart(3, '0')}.jpg`), 400 + index);
      }

      const platform = new LinuxPosixAdapter();
      const pooled = await deriveCards(cardsDir, CONTEXT, platform, { concurrency: 6 });
      const sequential = await deriveCards(cardsDir, CONTEXT, platform, { concurrency: 1 });

      expect(signature(pooled)).toEqual(signature(sequential));

      const direct = await deriveCards(cardsDir, CONTEXT, platform, { concurrency: 1 });
      await assignVerdicts(direct, null, 6);
      expect(signature(direct)).toEqual(signature(pooled));
    } finally {
      cleanupTempDir(cardsDir);
    }
  }, 120000);
});
