import { createHash } from 'node:crypto';

/** Shared shape of the synthetic reference dataset: what the generator writes and the scorer reads. */

export type PictureKind = 'artwork' | 'detail' | 'artwork-view' | 'room-view';
export type ExpectedDecision = 'join' | 'ask' | 'separate';
export type Split = 'train' | 'holdout';
export type LabelSource = 'synthetic' | 'real-manifest';
export type Point = [number, number];

export interface VisibleWork {
  /** A work of this dataset, or `unknown`. */
  work_id: string;
  /**
   * Top left, top right, bottom right, bottom left of the work, as fractions of the picture's width
   * and height. Values outside 0–1 mean the corner is outside the frame.
   */
  corners: Point[];
  /** How much of the work can be seen, 0–1. */
  visible_fraction: number;
}

export interface Label {
  /** Relative to `delivery/`; the first segment is the show. */
  path: string;
  show_id: string;
  room_id: string | null;
  split: Split;
  kind: PictureKind;
  label_source: LabelSource;
  case_kind: string;
  /** What the picture actually is. */
  truth: {
    /** Files with one shot id show one exposure. */
    shot_id: string;
    work_id: string | null;
  };
  /**
   * What grouping should say. `join`: belongs with the other files of its version group. `ask`: must
   * not join, but asking is fine. `separate`: stands alone.
   */
  expected_decision: ExpectedDecision;
  version_group: string;
  note: string;
  visible_works: VisibleWork[];
}

export const SYNTHETIC_LIMITS =
  'Synthetic data cannot prove that automatic joins are safe for real photographers. It uses ' +
  'rendered rooms, simulated re-exposures and invented names; validate on a real labelled dataset.';

export const HOLDOUT_SHARE = 0.3;

export const digest = (text: string): string => createHash('sha256').update(text).digest('hex');

/** A small seeded generator, so that one seed always gives one dataset. */
export function randomFrom(key: string): () => number {
  let state = parseInt(digest(key).slice(0, 8), 16);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** Holds back 30% of the shows, whole shows only, so a show and its works stay on one side. */
export function splitShows(showIds: readonly string[], seed: string): Map<string, Split> {
  const ordered = [...showIds].sort((a, b) =>
    digest(`${seed}:${a}`) < digest(`${seed}:${b}`) ? -1 : 1,
  );
  const held = ordered.length < 2 ? 0 : Math.max(1, Math.round(ordered.length * HOLDOUT_SHARE));
  return new Map(ordered.map((id, at) => [id, at < held ? 'holdout' : 'train']));
}

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const raw = typeof value === 'object' ? JSON.stringify(value) : String(value);
  // A spreadsheet runs a cell that starts like this as a formula; the quote keeps it text.
  const text = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(header: readonly string[], rows: ReadonlyArray<readonly unknown[]>): string {
  return `${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function labelsToCsv(labels: readonly Label[]): string {
  return toCsv(
    [
      'path',
      'show_id',
      'room_id',
      'split',
      'kind',
      'label_source',
      'case_kind',
      'truth_shot_id',
      'truth_work_id',
      'expected_decision',
      'version_group',
      'note',
      'visible_works',
    ],
    labels.map((label) => [
      label.path,
      label.show_id,
      label.room_id,
      label.split,
      label.kind,
      label.label_source,
      label.case_kind,
      label.truth.shot_id,
      label.truth.work_id,
      label.expected_decision,
      label.version_group,
      label.note,
      label.visible_works,
    ]),
  );
}
