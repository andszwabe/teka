/**
 * Reads what is on each page of a PDF: text runs with their place and size, pictures with the part
 * of them that shows, page labels, bookmarks and metadata. Interpretation happens elsewhere.
 */
import { loadPdfJs, openPdf, sizeOf, type PdfJs } from '../pictures';
import {
  findPagePictures,
  intersectBoxes,
  multiply,
  transformBox,
  type Matrix,
  type PictureOps,
} from '../../../shared/pdf-pictures';
import type { Bookmark, Box, DocumentReading, PageReading, TextRun } from '../../../shared/pdf-layout';

export const MAX_LAYOUT_PAGES = 400;
const MAX_PAGE_RUNS = 20_000;
const MAX_PAGE_PICTURES = 500;
const MAX_BOOKMARKS = 1000;

type Doc = Awaited<ReturnType<PdfJs['getDocument']>['promise']>;
type Page = Awaited<ReturnType<Doc['getPage']>>;

interface RawItem {
  str: string;
  dir: string;
  width: number;
  transform: number[];
  fontName: string;
}

/** The font's own name says whether it is bold or italic; the text layer does not. */
function fontStyle(page: Page, fontName: string): { bold: boolean; italic: boolean } {
  const font = page.commonObjs.has(fontName)
    ? (page.commonObjs.get(fontName) as { name?: string; bold?: boolean; italic?: boolean })
    : null;
  const name = font?.name ?? '';
  return {
    bold: Boolean(font?.bold) || /bold|black|heavy|semibd/i.test(name),
    italic: Boolean(font?.italic) || /italic|oblique|-it\b/i.test(name),
  };
}

function textRun(page: Page, item: RawItem, viewport: Matrix): TextRun | null {
  const text = item.str.replace(/\s+/g, ' ');
  if (!text.trim()) return null;
  const [a, b, c, d, x, y] = multiply(viewport, item.transform as unknown as Matrix);
  const along = Math.hypot(a, b) || 1;
  const size = Math.hypot(c, d);
  if (!(size > 0)) return null;
  const [ux, uy] = [a / along, b / along];
  const [vx, vy] = [c / size, d / size];
  // A quarter above the baseline's far side and the rest below it: close enough for layout.
  const corners = [-0.2, 0.8].flatMap((up) =>
    [0, item.width].map((run) => [x + ux * run + vx * size * up, y + uy * run + vy * size * up]),
  );
  const xs = corners.map(([px]) => px);
  const ys = corners.map(([, py]) => py);
  return {
    text,
    box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    size,
    angle: Math.round((Math.atan2(uy, ux) * 180) / Math.PI),
    rtl: item.dir === 'rtl',
    ...fontStyle(page, item.fontName),
  };
}

async function readPage(pdfjs: PdfJs, page: Page, label: string | null): Promise<PageReading> {
  const view = page.getViewport({ scale: 1 });
  const viewport = view.transform as unknown as Matrix;
  const sheet: Box = [0, 0, view.width, view.height];
  // First: drawing instructions load the fonts whose names the text runs need.
  const operators = await page.getOperatorList();
  const found = findPagePictures(operators, pdfjs.OPS as unknown as PictureOps);
  const pictures = found.pictures.slice(0, MAX_PAGE_PICTURES).map((picture, index) => {
    const whole = transformBox(multiply(viewport, picture.matrix), [0, 0, 1, 1]);
    const cut = picture.clip ? transformBox(viewport, picture.clip) : sheet;
    const box = intersectBoxes(intersectBoxes(whole, cut), sheet);
    const area = ([x0, y0, x1, y1]: Box): number => (x1 - x0) * (y1 - y0);
    const size = sizeOf({ operators }, picture);
    return {
      index,
      box,
      cropped: area(box) < area(whole) * 0.99,
      pixelWidth: size.width,
      pixelHeight: size.height,
    };
  });
  const content = await page.getTextContent();
  const runs: TextRun[] = [];
  for (const item of content.items.slice(0, MAX_PAGE_RUNS)) {
    const run = 'str' in item ? textRun(page, item as RawItem, viewport) : null;
    // Text placed off the page cannot be read by a person, so it is not read here either.
    if (run && run.box[2] > 0 && run.box[0] < view.width && run.box[3] > 0 && run.box[1] < view.height)
      runs.push(run);
  }
  return {
    page: page.pageNumber,
    label,
    width: view.width,
    height: view.height,
    runs,
    // A picture clipped away completely keeps its place in the numbering but is not on the page.
    pictures: pictures.filter(({ box }) => box[2] - box[0] > 1 && box[3] - box[1] > 1),
    unsupportedPictures: found.unsupported + Math.max(0, found.pictures.length - MAX_PAGE_PICTURES),
  };
}

async function pageOf(doc: Doc, dest: unknown): Promise<number | null> {
  try {
    const target = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
    const ref = Array.isArray(target) ? (target[0] as unknown) : null;
    if (typeof ref === 'number') return ref + 1;
    return ref ? (await doc.getPageIndex(ref as Parameters<Doc['getPageIndex']>[0])) + 1 : null;
  } catch {
    // A bookmark that points nowhere is common and says nothing about the rest of the file.
    return null;
  }
}

interface OutlineNode {
  title: string;
  dest: unknown;
  items: OutlineNode[];
}

async function bookmarks(doc: Doc): Promise<Bookmark[]> {
  const found: Bookmark[] = [];
  const walk = async (nodes: OutlineNode[], level: number): Promise<void> => {
    for (const node of nodes) {
      if (found.length >= MAX_BOOKMARKS || level > 8) return;
      found.push({ title: node.title.trim(), level, page: await pageOf(doc, node.dest) });
      await walk(node.items, level + 1);
    }
  };
  await walk(((await doc.getOutline()) ?? []) as unknown as OutlineNode[], 1);
  return found;
}

async function metadata(doc: Doc): Promise<DocumentReading['metadata']> {
  const info = (await doc.getMetadata()).info as Record<string, unknown>;
  const out: DocumentReading['metadata'] = {};
  for (const [key, name] of [
    ['title', 'Title'],
    ['author', 'Author'],
    ['subject', 'Subject'],
    ['keywords', 'Keywords'],
  ] as const) {
    const value = info[name];
    if (typeof value === 'string' && value.trim()) out[key] = value.trim();
  }
  return out;
}

export async function readDocumentPages(
  data: Uint8Array,
  assetsDir?: string,
): Promise<DocumentReading> {
  const pdfjs = await loadPdfJs();
  const task = openPdf(pdfjs, data, assetsDir);
  try {
    let doc: Doc;
    try {
      doc = await task.promise;
    } catch (err) {
      throw new Error(
        (err as Error).name === 'PasswordException'
          ? 'This PDF asks for a password, so TEKA cannot read it. Nothing was changed.'
          : 'TEKA could not read this PDF. The file was not changed.',
        { cause: err },
      );
    }
    const labels = await doc.getPageLabels();
    const pages: PageReading[] = [];
    for (let number = 1; number <= Math.min(doc.numPages, MAX_LAYOUT_PAGES); number += 1) {
      const page = await doc.getPage(number);
      pages.push(await readPage(pdfjs, page, labels?.[number - 1] ?? null));
      page.cleanup();
    }
    return {
      pages,
      pageCount: doc.numPages,
      bookmarks: await bookmarks(doc),
      metadata: await metadata(doc),
    };
  } finally {
    await task.destroy();
  }
}
