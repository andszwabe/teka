import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  collectDelivery,
  computePdqForFile,
  groupByEvidence,
  type EvidenceRow,
} from '../../src/core/ingest/stacking';
import { createDefaultPlatformAdapter } from '../../src/core/platform';
import { pdqToHex } from '../../src/core/provenance/pdq';
import { SYNTHETIC_LIMITS, toCsv, type Label, type Split } from './labels';

/**
 * Runs the report-only evidence grouping over the reference delivery and compares its groups with
 * the expected decisions. It reports; it changes no limit and no behaviour.
 */

export type Predicted = Pick<EvidenceRow, 'relativePath' | 'groupId' | 'decision' | 'comparedWith'>;

export interface Tally {
  files: number;
  correct: number;
  accuracy: number;
}

export interface PairError {
  type: 'wrong_join' | 'missed_version';
  a: string;
  b: string;
  case_a: string;
  case_b: string;
  split: Split;
  /** A missed version that was not even asked about. */
  false_separate: boolean;
  /** A wrong join of one shot with its own tight crop: less harmful than joining two shots. */
  same_shot: boolean;
}

export interface Score {
  files: number;
  missing_rows: string[];
  wrong_joins: number;
  missed_versions: number;
  false_separates: number;
  /** Files that should stand alone but are asked about. */
  unneeded_asks: number;
  by_case_kind: Record<string, Tally>;
  by_split: Record<string, Tally>;
  errors: PairError[];
}

function groupsBy<T>(items: readonly T[], key: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const list = groups.get(key(item));
    if (list) list.push(item);
    else groups.set(key(item), [item]);
  }
  return [...groups.values()];
}

function pairsOf<T>(items: readonly T[]): Array<[T, T]> {
  return items.flatMap((a, at) => items.slice(at + 1).map((b): [T, T] => [a, b]));
}

function addTo(tallies: Record<string, Tally>, key: string, correct: boolean): void {
  const tally = (tallies[key] ??= { files: 0, correct: 0, accuracy: 0 });
  tally.files += 1;
  if (correct) tally.correct += 1;
  tally.accuracy = Math.round((tally.correct / tally.files) * 10000) / 10000;
}

/** Scores one show or many: `rows` use the same paths as the labels. */
export function scoreRows(labels: readonly Label[], rows: readonly Predicted[]): Score {
  const rowOf = new Map(rows.map((row) => [row.relativePath, row]));
  const scored = labels.filter((label) => rowOf.has(label.path));
  const row = (label: Label): Predicted => rowOf.get(label.path) as Predicted;
  // Group ids are only unique within the delivery of one show.
  const predicted = (label: Label): string => `${label.show_id}/${row(label).groupId}`;
  const askedAbout = (a: Label, b: Label): boolean => {
    const { decision, comparedWith } = row(a);
    const other = comparedWith === null ? undefined : rowOf.get(comparedWith);
    return decision === 'ask' && other?.groupId === row(b).groupId;
  };
  const error = (type: PairError['type'], a: Label, b: Label): PairError => ({
    type,
    a: a.path,
    b: b.path,
    case_a: a.case_kind,
    case_b: b.case_kind,
    split: a.split,
    false_separate: type === 'missed_version' && !askedAbout(a, b) && !askedAbout(b, a),
    same_shot: a.truth.shot_id === b.truth.shot_id,
  });

  const errors: PairError[] = [
    ...groupsBy(scored, predicted)
      .flatMap(pairsOf)
      .filter(([a, b]) => a.version_group !== b.version_group)
      .map(([a, b]) => error('wrong_join', a, b)),
    ...groupsBy(scored, (label) => label.version_group)
      .flatMap(pairsOf)
      .filter(([a, b]) => predicted(a) !== predicted(b))
      .map(([a, b]) => error('missed_version', a, b)),
  ];

  const predictedGroups = new Map(
    groupsBy(scored, predicted).map((group) => [predicted(group[0]), group]),
  );
  const versions = new Map(
    groupsBy(scored, (label) => label.version_group).map((g) => [g[0].version_group, g]),
  );
  const byCase: Record<string, Tally> = {};
  const bySplit: Record<string, Tally> = {};
  for (const label of scored) {
    const partners = (predictedGroups.get(predicted(label)) ?? []).filter((o) => o !== label);
    const wanted = (versions.get(label.version_group)?.length ?? 1) > 1;
    // Right: nothing foreign in its group, and with at least one of its versions if it has any.
    const correct =
      partners.every((o) => o.version_group === label.version_group) &&
      (!wanted || partners.length > 0);
    addTo(byCase, label.case_kind, correct);
    addTo(bySplit, label.split, correct);
  }

  const missed = errors.filter((e) => e.type === 'missed_version');
  return {
    files: scored.length,
    missing_rows: labels.filter((l) => !rowOf.has(l.path)).map((l) => l.path),
    wrong_joins: errors.length - missed.length,
    missed_versions: missed.length,
    false_separates: missed.filter((e) => e.false_separate).length,
    unneeded_asks: scored.filter(
      (l) => l.expected_decision === 'separate' && row(l).decision === 'ask',
    ).length,
    by_case_kind: byCase,
    by_split: bySplit,
    errors,
  };
}

/** What the app's own scan and fingerprint give `groupByEvidence` for one folder. */
export async function groupFolder(
  folder: string,
  eventSeriesPrefixes: readonly string[],
): Promise<EvidenceRow[]> {
  const files = await collectDelivery(folder, createDefaultPlatformAdapter());
  for (const file of files) {
    if (file.family !== 'raster' || file.dataless) continue;
    const measured = await computePdqForFile(file.fsPath);
    file.pdq = measured ? { hex: pdqToHex(measured.pdq), quality: measured.quality } : null;
  }
  return groupByEvidence(files, { eventSeriesPrefixes }).rows;
}

/** The private local list: a JSON array, or `{ "eventSeriesPrefixes": [...] }`. Optional. */
export function readPrefixes(file: string): string[] {
  if (!fs.existsSync(file)) return [];
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  const list = Array.isArray(json)
    ? json
    : (json as { eventSeriesPrefixes?: unknown })?.eventSeriesPrefixes;
  if (!Array.isArray(list) || !list.every((value) => typeof value === 'string')) {
    throw new Error(`${file} should hold a list of prefixes.`);
  }
  return list;
}

const tallyRows = (kind: string, tallies: Record<string, Tally>): unknown[][] =>
  Object.entries(tallies)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, t]) => [kind, name, t.files, t.correct, t.accuracy]);

export interface ScoreOptions {
  /** The generator's output folder. */
  dataset: string;
  report: string;
  prefixes?: string;
}

export async function scoreDataset({ dataset, report, prefixes }: ScoreOptions): Promise<Score> {
  const { labels } = JSON.parse(fs.readFileSync(path.join(dataset, 'labels.json'), 'utf8')) as {
    labels: Label[];
  };
  const list = prefixes ? readPrefixes(prefixes) : [];
  const rows: EvidenceRow[] = [];
  for (const show of [...new Set(labels.map((label) => label.show_id))]) {
    for (const row of await groupFolder(path.join(dataset, 'delivery', show), list)) {
      const inShow = (relative: string): string => `${show}/${relative}`;
      rows.push({
        ...row,
        relativePath: inShow(row.relativePath),
        comparedWith: row.comparedWith === null ? null : inShow(row.comparedWith),
      });
    }
  }
  const score = scoreRows(labels, rows);

  fs.mkdirSync(report, { recursive: true });
  const json = { limits: SYNTHETIC_LIMITS, prefixes_supplied: list.length, ...score };
  fs.writeFileSync(path.join(report, 'report.json'), `${JSON.stringify(json, null, 1)}\n`);
  fs.writeFileSync(
    path.join(report, 'accuracy.csv'),
    toCsv(
      ['by', 'name', 'files', 'correct', 'accuracy'],
      [...tallyRows('case_kind', score.by_case_kind), ...tallyRows('split', score.by_split)],
    ),
  );
  const columns = [
    'type',
    'a',
    'b',
    'case_a',
    'case_b',
    'split',
    'false_separate',
    'same_shot',
  ] as const;
  fs.writeFileSync(
    path.join(report, 'errors.csv'),
    toCsv(
      columns,
      score.errors.map((e) => columns.map((column) => e[column])),
    ),
  );
  return score;
}

export async function main(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: { ref: { type: 'string' }, dataset: { type: 'string' }, report: { type: 'string' } },
  });
  const ref = values.ref ?? path.join(os.homedir(), 'teka-ref');
  const dataset = values.dataset ?? path.join(ref, 'generated');
  const score = await scoreDataset({
    dataset,
    report: values.report ?? path.join(ref, 'report'),
    prefixes: path.join(ref, 'event-prefixes.json'),
  });
  console.log(
    `${score.files} pictures scored. Wrong joins: ${score.wrong_joins}. ` +
      `Missed versions: ${score.missed_versions} (not asked about: ${score.false_separates}).\n` +
      SYNTHETIC_LIMITS,
  );
}
