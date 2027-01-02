import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ExifTool, type WriteTags } from 'exiftool-vendored';
import {
  blackAndWhite,
  crop,
  flatWork,
  interiorPainting,
  loadFrame,
  quarterTurn,
  regrade,
  retake,
  retouch,
  scale,
  seriesSibling,
  toSharp,
  type Frame,
} from './images';
import {
  SYNTHETIC_LIMITS,
  labelsToCsv,
  splitShows,
  type ExpectedDecision,
  type Label,
  type PictureKind,
  type Point,
  type Split,
  type VisibleWork,
} from './labels';
import { hangRoom, renderView, viewsOf, type Room, type View } from './rooms';
import { readViewLabels, type ViewLabel } from './review';
import {
  assertOutsideRepository,
  findManifest,
  readOriginals,
  readRealViews,
  type RealView,
  type Skipped,
  type Source,
} from './sources';

/**
 * Builds the synthetic reference delivery: one folder per invented show, with versions, look-alikes,
 * details and installation views of its works, and labels saying what each picture is. Everything is
 * written outside the repository.
 */

export interface GenerateOptions {
  originals: string;
  manifest: string;
  views: string;
  viewsManifest: string;
  /** Per-view grouping and split, as `review.ts` drafts them and a person corrects them. */
  viewLabels?: string;
  out: string;
  seed?: string;
  worksPerShow?: number;
  /** Long side of a work's main picture. */
  longSide?: number;
}

export interface Coverage {
  originals_found: number;
  originals_used: number;
  real_views_used: number;
  /** By the manifest's artwork type; `unrecorded` where it names none. */
  originals_by_type: Record<string, number>;
  generated_room_views: number;
  skipped: Skipped[];
}

const MARKER = '.teka-synthetic-dataset';
const OWN_OUTPUT = ['delivery', 'labels.json', 'labels.csv', 'sources.jsonl', 'README.md'];

const ADJECTIVES = ['Quiet', 'Amber', 'Folded', 'Northern', 'Hollow', 'Slow', 'Paper', 'Salt'];
const NOUNS = ['Harbour', 'Ladder', 'Orchard', 'Lantern', 'Meridian', 'Kettle', 'Gable', 'Ferry'];

const titleOf = (index: number): string => {
  const title = `${ADJECTIVES[index % 8]} ${NOUNS[(index + Math.floor(index / 8)) % 8]}`;
  return index < 64 ? title : `${title} ${Math.floor(index / 64) + 1}`;
};

/** A: camera numbers. B: quality folders. C: quality prefixes. D: dated, titled names. */
type Scheme = 'A' | 'B' | 'C' | 'D';

interface Named {
  title: string;
  number: number;
}

export function fileName(
  scheme: Scheme,
  { title, number }: Named,
  suffix: string,
  extension: string,
  web: boolean,
): string {
  const slug = title.toLowerCase().replace(/ /g, '-');
  // The quality folder or prefix already says "web", so the name needs no suffix of its own.
  const tail = web && (scheme === 'B' || scheme === 'C') ? '' : suffix;
  const quality = web ? 'web' : 'hr';
  if (scheme === 'A') return `_XYZ${number}${tail}.${extension}`;
  if (scheme === 'B') return `${quality}/${title}${tail}.${extension}`;
  if (scheme === 'C') return `${quality}_${slug}${tail}.${extension}`;
  return `2031_09_16 ${title} _XYZ${number}${tail}.${extension}`;
}

type Meta = 'keep' | 'none' | 'no-moment' | 'original-name' | 'later' | 'other-serial';

interface CaseSpec {
  kind: string;
  suffix: string;
  extension?: string;
  change?: (frame: Frame, key: string) => Promise<Frame>;
  /** `version`: same shot, must join. `crop`: same shot, stays apart. `shot`: another picture. */
  relation: 'version' | 'crop' | 'shot';
  expected?: ExpectedDecision;
  meta?: Meta;
  web?: boolean;
  copy?: boolean;
  picture?: PictureKind;
  note?: string;
  /** The part of the work the change keeps, for crops. */
  window?: { share: number; x: number; y: number };
  turned?: boolean;
}

const version = (kind: string, suffix: string, over: Partial<CaseSpec> = {}): CaseSpec => ({
  kind,
  suffix,
  relation: 'version',
  ...over,
});
const half = (frame: Frame): Promise<Frame> => scale(frame, 0.5);
const cut = (share: number, x = 0.5, y = 0.5): Pick<CaseSpec, 'window' | 'change'> => ({
  window: { share, x, y },
  change: (frame) => crop(frame, share, x, y),
});

/** Each work takes one set, in turn, so that every case appears in many shows. */
export const CASE_SETS: readonly CaseSpec[][] = [
  [
    version('resize', '_web', { change: half, web: true }),
    version('colour', '_colour', { change: regrade }),
    version('quarter-turn', '_turned', { change: quarterTurn, turned: true }),
    {
      kind: 'tight-crop',
      suffix: '_tight',
      ...cut(0.6, 0.3, 0.4),
      relation: 'crop',
      expected: 'separate',
      note: 'crop of this shot',
    },
    { kind: 'lookalike', suffix: '', change: retake, relation: 'shot', expected: 'ask' },
    version('meta-same-moment', '_small', { change: (frame) => scale(frame, 0.4) }),
    {
      kind: 'meta-different-moment',
      suffix: '',
      change: retake,
      relation: 'shot',
      expected: 'ask',
      meta: 'later',
    },
  ],
  [
    version('exact-copy', '_copy', { copy: true }),
    version('format-png', '', { extension: 'png' }),
    version('format-webp', '', { extension: 'webp' }),
    version('bw', '_bw', { change: blackAndWhite }),
    version('light-crop', '_crop', cut(0.96)),
    {
      kind: 'detail',
      suffix: '_detail',
      window: { share: 0.3, x: 0.7, y: 0.6 },
      change: async (frame) => scale(await crop(frame, 0.3, 0.7, 0.6), 1.5),
      relation: 'shot',
      expected: 'separate',
      picture: 'detail',
    },
    version('meta-unknown', '_mid', { change: (frame) => scale(frame, 0.6), meta: 'no-moment' }),
    {
      kind: 'meta-serial',
      suffix: '',
      change: retake,
      relation: 'shot',
      expected: 'ask',
      meta: 'other-serial',
    },
  ],
  [
    version('format-tiff', '', { extension: 'tif' }),
    version('retouch', '_retouched', { change: retouch }),
    version('multi-version', '_web', { change: half, web: true }),
    version('multi-version', '_bw', { change: async (frame) => blackAndWhite(await half(frame)) }),
    version('multi-version', '_edit', { change: async (frame) => regrade(await retouch(frame)) }),
    version('meta-original-name', '_export', {
      change: (frame) => scale(frame, 0.7),
      meta: 'original-name',
    }),
    version('meta-stripped', '_send', { change: (frame) => scale(frame, 0.55), meta: 'none' }),
    {
      kind: 'lookalike-no-metadata',
      suffix: '',
      change: retake,
      relation: 'shot',
      expected: 'ask',
      meta: 'none',
    },
  ],
];

interface Shot {
  moment: number;
  serial: string;
}

function tagsFor(shot: Shot, meta: Meta, originalName: string): WriteTags | null {
  if (meta === 'none') return null;
  const moment = shot.moment + (meta === 'later' ? 40 : 0);
  const clock = new Date(Date.UTC(2031, 8, 16, 10, 0, 0) + moment * 1000)
    .toISOString()
    .slice(0, 19)
    .replace(/-/g, ':')
    .replace('T', ' ');
  return {
    'IFD0:Make': 'Example Camera Co',
    'IFD0:Model': 'Model A',
    'ExifIFD:SerialNumber': meta === 'other-serial' ? `${shot.serial}-B` : shot.serial,
    ...(meta === 'no-moment' ? {} : { 'ExifIFD:DateTimeOriginal': clock }),
    ...(meta === 'original-name' ? { 'XMP-xmpMM:PreservedFileName': originalName } : {}),
  } as WriteTags;
}

async function encode(frame: Frame, target: string): Promise<void> {
  const image = toSharp(frame);
  const extension = path.extname(target);
  if (extension === '.png') await image.png().toFile(target);
  else if (extension === '.tif') await image.tiff({ compression: 'lzw' }).toFile(target);
  else if (extension === '.webp') await image.webp({ quality: 90 }).toFile(target);
  else await image.jpeg({ quality: 92 }).toFile(target);
}

type Draft = Omit<Label, 'split' | 'expected_decision'> & { expected: ExpectedDecision };

interface Writer {
  labels: Draft[];
  write(
    label: Omit<Draft, 'label_source'>,
    picture: Frame | string,
    tags: WriteTags | null,
  ): Promise<void>;
}

function writerFor(delivery: string, exiftool: ExifTool): Writer {
  const labels: Draft[] = [];
  return {
    labels,
    async write(label, picture, tags) {
      const target = path.join(delivery, label.path);
      if (fs.existsSync(target)) throw new Error(`Two cases gave one file name: ${label.path}`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (typeof picture === 'string') fs.copyFileSync(path.join(delivery, picture), target);
      else {
        await encode(picture, target);
        if (tags) {
          await exiftool.write(target, tags);
          fs.rmSync(`${target}_original`, { force: true });
        }
      }
      labels.push({ ...label, label_source: 'synthetic' });
    },
  };
}

interface Work {
  id: string;
  title: string;
  frame: Frame;
  /** The synthetic work's own case, or null for an original. */
  synthetic: 'flat-minimal' | 'interior-painting' | null;
  index: number;
}

interface Show {
  id: string;
  scheme: Scheme;
  works: Work[];
  nextNumber: () => number;
  shots: number;
}

function newShot(show: Show): Shot {
  show.shots += 1;
  return { moment: show.shots * 90, serial: 'EX-0001' };
}

const shownWhole = (workId: string): VisibleWork[] => [
  {
    work_id: workId,
    corners: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    visible_fraction: 1,
  },
];

/** Where the whole work lies in a picture made from it, as fractions of that picture. */
function placeIn({ window, turned }: CaseSpec, workId: string): VisibleWork[] {
  const [whole] = shownWhole(workId);
  // A quarter turn clockwise takes the work's top left corner to the picture's top right.
  if (turned) return [{ ...whole, corners: [...whole.corners.slice(1), whole.corners[0]] }];
  if (!window) return [whole];
  const { share, x, y } = window;
  const round = (value: number): number => Math.round(value * 10000) / 10000;
  const corners = whole.corners.map(
    ([u, v]): Point => [round((u - (1 - share) * x) / share), round((v - (1 - share) * y) / share)],
  );
  return [{ ...whole, corners, visible_fraction: round(share * share) }];
}

async function writeWork(writer: Writer, show: Show, work: Work): Promise<void> {
  const named = { title: work.title, number: show.nextNumber() };
  const shot = newShot(show);
  const shotId = `${work.id}-shot-1`;
  const baseName = fileName(show.scheme, named, '', 'jpg', false);
  const basePath = `${show.id}/${baseName}`;
  const common = { show_id: show.id, room_id: null };
  await writer.write(
    {
      ...common,
      path: basePath,
      kind: 'artwork',
      case_kind: work.synthetic ?? 'base',
      truth: { shot_id: shotId, work_id: work.id },
      expected: 'separate',
      version_group: shotId,
      note: '',
      visible_works: shownWhole(work.id),
    },
    work.frame,
    tagsFor(shot, 'keep', baseName),
  );

  const specs = work.synthetic
    ? [version(work.synthetic, '_web', { change: half, web: true })]
    : CASE_SETS[work.index % CASE_SETS.length];
  let shots = 1;
  for (const [at, spec] of specs.entries()) {
    const another = spec.relation === 'shot';
    const ownNamed = another
      ? { title: `${work.title} ${(shots += 1)}`, number: show.nextNumber() }
      : named;
    const name = fileName(
      show.scheme,
      ownNamed,
      spec.suffix,
      spec.extension ?? 'jpg',
      spec.web ?? false,
    );
    const ownShot = another ? `${work.id}-shot-${shots}` : shotId;
    const frame = spec.copy
      ? basePath
      : spec.change
        ? await spec.change(work.frame, `${work.id}:${spec.kind}:${at}`)
        : work.frame;
    await writer.write(
      {
        ...common,
        path: `${show.id}/${name}`,
        kind: spec.picture ?? 'artwork',
        case_kind: spec.kind,
        truth: { shot_id: ownShot, work_id: work.id },
        expected: spec.expected ?? 'separate',
        version_group: spec.relation === 'version' ? shotId : `${ownShot}:${spec.kind}`,
        note: spec.note ?? '',
        visible_works: placeIn(spec, work.id),
      },
      frame,
      // Versions keep their shot's clock; so does a second exposure that differs in another way.
      tagsFor(another && !spec.meta ? newShot(show) : shot, spec.meta ?? 'keep', baseName),
    );
  }

  // Two angles of the work on a wall: pictures of it, never versions of its reproduction.
  if (work.synthetic || work.index % CASE_SETS.length !== 2) return;
  const room = hangRoom([{ workId: work.id, frame: work.frame }], { gap: 220 });
  for (const [at, oblique] of [-0.45, 0.7].entries()) {
    const view: View = {
      name: 'artwork-view',
      from: 0,
      to: room.width,
      oblique,
      light: at === 0 ? 1 : 0.7,
      sculpture: false,
    };
    const { frame, visible } = renderView(room, view);
    const viewNamed = { title: `${work.title} view ${at + 1}`, number: show.nextNumber() };
    const viewShot = `${work.id}-view-${at + 1}`;
    await writer.write(
      {
        ...common,
        path: `${show.id}/${fileName(show.scheme, viewNamed, '', 'jpg', false)}`,
        kind: 'artwork-view',
        case_kind: 'view',
        truth: { shot_id: viewShot, work_id: work.id },
        expected: 'separate',
        version_group: viewShot,
        note: '',
        visible_works: visible,
      },
      frame,
      tagsFor(newShot(show), 'keep', ''),
    );
  }
}

async function writeRooms(writer: Writer, show: Show, index: number): Promise<void> {
  const hung = show.works.map((work) => ({ workId: work.id, frame: work.frame }));
  const main = hangRoom(hung, { sculpture: true });
  const sparse = hangRoom(hung.slice(0, 2), { gap: 1100, wall: [238, 237, 233] });
  const rooms: Array<[string, Room, View[]]> = [
    [`${show.id}-room-a`, main, viewsOf(main)],
    [
      `${show.id}-room-b`,
      sparse,
      [{ name: 'sparse', from: 0, to: sparse.width, oblique: 0, light: 1, sculpture: false }],
    ],
  ];
  let count = 0;
  for (const [roomId, room, views] of rooms) {
    for (const view of views) {
      count += 1;
      const { frame, visible } = renderView(room, view);
      const named = { title: `Show ${index + 1} view ${count}`, number: show.nextNumber() };
      const name = fileName(show.scheme, named, '', 'jpg', false);
      const shotId = `${roomId}-${view.name}`;
      const label: Omit<Draft, 'label_source'> = {
        path: `${show.id}/${name}`,
        show_id: show.id,
        room_id: roomId,
        kind: 'room-view',
        case_kind: `room-${view.name}`,
        truth: { shot_id: shotId, work_id: null },
        expected: 'separate',
        version_group: shotId,
        note: '',
        visible_works: visible,
      };
      const shot = newShot(show);
      await writer.write(label, frame, tagsFor(shot, 'keep', name));
      if (view.name !== 'wide') continue;
      // The one true version of a room view: the copy that gets sent.
      const copy = fileName(show.scheme, named, '_web', 'jpg', true);
      await writer.write(
        { ...label, path: `${show.id}/${copy}`, case_kind: 'room-web-copy' },
        await half(frame),
        tagsFor(shot, 'keep', name),
      );
    }
  }
}

/** Two shots numbered like an event series, and the file whose name shows the code is an event's. */
async function writeEventSeries(writer: Writer, show: Show, index: number): Promise<void> {
  const work = show.works[0];
  const files: Array<[string, Frame, string, ExpectedDecision]> = [];
  for (const at of [0, 1]) {
    const number = 1583 + index * 10 + at;
    const frame = await retake(work.frame, `${show.id}:series:${at}`);
    files.push([`QRS${number}.jpg`, frame, `${work.id}-series-${at}`, 'ask']);
  }
  files.push([
    `2031_09_16 Show QRS _XYZ${show.nextNumber()}.jpg`,
    flatWork(`${show.id}:series-evidence`, 400),
    `${show.id}-series-evidence`,
    'separate',
  ]);
  for (const [name, frame, shotId, expected] of files) {
    const own = expected === 'ask';
    await writer.write(
      {
        path: `${show.id}/${name}`,
        show_id: show.id,
        room_id: null,
        kind: 'artwork',
        case_kind: own ? 'event-series' : 'event-series-evidence',
        truth: { shot_id: shotId, work_id: own ? work.id : null },
        expected,
        version_group: shotId,
        note: '',
        visible_works: own ? shownWhole(work.id) : [],
      },
      frame,
      tagsFor(newShot(show), 'keep', name),
    );
  }
}

async function buildShows(
  sources: readonly Source[],
  options: Required<Pick<GenerateOptions, 'seed' | 'worksPerShow' | 'longSide'>>,
  writer: Writer,
  skipped: Skipped[],
): Promise<number> {
  const { seed, worksPerShow, longSide } = options;
  let used = 0;
  let workCount = 0;
  let number = 7000;
  for (let start = 0, index = 0; start < sources.length; start += worksPerShow, index += 1) {
    const id = `show-${String(index + 1).padStart(2, '0')}`;
    const works: Work[] = [];
    const addWork = (frame: Frame, synthetic: Work['synthetic']): void => {
      const workId = `w${String(workCount + 1).padStart(3, '0')}`;
      works.push({ id: workId, title: titleOf(workCount), frame, synthetic, index: used });
      workCount += 1;
    };
    for (const source of sources.slice(start, start + worksPerShow)) {
      try {
        addWork(await loadFrame(source.filePath, longSide), null);
        used += 1;
      } catch {
        skipped.push({ file: path.basename(source.filePath), reason: 'Could not be read' });
      }
    }
    if (works.length === 0) continue;
    const show: Show = {
      id,
      scheme: (['A', 'B', 'C', 'D'] as const)[index % 4],
      works,
      nextNumber: () => (number += 1),
      shots: index * 100,
    };
    const first = works[0].frame;
    addWork(flatWork(`${seed}:${id}:flat`, longSide), 'flat-minimal');
    addWork(interiorPainting(`${seed}:${id}:interior`, longSide), 'interior-painting');
    for (const work of works) await writeWork(writer, show, work);

    const sibling: Work = {
      id: `w${String((workCount += 1)).padStart(3, '0')}`,
      title: titleOf(workCount - 1),
      frame: seriesSibling(first, `${seed}:${id}:sibling`),
      synthetic: null,
      index: 0,
    };
    const siblingShot = `${sibling.id}-shot-1`;
    await writer.write(
      {
        path: `${id}/${fileName(show.scheme, { title: sibling.title, number: show.nextNumber() }, '', 'jpg', false)}`,
        show_id: id,
        room_id: null,
        kind: 'artwork',
        case_kind: 'series-lookalike',
        truth: { shot_id: siblingShot, work_id: sibling.id },
        expected: 'separate',
        version_group: siblingShot,
        note: '',
        visible_works: shownWhole(sibling.id),
      },
      sibling.frame,
      tagsFor(newShot(show), 'keep', ''),
    );

    await writeRooms(writer, show, index);
    if (show.scheme === 'D') await writeEventSeries(writer, show, index);
  }
  return used;
}

function addRealViews(
  views: readonly RealView[],
  drafted: ReadonlyMap<string, ViewLabel>,
  delivery: string,
  labels: Draft[],
): Map<string, Split> {
  const sides = new Map<string, Split>();
  views.forEach((view, at) => {
    const known = drafted.get(view.sha256);
    const show = known ? known.show_id : view.showId;
    const showId = `real-${show ?? String(at + 1).padStart(3, '0')}`;
    if (known) sides.set(showId, known.split);
    const name = `view-${String(at + 1).padStart(3, '0')}${path.extname(view.filePath).toLowerCase()}`;
    fs.mkdirSync(path.join(delivery, showId), { recursive: true });
    fs.copyFileSync(view.filePath, path.join(delivery, showId, name));
    const shotId = `${showId}-${name}`;
    labels.push({
      path: `${showId}/${name}`,
      show_id: showId,
      room_id: known ? known.room_id : view.roomId,
      kind: 'room-view',
      case_kind: 'real-view',
      label_source: 'real-manifest',
      truth: { shot_id: shotId, work_id: null },
      expected: 'separate',
      version_group: shotId,
      note: '',
      visible_works: known ? known.visible_works : view.works,
    });
  });
  return sides;
}

/** Empties an earlier dataset; any other folder with something in it is left alone. */
function prepareOutput(out: string): void {
  assertOutsideRepository(out);
  fs.mkdirSync(out, { recursive: true });
  if (fs.readdirSync(out).length > 0 && !fs.existsSync(path.join(out, MARKER))) {
    throw new Error(`${out} holds other files, so nothing was changed. Choose an empty folder.`);
  }
  fs.writeFileSync(path.join(out, MARKER), '');
  for (const name of OWN_OUTPUT) fs.rmSync(path.join(out, name), { recursive: true, force: true });
}

const README = `# Synthetic reference dataset

Generated by scripts/dataset/run.mjs. Do not commit or publish any of it.

- delivery/<show>/  one invented delivery per show
- labels.json, labels.csv  what each picture is (truth) and what grouping should say
- sources.jsonl  the manifest entry of every picture used, for attribution; keep it local

Originals are recorded as CC0 or public domain. Real installation views, if any, keep the licence
written in sources.jsonl (CC0, public domain, CC BY or CC BY-SA); attribution and share-alike apply.

A real view is used only when its manifest entry has: a file name or SHA-256, "license",
"artist_death_year" (1956 or earlier, a list for several artists) and
"recognisable_visitors": false. Optional: "show_id", "room_id", "works".

${SYNTHETIC_LIMITS}
`;

function countByType(sources: readonly Source[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { entry } of sources) {
    const value = entry.artwork_type ?? entry.type;
    const type = typeof value === 'string' && value.trim() ? value.trim() : 'unrecorded';
    counts[type] = (counts[type] ?? 0) + 1;
  }
  return counts;
}

export async function generateDataset(
  options: GenerateOptions,
): Promise<{ labels: Label[]; coverage: Coverage }> {
  const { seed = 'teka-1', worksPerShow = 6, longSide = 1400, out } = options;
  const originals = readOriginals(options.originals, options.manifest);
  if (originals.sources.length === 0) {
    throw new Error(`No usable original in ${options.originals}. Nothing was changed.`);
  }
  const views = readRealViews(options.views, options.viewsManifest);
  const skipped = [...originals.skipped, ...views.skipped];
  // Checked before anything is cleared: a view added since the labels were drafted needs one first.
  const drafted = new Map(
    (options.viewLabels ? readViewLabels(options.viewLabels) : []).map((l) => [l.sha256, l]),
  );
  if (drafted.size > 0 && views.views.some((view) => !drafted.has(view.sha256))) {
    throw new Error('A view has no label yet. Run the labels step again. Nothing was changed.');
  }
  prepareOutput(out);
  const delivery = path.join(out, 'delivery');

  const exiftool = new ExifTool({ taskTimeoutMillis: 60000 });
  const writer = writerFor(delivery, exiftool);
  let used: number;
  try {
    used = await buildShows(originals.sources, { seed, worksPerShow, longSide }, writer, skipped);
  } finally {
    await exiftool.end();
  }
  const draftedSides = addRealViews(views.views, drafted, delivery, writer.labels);

  // Synthetic and real shows are split apart, so each side of the split has synthetic shows.
  const showsFrom = (source: Label['label_source']): string[] => [
    ...new Set(writer.labels.filter((l) => l.label_source === source).map((l) => l.show_id)),
  ];
  const split = new Map([
    ...splitShows(showsFrom('synthetic'), seed),
    ...splitShows(showsFrom('real-manifest'), seed),
  ]);
  // The labels file keeps views of one show or work together, so its sides win.
  for (const [showId, side] of draftedSides) split.set(showId, side);
  const groupSize = new Map<string, number>();
  for (const { version_group: group } of writer.labels) {
    groupSize.set(group, (groupSize.get(group) ?? 0) + 1);
  }
  const labels = writer.labels.map(({ expected, ...label }): Label => ({
    ...label,
    split: split.get(label.show_id) ?? 'train',
    expected_decision: (groupSize.get(label.version_group) ?? 0) > 1 ? 'join' : expected,
  }));

  const coverage: Coverage = {
    originals_found: originals.sources.length + originals.skipped.length,
    originals_used: used,
    real_views_used: views.views.length,
    originals_by_type: countByType(originals.sources),
    generated_room_views: labels.filter(
      (l) => l.kind === 'room-view' && l.label_source === 'synthetic',
    ).length,
    skipped,
  };
  const json = { seed, limits: SYNTHETIC_LIMITS, coverage, labels };
  fs.writeFileSync(path.join(out, 'labels.json'), `${JSON.stringify(json, null, 1)}\n`);
  fs.writeFileSync(path.join(out, 'labels.csv'), labelsToCsv(labels));
  fs.writeFileSync(
    path.join(out, 'sources.jsonl'),
    [...originals.sources, ...views.views]
      .map(({ sha256, entry }) => `${JSON.stringify({ sha256, entry })}\n`)
      .join(''),
  );
  const counts = Object.entries(coverage.originals_by_type)
    .map(([type, count]) => `- ${type}: ${count}`)
    .join('\n');
  fs.writeFileSync(path.join(out, 'README.md'), `${README}\n## Originals by type\n\n${counts}\n`);
  return { labels, coverage };
}

export async function main(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: { ref: { type: 'string' }, out: { type: 'string' }, seed: { type: 'string' } },
  });
  const ref = values.ref ?? path.join(os.homedir(), 'teka-ref');
  const { labels, coverage } = await generateDataset({
    originals: path.join(ref, 'originals'),
    manifest: findManifest(ref),
    views: path.join(ref, 'views'),
    viewsManifest: path.join(ref, 'views-manifest.jsonl'),
    viewLabels: path.join(ref, 'views-labels.json'),
    out: values.out ?? path.join(ref, 'generated'),
    seed: values.seed,
  });
  console.log(
    `${labels.length} pictures written. Originals used: ${coverage.originals_used} of ` +
      `${coverage.originals_found}. Real views: ${coverage.real_views_used}. ` +
      `Left out: ${coverage.skipped.length} (also listed in labels.json).`,
  );
  console.log(
    `Generated room pictures: ${coverage.generated_room_views}. Originals by type: ` +
      `${Object.entries(coverage.originals_by_type)
        .map(([type, count]) => `${type} ${count}`)
        .join(', ')}.`,
  );
  for (const { file, reason } of coverage.skipped) console.log(`  ${file}: ${reason}`);
}
