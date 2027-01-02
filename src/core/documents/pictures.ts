/**
 * Reads the pictures out of a PDF with PDF.js, without drawing anything. No Electron and no window:
 * the app runs it in a worker thread, and it can be called directly by anything else.
 */
import sharp from 'sharp';
import {
  findPagePictures,
  intersectBoxes,
  multiply,
  transformBox,
  type Box,
  type Matrix,
  type PagePicture,
  type PictureOps,
} from '../../shared/pdf-pictures';
import type { PagePictureList } from '../../shared/documents';
import { fillsPage } from './pdf-layout/scans';
import { letteringSvg } from './scan/lettering';
import { composePage, cutRegion, type PageRaster, type PlacedImage } from './scan/raster';
import { findPictureRegions } from './scan/regions';

export const MAX_PICKING_PDF_BYTES = 200 * 1024 * 1024;
const MAX_PICTURE_PIXELS = 100_000_000;
const MAX_PICKED_PIXELS = 250_000_000;
const MAX_PAGE_PICTURES = 500;
const IMAGE_WAIT_MS = 15_000;
/** A scanned page is read at 300 dots per inch, or less when the page is very large. */
const SCAN_SCALE = 300 / 72;
const MAX_SCAN_EDGE = 4200;
const MAX_SCAN_STRIPS = 200;
/** A cut-out this large is the page itself, which can be picked already. */
const WHOLE_PAGE = 0.9;

export interface PicturePick {
  page: number;
  /** Position among the page's pictures, in painting order. */
  index: number;
  /** An area cut out of a scanned page, as parts of the page from 0 to 1. */
  region?: Box;
}

export interface DecodedPicture extends PicturePick {
  width: number;
  height: number;
  channels: 1 | 3 | 4;
  data: Uint8Array;
}

export type PdfPictureJob = (
  | { kind: 'list'; data: Uint8Array; page: number }
  | { kind: 'decode'; data: Uint8Array; picks: PicturePick[] }
  | { kind: 'scan'; data: Uint8Array; page: number }
  /** One area of a page, in points from its top left, drawn from the pictures there. */
  | { kind: 'region'; data: Uint8Array; page: number; box: Box }
) & {
  /** The folder of PDF.js's own font, character map and decoder files on this computer. */
  assetsDir?: string;
};

/** One scanned page, ready to be read. */
export interface ScanJobResult {
  kind: 'scan';
  /** The page as a PNG file. */
  png: Uint8Array;
  /** Pixels of the PNG for each point of the page. */
  scale: number;
  pageWidth: number;
  pageHeight: number;
  /** Pictures found on the page; `width` and `height` are what saving one would give. */
  regions: { region: Box; width: number; height: number }[];
}

/** One area of a page, ready to be read. */
export interface RegionJobResult {
  kind: 'region';
  png: Uint8Array;
  /** Pixels of the PNG for each point of the page. */
  scale: number;
  /** Where the PNG's top left corner stands on the page, in points. */
  origin: readonly [number, number];
}

export type PdfPictureResult =
  | ({ kind: 'list' } & PagePictureList)
  | { kind: 'decode'; pictures: DecodedPicture[]; unsupported: number }
  | ScanJobResult
  | RegionJobResult;

export type PdfPictureRunner = (
  job: PdfPictureJob,
  signal?: AbortSignal,
) => Promise<PdfPictureResult>;

interface ImageObject {
  width: number;
  height: number;
  kind?: number;
  data?: Uint8Array | Uint8ClampedArray | null;
}

export type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');

export async function loadPdfJs(): Promise<PdfJs> {
  // PDF.js names these when it loads. Nothing here draws, so empty stand-ins are enough.
  const globals = globalThis as Record<string, unknown>;
  for (const name of ['DOMMatrix', 'ImageData', 'Path2D']) globals[name] ??= class {};
  // Handing PDF.js its worker code keeps it from looking for a separate file, which a bundle lacks.
  globals.pdfjsWorker ??= await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  return import('pdfjs-dist/legacy/build/pdf.mjs');
}

/**
 * How every background read opens a PDF: nothing is fetched from a network, nothing is drawn and no
 * code in the file runs. The font, character map and decoder files are read from this computer.
 */
export function openPdf(pdfjs: PdfJs, data: Uint8Array, assetsDir?: string) {
  const local = assetsDir
    ? {
        cMapUrl: `${assetsDir}/cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${assetsDir}/standard_fonts/`,
        wasmUrl: `${assetsDir}/wasm/`,
      }
    : {};
  return pdfjs.getDocument({
    // A copy: PDF.js takes the buffer it is given.
    data: new Uint8Array(data),
    enableXfa: false,
    useWasm: false,
    useWorkerFetch: false,
    useSystemFonts: false,
    disableFontFace: true,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    verbosity: 0,
    ...local,
  });
}

async function readPage(pdfjs: PdfJs, doc: Awaited<ReturnType<PdfJs['getDocument']>['promise']>, number: number) {
  if (!Number.isInteger(number) || number < 1 || number > doc.numPages) {
    throw new Error('That page is not in this PDF. Nothing was changed.');
  }
  const page = await doc.getPage(number);
  const operators = await page.getOperatorList();
  const found = findPagePictures(operators, pdfjs.OPS as unknown as PictureOps);
  const extra = Math.max(0, found.pictures.length - MAX_PAGE_PICTURES);
  return {
    page,
    operators,
    pictures: found.pictures.slice(0, MAX_PAGE_PICTURES),
    unsupported: found.unsupported + extra,
  };
}

type Page = Awaited<ReturnType<typeof readPage>>;

export function sizeOf(
  { operators }: Pick<Page, 'operators'>,
  picture: PagePicture,
): { width: number; height: number } {
  const args = operators.argsArray[picture.order] as unknown[];
  const source = (picture.objectId === null ? args[0] : { width: args[1], height: args[2] }) as
    | Partial<ImageObject>
    | undefined;
  return { width: Number(source?.width) || 0, height: Number(source?.height) || 0 };
}

function imageObject({ page, operators }: Page, picture: PagePicture): Promise<ImageObject | null> {
  const id = picture.objectId;
  if (id === null) {
    return Promise.resolve((operators.argsArray[picture.order] as ImageObject[])[0] ?? null);
  }
  const store = id.startsWith('g_') ? page.commonObjs : page.objs;
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), IMAGE_WAIT_MS);
    store.get(id, (value: unknown) => {
      clearTimeout(timer);
      resolve(value as ImageObject | null);
    });
  });
}

/** The picture's samples, one to four bytes per pixel, or null when its form is not one we know. */
function samples(image: ImageObject): Pick<DecodedPicture, 'channels' | 'data'> | null {
  const { width, height, kind, data } = image;
  if (!data || !(width > 0) || !(height > 0)) return null;
  const pixels = width * height;
  if (kind === 2 && data.length >= pixels * 3) {
    return { channels: 3, data: new Uint8Array(data.subarray(0, pixels * 3)) };
  }
  if (kind === 3 && data.length >= pixels * 4) {
    return { channels: 4, data: new Uint8Array(data.subarray(0, pixels * 4)) };
  }
  const rowBytes = Math.ceil(width / 8);
  if (kind !== 1 || data.length < rowBytes * height) return null;
  const grey = new Uint8Array(pixels);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      grey[y * width + x] = (data[y * rowBytes + (x >> 3)] >> (7 - (x % 8))) & 1 ? 255 : 0;
    }
  }
  return { channels: 1, data: grey };
}

/**
 * Turns and mirrors the samples so the saved picture stands as it does on the page. Only quarter
 * turns and mirroring move whole pixels; a picture set at any other angle is kept as stored.
 */
export function asShown(
  picture: Omit<DecodedPicture, 'page' | 'index'>,
  onScreen: Matrix,
): Omit<DecodedPicture, 'page' | 'index'> {
  const [a, b, c, d] = onScreen;
  const { width, height, channels, data } = picture;
  const tiny = 1e-3 * Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
  const upright = Math.abs(b) <= tiny && Math.abs(c) <= tiny;
  const turned = Math.abs(a) <= tiny && Math.abs(d) <= tiny;
  if (!upright && !turned) return picture;
  // A stored column runs along (a, b) on screen and a stored row along (-c, -d).
  const reverseColumns = upright ? a < 0 : b < 0;
  const reverseRows = upright ? d > 0 : c > 0;
  if (upright && !reverseColumns && !reverseRows) return picture;
  const outWidth = turned ? height : width;
  const outHeight = turned ? width : height;
  const out = new Uint8Array(data.length);
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const along = reverseColumns ? width - 1 - column : column;
      const down = reverseRows ? height - 1 - row : row;
      const x = turned ? down : along;
      const y = turned ? along : down;
      const from = (row * width + column) * channels;
      out.set(data.subarray(from, from + channels), (y * outWidth + x) * channels);
    }
  }
  return { width: outWidth, height: outHeight, channels, data: out };
}

/** Every picture of the page where it stands, and the finest of them in pixels a point. */
async function scanImages(page: Page): Promise<{
  width: number;
  height: number;
  images: PlacedImage[];
  native: number;
}> {
  const view = page.page.getViewport({ scale: 1 });
  const viewport = view.transform as unknown as Matrix;
  const images: PlacedImage[] = [];
  let total = 0;
  let native = 0;
  for (const picture of page.pictures.slice(0, MAX_SCAN_STRIPS)) {
    const size = sizeOf(page, picture);
    total += size.width * size.height;
    if (total > MAX_PICKED_PIXELS) break;
    const image = await imageObject(page, picture);
    const read = image ? samples(image) : null;
    if (!image || !read) continue;
    const onScreen = multiply(viewport, picture.matrix);
    const shown = asShown({ width: image.width, height: image.height, ...read }, onScreen);
    const box = transformBox(onScreen, [0, 0, 1, 1]);
    native = Math.max(native, shown.width / Math.max(1, box[2] - box[0]));
    images.push({ ...shown, box });
  }
  // Never so fine that the whole page outgrows the largest picture TEKA takes.
  const most = Math.sqrt(MAX_PICTURE_PIXELS / (view.width * view.height));
  return { width: view.width, height: view.height, images, native: Math.min(native, most) };
}

const asPng = (page: PageRaster): Promise<Buffer> =>
  sharp(page.data, {
    raw: { width: page.width, height: page.height, channels: page.channels },
    limitInputPixels: false,
  })
    .withMetadata({ density: 300 })
    .png()
    .toBuffer();

const NO_PICTURE = 'TEKA could not read the picture of this page.';

/** The page as it is to be read: what it shows, with its own visible lettering laid over it. */
async function scanJob(pdfjs: PdfJs, page: Page): Promise<ScanJobResult> {
  const view = page.page.getViewport({ scale: 1 });
  const viewport = view.transform as unknown as Matrix;
  const { width, height } = view;
  const scale = Math.min(SCAN_SCALE, MAX_SCAN_EDGE / Math.max(width, height));
  const lettering = letteringSvg(
    page.operators,
    pdfjs.OPS as unknown as Record<string, number>,
    page.page.commonObjs,
    { width, height, viewport, scale },
  );
  const sheet: Box = [0, 0, width, height];
  const boxes = page.pictures.map((picture) =>
    intersectBoxes(transformBox(multiply(viewport, picture.matrix), [0, 0, 1, 1]), sheet),
  );
  // Not a scan, so only its broken text needs reading: its pictures can already be picked as they are.
  if (!fillsPage(boxes, width, height)) {
    if (!lettering) throw new Error(NO_PICTURE);
    const png = await sharp(Buffer.from(lettering), { unlimited: true, limitInputPixels: false })
      .flatten({ background: '#ffffff' })
      .greyscale()
      .png()
      .toBuffer();
    return { kind: 'scan', png, scale, pageWidth: width, pageHeight: height, regions: [] };
  }
  const { images, native } = await scanImages(page);
  if (images.length === 0) throw new Error(NO_PICTURE);
  let png = await asPng(await composePage({ width, height }, images, scale));
  if (lettering) {
    png = await sharp(png)
      .composite([{ input: Buffer.from(lettering), top: 0, left: 0 }])
      .png()
      .toBuffer();
  }
  const regions = (await findPictureRegions(png))
    .filter(({ box: [x0, y0, x1, y1] }) => (x1 - x0) * (y1 - y0) < WHOLE_PAGE)
    .map(({ box }) => ({
      region: box,
      width: Math.round((box[2] - box[0]) * width * native),
      height: Math.round((box[3] - box[1]) * height * native),
    }));
  return { kind: 'scan', png, scale, pageWidth: width, pageHeight: height, regions };
}

/** White around a cut area, in pixels, so that letters at its edge are still read. */
const REGION_MARGIN = 24;

/**
 * What the page's pictures show inside one area, as fine as their own pixels and never coarser than a
 * scan. Only that area is drawn, and the file's own lettering is left out.
 */
async function regionJob(page: Page, box: Box): Promise<RegionJobResult> {
  const { width, height, images } = await scanImages(page);
  const [x0, y0, x1, y1] = intersectBoxes(box, [0, 0, width, height]);
  const [across, down] = [x1 - x0, y1 - y0];
  const here = images.filter(({ box: [a, b, c, d] }) => a < x1 && c > x0 && b < y1 && d > y0);
  if (across < 1 || down < 1 || here.length === 0) throw new Error(NO_PICTURE);
  const finest = Math.max(...here.map((i) => i.width / Math.max(1, i.box[2] - i.box[0])));
  // Each picture is resized whole before it is cut, so the largest of them sets the limit too.
  const largest = Math.max(
    across * down,
    ...here.map(({ box: [a, b, c, d] }) => (c - a) * (d - b)),
  );
  const scale = Math.min(
    Math.max(SCAN_SCALE, finest),
    MAX_SCAN_EDGE / Math.max(across, down),
    Math.sqrt(MAX_PICTURE_PIXELS / largest),
  );
  const sheet = await composePage(
    { width: across, height: down },
    here.map((image) => {
      const [a, b, c, d] = image.box;
      return { ...image, box: [a - x0, b - y0, c - x0, d - y0] as const };
    }),
    scale,
  );
  const png = await sharp(sheet.data, {
    raw: { width: sheet.width, height: sheet.height, channels: sheet.channels },
    limitInputPixels: false,
  })
    .extend({
      top: REGION_MARGIN,
      bottom: REGION_MARGIN,
      left: REGION_MARGIN,
      right: REGION_MARGIN,
      background: '#ffffff',
    })
    .png()
    .toBuffer();
  const margin = REGION_MARGIN / scale;
  return { kind: 'region', png, scale, origin: [x0 - margin, y0 - margin] };
}

export async function runPdfPictureJob(job: PdfPictureJob): Promise<PdfPictureResult> {
  if (job.data.byteLength > MAX_PICKING_PDF_BYTES) {
    throw new Error('This PDF is too large to pick pictures from. Nothing was changed.');
  }
  const pdfjs = await loadPdfJs();
  const task = openPdf(pdfjs, job.data, job.assetsDir);
  try {
    let doc: Awaited<typeof task.promise>;
    try {
      doc = await task.promise;
    } catch (err) {
      throw new Error(
        (err as Error).name === 'PasswordException'
          ? 'This PDF asks for a password, so TEKA cannot pick pictures from it. Nothing was changed.'
          : 'TEKA could not read this PDF, so no pictures were picked. The file was not changed.',
        { cause: err },
      );
    }
    if (job.kind === 'list') {
      const page = await readPage(pdfjs, doc, job.page);
      return {
        kind: 'list',
        pictures: page.pictures.map((picture, index) => ({
          index,
          order: picture.order,
          matrix: picture.matrix,
          ...sizeOf(page, picture),
        })),
        unsupported: page.unsupported,
      };
    }
    if (job.kind === 'scan') return await scanJob(pdfjs, await readPage(pdfjs, doc, job.page));
    if (job.kind === 'region') return await regionJob(await readPage(pdfjs, doc, job.page), job.box);
    const pictures: DecodedPicture[] = [];
    let unsupported = 0;
    let total = 0;
    const pages = new Map<number, Page>();
    const sheets = new Map<number, PageRaster | null>();
    for (const pick of job.picks) {
      const page = pages.get(pick.page) ?? (await readPage(pdfjs, doc, pick.page));
      pages.set(pick.page, page);
      if (pick.region) {
        let sheet = sheets.get(pick.page);
        if (sheet === undefined) {
          const { width, height, images, native } = await scanImages(page);
          sheet = images.length ? await composePage({ width, height }, images, native) : null;
          sheets.set(pick.page, sheet);
        }
        const cut = sheet ? await cutRegion(sheet, pick.region) : null;
        if (!cut || total + cut.width * cut.height > MAX_PICKED_PIXELS) {
          unsupported += 1;
          continue;
        }
        total += cut.width * cut.height;
        pictures.push({ page: pick.page, index: pick.index, ...cut });
        continue;
      }
      const picture = page.pictures[pick.index];
      const size = picture ? sizeOf(page, picture) : null;
      const area = size ? size.width * size.height : 0;
      if (!picture || area > MAX_PICTURE_PIXELS || total + area > MAX_PICKED_PIXELS) {
        unsupported += 1;
        continue;
      }
      const image = await imageObject(page, picture);
      const read = image ? samples(image) : null;
      if (!image || !read) {
        unsupported += 1;
        continue;
      }
      total += area;
      const viewport = page.page.getViewport({ scale: 1 }).transform as unknown as Matrix;
      pictures.push({
        page: pick.page,
        index: pick.index,
        ...asShown(
          { width: image.width, height: image.height, ...read },
          multiply(viewport, picture.matrix),
        ),
      });
    }
    return { kind: 'decode', pictures, unsupported };
  } finally {
    await task.destroy();
  }
}
