import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeIngestPlan, planIngest, scanIncomingFolder } from '../../src/core/ingest/ingest-engine';
import { PersistentExifToolEngine } from '../../src/core/metadata/exiftool-adapter';
import {
  DEFAULT_UNTITLED_WORD,
  allocateUntitledSeq,
  buildArtworkBaseStem,
  buildUntitledStem,
  parseUntitledSeq,
} from '../../src/core/naming/engine';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import {
  buildIngestItemDecisions,
  createDefaultBatchDefaults,
  createInitialCardDraft,
} from '../../src/shared/ingest-draft';
import type { BatchIngestDefaults, IngestCard } from '../../src/shared/types';
import { cleanupTempDir, createTempDir, makeJpegBuffer } from '../fixtures/helpers';

const DATE = '2026-06-29';

describe('untitled naming scheme', () => {
  it('builds `<word>-(date)-NN`, the counter always present and starting at 01', () => {
    expect(DEFAULT_UNTITLED_WORD).toBe('untitled');
    expect(buildUntitledStem({ word: DEFAULT_UNTITLED_WORD, dateIso: DATE, seq: 1 })).toBe(
      `untitled-(${DATE})-01`,
    );
    expect(buildUntitledStem({ word: 'untitled', dateIso: DATE, seq: 2 })).toBe(
      `untitled-(${DATE})-02`,
    );
    expect(buildUntitledStem({ word: 'untitled', dateIso: DATE, seq: 12 })).toBe(
      `untitled-(${DATE})-12`,
    );
    // The artist's own word, transliterated for the filename only.
    expect(buildUntitledStem({ word: 'bez tytułu', dateIso: DATE, seq: 1 })).toBe(
      `bez-tytulu-(${DATE})-01`,
    );
  });

  it('reads the counter back out of a folder name', () => {
    expect(parseUntitledSeq(`untitled-(${DATE})-01`, 'untitled', DATE)).toBe(1);
    expect(parseUntitledSeq(`untitled-(${DATE})-02`, 'untitled', DATE)).toBe(2);
    expect(parseUntitledSeq(`untitled-(${DATE})-07_40x30cm`, 'untitled', DATE)).toBe(7);
    // Legacy tolerance: a bare `<word>-(date)` counts as 1 rather than being overlooked and collided with.
    expect(parseUntitledSeq(`untitled-(${DATE})`, 'untitled', DATE)).toBe(1);
    expect(parseUntitledSeq(`bez-tytulu-(${DATE})-01`, 'untitled', DATE)).toBe(null);
    expect(parseUntitledSeq(`untitled-(2026-06-28)-01`, 'untitled', DATE)).toBe(null);
    expect(parseUntitledSeq('field-notes_40x30cm', 'untitled', DATE)).toBe(null);
  });

  it('allocates the next free counter, never reusing one this plan already handed out', () => {
    expect(allocateUntitledSeq([], 'untitled', DATE)).toBe(1);
    expect(allocateUntitledSeq([`untitled-(${DATE})-01`], 'untitled', DATE)).toBe(2);
    expect(
      allocateUntitledSeq([`untitled-(${DATE})-01`, `untitled-(${DATE})-02`], 'untitled', DATE),
    ).toBe(3);
    expect(allocateUntitledSeq([`untitled-(2026-06-28)-01`, 'other'], 'untitled', DATE)).toBe(1);
    expect(allocateUntitledSeq([], 'untitled', DATE, new Set([1]))).toBe(2);
    expect(
      allocateUntitledSeq([`untitled-(${DATE})-01`], 'untitled', DATE, new Set([1, 5])),
    ).toBe(6);
  });

  it('uses the scheme only for an empty title, and keeps dimensions outside it', () => {
    const untitled = { word: 'untitled', dateIso: DATE, seq: 2 };
    expect(buildArtworkBaseStem({ title: '', untitled })).toBe(`untitled-(${DATE})-02`);
    expect(buildArtworkBaseStem({ title: '', untitled, heightCm: 40, widthCm: 30 })).toBe(
      `untitled-(${DATE})-02_40x30cm`,
    );
    // A typed title is the override: no date, no counter, the existing `<title-slug>_<dims>` stem.
    expect(buildArtworkBaseStem({ title: 'Repassage 02', untitled })).toBe('repassage-02');
  });
});

describe('untitled works through the ingest plan', () => {
  let tmpRoot: string;
  let deliveryDir: string;
  let archiveDir: string;
  let engine: PersistentExifToolEngine;
  let platform: ReturnType<typeof createDefaultPlatformAdapter>;
  let cards: IngestCard[];
  let defaults: BatchIngestDefaults;

  beforeAll(async () => {
    tmpRoot = createTempDir('teka-untitled-');
    deliveryDir = path.join(tmpRoot, 'delivery');
    archiveDir = path.join(tmpRoot, 'archive');
    fs.mkdirSync(deliveryDir, { recursive: true });
    fs.mkdirSync(archiveDir, { recursive: true });
    for (const name of ['IMG_01.jpg', 'IMG_02.jpg']) {
      fs.writeFileSync(path.join(deliveryDir, name), await makeJpegBuffer(1200, 900));
    }
    engine = new PersistentExifToolEngine({ maxWorkers: 2 });
    platform = createDefaultPlatformAdapter({
      cacheBaseDirOverride: path.join(tmpRoot, 'cache'),
    });
    cards = await scanIncomingFolder(deliveryDir, platform);
    defaults = { ...createDefaultBatchDefaults({ artistName: 'Katarzyna Kobro' }), year: '2026' };
  });

  afterAll(async () => {
    await engine.close();
    cleanupTempDir(tmpRoot);
  });

  function decisionSet(batchDefaults: BatchIngestDefaults) {
    const drafts: Record<string, ReturnType<typeof createInitialCardDraft>> = {};
    for (const card of cards) {
      // Classified, deliberately left without a title.
      drafts[card.cardId] = { ...createInitialCardDraft(batchDefaults), classification: 'artwork' };
    }
    return buildIngestItemDecisions(cards, drafts, [], batchDefaults);
  }

  async function plan(batchDefaults: BatchIngestDefaults, request: { targetArchiveRoot: string }) {
    return planIngest(
      {
        branch: 'studio',
        inputFolder: deliveryDir,
        targetArchiveRoot: request.targetArchiveRoot,
        batchDefaults,
        items: decisionSet(batchDefaults),
      },
      cards,
      [],
      { now: () => `${DATE}T09:00:00.000Z` },
    );
  }

  it('names two untitled works in one folder with a date and a counter, without colliding', async () => {
    const first = await plan(defaults, { targetArchiveRoot: archiveDir });
    expect(first.validation.valid).toBe(true);
    const rel = first.operations.map((op) => op.relativeTargetNfc);
    expect(rel.some((p) => p.includes(`untitled-(${DATE})-01/`))).toBe(true);
    expect(rel.some((p) => p.includes(`untitled-(${DATE})-02/`))).toBe(true);
    // Two different folders, not one folder written twice.
    const folders = new Set(rel.map((p) => p.split('/').slice(0, 2).join('/')));
    expect(folders.size).toBe(2);

    const result = await executeIngestPlan(first, {
      platform,
      exiftool: engine,
      stagingRootDir: path.join(tmpRoot, 'cache', 'staging'),
    });
    expect(result.filesWritten).toBeGreaterThan(0);
  }, 60_000);

  it('continues the counter from what is already on disk', async () => {
    const second = await plan(defaults, { targetArchiveRoot: archiveDir });
    const rel = second.operations.map((op) => op.relativeTargetNfc);
    expect(rel.some((p) => p.includes(`untitled-(${DATE})-03/`))).toBe(true);
    expect(rel.some((p) => p.includes(`untitled-(${DATE})-04/`))).toBe(true);
  }, 60_000);

  it('takes the word from the batch defaults', async () => {
    const otherArchive = path.join(tmpRoot, 'archive-pl');
    fs.mkdirSync(otherArchive, { recursive: true });
    const polish = { ...defaults, untitledWord: 'bez tytułu' };
    const third = await plan(polish, { targetArchiveRoot: otherArchive });
    const rel = third.operations.map((op) => op.relativeTargetNfc);
    expect(rel.some((p) => p.includes(`bez-tytulu-(${DATE})-01/`))).toBe(true);
    expect(rel.some((p) => p.includes(`bez-tytulu-(${DATE})-02/`))).toBe(true);
  }, 60_000);
});
