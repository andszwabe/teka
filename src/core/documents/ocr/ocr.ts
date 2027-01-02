/**
 * Reads the words on a picture of a page with the Tesseract that TEKA carries (Linux only). Local
 * only: the program and its libraries come from the folder it is given, never from the system. No
 * Electron.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Languages TEKA asks for, in this order; those missing from the bundle are left out. */
export const OCR_LANGUAGES = ['eng', 'pol', 'deu', 'dan', 'nor'] as const;
export const OCR_TIME_LIMIT_MS = 120_000;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

export const OCR_UNAVAILABLE =
  'Reading text from scanned pages is not available, so TEKA did not read this page. ' +
  'Nothing was changed. You can still pick pictures and type the details yourself.';
export const OCR_TIMED_OUT =
  'Reading this page took too long, so TEKA stopped. Nothing was changed. ' +
  'You can still pick pictures and type the details yourself.';
export const OCR_CANCELLED = 'Reading the page was cancelled. Nothing was changed.';

/** Left, top, right, bottom. */
export type OcrBox = [number, number, number, number];

/** One line of read text: a guess, never a replacement for text the file itself holds. */
export interface OcrLine {
  text: string;
  /** In the pixels of the picture that was read. */
  box: OcrBox;
  /** From 0 to 1: the average over the line's words. */
  confidence: number;
  method: 'ocr';
}

export interface OcrOptions {
  /** The bundled folder, holding `tesseract`, `lib/` and `tessdata/`. */
  bundleDir: string;
  signal?: AbortSignal;
  timeLimitMs?: number;
  /** Areas whose lettering belongs to a work, not to the page, in picture pixels. */
  ignore?: readonly OcrBox[];
  /** The languages to read with, the main one first; those the bundle lacks are left out. */
  languages?: readonly string[];
}

interface Word {
  /** Tesseract's page, block, paragraph and line numbers. */
  line: string;
  text: string;
  box: OcrBox;
  /** From 0 to 100. */
  confidence: number;
}

function wordsOf(tsv: string): Word[] {
  return tsv.split('\n').flatMap((row) => {
    const cells = row.split('\t');
    if (cells.length < 12 || cells[0] !== '5') return [];
    const [left, top, width, height, confidence] = cells.slice(6, 11).map(Number);
    const text = cells.slice(11).join('\t').trim();
    if (!text || !(confidence >= 0)) return [];
    const box: OcrBox = [left, top, left + width, top + height];
    return [{ line: cells.slice(1, 5).join('.'), text, box, confidence }];
  });
}

/** Whether two readings are of the same printed word. */
function sameWord([a0, a1, a2, a3]: OcrBox, [b0, b1, b2, b3]: OcrBox): boolean {
  const shared = Math.max(0, Math.min(a2, b2) - Math.max(a0, b0));
  const height = Math.max(0, Math.min(a3, b3) - Math.max(a1, b1));
  const either = (a2 - a0) * (a3 - a1) + (b2 - b0) * (b3 - b1) - shared * height;
  return shared * height > either * 0.6;
}

/**
 * Tesseract given several languages mostly keeps the first one's letters, so each language reads
 * the page alone and the surest reading of every word wins.
 */
function surest([first = [], ...others]: Word[][]): Word[] {
  return first.map((word) =>
    others.reduce((best, table) => {
      const other = table.find((candidate) => sameWord(candidate.box, word.box));
      return other && other.confidence > best.confidence
        ? { ...best, text: other.text, confidence: other.confidence }
        : best;
    }, word),
  );
}

function linesOf(words: readonly Word[], ignore: readonly OcrBox[]): OcrLine[] {
  const lines: { words: string[]; box: OcrBox; total: number }[] = [];
  /** Tesseract's line so far: it joins side-by-side columns, which are split here. */
  const latest = new Map<string, (typeof lines)[number]>();
  for (const { line: key, text, box, confidence } of words) {
    const [left, top, right, bottom] = box;
    const [x, y] = [(left + right) / 2, (top + bottom) / 2];
    if (ignore.some(([x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1)) continue;
    const line = latest.get(key);
    // A gap of several letter heights is a column gutter, not a space.
    const gutter = line ? Math.max(bottom - top, line.box[3] - line.box[1]) * 1.8 : 0;
    if (!line || left - line.box[2] > gutter) {
      const begun = { words: [text], box, total: confidence };
      latest.set(key, begun);
      lines.push(begun);
      continue;
    }
    line.words.push(text);
    line.total += confidence;
    const [x0, y0, x1, y1] = line.box;
    line.box = [Math.min(x0, left), Math.min(y0, top), Math.max(x1, right), Math.max(y1, bottom)];
  }
  return lines.map(({ words: parts, box, total }) => ({
    text: parts.join(' '),
    box,
    confidence: total / parts.length / 100,
    method: 'ocr',
  }));
}

/** Turns Tesseract's table of words into lines. */
export const parseTsv = (tsv: string, ignore: readonly OcrBox[] = []): OcrLine[] =>
  linesOf(wordsOf(tsv), ignore);

/** Where the bundled OCR sits under a resources folder; null on computers it is not built for. */
export function ocrBundleDir(
  resourcesDir: string,
  platform: string = process.platform,
  arch: string = process.arch,
): string | null {
  return platform === 'linux' && arch === 'x64'
    ? path.join(resourcesDir, 'ocr', 'linux-x64')
    : null;
}

const LIBRARY = /\.so(\.\d+)*$/;
const NEEDED = ['libtesseract.so', 'liblept.so'];

const exists = (file: string): Promise<boolean> =>
  fs.access(file).then(
    () => true,
    () => false,
  );

/** The bundled libraries, or none when one is missing: the system's own must never stand in. */
async function bundledLibraries(bundleDir: string): Promise<string[]> {
  const found = await fs.readdir(path.join(bundleDir, 'lib')).catch((): string[] => []);
  const libraries = found.filter((name) => LIBRARY.test(name)).sort();
  return NEEDED.every((start) => libraries.some((name) => name.startsWith(start)))
    ? libraries
    : [];
}

/** The languages the bundle can read; empty when OCR cannot run at all. */
export async function ocrLanguages(bundleDir: string): Promise<string[]> {
  if (!(await exists(path.join(bundleDir, 'tesseract')))) return [];
  if ((await bundledLibraries(bundleDir)).length === 0) return [];
  const found: string[] = [];
  for (const language of OCR_LANGUAGES) {
    if (await exists(path.join(bundleDir, 'tessdata', `${language}.traineddata`))) {
      found.push(language);
    }
  }
  return found;
}

/** One run of the bundled program over the picture, in one language. */
function runTesseract(
  image: Uint8Array,
  bundleDir: string,
  language: string,
  libraries: readonly string[],
  signal: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      path.join(bundleDir, 'tesseract'),
      ['stdin', 'stdout', '-l', language, '-c', 'tessedit_create_tsv=1'],
      {
        // Only this process sees the bundled libraries and language data. The libraries are named
        // outright, so they load whatever their files are called and before any the system has.
        env: {
          ...process.env,
          LD_LIBRARY_PATH: path.join(bundleDir, 'lib'),
          LD_PRELOAD: libraries.join(':'),
          TESSDATA_PREFIX: path.join(bundleDir, 'tessdata'),
          // One thread each, so reading a page does not take over the computer.
          OMP_THREAD_LIMIT: '1',
        },
        signal,
        killSignal: 'SIGKILL',
        maxBuffer: MAX_OUTPUT_BYTES,
      },
      (err, stdout) => (err ? reject(err) : resolve(stdout)),
    );
    // A program that stops early closes its input; the failure is reported above.
    child.stdin?.on('error', () => {});
    child.stdin?.end(image);
  });
}

/**
 * Reads one page picture (PNG, JPEG or TIFF bytes). The picture is handed over without a file. The
 * time limit is for the whole page.
 */
export async function readPageText(image: Uint8Array, options: OcrOptions): Promise<OcrLine[]> {
  const { bundleDir, signal, ignore = [], timeLimitMs = OCR_TIME_LIMIT_MS } = options;
  const bundled = await ocrLanguages(bundleDir);
  const languages = options.languages?.filter((l) => bundled.includes(l)) ?? bundled;
  if (signal?.aborted) throw new Error(OCR_CANCELLED);
  if (languages.length === 0) throw new Error(OCR_UNAVAILABLE);
  const libraries = await bundledLibraries(bundleDir);

  const stop = new AbortController();
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    stop.abort();
  }, timeLimitMs);
  const either = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const tables: Word[][] = [];
  const waiting = languages.map((language, at) => ({ language, at }));
  const readNext = async (): Promise<void> => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const tsv = await runTesseract(image, bundleDir, next.language, libraries, either);
      tables[next.at] = wordsOf(tsv);
    }
  };
  try {
    // Several at once, leaving a processor free for the window.
    const atOnce = Math.max(1, Math.min(languages.length, os.availableParallelism() - 1));
    await Promise.all(Array.from({ length: atOnce }, readNext));
  } catch (err) {
    stop.abort();
    const message = signal?.aborted ? OCR_CANCELLED : late ? OCR_TIMED_OUT : OCR_UNAVAILABLE;
    throw new Error(message, { cause: err });
  } finally {
    clearTimeout(timer);
  }
  return linesOf(surest(tables), ignore);
}
