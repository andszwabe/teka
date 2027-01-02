/**
 * Runs the matcher over a labelled dataset (the layout scripts/dataset writes) and reports how often
 * its suggestions are right and how many works it finds. Reads pictures, writes only the report.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { digest, toCsv, type Label, type Point } from '../../dataset/labels';
import { extract, locate, release, type Detector, type Features } from './features';
import {
  RULES,
  decide,
  likeness,
  score,
  verdictOf,
  type Candidate,
  type Grey,
  type Rate,
  type ViewResult,
} from './matching';

export interface Config {
  detector: Detector;
  /** Long side the view is reduced to; 0 keeps it as delivered. Never enlarged. */
  longEdge: number;
}

const WORK_EDGE = 800;
const THUMB_EDGE = 64;
const VIEW_FEATURES = 6000;
const WORK_FEATURES = 1500;

async function grey(file: string, longEdge: number): Promise<Grey> {
  let image = sharp(file).rotate().flatten({ background: '#ffffff' });
  if (longEdge) {
    image = image.resize(longEdge, longEdge, { fit: 'inside', withoutEnlargement: true });
  }
  const { data, info } = await image.greyscale().raw().toBuffer({ resolveWithObject: true });
  const plane = new Uint8Array(info.width * info.height);
  for (let at = 0; at < plane.length; at += 1) plane[at] = data[at * info.channels];
  return { data: plane, width: info.width, height: info.height };
}

/** One reference picture per work: a whole, unturned artwork picture, the generator's base first. */
export function references(labels: readonly Label[]): Map<string, Label> {
  const base = ['base', 'flat-minimal', 'interior-painting', 'series-lookalike'];
  const rank = (label: Label): number => (base.includes(label.case_kind) ? 0 : 1);
  const whole = labels.filter(
    (label) =>
      label.kind === 'artwork' &&
      label.truth.work_id !== null &&
      label.visible_works.length === 1 &&
      JSON.stringify(label.visible_works[0].corners) === '[[0,0],[1,0],[1,1],[0,1]]',
  );
  const chosen = new Map<string, Label>();
  for (const label of [...whole].sort(
    (a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path),
  )) {
    const id = label.truth.work_id as string;
    if (!chosen.has(id)) chosen.set(id, label);
  }
  return chosen;
}

/** Pictures of works on a wall. A resized copy of a view would count the same view twice. */
export const viewsIn = (labels: readonly Label[]): Label[] =>
  labels.filter(
    (label) =>
      (label.kind === 'room-view' || label.kind === 'artwork-view') &&
      label.case_kind !== 'room-web-copy' &&
      label.visible_works.length > 0,
  );

/** The view's own show, then other works in a fixed pseudo-random order, up to `size`. */
export function shortlist(view: Label, works: ReadonlyMap<string, Label>, size: number): string[] {
  const named = new Set(view.visible_works.map((w) => w.work_id));
  const own = [...works].filter(([id, w]) => w.show_id === view.show_id || named.has(id));
  const others = [...works.keys()]
    .filter((id) => !own.some(([mine]) => mine === id))
    .sort((a, b) => digest(`${view.path}:${a}`).localeCompare(digest(`${view.path}:${b}`)));
  const ids = own.map(([id]) => id);
  return [...ids, ...others.slice(0, Math.max(0, size - ids.length))];
}

export interface Run {
  config: Config;
  set: Label['label_source'];
  results: ViewResult[];
  shortlistSize: number;
  viewPixels: number[];
  ms: { workExtraction: number; viewExtraction: number; matching: number; pairs: number };
}

export async function runConfig(
  dataset: string,
  labels: readonly Label[],
  config: Config,
  set: Label['label_source'],
  size: number,
): Promise<Run> {
  const delivery = path.join(dataset, 'delivery');
  const works = references(labels);
  const views = viewsIn(labels).filter((view) => view.label_source === set);
  const ms = { workExtraction: 0, viewExtraction: 0, matching: 0, pairs: 0 };
  const known = new Map<string, { features: Features; thumb: Grey; flat: boolean }>();
  for (const [id, label] of works) {
    const file = path.join(delivery, label.path);
    const picture = await grey(file, WORK_EDGE);
    const thumb = await grey(file, THUMB_EDGE);
    const started = performance.now();
    const features = extract(picture, config.detector, WORK_FEATURES);
    ms.workExtraction += performance.now() - started;
    known.set(id, { features, thumb, flat: label.case_kind === 'flat-minimal' });
  }

  const results: ViewResult[] = [];
  const viewPixels: number[] = [];
  let largest = 0;
  for (const view of views) {
    const picture = await grey(path.join(delivery, view.path), config.longEdge);
    viewPixels.push(Math.max(picture.width, picture.height));
    const { width, height } = picture;
    let started = performance.now();
    const features = extract(picture, config.detector, VIEW_FEATURES);
    ms.viewExtraction += performance.now() - started;
    const ids = shortlist(view, works, size);
    largest = Math.max(largest, ids.length);
    const candidates: Candidate[] = [];
    started = performance.now();
    for (const id of ids) {
      const work = known.get(id);
      if (!work) continue;
      ms.pairs += 1;
      const found = locate(work.features, features);
      if (!found || found.inliers < RULES.minInliers) continue;
      candidates.push({
        workId: id,
        ...found,
        likeness: likeness(work.thumb, picture, found.corners),
      });
    }
    ms.matching += performance.now() - started;
    release(features);

    const fraction = (corners: Point[]): Point[] => corners.map(([x, y]) => [x / width, y / height]);
    // Overlap is a ratio of areas, so fractions of the picture serve as well as pixels.
    const scale = 1400 / Math.max(width, height);
    results.push({
      view: view.path,
      kind: view.case_kind,
      truth: view.visible_works
        .filter((w) => known.has(w.work_id))
        .map((w) => ({
          workId: w.work_id,
          corners: w.corners,
          visibleFraction: w.visible_fraction,
          widthAt1400:
            Math.hypot(
              (w.corners[1][0] - w.corners[0][0]) * width,
              (w.corners[1][1] - w.corners[0][1]) * height,
            ) * scale,
          flat: known.get(w.work_id)?.flat ?? false,
        })),
      suggestions: decide(candidates, picture).map((c) => ({
        workId: c.workId,
        corners: fraction(c.corners),
        inliers: c.inliers,
        likeness: c.likeness,
      })),
    });
  }
  for (const { features } of known.values()) release(features);
  return { config, set, results, shortlistSize: largest, viewPixels, ms };
}

const percent = ({ hit, of, share }: Rate): string =>
  share === null ? 'none to count' : `${(share * 100).toFixed(1)}% (${hit}/${of})`;

export function summarise(run: Run) {
  const { ms, results } = run;
  const perWork = ms.pairs ? ms.matching / ms.pairs : 0;
  const perView = results.length ? ms.viewExtraction / results.length : 0;
  return {
    ...run.config,
    set: run.set,
    views: results.length,
    largestShortlist: run.shortlistSize,
    viewLongEdge: [Math.min(...run.viewPixels), Math.max(...run.viewPixels)],
    ...score(results),
    timing: {
      msPerViewExtraction: perView,
      msPerPair: perWork,
      /** 50 works prepared once, then 300 views each compared with all 50. */
      projectedMinutes300x50: (300 * (perView + 50 * perWork)) / 60000,
    },
  };
}

export function report(
  runs: readonly Run[],
  context: { dataset: string; note: string },
): { markdown: string; json: string; csv: string } {
  const summaries = runs.map(summarise);
  const rows = summaries.map((s) => {
    const size = s.longEdge || 'as delivered';
    return `| ${s.set} | ${s.detector} | ${size} (${s.viewLongEdge.join('–')}) | ${s.views} | ${s.largestShortlist} | ${percent(s.precision)} | ${percent(s.rightWork)} | ${percent(s.recall.target)} | ${percent(s.recall.flat)} | ${percent(s.recall.tiny)} | ${percent(s.recall['mostly-hidden'])} | ${s.timing.projectedMinutes300x50.toFixed(1)} |`;
  });
  const kinds = summaries.flatMap((s) =>
    Object.entries(s.byKind).map(
      ([kind, k]) =>
        `| ${s.set} | ${s.detector} | ${s.longEdge || 'as delivered'} | ${kind} | ${percent(k.precision)} | ${percent(k.targetRecall)} |`,
    ),
  );
  const markdown = [
    '# Artwork in view: offline experiment',
    '',
    `Dataset: ${context.dataset}`,
    '',
    context.note,
    '',
    'Targets: precision at least 95%, recall at least 60% for textured works over 150 px wide (at a',
    '1,400 px view) and at least half visible. A suggestion is correct when it names a work in the',
    'view and overlaps its place by half or more.',
    '',
    '| set | detector | view size (actual) | views | shortlist | precision | right work | target recall | flat | tiny | mostly hidden | minutes, 300 × 50 |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
    '| set | detector | size | kind of view | precision | target recall |',
    '|---|---|---|---|---|---|',
    ...kinds,
    '',
    `Experiment settings, not product thresholds: ${JSON.stringify(RULES)}`,
    '',
  ].join('\n');
  const csv = toCsv(
    ['set', 'detector', 'long_edge', 'view', 'kind', 'work_id', 'verdict', 'inliers', 'likeness'],
    runs.flatMap((run) =>
      run.results.flatMap((r) => {
        const head = [run.set, run.config.detector, run.config.longEdge, r.view, r.kind];
        const said = r.suggestions.map((s) => [
          ...head,
          s.workId,
          verdictOf(s, r.truth),
          s.inliers,
          s.likeness.toFixed(3),
        ]);
        const missed = r.truth
          .filter((t) => !r.suggestions.some((s) => s.workId === t.workId))
          .map((t) => [...head, t.workId, 'missed', '', '']);
        return [...said, ...missed];
      }),
    ),
  );
  return { markdown, json: `${JSON.stringify({ ...context, runs: summaries }, null, 1)}\n`, csv };
}

/** Reports stay out of the repository; `teka-notes/` is ignored by git and may hold them. */
export function checkReportDir(dir: string): string {
  const repository = fileURLToPath(new URL('../../..', import.meta.url));
  const inside = path.relative(repository, path.resolve(dir));
  const outside = inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside);
  if (!outside && inside.split(path.sep)[0] !== 'teka-notes') {
    throw new Error(`The report must be written outside the repository, not to ${dir}.`);
  }
  return path.resolve(dir);
}

export async function main(argv: string[]): Promise<void> {
  const ref = path.join(os.homedir(), 'teka-ref');
  const { values } = parseArgs({
    args: argv,
    options: {
      dataset: { type: 'string', default: path.join(ref, 'generated') },
      report: { type: 'string', default: path.join(ref, 'report', 'artwork-in-view') },
      detectors: { type: 'string', default: 'orb,akaze' },
      'long-edges': { type: 'string', default: '1400,2000,0' },
      shortlist: { type: 'string', default: '50' },
      note: { type: 'string', default: '' },
    },
  });
  const dir = checkReportDir(values.report);
  const file = path.join(values.dataset, 'labels.json');
  if (!fs.existsSync(file)) throw new Error(`No labels.json in ${values.dataset}.`);
  const { labels } = JSON.parse(fs.readFileSync(file, 'utf8')) as { labels: Label[] };
  const detectors = values.detectors.split(',') as Detector[];
  if (!detectors.every((d) => d === 'orb' || d === 'akaze')) {
    throw new Error('Detectors are orb and akaze.');
  }
  // Synthetic and real views are never pooled: they say different things.
  const sets = [...new Set(viewsIn(labels).map((view) => view.label_source))];
  if (sets.length === 0) throw new Error('The dataset has no labelled views.');

  fs.mkdirSync(dir, { recursive: true });
  const runs: Run[] = [];
  const done = new Set<string>();
  for (const set of sets) {
    for (const detector of detectors) {
      for (const longEdge of values['long-edges'].split(',').map(Number)) {
        const size = Number(values.shortlist);
        const run = await runConfig(values.dataset, labels, { detector, longEdge }, set, size);
        // A size above the delivered one changes nothing, so it is not listed twice.
        const same = `${set}:${detector}:${run.viewPixels.join()}`;
        if (done.has(same)) continue;
        done.add(same);
        runs.push(run);
        const s = summarise(run);
        console.log(
          `${set} ${detector} ${longEdge || 'full'}: precision ${percent(s.precision)}, ` +
            `target recall ${percent(s.recall.target)}`,
        );
        const out = report(runs, { dataset: values.dataset, note: values.note });
        fs.writeFileSync(path.join(dir, 'report.md'), out.markdown);
        fs.writeFileSync(path.join(dir, 'metrics.json'), out.json);
        fs.writeFileSync(path.join(dir, 'suggestions.csv'), out.csv);
      }
    }
  }
}
