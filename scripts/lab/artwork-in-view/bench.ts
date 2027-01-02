/**
 * A stand-in dataset drawn entirely by code, for when the reference delivery is not at hand. It has
 * the same layout and labels as scripts/dataset writes. Its works are far easier to tell apart than
 * real ones, so its numbers are an upper bound and no evidence about real photographs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { flatWork, seriesSibling, toFrame, toSharp, type Frame } from '../../dataset/images';
import { randomFrom, type Label, type VisibleWork } from '../../dataset/labels';
import { hangRoom, renderView, viewsOf, type View } from '../../dataset/rooms';
import { checkReportDir } from './evaluate';

/** Many overlapping patches and strokes of all sizes: a busy abstract picture. */
export async function paintedWork(key: string, longSide: number): Promise<Frame> {
  const random = randomFrom(key);
  const width = longSide;
  const height = Math.round(longSide * (0.65 + random() * 0.55));
  const colour = (): string =>
    `hsl(${Math.round(random() * 360)},${Math.round(20 + random() * 60)}%,${Math.round(15 + random() * 70)}%)`;
  const marks = Array.from({ length: 260 }, (_, at) => {
    const size = width * (at < 12 ? 0.15 + random() * 0.3 : 0.008 + random() * 0.07);
    const x = random() * width;
    const y = random() * height;
    const turn = Math.round(random() * 180);
    return at % 3 === 0
      ? `<ellipse cx="${x}" cy="${y}" rx="${size / 2}" ry="${size / 3}" fill="${colour()}" transform="rotate(${turn} ${x} ${y})"/>`
      : `<rect x="${x}" y="${y}" width="${size}" height="${size * (0.2 + random())}" fill="${colour()}" transform="rotate(${turn} ${x} ${y})"/>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${colour()}"/>${marks}</svg>`;
  return toFrame(sharp(Buffer.from(svg)));
}

/** A soft bright reflection across the middle of one work. */
export function addGlare(frame: Frame, visible: VisibleWork): void {
  const xs = visible.corners.map(([x]) => x * frame.width);
  const ys = visible.corners.map(([, y]) => y * frame.height);
  const centreX = (Math.min(...xs) + Math.max(...xs)) / 2;
  const centreY = (Math.min(...ys) + Math.max(...ys)) / 2;
  const radius = (Math.max(...xs) - Math.min(...xs)) * 0.35;
  for (let y = 0; y < frame.height; y += 1) {
    for (let x = 0; x < frame.width; x += 1) {
      const near = 1 - Math.hypot(x - centreX, y - centreY) / radius;
      if (near <= 0) continue;
      const lift = Math.min(1, near * 1.8);
      const at = (y * frame.width + x) * 3;
      for (let c = 0; c < 3; c += 1) frame.data[at + c] += (255 - frame.data[at + c]) * lift;
    }
  }
}

export interface BenchOptions {
  out: string;
  shows: number;
  worksPerShow: number;
  viewWidth: number;
  workEdge?: number;
  seed?: string;
}

const WHOLE: VisibleWork['corners'] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

export async function buildBench(options: BenchOptions): Promise<Label[]> {
  const { out, shows, worksPerShow, viewWidth, workEdge = 1400, seed = 'bench-1' } = options;
  const labels: Label[] = [];
  const save = async (label: Label, frame: Frame, camera: boolean): Promise<void> => {
    const target = path.join(out, 'delivery', label.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const image = toSharp(frame);
    // A camera softens and compresses; a reproduction does not get this.
    await (camera ? image.blur(0.7).jpeg({ quality: 85 }) : image.jpeg({ quality: 92 })).toFile(
      target,
    );
    labels.push(label);
  };
  const common = { split: 'train', label_source: 'synthetic', expected_decision: 'separate' } as const;

  for (let show = 0; show < shows; show += 1) {
    const showId = `show-${String(show + 1).padStart(2, '0')}`;
    const works: Array<{ workId: string; frame: Frame }> = [];
    for (let at = 0; at < worksPerShow; at += 1) {
      const workId = `${showId}-w${at + 1}`;
      // In every show one flat work and one pair of the same series; the rest are busy pictures.
      const flat = at === 1;
      const frame = flat
        ? flatWork(`${seed}:${workId}`, workEdge)
        : at === 3
          ? seriesSibling(works[2].frame, `${seed}:${workId}`)
          : await paintedWork(`${seed}:${workId}`, workEdge);
      works.push({ workId, frame });
      await save(
        {
          ...common,
          path: `${showId}/work-${at + 1}.jpg`,
          show_id: showId,
          room_id: null,
          kind: 'artwork',
          case_kind: flat ? 'flat-minimal' : 'base',
          truth: { shot_id: workId, work_id: workId },
          version_group: workId,
          note: '',
          visible_works: [{ work_id: workId, corners: WHOLE, visible_fraction: 1 }],
        },
        frame,
        false,
      );
    }
    const room = hangRoom(works, { sculpture: true });
    const views: Array<View & { glare?: boolean }> = [
      ...viewsOf(room),
      { name: 'glare', from: 0, to: room.width, oblique: 0.3, light: 1, sculpture: false, glare: true },
    ];
    for (const view of views) {
      const size = { width: viewWidth, height: Math.round((viewWidth * 2) / 3) };
      const { frame, visible } = renderView(room, view, size);
      if (view.glare) for (const work of visible) addGlare(frame, work);
      const id = `${showId}-${view.name}`;
      await save(
        {
          ...common,
          path: `${showId}/view-${view.name}.jpg`,
          show_id: showId,
          room_id: `${showId}-room`,
          kind: 'room-view',
          case_kind: `room-${view.name}`,
          truth: { shot_id: id, work_id: null },
          version_group: id,
          note: '',
          visible_works: visible,
        },
        frame,
        true,
      );
    }
  }
  fs.writeFileSync(path.join(out, 'labels.json'), `${JSON.stringify({ labels }, null, 1)}\n`);
  return labels;
}

export async function main(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: 'string' },
      shows: { type: 'string', default: '8' },
      works: { type: 'string', default: '7' },
      'view-width': { type: 'string', default: '3000' },
      seed: { type: 'string' },
    },
  });
  if (!values.out) throw new Error('Say where to write with --out.');
  const out = checkReportDir(values.out);
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) {
    throw new Error(`${out} is not empty, so nothing was changed.`);
  }
  const labels = await buildBench({
    out,
    shows: Number(values.shows),
    worksPerShow: Number(values.works),
    viewWidth: Number(values['view-width']),
    seed: values.seed,
  });
  console.log(`${labels.length} drawn pictures written to ${out}.`);
}
