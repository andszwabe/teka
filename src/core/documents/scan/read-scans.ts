/**
 * Reads scanned pages one at a time: the page picture, the cut-outs on it and the words around them.
 * Each finished page is handed over at once, so stopping keeps what was read. Also reads the words in
 * one picture a person chose. No Electron.
 */
import type { ScanLine, ScannedPageReading } from '../../../shared/pdf-layout';
import { REGION_INDEX } from '../../../shared/pdf-pictures';
import type { PdfScanResult } from '../../../shared/pdf-review';
import { OCR_UNAVAILABLE, readPageText, type OcrBox, type OcrLine } from '../ocr/ocr';
import type { RegionJobResult, ScanJobResult } from '../pictures';

/** Readings less sure than this are mostly noise from pictures and stains. */
const LEAST_SURE = 0.4;

/** The lines worth keeping, moved from picture pixels to points of the page. */
const onPageOf = (
  lines: readonly OcrLine[],
  scale: number,
  [left, top]: readonly [number, number] = [0, 0],
): ScanLine[] =>
  lines
    .filter((line) => line.confidence >= LEAST_SURE && /[\p{L}\p{N}]/u.test(line.text))
    .map(({ text, box: [x0, y0, x1, y1], confidence }) => ({
      text,
      box: [left + x0 / scale, top + y0 / scale, left + x1 / scale, top + y1 / scale] as const,
      confidence,
    }));

export interface ReadPictureOptions {
  bundleDir: string;
  render: (signal: AbortSignal) => Promise<RegionJobResult>;
  signal: AbortSignal;
  timeLimitMs?: number;
}

/** The words in one chosen picture. Lettering inside it is read, because the person asked. */
export async function readPictureLines(options: ReadPictureOptions): Promise<ScanLine[]> {
  const { bundleDir, render, signal, timeLimitMs } = options;
  signal.throwIfAborted();
  const { png, scale, origin } = await render(signal);
  const lines = await readPageText(png, { bundleDir, signal, timeLimitMs });
  signal.throwIfAborted();
  return onPageOf(lines, scale, origin);
}

export interface ReadScansOptions {
  pages: readonly number[];
  bundleDir: string;
  render: (page: number, signal: AbortSignal) => Promise<ScanJobResult>;
  signal: AbortSignal;
  timeLimitMs?: number;
  onPage: (reading: ScannedPageReading) => void;
  onProgress?: (done: number, total: number) => void;
}

export async function readScannedPages(options: ReadScansOptions): Promise<PdfScanResult> {
  const { pages, bundleDir, render, signal, timeLimitMs, onPage, onProgress } = options;
  const result: PdfScanResult = { read: 0, failed: 0, cancelled: false };
  for (const [done, page] of pages.entries()) {
    onProgress?.(done, pages.length);
    try {
      signal.throwIfAborted();
      const scan = await render(page, signal);
      const regions = scan.regions.map(({ region, width, height }, i) => ({
        index: REGION_INDEX + i,
        region,
        box: [
          region[0] * scan.pageWidth,
          region[1] * scan.pageHeight,
          region[2] * scan.pageWidth,
          region[3] * scan.pageHeight,
        ] as const,
        width,
        height,
      }));
      // Lettering inside a picture belongs to the work, not to the page.
      const lines = await readPageText(scan.png, {
        bundleDir,
        signal,
        timeLimitMs,
        ignore: regions.map(({ box }) => box.map((v) => v * scan.scale) as OcrBox),
      });
      signal.throwIfAborted();
      onPage({ page, regions, lines: onPageOf(lines, scan.scale) });
      result.read += 1;
    } catch (err) {
      if (signal.aborted) return { ...result, cancelled: true };
      if ((err as Error).message === OCR_UNAVAILABLE) throw err;
      console.warn(`[TEKA] Could not read scanned page ${page}:`, err);
      result.failed += 1;
    }
  }
  onProgress?.(pages.length, pages.length);
  return result;
}
