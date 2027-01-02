/**
 * Lets what was read from the pictures of scanned pages take part in the layout reading. It only
 * fills gaps: text the file itself holds is never replaced.
 */
import type { Box, PagePictureBox, PageReading, ScanLine, TextRun } from '../../../shared/pdf-layout';
import type { ScannedPageReading } from '../../../shared/pdf-layout';
import { hasBrokenText, hasUsableText } from '../ocr/usable-text';

/** Pictures that cover this much of the page make it a scan. */
const FILLS = 0.85;
/** Fewer letters than this over such a picture are a stamp or a page number. */
const STAMP = 20;

const area = ([x0, y0, x1, y1]: Box): number => Math.max(0, x1 - x0) * Math.max(0, y1 - y0);

const usable = (page: PageReading): boolean => hasUsableText(page.runs.map((run) => run.text));

/** True when pictures at these places make the page a scan. */
export const fillsPage = (boxes: readonly Box[], width: number, height: number): boolean =>
  boxes.reduce((sum, box) => sum + area(box), 0) >= width * height * FILLS;

/** A scan without its own usable text, or any page whose text is broken. */
export function needsScanReading(page: PageReading): boolean {
  if (hasBrokenText(page.runs.map((run) => run.text))) return true;
  const boxes = page.pictures.map((p) => p.box);
  if (!fillsPage(boxes, page.width, page.height)) return false;
  const letters = page.runs.map((run) => run.text).join('').replace(/\s/g, '').length;
  return letters < STAMP || !usable(page);
}

export const overlaps = (a: Box, b: Box): boolean =>
  a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/**
 * The height of a read line depends on which letters it happens to hold, so lines of ordinary height
 * are all given the page's usual one.
 */
export function runsOf(lines: readonly ScanLine[]): TextRun[] {
  const heights = lines.map(({ box }) => box[3] - box[1]).sort((a, b) => a - b);
  const usual = heights[Math.floor(heights.length / 2)] ?? 0;
  return lines.map(({ text, box: [x0, y0, x1, y1] }) => {
    const height = y1 - y0;
    const size = height > usual * 1.35 || height < usual * 0.5 ? height : usual;
    const middle = (y0 + y1) / 2;
    return {
      text,
      box: [x0, middle - size / 2, x1, middle + size / 2],
      size,
      angle: 0,
      rtl: false,
      bold: false,
      italic: false,
    };
  });
}

const shared = (a: Box, b: Box): number =>
  area([
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1]),
    Math.min(a[2], b[2]),
    Math.min(a[3], b[3]),
  ]);

/**
 * Where the file's text is broken, its letters still stand exactly where they are drawn. A line read
 * there takes their height and style, which a reading of the shapes only guesses.
 */
function placedAs(run: TextRun, broken: readonly TextRun[]): TextRun {
  let best: TextRun | null = null;
  for (const other of broken) {
    if (shared(run.box, other.box) > (best ? shared(run.box, best.box) : 0)) best = other;
  }
  if (!best) return run;
  const { size, bold, italic } = best;
  return { ...run, box: [run.box[0], best.box[1], run.box[2], best.box[3]], size, bold, italic };
}

export function applyScanReadings(
  pages: readonly PageReading[],
  scans: readonly ScannedPageReading[],
): {
  pages: PageReading[];
  setAside: Map<number, PagePictureBox[]>;
  /** The file's own text that was read anew from the page's picture, kept as it was. */
  unusableRuns: Map<number, TextRun[]>;
} {
  const setAside = new Map<number, PagePictureBox[]>();
  const unusableRuns = new Map<number, TextRun[]>();
  const merged = pages.map((page) => {
    const scan = scans.find((s) => s.page === page.page);
    if (!scan || !needsScanReading(page)) return page;
    // Words of the file that can be read stay as they are, even where the rest of the page is broken.
    const own = usable(page) ? page.runs : page.runs.filter((run) => hasUsableText([run.text]));
    const dropped = page.runs.filter((run) => !own.includes(run));
    const read = runsOf(scan.lines)
      .filter((run) => !own.some((o) => overlaps(o.box, run.box)))
      .map((run) => placedAs(run, dropped));
    let { pictures } = page;
    if (scan.regions.length > 0) {
      setAside.set(page.page, page.pictures);
      pictures = scan.regions.map(({ index, region, box, width, height }) => ({
        index,
        box,
        region,
        cropped: false,
        pixelWidth: width,
        pixelHeight: height,
      }));
    }
    if (read.length === 0) return { ...page, pictures };
    if (dropped.length) unusableRuns.set(page.page, dropped);
    return { ...page, runs: [...own, ...read], pictures };
  });
  return { pages: merged, setAside, unusableRuns };
}
