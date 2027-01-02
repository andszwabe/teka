/**
 * Puts the text runs of each page together: runs into lines, lines into blocks, blocks into columns.
 * Then says what each block is by comparing it with the rest of the same document.
 */
import type {
  BlockRole,
  Box,
  PageLayout,
  PageReading,
  PageType,
  TextBlock,
  TextLine,
  TextRun,
} from '../../../shared/pdf-layout';
import {
  BARE_NUMBER,
  CAPTION_YEAR,
  CREDIT,
  DIMENSIONS,
  FIGURE_PREFIX,
  looksLikeName,
  MEDIUM,
  YEAR,
} from './words';

export const union = (a: Box, b: Box): Box => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[2], b[2]),
  Math.max(a[3], b[3]),
];

/** The space between two boxes; nothing when they overlap. */
export function gapBetween(a: Box, b: Box): number {
  const dx = Math.max(0, a[0] - b[2], b[0] - a[2]);
  const dy = Math.max(0, a[1] - b[3], b[1] - a[3]);
  return Math.hypot(dx, dy);
}

/** Letters that mean the file's text cannot be trusted: replacement and private-use characters. */
const UNUSABLE = /[\p{Cc}\ufffd\ue000-\uf8ff]/gu;

export function pageType(page: PageReading): PageType {
  const text = page.runs.map((run) => run.text).join('').replace(/\s/g, '');
  const bad = text.match(UNUSABLE)?.length ?? 0;
  const usable = bad > text.length * 0.2 ? 0 : text.length - bad;
  const covered = page.pictures.reduce(
    (most, { box }) => Math.max(most, ((box[2] - box[0]) * (box[3] - box[1])) / (page.width * page.height)),
    0,
  );
  // A few letters over a picture that fills the page are a stamp or a number, not the page's text.
  if (covered > 0.85 && usable < 20) return 'scanned';
  if (usable === 0) {
    if (page.pictures.length > 0) return 'mixed';
    return text.length > 0 ? 'scanned' : 'empty';
  }
  return page.pictures.length > 0 ? 'mixed' : 'text';
}

function lineOf(runs: TextRun[]): TextLine {
  const ordered = [...runs].sort((a, b) => a.box[0] - b.box[0]);
  if (ordered.some((run) => run.rtl)) ordered.reverse();
  let text = '';
  let italic = '';
  let previous: TextRun | null = null;
  for (const run of ordered) {
    const space = previous && run.box[0] - previous.box[2] > run.size * 0.15 ? ' ' : '';
    text += space + run.text;
    if (run.italic) italic += space + run.text;
    previous = run;
  }
  const letters = (pick: (run: TextRun) => boolean): number =>
    ordered.filter(pick).reduce((sum, run) => sum + run.text.length, 0);
  return {
    text: text.replace(/\s+/g, ' ').trim(),
    box: ordered.map((run) => run.box).reduce(union),
    size: Math.max(...ordered.map((run) => run.size)),
    bold: letters((run) => run.bold) > letters(() => true) / 2,
    italic: italic.replace(/\s+/g, ' ').trim(),
  };
}

export function buildLines(runs: TextRun[]): TextLine[] {
  const level = runs.filter((run) => run.angle === 0);
  const rows: TextRun[][] = [];
  for (const run of [...level].sort((a, b) => a.box[3] - b.box[3] || a.box[0] - b.box[0])) {
    const row = rows.find((r) => Math.abs(r[0].box[3] - run.box[3]) < run.size * 0.4);
    if (row) row.push(run);
    else rows.push([run]);
  }
  const lines = rows.flatMap((row) => {
    // A wide gap on one row is a column gutter, not a space.
    const parts: TextRun[][] = [];
    let end = -Infinity;
    for (const run of row.sort((a, b) => a.box[0] - b.box[0])) {
      if (run.box[0] - end > run.size * 1.5) parts.push([run]);
      else parts[parts.length - 1].push(run);
      end = Math.max(end, run.box[2]);
    }
    return parts.map(lineOf);
  });
  // Turned text, such as a credit up the side of a picture, stands on its own.
  return [...lines, ...runs.filter((run) => run.angle !== 0).map((run) => lineOf([run]))];
}

function joins(block: TextLine[], line: TextLine): boolean {
  const last = block[block.length - 1];
  const box = block.map((l) => l.box).reduce(union);
  const overlap = Math.min(box[2], line.box[2]) - Math.max(box[0], line.box[0]);
  return (
    overlap > 0 &&
    line.box[1] - last.box[3] < Math.min(last.size, line.size) * 0.9 &&
    line.box[1] - last.box[1] > 0 &&
    Math.abs(line.size - last.size) < last.size * 0.15 &&
    // A new figure number starts a new entry, however close it sits.
    !FIGURE_PREFIX.test(line.text)
  );
}

export function buildBlocks(page: number, lines: TextLine[]): TextBlock[] {
  const groups: TextLine[][] = [];
  for (const line of [...lines].sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0])) {
    const group = groups.find((g) => joins(g, line));
    if (group) group.push(line);
    else groups.push([line]);
  }
  const boxed = groups.map((group) => ({ group, box: group.map((l) => l.box).reduce(union) }));
  const edges: number[] = [];
  for (const x of boxed.map((b) => b.box[0]).sort((a, b) => a - b)) {
    if (edges.length === 0 || x - edges[edges.length - 1] > 40) edges.push(x);
  }
  const columnOf = (x: number): number => edges.filter((edge) => edge <= x + 1).length - 1;
  return boxed
    .sort((a, b) => columnOf(a.box[0]) - columnOf(b.box[0]) || a.box[1] - b.box[1])
    .map(({ group, box }, i) => {
      const text = group.map((l) => l.text).join('\n');
      const number = FIGURE_PREFIX.exec(text) ?? BARE_NUMBER.exec(text);
      return {
        id: `p${page}b${i + 1}`,
        page,
        box,
        column: columnOf(box[0]),
        size: Math.max(...group.map((l) => l.size)),
        role: 'body' as BlockRole,
        lines: group,
        text,
        figure: number ? Number(number[1] ?? number[2]) : null,
      };
    });
}

const inMargin = (block: TextBlock, height: number): boolean =>
  block.box[3] < height * 0.09 || block.box[1] > height * 0.91;

const shape = (text: string): string => text.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ');

/** Running headers, footers and page numbers: in a margin, and repeated in the same place. */
function furnitureIds(pages: { page: PageReading; blocks: TextBlock[] }[]): Set<string> {
  const seen = new Map<string, TextBlock[]>();
  const ids = new Set<string>();
  for (const { page, blocks } of pages) {
    for (const block of blocks.filter((b) => inMargin(b, page.height))) {
      if (/^\s*(?:\d{1,4}|[ivxl]{1,6})\s*$/i.test(block.text)) ids.add(block.id);
      const key = `${shape(block.text)}@${Math.round(block.box[1] / 8)}`;
      seen.set(key, [...(seen.get(key) ?? []), block]);
    }
  }
  // Left and right pages often carry different headers, so less than half the pages is enough.
  const needed = Math.max(2, Math.ceil(pages.length * 0.4));
  for (const same of seen.values()) {
    if (same.length >= needed) for (const block of same) ids.add(block.id);
  }
  return ids;
}

/** The size most of the document's letters are set in. */
function bodySize(blocks: TextBlock[]): number {
  const letters = new Map<number, number>();
  for (const line of blocks.flatMap((b) => b.lines)) {
    const size = Math.round(line.size * 2) / 2;
    letters.set(size, (letters.get(size) ?? 0) + line.text.length);
  }
  return [...letters].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;
}

/** A measurement set apart by punctuation or a line end, as captions write it. */
const SET_APART = new RegExp(
  `(?:^|[,;:.(]\\s*)(?:[hw]\\.\\s*)?(?:${DIMENSIONS.source})(?=\\s*(?:$|[,;.()]))`,
  'imu',
);

/**
 * A caption may run past the usual few lines when it gives both the measurements and the medium. Two
 * or more long sentences make it writing about a work, not its caption.
 */
function longCaption(text: string, lines: number): boolean {
  if (lines > 14 || text.length >= 900 || !MEDIUM.test(text) || !SET_APART.test(text)) return false;
  const sentences = text.replace(/\s+/g, ' ').split(/(?<=\p{Ll}{2}[.!?]) (?=\p{Lu})/u);
  return sentences.filter((sentence) => sentence.split(' ').length >= 14).length < 2;
}

function roleOf(block: TextBlock, body: number, page: PageReading): BlockRole {
  const { text, lines, size } = block;
  if (CREDIT.test(text)) return 'credit';
  if (BARE_NUMBER.test(text)) return 'figure-number';
  const near = page.pictures.some((p) => gapBetween(p.box, block.box) < Math.max(36, body * 4));
  const year = new RegExp(YEAR.source, 'u').test(text);
  const facts = Number(year) + Number(MEDIUM.test(text)) + Number(DIMENSIONS.test(text));
  const short = lines.length <= 6 && text.length < 320;
  if (size >= body * 1.25 && short && !DIMENSIONS.test(text)) return 'heading';
  if (short && (DIMENSIONS.test(text) || facts >= 2)) return 'caption';
  if (!short && longCaption(text, lines.length)) return 'caption';
  if (short && FIGURE_PREFIX.test(text) && (facts > 0 || near)) return 'caption';
  if (short && near && (CAPTION_YEAR.test(text) || (year && lines.some((l) => l.italic)))) {
    return 'caption';
  }
  if (short && near && size < body * 0.95 && lines.some((l) => l.italic)) {
    return 'caption';
  }
  if (lines.length === 1 && lines[0].bold && (looksLikeName(text) || text.length < 60)) {
    return 'heading';
  }
  return 'body';
}

/**
 * Three or more numbered entries on a page with no pictures are a list of works, not captions of
 * something on that page.
 */
function markLists(blocks: TextBlock[], page: PageReading): void {
  if (page.pictures.length > 0) return;
  const numbered = blocks.filter((b) => b.role === 'caption' && b.figure !== null);
  if (numbered.length >= 3) for (const block of numbered) block.role = 'list-entry';
}

/**
 * The words read from one chosen picture, laid out on their own, so that the blocks of the page's own
 * text keep their names and words.
 */
export function layoutPictureText(page: PageReading, index: number, runs: TextRun[]): TextBlock[] {
  const blocks = buildBlocks(page.page, buildLines(runs));
  const body = bodySize(blocks);
  return blocks.map((block, i) => ({
    ...block,
    id: `p${page.page}r${index}b${i + 1}`,
    role: roleOf(block, body, page),
  }));
}

export function buildLayout(readings: PageReading[]): PageLayout[] {
  const pages = readings.map((page) => ({
    page,
    blocks: buildBlocks(page.page, buildLines(page.runs)),
  }));
  const furniture = furnitureIds(pages);
  const body = bodySize(pages.flatMap((p) => p.blocks).filter((b) => !furniture.has(b.id)));
  return pages.map(({ page, blocks }) => {
    const kept = blocks.filter((b) => !furniture.has(b.id));
    for (const block of kept) block.role = roleOf(block, body, page);
    markLists(kept, page);
    return {
      page: page.page,
      type: pageType(page),
      blocks: kept,
      furniture: blocks
        .filter((b) => furniture.has(b.id))
        .map((b) => ({ ...b, role: 'furniture' as const })),
      pictures: page.pictures,
    };
  });
}
