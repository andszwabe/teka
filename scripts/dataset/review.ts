import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import sharp, { type OverlayOptions } from 'sharp';
import { splitShows, toCsv, type Label, type Split, type VisibleWork } from './labels';
import { assertOutsideRepository, listViews, type ListedView } from './sources';

/**
 * What a person needs to check the real installation views: numbered contact sheets with a key, and
 * a draft label for each view. The draft says only what the manifest says; the rest stays `unknown`.
 */

export interface ViewLabel {
  file: string;
  sha256: string;
  kind: 'room-view';
  show_id: string | null;
  room_id: string | null;
  split: Split;
  visible_work_ids: string[];
  visible_works: VisibleWork[];
  license: string | null;
  artist_death_year: unknown;
  title: string | null;
  credit: string | null;
  source: string | null;
  /** Why the generator leaves the view out, or null when it uses it. */
  left_out: string | null;
  /** `human` marks an entry a person has corrected; a rerun keeps its grouping and check. */
  label_source: 'draft-manifest' | 'draft-automatic' | 'human';
  needs_human_check: boolean;
}

const pick = (entry: Record<string, unknown>, ...keys: string[]): string | null => {
  for (const key of keys) {
    const value = entry[key];
    if ((typeof value === 'string' && value.trim()) || typeof value === 'number') {
      return String(value);
    }
  }
  return null;
};

export function readViewLabels(file: string): ViewLabel[] {
  if (!fs.existsSync(file)) return [];
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as { views?: ViewLabel[] };
  if (!Array.isArray(json.views)) throw new Error(`${file} should hold a list of views.`);
  return json.views;
}

/** Views that share a show or a known work go to one side together. */
function splitViews(labels: ReadonlyArray<Omit<ViewLabel, 'split'>>, seed: string): ViewLabel[] {
  const parent = new Map<string, string>();
  const root = (key: string): string => {
    const up = parent.get(key) ?? key;
    return up === key ? key : root(up);
  };
  const keysOf = (label: Omit<ViewLabel, 'split'>): string[] => [
    `view:${label.sha256}`,
    ...(label.show_id ? [`show:${label.show_id}`] : []),
    ...label.visible_work_ids.filter((id) => id !== 'unknown').map((id) => `work:${id}`),
  ];
  for (const label of labels) {
    const [first, ...others] = keysOf(label);
    for (const other of others) {
      const [a, b] = [root(first), root(other)];
      if (a !== b) parent.set(a, b);
    }
  }
  const groupOf = (label: Omit<ViewLabel, 'split'>): string => root(keysOf(label)[0]);
  const split = splitShows([...new Set(labels.map(groupOf))], seed);
  return labels.map((label) => ({ ...label, split: split.get(groupOf(label)) ?? 'train' }));
}

export function draftViewLabels(
  views: readonly ListedView[],
  earlier: readonly ViewLabel[] = [],
  seed = 'teka-1',
): ViewLabel[] {
  const corrected = new Map(
    earlier.filter((l) => l.label_source === 'human').map((l) => [l.sha256, l]),
  );
  const drafts = views.map((view): Omit<ViewLabel, 'split'> => {
    const entry = view.entry ?? {};
    const died = entry.artist_death_year ?? entry.artist_died ?? entry.death_year;
    const draft: Omit<ViewLabel, 'split'> = {
      file: view.file,
      sha256: view.sha256,
      kind: 'room-view',
      show_id: view.showId,
      room_id: view.roomId,
      visible_work_ids: view.works.length > 0 ? view.works.map((w) => w.work_id) : ['unknown'],
      visible_works: view.works,
      license: pick(entry, 'license', 'licence', 'share_license_status', 'rights'),
      artist_death_year: died ?? entry.artist_death ?? null,
      title: pick(entry, 'title'),
      credit: pick(entry, 'credit', 'creditline', 'attribution', 'author'),
      source: pick(entry, 'source', 'source_url', 'url'),
      left_out: view.problem,
      label_source: view.entry ? 'draft-manifest' : 'draft-automatic',
      // A manifest flag is not a look at the picture: visitors are checked on the sheets.
      needs_human_check: true,
    };
    const human = corrected.get(view.sha256);
    if (!human) return draft;
    const { show_id, room_id, visible_work_ids, visible_works, needs_human_check } = human;
    return {
      ...draft,
      show_id,
      room_id,
      visible_work_ids,
      visible_works,
      needs_human_check,
      label_source: 'human',
    };
  });
  return splitViews(drafts, seed);
}

export interface SheetItem {
  filePath: string;
  id: string;
  license: string;
  title: string;
}

const CELL = 360;
const CAPTION = 34;
const COLUMNS = 5;
const ROWS = 5;

const escapeXml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Numbered thumbnails, and `<name>-key.csv` saying which is which. */
export async function writeSheets(
  items: readonly SheetItem[],
  out: string,
  name: string,
): Promise<string[]> {
  assertOutsideRepository(out);
  fs.mkdirSync(out, { recursive: true });
  const own = new RegExp(`^${name}-\\d{2,}\\.jpg$`);
  for (const old of fs.readdirSync(out).filter((file) => own.test(file))) {
    fs.rmSync(path.join(out, old));
  }
  const written: string[] = [];
  for (let start = 0; start < items.length; start += COLUMNS * ROWS) {
    const page = items.slice(start, start + COLUMNS * ROWS);
    const layers: OverlayOptions[] = [];
    for (const [at, item] of page.entries()) {
      const left = (at % COLUMNS) * CELL;
      const top = Math.floor(at / COLUMNS) * (CELL + CAPTION);
      const thumbnail = await sharp(item.filePath)
        .rotate()
        .resize(CELL - 8, CELL - 8, { fit: 'contain', background: '#ffffff' })
        .flatten({ background: '#ffffff' })
        .toColourspace('srgb')
        .png()
        .toBuffer();
      const label = escapeXml(`${start + at + 1}. ${item.title}`.slice(0, 40));
      const caption = `<svg xmlns="http://www.w3.org/2000/svg" width="${CELL}" height="${CAPTION}"><text x="4" y="22" font-family="sans-serif" font-size="17" fill="#000">${label}</text></svg>`;
      layers.push({ input: thumbnail, left: left + 4, top: top + 4 });
      layers.push({ input: Buffer.from(caption), left, top: top + CELL });
    }
    const file = path.join(out, `${name}-${String(written.length + 1).padStart(2, '0')}.jpg`);
    await sharp({
      create: {
        width: COLUMNS * CELL,
        height: Math.ceil(page.length / COLUMNS) * (CELL + CAPTION),
        channels: 3,
        background: '#ffffff',
      },
    })
      .composite(layers)
      .jpeg({ quality: 88 })
      .toFile(file);
    written.push(file);
  }
  fs.writeFileSync(
    path.join(out, `${name}-key.csv`),
    toCsv(
      ['number', 'id', 'license', 'title'],
      items.map((item, at) => [at + 1, item.id, item.license, item.title]),
    ),
  );
  return written;
}

export interface ReviewOptions {
  views: string;
  viewsManifest: string;
  viewLabels: string;
  sheets: string;
  /** The generator's output; its room pictures get sheets too, when it exists. */
  generated?: string;
  seed?: string;
}

export async function reviewViews(options: ReviewOptions): Promise<ViewLabel[]> {
  assertOutsideRepository(options.viewLabels);
  const views = listViews(options.views, options.viewsManifest);
  if (views.length === 0) throw new Error(`No view in ${options.views}. Nothing was changed.`);
  const labels = draftViewLabels(views, readViewLabels(options.viewLabels), options.seed);
  await writeSheets(
    views.map((view, at) => ({
      filePath: view.filePath,
      id: view.file,
      license: labels[at].license ?? 'not recorded',
      title: labels[at].title ?? view.file,
    })),
    options.sheets,
    'real-views',
  );

  const index = options.generated ? path.join(options.generated, 'labels.json') : null;
  if (index && fs.existsSync(index)) {
    const { labels: all } = JSON.parse(fs.readFileSync(index, 'utf8')) as { labels: Label[] };
    const rooms = all
      .filter((l) => l.label_source === 'synthetic' && l.case_kind === 'room-wide')
      .slice(0, COLUMNS * ROWS);
    await writeSheets(
      rooms.map((l) => ({
        filePath: path.join(options.generated as string, 'delivery', l.path),
        id: l.path,
        license: 'generated',
        title: l.room_id ?? l.path,
      })),
      options.sheets,
      'generated-rooms',
    );
  }

  fs.writeFileSync(
    options.viewLabels,
    `${JSON.stringify(
      {
        note:
          'Draft. Look at every view on the sheets for visitors and other people. Where show_id ' +
          'is empty the grouping is not known, so two views of one show may be split apart. Set ' +
          'label_source to "human" on an entry you correct, then run this again.',
        views: labels,
      },
      null,
      1,
    )}\n`,
  );
  return labels;
}

export async function main(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: { ref: { type: 'string' }, seed: { type: 'string' } },
  });
  const ref = values.ref ?? path.join(os.homedir(), 'teka-ref');
  const labels = await reviewViews({
    views: path.join(ref, 'views'),
    viewsManifest: path.join(ref, 'views-manifest.jsonl'),
    viewLabels: path.join(ref, 'views-labels.json'),
    sheets: path.join(ref, 'sheets'),
    generated: path.join(ref, 'generated'),
    seed: values.seed,
  });
  console.log(
    `${labels.length} views labelled, ${labels.filter((l) => l.split === 'holdout').length} held ` +
      `out, ${labels.filter((l) => l.needs_human_check).length} still to be looked at by a person.`,
  );
}
