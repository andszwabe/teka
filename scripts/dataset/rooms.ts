import { fill, type Frame } from './images';
import type { Point, VisibleWork } from './labels';

/**
 * Synthetic installation rooms. Works hang on a flat wall; a camera view is the perspective map of a
 * window of that wall into the picture, so the corners of every work are exact.
 */

export interface Hung {
  workId: string;
  frame: Frame;
  /** Place on the wall, in wall units. The floor starts at `FLOOR`. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Room {
  works: Hung[];
  width: number;
  wall: number[];
  /** Where along the wall a sculpture stands, or null. */
  sculptureAt: number | null;
}

export interface View {
  name: string;
  /** The part of the wall the camera faces, in wall units. */
  from: number;
  to: number;
  /** 0 faces the wall; towards ±1 one side of the picture recedes. */
  oblique: number;
  /** 1 is a lit room. */
  light: number;
  sculpture: boolean;
}

export const FLOOR = 1500;
const WALL_HEIGHT = 2000;
const GAP = 260;

export function hangRoom(
  works: ReadonlyArray<{ workId: string; frame: Frame }>,
  options: { gap?: number; wall?: number[]; sculpture?: boolean } = {},
): Room {
  const gap = options.gap ?? GAP;
  let x = gap;
  const hung = works.map(({ workId, frame }, at): Hung => {
    const height = Math.min(900, Math.round(650 * (frame.height / frame.width) ** 0.5) + (at % 3) * 60);
    const width = Math.round((height * frame.width) / frame.height);
    const place = { workId, frame, x, y: 750 - Math.round(height / 2), width, height };
    x += width + gap;
    return place;
  });
  // The sculpture stands just in front of the last work and hides part of it.
  const last = hung[hung.length - 1];
  return {
    works: hung,
    width: x,
    wall: options.wall ?? [226, 224, 219],
    sculptureAt: options.sculpture && last ? last.x + Math.round(last.width * 0.15) : null,
  };
}

/** The nine numbers mapping the four `from` points onto the four `to` points. */
export function homography(from: readonly Point[], to: readonly Point[]): number[] {
  const rows: number[][] = [];
  from.forEach(([x, y], at) => {
    const [u, v] = to[at];
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    rows.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  });
  for (let column = 0; column < 8; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < 8; row += 1) {
      if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row;
    }
    [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
    for (let row = 0; row < 8; row += 1) {
      if (row === column) continue;
      const factor = rows[row][column] / rows[column][column];
      for (let k = column; k < 9; k += 1) rows[row][k] -= factor * rows[column][k];
    }
  }
  return [...rows.map((row, at) => row[8] / row[at]), 1];
}

export function project(h: readonly number[], x: number, y: number): Point {
  const scale = h[6] * x + h[7] * y + h[8];
  return [(h[0] * x + h[1] * y + h[2]) / scale, (h[3] * x + h[4] * y + h[5]) / scale];
}

function polygonArea(points: readonly Point[]): number {
  let twice = 0;
  points.forEach(([x, y], at) => {
    const [nextX, nextY] = points[(at + 1) % points.length];
    twice += x * nextY - nextX * y;
  });
  return Math.abs(twice) / 2;
}

const round = (value: number): number => Math.round(value * 10000) / 10000;

export function renderView(
  room: Room,
  view: View,
  size: { width: number; height: number } = { width: 1200, height: 800 },
): { frame: Frame; visible: VisibleWork[] } {
  const { width, height } = size;
  const span = view.to - view.from;
  const windowHeight = (span * height) / width;
  const top = Math.min(750 - windowHeight / 2, WALL_HEIGHT - windowHeight);
  const window: Point[] = [
    [view.from, top],
    [view.to, top],
    [view.to, top + windowHeight],
    [view.from, top + windowHeight],
  ];
  const right = view.oblique > 0 ? view.oblique * 0.22 * height : 0;
  const left = view.oblique < 0 ? -view.oblique * 0.22 * height : 0;
  const picture: Point[] = [
    [0, left],
    [width, right],
    [width, height - right],
    [0, height - left],
  ];
  const toPicture = homography(window, picture);
  const toWall = homography(picture, window);

  const frame: Frame = { data: Buffer.alloc(width * height * 3), width, height };
  /** Which work each pixel shows; -1 for none. */
  const owner = new Int16Array(width * height).fill(-1);
  for (let py = 0; py < height; py += 1) {
    for (let px = 0; px < width; px += 1) {
      const [x, y] = project(toWall, px + 0.5, py + 0.5);
      const at = py * width + px;
      let colour: ArrayLike<number> = y > FLOOR ? [120, 104, 88] : room.wall;
      let shade = y > FLOOR ? 1 : 1 - Math.max(0, y) / 12000;
      for (let index = 0; index < room.works.length; index += 1) {
        const work = room.works[index];
        const u = (x - work.x) / work.width;
        const v = (y - work.y) / work.height;
        if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
        const source = work.frame;
        const from =
          (Math.floor(v * source.height) * source.width + Math.floor(u * source.width)) * 3;
        colour = [source.data[from], source.data[from + 1], source.data[from + 2]];
        shade = 1;
        owner[at] = index;
        break;
      }
      for (let c = 0; c < 3; c += 1) {
        frame.data[at * 3 + c] = Math.round(colour[c] * shade * view.light);
      }
    }
  }

  const visible: VisibleWork[] = [];
  let sculpture: { left: number; top: number; width: number; height: number } | null = null;
  if (view.sculpture && room.sculptureAt !== null) {
    const [px, py] = project(toPicture, room.sculptureAt, 950);
    const unit = width / span;
    sculpture = { left: px - 120 * unit, top: py - 260 * unit, width: 240 * unit, height: 900 * unit };
    const dim = (colour: number[]): number[] => colour.map((c) => Math.round(c * view.light));
    fill(frame, { ...sculpture, height: 420 * unit }, dim([86, 70, 60]));
    const plinth = { ...sculpture, top: sculpture.top + 420 * unit, height: 480 * unit };
    fill(frame, plinth, dim([196, 192, 186]));
    for (let y = Math.max(0, Math.round(sculpture.top)); y < height; y += 1) {
      if (y >= Math.round(sculpture.top + sculpture.height)) break;
      const start = Math.max(0, Math.round(sculpture.left));
      const end = Math.min(width, Math.round(sculpture.left + sculpture.width));
      if (end > start) owner.fill(-1, y * width + start, y * width + end);
    }
  }

  const pixels = new Array<number>(room.works.length).fill(0);
  for (const index of owner) if (index >= 0) pixels[index] += 1;
  const normalise = (points: Point[]): Point[] =>
    points.map(([x, y]) => [round(x / width), round(y / height)]);
  room.works.forEach((work, index) => {
    const corners: Point[] = (
      [
        [work.x, work.y],
        [work.x + work.width, work.y],
        [work.x + work.width, work.y + work.height],
        [work.x, work.y + work.height],
      ] as Point[]
    ).map(([x, y]) => project(toPicture, x, y));
    const share = Math.min(1, pixels[index] / polygonArea(corners));
    if (share < 0.02) return;
    visible.push({
      work_id: work.workId,
      corners: normalise(corners),
      visible_fraction: round(share),
    });
  });
  if (sculpture) {
    const { left: x, top: y, width: w, height: h } = sculpture;
    const corners: Point[] = [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ];
    const inside =
      Math.max(0, Math.min(width, x + w) - Math.max(0, x)) *
      Math.max(0, Math.min(height, y + h) - Math.max(0, y));
    if (inside > 0) {
      visible.push({
        work_id: 'unknown',
        corners: normalise(corners),
        visible_fraction: round(inside / (w * h)),
      });
    }
  }
  return { frame, visible };
}

const around = (works: readonly Hung[], margin: number): { from: number; to: number } => ({
  from: works[0].x - margin,
  to: works[works.length - 1].x + works[works.length - 1].width + margin,
});

/** The camera positions taken in a room with works. */
export function viewsOf(room: Room): View[] {
  const { works } = room;
  const front = { oblique: 0, light: 1, sculpture: true };
  const whole = { from: 0, to: room.width };
  const near = works.slice(0, Math.min(3, works.length));
  const far = works.slice(-Math.min(5, works.length));
  return [
    { ...front, ...whole, name: 'wide' },
    { ...front, ...around(near, 90), name: 'close-left' },
    { ...front, ...around(far, 60), name: 'close-right' },
    { ...front, ...whole, name: 'oblique', oblique: 0.8 },
    { ...front, ...whole, name: 'dark', light: 0.35 },
    { ...front, ...around(works.slice(-2), 200), name: 'sculpture', oblique: -0.5 },
  ];
}
