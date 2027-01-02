import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Point } from '../../scripts/dataset/labels';
import { buildBench } from '../../scripts/lab/artwork-in-view/bench';
import { checkReportDir, references, viewsIn } from '../../scripts/lab/artwork-in-view/evaluate';
import {
  decide,
  isUprightQuad,
  likeness,
  overlap,
  score,
  type Candidate,
  type Grey,
} from '../../scripts/lab/artwork-in-view/matching';

// Every picture here is drawn by code; none is a photograph.

const box = (left: number, top: number, side: number): Point[] => [
  [left, top],
  [left + side, top],
  [left + side, top + side],
  [left, top + side],
];

const candidate = (workId: string, over: Partial<Candidate> = {}): Candidate => ({
  workId,
  corners: box(10, 10, 100),
  inliers: 40,
  inlierRatio: 0.8,
  likeness: 0.9,
  ...over,
});

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-in-view-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('artwork-in-view experiment', () => {
  it('measures overlap and rejects folded or mirrored shapes', () => {
    expect(overlap(box(0, 0, 10), box(0, 0, 10))).toBeCloseTo(1);
    expect(overlap(box(0, 0, 10), box(5, 0, 10))).toBeCloseTo(1 / 3);
    expect(overlap(box(0, 0, 10), box(20, 0, 10))).toBe(0);
    expect(isUprightQuad(box(0, 0, 10))).toBe(true);
    expect(isUprightQuad([...box(0, 0, 10)].reverse())).toBe(false);
    expect(isUprightQuad([[0, 0], [10, 10], [10, 0], [0, 10]])).toBe(false);
  });

  it('sees that the found place shows the work', () => {
    const picture: Grey = {
      data: Uint8Array.from({ length: 400 }, (_, at) => (at * 37) % 251),
      width: 20,
      height: 20,
    };
    const blank: Grey = { ...picture, data: new Uint8Array(400).fill(90) };
    expect(likeness(picture, picture, box(0, 0, 20))).toBeCloseTo(1);
    expect(likeness(picture, blank, box(0, 0, 20))).toBe(0);
    expect(likeness(picture, picture, box(100, 100, 20))).toBe(0);
  });

  it('stays quiet when two works claim one place about equally', () => {
    const view = { width: 400, height: 300 };
    expect(decide([candidate('a'), candidate('b', { inliers: 38 })], view)).toEqual([]);
    expect(decide([candidate('a'), candidate('b', { inliers: 15 })], view)).toHaveLength(1);
    expect(decide([candidate('a', { inliers: 5 })], view)).toEqual([]);
    expect(decide([candidate('a', { likeness: 0.1 })], view)).toEqual([]);
  });

  it('counts a right name in the wrong place as wrong', () => {
    const truth = [
      { workId: 'a', corners: box(0, 0, 1), visibleFraction: 1, widthAt1400: 300, flat: false },
    ];
    const said = (corners: Point[]) => [{ workId: 'a', corners, inliers: 20, likeness: 0.9 }];
    const result = score([
      { view: '1', kind: 'wide', truth, suggestions: said(box(0, 0, 1)) },
      { view: '2', kind: 'wide', truth, suggestions: said(box(5, 5, 1)) },
    ]);
    expect(result.precision).toMatchObject({ hit: 1, of: 2 });
    expect(result.rightWork).toMatchObject({ hit: 2, of: 2 });
    expect(result.recall.target).toMatchObject({ hit: 1, of: 2 });
    expect(result.recall.flat).toMatchObject({ of: 0, share: null });
  });

  it('refuses to write a report into the repository', () => {
    expect(() => checkReportDir('scripts/lab/out')).toThrow(/outside the repository/);
    expect(checkReportDir(root)).toBe(root);
  });

  it('runs end to end on a tiny drawn dataset and finds works where they hang', async () => {
    const dataset = path.join(root, 'dataset');
    const report = path.join(root, 'report');
    const labels = await buildBench({
      out: dataset,
      shows: 1,
      worksPerShow: 3,
      viewWidth: 900,
      workEdge: 600,
    });
    expect(references(labels).size).toBe(3);
    expect(viewsIn(labels).length).toBeGreaterThan(3);

    // In a child process with a deadline, so that a stalled library fails the test, not the suite.
    execFileSync(
      process.execPath,
      [
        'scripts/lab/artwork-in-view/run.mjs',
        'evaluate',
        '--dataset',
        dataset,
        '--report',
        report,
        '--detectors',
        'orb',
        '--long-edges',
        '1400',
      ],
      { timeout: 60000, env: { ...process.env, TEKA_LAB_TIMEOUT_MS: '55000' } },
    );
    const metrics = JSON.parse(fs.readFileSync(path.join(report, 'metrics.json'), 'utf8'));
    const [run] = metrics.runs;
    expect(run.precision.hit).toBeGreaterThan(0);
    expect(run.precision.share).toBeGreaterThanOrEqual(0.8);
    expect(fs.existsSync(path.join(report, 'report.md'))).toBe(true);
    expect(fs.existsSync(path.join(report, 'suggestions.csv'))).toBe(true);
  }, 90000);
});
