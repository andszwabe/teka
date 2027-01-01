import type { ShotSuggestionLabel } from '../../shared/import-session';
import { runWithRasterFallback } from '../imaging/decode';
import {
  extractBaseStemNfc,
  looksLikeArtworkName,
  looksLikeExhibitionViewName,
} from '../naming/patterns';

/**
 * A local, rule-based guess at what a photo shows: one artwork, an exhibition view, or "not sure".
 * It measures a small copy of the picture (wall, floor, separate pictures, one dominant object, room
 * lines) and adds what the file name says. It reads one file and writes nothing. It never suggests
 * rejecting a photo, and anything ambiguous is `unclassified`.
 *
 * A white wall alone decides nothing: a single painting photographed on a wall has one too.
 */

const WORKING_SIZE = 384;
const MAX_TILT_DEGREES = 10;
/** Neighbouring wall pixels may differ this much (0–255): light falls off slowly, edges do not. */
const WALL_STEP = 6;
/** How far the wall may drift from its typical colour across the whole picture. */
const WALL_DRIFT = 48;
const DOMINANT_FILL = 0.25;

export interface PictureCues {
  /** Share of the picture that is one smooth surface reaching the top or the upper sides. */
  wallArea: number;
  /** The surface is as light and as neutral as a gallery wall, and not a blank page. */
  galleryWall: boolean;
  floor: boolean;
  /** Separate objects with wall all around them. */
  objects: number;
  /** Those of them that are roughly rectangular, as pictures on a wall are. */
  pictures: number;
  /** The objects are two to four matching panels hung close together: one work or several, unclear. */
  closePanels: boolean;
  /** Share of the picture the largest object's outline covers. */
  largestFill: number;
  /** The largest object is centred: its left and right, and its top and bottom, margins match. */
  evenMargin: boolean;
  /** A wall corner or a ceiling edge. */
  roomLines: boolean;
}

export interface NameCues {
  artwork: boolean;
  view: boolean;
  /** Only the folder looks like an event; weak, because artwork photos sit in such folders too. */
  eventFolder: boolean;
}

export interface PreclassifyResult {
  classification: ShotSuggestionLabel;
  /** Plain words for the artist, written to follow "Suggested: Artwork — ". */
  reason: string;
  scores?: { artwork: number; view: number };
  cues?: PictureCues;
}

export interface PreclassifyInput {
  fsPath: string;
  /** The delivered file name; its words are supporting evidence only. */
  fileName: string;
  /** The name of the folder the file was delivered in; blank when there is none. */
  folderName?: string;
}

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  return values[values.length >> 1] ?? 0;
}

/** Marks the wall: flooded from the top and upper sides, over smooth steps, near one colour. */
function findWall(rgb: Uint8Array, width: number, height: number) {
  const total = width * height;
  const wall = new Uint8Array(total);
  const step = (a: number, b: number): number =>
    Math.max(
      Math.abs(rgb[a * 3] - rgb[b * 3]),
      Math.abs(rgb[a * 3 + 1] - rgb[b * 3 + 1]),
      Math.abs(rgb[a * 3 + 2] - rgb[b * 3 + 2]),
    );

  const seeds: number[] = [];
  const band = Math.max(2, Math.round(Math.min(width, height) * 0.03));
  for (let y = 0; y < Math.floor(height * 0.5); y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (y >= band && x >= band && x < width - band) continue;
      const at = y * width + x;
      const right = x + 1 < width ? at + 1 : at - 1;
      if (step(at, right) <= WALL_STEP && step(at, at + width) <= WALL_STEP) seeds.push(at);
    }
  }
  const colour = [0, 1, 2].map((channel) => median(seeds.map((at) => rgb[at * 3 + channel])));
  const nearWallColour = (at: number): boolean =>
    Math.abs(rgb[at * 3] - colour[0]) <= WALL_DRIFT &&
    Math.abs(rgb[at * 3 + 1] - colour[1]) <= WALL_DRIFT &&
    Math.abs(rgb[at * 3 + 2] - colour[2]) <= WALL_DRIFT;

  const queue = new Int32Array(total);
  let tail = 0;
  const reach = (at: number): void => {
    if (wall[at] || !nearWallColour(at)) return;
    wall[at] = 1;
    queue[tail++] = at;
  };
  for (const at of seeds) reach(at);
  for (let head = 0; head < tail; head += 1) {
    const at = queue[head];
    const x = at % width;
    if (x > 0 && step(at, at - 1) <= WALL_STEP) reach(at - 1);
    if (x < width - 1 && step(at, at + 1) <= WALL_STEP) reach(at + 1);
    if (at >= width && step(at, at - width) <= WALL_STEP) reach(at - width);
    if (at < total - width && step(at, at + width) <= WALL_STEP) reach(at + width);
  }
  return { wall, area: tail / total, colour };
}

/**
 * The floor: everything below one nearly level line in the lower part, reaching both bottom corners
 * and clearly unlike the wall. Returns the line's height per column, or null.
 */
function findFloor(
  rgb: Uint8Array,
  wall: Uint8Array,
  width: number,
  height: number,
  wallColour: readonly number[],
): Float32Array | null {
  const boundary = new Int32Array(width);
  for (let x = 0; x < width; x += 1) {
    let y = height - 1;
    while (y >= 0 && !wall[y * width + x]) y -= 1;
    boundary[x] = y + 1;
  }
  const corner = Math.max(2, Math.round(width * 0.03));
  for (let x = 0; x < corner; x += 1) {
    if (boundary[x] >= height || boundary[width - 1 - x] >= height) return null;
  }

  const tolerance = Math.max(2, height * 0.02);
  let best = { count: 0, slope: 0, offset: 0 };
  for (let degrees = -MAX_TILT_DEGREES; degrees <= MAX_TILT_DEGREES; degrees += 1) {
    const slope = Math.tan((degrees * Math.PI) / 180);
    const offsets = Array.from(boundary, (y, x) => y - slope * (x - width / 2)).sort(
      (a, b) => a - b,
    );
    for (let from = 0, to = 0; to < offsets.length; to += 1) {
      while (offsets[to] - offsets[from] > tolerance) from += 1;
      const count = to - from + 1;
      // On a tie the flatter line wins, so the answer does not depend on the order of the slopes.
      if (
        count > best.count ||
        (count === best.count && Math.abs(slope) < Math.abs(best.slope))
      ) {
        best = { count, slope, offset: (offsets[to] + offsets[from]) / 2 };
      }
    }
  }
  if (best.count < width * 0.5) return null;
  if (best.offset < height * 0.55 || best.offset > height * 0.96) return null;

  const line = new Float32Array(width);
  const sum = [0, 0, 0];
  let lumaSum = 0;
  let lumaSquares = 0;
  let count = 0;
  for (let x = 0; x < width; x += 1) {
    line[x] = best.offset + best.slope * (x - width / 2);
    for (let y = Math.max(0, Math.ceil(line[x]) + 2); y < height; y += 1) {
      const at = (y * width + x) * 3;
      const luma = (rgb[at] + rgb[at + 1] + rgb[at + 2]) / 3;
      for (let channel = 0; channel < 3; channel += 1) sum[channel] += rgb[at + channel];
      lumaSum += luma;
      lumaSquares += luma * luma;
      count += 1;
    }
  }
  if (count === 0) return null;
  const contrast = Math.max(...sum.map((value, i) => Math.abs(value / count - wallColour[i])));
  const texture = Math.sqrt(Math.max(0, lumaSquares / count - (lumaSum / count) ** 2));
  return contrast >= 18 || texture >= 12 ? line : null;
}

interface WallObject {
  left: number;
  top: number;
  width: number;
  height: number;
  /** How much of its outline the object fills: 1 for an upright rectangle. */
  solidity: number;
}

/** Areas with wall all around them. Anything cut by the picture's edge or standing on the floor is out. */
function findObjects(
  wall: Uint8Array,
  width: number,
  height: number,
  floor: Float32Array | null,
): WallObject[] {
  const total = width * height;
  const seen = new Uint8Array(wall);
  const queue = new Int32Array(total);
  const objects: WallObject[] = [];
  for (let start = 0; start < total; start += 1) {
    if (seen[start]) continue;
    seen[start] = 1;
    queue[0] = start;
    let tail = 1;
    let left = width;
    let right = 0;
    let top = height;
    let bottom = 0;
    let enclosed = true;
    for (let head = 0; head < tail; head += 1) {
      const at = queue[head];
      const x = at % width;
      const y = (at - x) / width;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) enclosed = false;
      if (floor && y >= floor[x] - 2) enclosed = false;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const next = ny * width + nx;
          if (seen[next]) continue;
          seen[next] = 1;
          queue[tail++] = next;
        }
      }
    }
    const boxWidth = right - left + 1;
    const boxHeight = bottom - top + 1;
    if (!enclosed || tail < total * 0.005) continue;
    if (boxWidth < width * 0.03 || boxHeight < height * 0.03) continue;
    objects.push({
      left,
      top,
      width: boxWidth,
      height: boxHeight,
      solidity: tail / (boxWidth * boxHeight),
    });
  }
  return objects;
}

/** Two to four matching objects in one row with hardly any wall between them. */
function areClosePanels(objects: readonly WallObject[]): boolean {
  if (objects.length < 2 || objects.length > 4) return false;
  const row = [...objects].sort((a, b) => a.left - b.left);
  const [first] = row;
  return row.every((panel, i) => {
    if (i === 0) return true;
    const previous = row[i - 1];
    return (
      Math.abs(panel.top - first.top) <= first.height * 0.1 &&
      Math.abs(panel.height - first.height) <= first.height * 0.1 &&
      Math.abs(panel.width - first.width) <= first.width * 0.2 &&
      panel.left - (previous.left + previous.width) <= first.width * 0.15
    );
  });
}

/** A long straight step in the wall's brightness: a corner (upright) or a ceiling edge (level). */
function hasRoomLines(
  rgb: Uint8Array,
  wall: Uint8Array,
  width: number,
  height: number,
): boolean {
  const reach = 3;
  const stepsAlong = (
    at: (i: number) => number,
    offset: number,
    length: number,
    needed: number,
  ): boolean => {
    let count = 0;
    let sum = 0;
    for (let i = 0; i < length; i += 1) {
      const before = at(i) - offset;
      const after = at(i) + offset;
      if (!wall[before] || !wall[after]) continue;
      count += 1;
      for (let channel = 0; channel < 3; channel += 1) {
        sum += rgb[after * 3 + channel] - rgb[before * 3 + channel];
      }
    }
    return count >= needed && Math.abs(sum / (count * 3)) >= 5;
  };
  for (let x = reach; x < width - reach; x += 1) {
    if (stepsAlong((y) => y * width + x, reach, height, height * 0.35)) return true;
  }
  for (let y = reach; y < height * 0.3; y += 1) {
    if (stepsAlong((x) => y * width + x, reach * width, width, width * 0.5)) return true;
  }
  return false;
}

/** Measures 8-bit RGB pixels. Pure: the same pixels always give the same cues. */
export function measurePicture(rgb: Uint8Array, width: number, height: number): PictureCues {
  const { wall, area, colour } = findWall(rgb, width, height);
  const floor = findFloor(rgb, wall, width, height, colour);
  const objects = findObjects(wall, width, height, floor);

  const brightness = (colour[0] + colour[1] + colour[2]) / 3;
  const tint = Math.max(...colour) - Math.min(...colour);
  const largest = objects.reduce<WallObject | null>(
    (best, entry) =>
      !best || entry.width * entry.height > best.width * best.height ? entry : best,
    null,
  );
  let evenMargin = false;
  if (largest && largest.solidity >= 0.6) {
    const right = width - largest.left - largest.width;
    const bottom = height - largest.top - largest.height;
    evenMargin =
      Math.abs(largest.left - right) <= width * 0.1 &&
      Math.abs(largest.top - bottom) <= height * 0.14 &&
      Math.min(largest.left, right, largest.top, bottom) >= 2;
  }

  return {
    wallArea: area,
    galleryWall: area >= 0.25 && brightness >= 165 && brightness < 252 && tint <= 32,
    floor: floor !== null,
    objects: objects.length,
    pictures: objects.filter((entry) => entry.solidity >= 0.75).length,
    closePanels: areClosePanels(objects),
    largestFill: largest ? (largest.width * largest.height) / (width * height) : 0,
    evenMargin,
    roomLines: hasRoomLines(rgb, wall, width, height),
  };
}

export function readNameCues(fileName: string, folderName = ''): NameCues {
  const { baseStemNfc } = extractBaseStemNfc(fileName);
  return {
    artwork: looksLikeArtworkName(baseStemNfc, folderName),
    view: looksLikeExhibitionViewName(baseStemNfc, ''),
    eventFolder: looksLikeExhibitionViewName('', folderName),
  };
}

/** Weighs the cues. A label needs a clear lead; a picture and a name that disagree give none. */
export function scoreCues(cues: PictureCues | null, name: NameCues): PreclassifyResult {
  const several = cues !== null && cues.objects >= 2 && !cues.closePanels;
  const dominant = cues !== null && cues.largestFill >= DOMINANT_FILL;
  const scores = {
    view:
      (cues?.floor ? 3 : 0) +
      (several ? 2 : 0) +
      (cues && cues.objects > 0 && cues.largestFill < 0.2 ? 1 : 0) +
      (cues?.roomLines ? 1 : 0) +
      (name.view ? 3 : 0) +
      (name.eventFolder ? 1 : 0),
    artwork:
      (dominant ? 3 : 0) +
      (dominant && cues.evenMargin ? 2 : 0) +
      (dominant && !cues.floor ? 1 : 0) +
      (dominant && cues.objects === 1 ? 1 : 0) +
      (name.artwork ? 5 : 0),
  };
  const result = (classification: ShotSuggestionLabel, reason: string): PreclassifyResult => ({
    classification,
    reason,
    scores,
    ...(cues ? { cues } : {}),
  });

  // What the picture must show when the name says nothing. A painting of a room has a painted wall and
  // floor as well, so a view also needs a light, neutral wall and separate rectangular pictures on it.
  const showsView =
    cues !== null &&
    cues.galleryWall &&
    !cues.closePanels &&
    ((cues.floor && cues.pictures >= 2) || (cues.roomLines && cues.pictures >= 3));
  const roomCue = cues !== null && (cues.floor || several || cues.roomLines);
  const showsArtwork = dominant && cues.evenMargin && cues.objects === 1;

  if (
    scores.view >= 4 &&
    scores.view - scores.artwork >= 3 &&
    !dominant &&
    !name.artwork &&
    (showsView || (name.view && roomCue))
  ) {
    if (showsView) {
      return result(
        'view',
        cues.floor ? 'a floor and several pictures on the wall' : 'several pictures in a room',
      );
    }
    return result('view', 'the file name says so, and the picture looks like a room');
  }
  if (
    scores.artwork >= 5 &&
    scores.artwork - scores.view >= 3 &&
    !name.view &&
    (showsArtwork || name.artwork)
  ) {
    return result(
      'artwork',
      showsArtwork ? 'one work with an even border around it' : 'the name looks like an artwork name',
    );
  }
  return result('unclassified', 'the picture does not show clearly which it is');
}

/** Suggests what one photo shows. A file that cannot be read is `unclassified`, never an error. */
export async function preclassifyImage(input: PreclassifyInput): Promise<PreclassifyResult> {
  try {
    const { data, info } = await runWithRasterFallback(
      input.fsPath,
      { failOn: 'none', sequentialRead: true, limitInputPixels: false },
      (image) =>
        image
          .rotate()
          .resize(WORKING_SIZE, WORKING_SIZE, { fit: 'inside' })
          .flatten({ background: '#ffffff' })
          .toColourspace('srgb')
          .raw()
          .toBuffer({ resolveWithObject: true }),
    );
    // A strip a few pixels wide has no wall or floor to measure.
    const measurable = info.channels === 3 && info.width >= 32 && info.height >= 32;
    return scoreCues(
      measurable ? measurePicture(data, info.width, info.height) : null,
      readNameCues(input.fileName, input.folderName),
    );
  } catch {
    return { classification: 'unclassified', reason: 'this picture could not be opened' };
  }
}
