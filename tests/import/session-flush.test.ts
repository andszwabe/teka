import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeJsonAtomic } from '../../src/core/import-session/atomic-json';
import type { SessionRecord, ShotDecision } from '../../src/core/import-session/types';

const SHOT_COUNT = 300;
const WRITE_COUNT = 100;

function makeRecord(shotCount: number): SessionRecord {
  const shots: Record<string, ShotDecision> = {};
  for (let index = 0; index < shotCount; index += 1) {
    const cardId = `card_${String(index).padStart(4, '0')}`;
    shots[cardId] = {
      classification: 'artwork',
      masterPickFsPath: `/vault/imports/import_galerie-nord_spring-show_2026-05-04/raw/DCIM/${cardId}.ARW`,
      excludedFsPaths: [],
      describe: {
        title: `Work ${index}`,
        medium: 'oil on canvas',
        year: '2026',
      },
      updatedAt: '2026-05-04T10:00:00.000Z',
    };
  }

  return {
    schemaVersion: 2,
    id: 'ses_flush',
    branch: 'event',
    folderName: 'import_galerie-nord_spring-show_2026-05-04',
    stage: 'describe',
    createdAt: '2026-05-04T10:00:00.000Z',
    updatedAt: '2026-05-04T10:00:00.000Z',
    rawsDecision: null,
    sourcePath: null,
    sourceKind: null,
    shots,
    splits: [],
    joins: [],
  };
}

function percentile(sorted: readonly number[], fraction: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1);
  return sorted[Math.max(0, index)];
}

describe('Import session record flush', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes a 300-shot record cheaply and durably', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-import-flush-'));
    tmpDirs.push(dir);
    const filePath = path.join(dir, 'session.json');
    const record = makeRecord(SHOT_COUNT);

    const samples: number[] = [];
    for (let index = 0; index < WRITE_COUNT; index += 1) {
      const start = process.hrtime.bigint();
      writeJsonAtomic(filePath, record);
      const end = process.hrtime.bigint();
      samples.push(Number(end - start) / 1e6);
    }

    const sorted = [...samples].sort((a, b) => a - b);
    const p50 = percentile(sorted, 0.5);
    const p95 = percentile(sorted, 0.95);
    const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
    const size = fs.statSync(filePath).size;

    console.log(
      `flush p50=${p50.toFixed(2)}ms mean=${mean.toFixed(2)}ms p95=${p95.toFixed(2)}ms size=${size}B`,
    );

    expect(size).toBeLessThan(200 * 1024);
    // The budget proves the write stays linear, not that the machine is idle. A full gate runs
    // dozens of workers against the same disk, and a single fsync can stall for hundreds of
    // milliseconds while every other write in the batch stays in single digits; p50=4.3 ms with
    // p95=238.7 ms was one such stall. p50 and the mean are the load-independent part of the
    // measurement; the p95 ceiling only catches a stall that hits the common case too — a
    // per-shot sync would put p95 far above it.
    expect(p50).toBeLessThan(50);
    expect(mean).toBeLessThan(50);
    expect(p95).toBeLessThan(400);
  });
});
