import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateDataset, type Coverage, type GenerateOptions } from '../../scripts/dataset/generate';
import { splitShows, type Label } from '../../scripts/dataset/labels';
import { hangRoom, homography, project, renderView } from '../../scripts/dataset/rooms';
import { scoreDataset, scoreRows, type Predicted } from '../../scripts/dataset/score';
import { blank } from '../../scripts/dataset/images';
import { readRealViews } from '../../scripts/dataset/sources';

// Every picture here is drawn by the test or the generator; none is a photograph.

let root: string;
let options: GenerateOptions;
let labels: Label[];
let coverage: Coverage;

const ofCase = (kind: string): Label[] => labels.filter((label) => label.case_kind === kind);

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'teka-dataset-'));
  const originals = path.join(root, 'originals');
  fs.mkdirSync(originals);
  const entries: string[] = [];
  for (let at = 0; at < 7; at += 1) {
    const blocks = Array.from({ length: 12 }, (_, block) => {
      const x = (block * 67 + at * 31) % 260;
      const y = (block * 43 + at * 59) % 180;
      const colour = `rgb(${(block * 53 + at * 40) % 255},${(block * 97) % 255},${(at * 83) % 255})`;
      return `<rect x="${x}" y="${y}" width="${30 + block * 5}" height="40" fill="${colour}"/>`;
    }).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="#ddd"/>${blocks}</svg>`;
    await sharp(Buffer.from(svg)).jpeg().toFile(path.join(originals, `drawn-${at}.jpg`));
    entries.push(JSON.stringify({ file: `drawn-${at}.jpg`, license: 'CC0' }));
  }
  fs.writeFileSync(path.join(originals, 'unlisted.jpg'), 'not in the manifest');
  fs.writeFileSync(path.join(root, 'manifest.jsonl'), entries.join('\n'));
  options = {
    originals,
    manifest: path.join(root, 'manifest.jsonl'),
    views: path.join(root, 'views'),
    viewsManifest: path.join(root, 'views-manifest.jsonl'),
    out: path.join(root, 'generated'),
    worksPerShow: 4,
    longSide: 320,
  };
  ({ labels, coverage } = await generateDataset(options));
}, 240000);

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('generator', () => {
  it('writes one file per label and records what it left out', () => {
    for (const label of labels) {
      expect(fs.existsSync(path.join(options.out, 'delivery', label.path))).toBe(true);
    }
    expect(coverage).toMatchObject({ originals_found: 8, originals_used: 7, real_views_used: 0 });
    expect(coverage.skipped).toEqual([{ file: 'unlisted.jpg', reason: 'Not in the manifest' }]);
  });

  it('covers every pairing case and kind of picture', () => {
    const kinds = new Set(labels.map((label) => label.case_kind));
    for (const kind of [
      'base',
      'exact-copy',
      'resize',
      'format-png',
      'format-tiff',
      'format-webp',
      'colour',
      'bw',
      'retouch',
      'quarter-turn',
      'light-crop',
      'tight-crop',
      'detail',
      'view',
      'lookalike',
      'lookalike-no-metadata',
      'series-lookalike',
      'multi-version',
      'flat-minimal',
      'interior-painting',
      'meta-same-moment',
      'meta-different-moment',
      'meta-unknown',
      'meta-serial',
      'meta-original-name',
      'meta-stripped',
      'room-wide',
      'room-close-left',
      'room-close-right',
      'room-oblique',
      'room-dark',
      'room-sculpture',
      'room-sparse',
    ]) {
      expect(kinds, kind).toContain(kind);
    }
    expect(new Set(labels.map((label) => label.kind))).toEqual(
      new Set(['artwork', 'detail', 'artwork-view', 'room-view']),
    );
  });

  it('keeps what a picture is apart from what grouping should say', () => {
    const [tight] = ofCase('tight-crop');
    const base = labels.find(
      (l) => l.case_kind === 'base' && l.truth.work_id === tight.truth.work_id,
    ) as Label;
    expect(tight.truth.shot_id).toBe(base.truth.shot_id);
    expect(tight.version_group).not.toBe(base.version_group);
    expect(tight).toMatchObject({ expected_decision: 'separate', note: 'crop of this shot' });
    expect(ofCase('lookalike')[0]).toMatchObject({ expected_decision: 'ask' });
    expect(ofCase('resize')[0]).toMatchObject({ expected_decision: 'join' });
  });

  it('copies exact copies byte for byte', () => {
    const [copy] = ofCase('exact-copy');
    const base = labels.find(
      (l) => l.version_group === copy.version_group && l.case_kind === 'base',
    ) as Label;
    const read = (label: Label): Buffer =>
      fs.readFileSync(path.join(options.out, 'delivery', label.path));
    expect(read(copy).equals(read(base))).toBe(true);
  });

  it('never expects two views of a room, or a work and its room, to join', () => {
    const rooms = labels.filter((label) => label.kind === 'room-view');
    for (const room of rooms) {
      const group = labels.filter((label) => label.version_group === room.version_group);
      expect(group.every((label) => label.truth.shot_id === room.truth.shot_id)).toBe(true);
      expect(group.every((label) => label.kind === 'room-view')).toBe(true);
    }
    const wide = ofCase('room-wide')[0];
    expect(wide.visible_works.filter((work) => work.work_id !== 'unknown').length).toBe(6);
    expect(wide.visible_works.every((work) => work.corners.length === 4)).toBe(true);
    expect(wide.visible_works.some((work) => work.visible_fraction < 1)).toBe(true);
  });

  it('keeps each show and work on one side of the split', () => {
    const sides = new Map<string, Set<string>>();
    for (const label of labels) {
      for (const key of [label.show_id, ...label.visible_works.map((work) => work.work_id)]) {
        if (key === 'unknown') continue;
        sides.set(key, (sides.get(key) ?? new Set()).add(label.split));
      }
    }
    expect([...sides.values()].every((side) => side.size === 1)).toBe(true);
    const split = splitShows(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'], 'seed');
    expect([...split.values()].filter((side) => side === 'holdout')).toHaveLength(3);
  });

  it('will not write over a folder it did not make, or inside a repository', async () => {
    const other = path.join(root, 'other');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'keep.txt'), 'mine');
    await expect(generateDataset({ ...options, out: other })).rejects.toThrow('nothing was changed');
    expect(fs.readFileSync(path.join(other, 'keep.txt'), 'utf8')).toBe('mine');
    await expect(
      generateDataset({ ...options, out: path.resolve('artifacts/dataset') }),
    ).rejects.toThrow('outside the repository');
  });
});

describe('real views', () => {
  it('takes only pictures with a free licence, an old enough artist and no visitors', async () => {
    const views = path.join(root, 'real');
    fs.mkdirSync(views);
    const free = { license: 'CC BY-SA 4.0', artist_death_year: 1931, recognisable_visitors: false };
    const cases = {
      kept: free,
      'non-commercial': { ...free, license: 'CC BY-NC 4.0' },
      recent: { ...free, artist_death_year: 1980 },
      'no-year': { ...free, artist_death_year: undefined },
      visitors: { ...free, recognisable_visitors: undefined },
    };
    const lines: string[] = [];
    for (const [name, entry] of Object.entries(cases)) {
      fs.writeFileSync(path.join(views, `${name}.jpg`), name);
      lines.push(JSON.stringify({ file: `${name}.jpg`, ...entry }));
    }
    fs.writeFileSync(path.join(root, 'real.jsonl'), lines.join('\n'));
    const read = readRealViews(views, path.join(root, 'real.jsonl'));
    expect(read.views.map((view) => path.basename(view.filePath))).toEqual(['kept.jpg']);
    expect(read.skipped).toHaveLength(4);
  });
});

describe('rooms', () => {
  it('maps the corners of the wall window exactly', () => {
    const from: Array<[number, number]> = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ];
    const to: Array<[number, number]> = [
      [1, 2],
      [90, 10],
      [80, 70],
      [3, 95],
    ];
    const h = homography(from, to);
    from.forEach(([x, y], at) => {
      const [u, v] = project(h, x, y);
      expect(u).toBeCloseTo(to[at][0]);
      expect(v).toBeCloseTo(to[at][1]);
    });
  });

  it('reports a work half out of the frame as half visible', () => {
    const room = hangRoom([{ workId: 'w1', frame: blank(40, 30, [200, 0, 0]) }]);
    const [work] = room.works;
    const view = { name: 'v', oblique: 0, light: 1, sculpture: false };
    const { visible } = renderView(room, {
      ...view,
      from: work.x + work.width / 2,
      to: work.x + work.width * 2,
    });
    expect(visible[0].visible_fraction).toBeCloseTo(0.5, 1);
    expect(visible[0].corners[0][0]).toBeLessThan(0);
  });
});

describe('scorer', () => {
  const label = (name: string, versionGroup: string, over: Partial<Label> = {}): Label => ({
    path: name,
    show_id: 'show-01',
    room_id: null,
    split: 'train',
    kind: 'artwork',
    label_source: 'synthetic',
    case_kind: name,
    truth: { shot_id: versionGroup, work_id: 'w1' },
    expected_decision: 'separate',
    version_group: versionGroup,
    note: '',
    visible_works: [],
    ...over,
  });
  const row = (
    relativePath: string,
    groupId: string,
    over: Partial<Predicted> = {},
  ): Predicted => ({ relativePath, groupId, decision: 'join', comparedWith: null, ...over });

  it('counts a deliberately wrong join', () => {
    const score = scoreRows(
      [label('a', 'one'), label('a-web', 'one'), label('room', 'two')],
      [row('a', 'g'), row('a-web', 'g'), row('room', 'g')],
    );
    expect(score).toMatchObject({ wrong_joins: 2, missed_versions: 0 });
    expect(score.by_case_kind.room).toMatchObject({ correct: 0, accuracy: 0 });
  });

  it('tells a version that was asked about from one silently kept apart', () => {
    const score = scoreRows(
      [label('a', 'one'), label('asked', 'one'), label('lost', 'one')],
      [
        row('a', 'g'),
        row('asked', 'h', { decision: 'ask', comparedWith: 'a' }),
        row('lost', 'i', { decision: 'separate' }),
      ],
    );
    // a–asked was asked; a–lost and asked–lost were not.
    expect(score).toMatchObject({ wrong_joins: 0, missed_versions: 3, false_separates: 2 });
    expect(score.by_case_kind.lost.correct).toBe(0);
  });

  it('runs the real grouping over the generated delivery and writes the report', async () => {
    const report = path.join(root, 'report');
    const score = await scoreDataset({ dataset: options.out, report });
    expect(score.missing_rows).toEqual([]);
    expect(score.files).toBe(labels.length);
    expect(score.by_case_kind['exact-copy'].accuracy).toBeGreaterThan(0);
    expect(fs.readFileSync(path.join(report, 'report.json'), 'utf8')).toContain('cannot prove');
    expect(fs.existsSync(path.join(report, 'accuracy.csv'))).toBe(true);
    expect(fs.existsSync(path.join(report, 'errors.csv'))).toBe(true);
  }, 240000);
});
