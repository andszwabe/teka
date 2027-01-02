/**
 * Reads the pictures out of a PDF with PDF.js, without drawing anything. No Electron and no window:
 * the app runs it in a worker thread, and it can be called directly by anything else.
 */
import {
  findPagePictures,
  multiply,
  type Matrix,
  type PagePicture,
  type PictureOps,
} from '../../shared/pdf-pictures';
import type { PagePictureList } from '../../shared/documents';

export const MAX_PICKING_PDF_BYTES = 200 * 1024 * 1024;
const MAX_PICTURE_PIXELS = 100_000_000;
const MAX_PICKED_PIXELS = 250_000_000;
const MAX_PAGE_PICTURES = 500;
const IMAGE_WAIT_MS = 15_000;

export interface PicturePick {
  page: number;
  /** Position among the page's pictures, in painting order. */
  index: number;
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
) & {
  /** The folder of PDF.js's own font, character map and decoder files on this computer. */
  assetsDir?: string;
};

export type PdfPictureResult =
  | ({ kind: 'list' } & PagePictureList)
  | { kind: 'decode'; pictures: DecodedPicture[]; unsupported: number };

export type PdfPictureRunner = (job: PdfPictureJob) => Promise<PdfPictureResult>;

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
    const pictures: DecodedPicture[] = [];
    let unsupported = 0;
    let total = 0;
    const pages = new Map<number, Page>();
    for (const pick of job.picks) {
      const page = pages.get(pick.page) ?? (await readPage(pdfjs, doc, pick.page));
      pages.set(pick.page, page);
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
