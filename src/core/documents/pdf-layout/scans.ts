/**
 * Lets what was read from the pictures of scanned pages take part in the layout reading. It only
 * fills gaps: text the file itself holds is never replaced.
 */
import type { Box, PagePictureBox, PageReading, ScanLine, TextRun } from '../../../shared/pdf-layout';
import type { ScannedPageReading } from '../../../shared/pdf-layout';
import { hasUsableText } from '../ocr/usable-text';

/** Pictures that cover this much of the page make it a scan. */
const FILLS = 0.85;
/** Fewer letters than this over such a picture are a stamp or a page number. */
const STAMP = 20;

const area = ([x0, y0, x1, y1]: Box): number => Math.max(0, x1 - x0) * Math.max(0, y1 - y0);

const usable = (page: PageReading): boolean => hasUsableText(page.runs.map((run) => run.text));

export function needsScanReading(page: PageReading): boolean {
  const covered = page.pictures.reduce((sum, p) => sum + area(p.box), 0);
  if (covered < page.width * page.height * FILLS) return false;
  const letters = page.runs.map((run) => run.text).join('').replace(/\s/g, '').length;
  return letters < STAMP || !usable(page);
}

const overlaps = (a: Box, b: Box): boolean =>
  a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/**
 * The height of a read line depends on which letters it happens to hold, so lines of ordinary height
 * are all given the page's usual one.
 */
function runsOf(lines: readonly ScanLine[]): TextRun[] {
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

export function applyScanReadings(
  pages: readonly PageReading[],
  scans: readonly ScannedPageReading[],
): { pages: PageReading[]; setAside: Map<number, PagePictureBox[]> } {
  const setAside = new Map<number, PagePictureBox[]>();
  const merged = pages.map((page) => {
    const scan = scans.find((s) => s.page === page.page);
    if (!scan || !needsScanReading(page)) return page;
    const own = usable(page) ? page.runs : [];
    const read = runsOf(scan.lines).filter((run) => !own.some((o) => overlaps(o.box, run.box)));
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
    return { ...page, runs: read.length ? [...own, ...read] : page.runs, pictures };
  });
  return { pages: merged, setAside };
}
