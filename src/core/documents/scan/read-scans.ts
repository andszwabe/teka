/**
 * Reads scanned pages one at a time: the page picture, the cut-outs on it and the words around them.
 * Each finished page is handed over at once, so stopping keeps what was read. No Electron.
 */
import type { ScannedPageReading } from '../../../shared/pdf-layout';
import { REGION_INDEX } from '../../../shared/pdf-pictures';
import type { PdfScanResult } from '../../../shared/pdf-review';
import { OCR_UNAVAILABLE, readPageText, type OcrBox } from '../ocr/ocr';
import type { ScanJobResult } from '../pictures';

/** Readings less sure than this are mostly noise from pictures and stains. */
const LEAST_SURE = 0.4;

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
      onPage({
        page,
        regions,
        lines: lines
          .filter((line) => line.confidence >= LEAST_SURE && /[\p{L}\p{N}]/u.test(line.text))
          .map(({ text, box: [x0, y0, x1, y1], confidence }) => ({
            text,
            box: [x0 / scan.scale, y0 / scan.scale, x1 / scan.scale, y1 / scan.scale] as const,
            confidence,
          })),
      });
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
