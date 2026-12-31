import { afterAll, describe, expect, it } from 'vitest';
import {
  formatBaselineMarkdown,
  measureScanBaseline,
  type BaselineReport,
} from './scan-baseline';

const RUNS = 3;

function assertValidReport(report: BaselineReport, fileCount: number): void {
  const expectedWorkCount = (fileCount * 4) / 5 / 4;
  const expectedExhibitionCount = (fileCount * 1) / 5 / 20;

  expect(report.fileCount).toBe(fileCount);
  expect(report.runs).toBe(RUNS);

  const c = report.counts;
  expect(c.discoveredFiles).toBe(fileCount);
  expect(c.stattedEntries).toBeGreaterThan(fileCount);
  expect(c.persistedFiles).toBe(fileCount);
  expect(c.uniqueFileIds).toBe(fileCount);
  expect(c.nonNullDimensions).toBe(fileCount);
  expect(c.nonNullHeadTailHashes).toBe(fileCount);
  expect(c.nonNullImageDataHashes).toBe(fileCount);
  expect(c.artworkCount).toBe(expectedWorkCount);
  expect(c.eventCount).toBe(expectedExhibitionCount);
  expect(c.stackCount).toBe(fileCount / 2);
  expect(c.stackIndexSize).toBe(c.stackCount);

  const stages = [
    report.stages.walk,
    report.stages.stat,
    report.stages.fingerprintCold,
    report.stages.fingerprintWarm,
    report.stages.databaseCold,
    report.stages.databaseWarm,
    report.stages.stack,
    report.stages.scanCold,
    report.stages.scanWarm,
    report.stages.totalCold,
    report.stages.totalWarm,
  ];
  for (const stage of stages) {
    expect(stage.samplesMs).toHaveLength(RUNS);
    expect(Number.isFinite(stage.medianMs)).toBe(true);
    expect(stage.medianMs).toBeGreaterThan(0);
  }
}

describe('D1 scanner and index pipeline baseline', () => {
  const results: BaselineReport[] = [];

  afterAll(() => {
    if (results.length > 0) {
      const ordered = [...results].sort((a, b) => a.fileCount - b.fileCount);
      console.info(`\n${formatBaselineMarkdown(ordered)}`);
    }
  });

  it('measures walk, stat, fingerprint, database, and stack stages on 1k synthetic files', async () => {
    const report = await measureScanBaseline({ fileCount: 1_000, runs: RUNS });
    results.push(report);
    assertValidReport(report, 1_000);
  }, 60_000);

  it('measures walk, stat, fingerprint, database, and stack stages on 10k synthetic files', async () => {
    const report = await measureScanBaseline({ fileCount: 10_000, runs: RUNS });
    results.push(report);
    assertValidReport(report, 10_000);

    expect(report.stages.fingerprintWarm.medianMs).toBeLessThan(
      report.stages.fingerprintCold.medianMs,
    );

    const small = results.find((r) => r.fileCount === 1_000);
    if (small) {
      expect(report.stages.totalCold.medianMs).toBeGreaterThan(small.stages.totalCold.medianMs);
      expect(report.stages.totalWarm.medianMs).toBeGreaterThan(small.stages.totalWarm.medianMs);
    }
  }, 180_000);
});
