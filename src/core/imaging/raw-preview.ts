import fs from 'node:fs';
import type { ExifToolEngine } from '../metadata/exiftool-adapter';
import { readJpegDimensions, selectLargestJpeg } from './jpeg-dimensions';

/**
 * Fallback scanner for embedded JPEG payloads inside ISO BMFF (CR3) or TIFF-based RAWs
 * if ExifTool does not return a preview tag. Reads at most 8 MB from the header region.
 *
 * Candidates are ranked by measured pixel area, not by byte length: a container can hold a small
 * screen preview before the full-size camera JPEG, and the byte run says nothing about resolution.
 */
async function scanHeaderForEmbeddedJpeg(rawFsPath: string): Promise<Buffer | null> {
  const MAX_READ = 8 * 1024 * 1024;
  const handle = await fs.promises.open(rawFsPath, 'r');
  try {
    const stat = await handle.stat();
    const len = Math.min(stat.size, MAX_READ);
    const buf = Buffer.allocUnsafe(len);
    const { bytesRead } = await handle.read(buf, 0, len, 0);
    const view = buf.subarray(0, bytesRead);

    // Collect parseable JPEG payloads: SOI (FF D8 FF) ... EOI (FF D9).
    const candidates: Buffer[] = [];
    let offset = 0;
    while (offset < view.length - 4) {
      const soi = view.indexOf(Buffer.from([0xff, 0xd8, 0xff]), offset);
      if (soi === -1) break;
      const eoi = view.indexOf(Buffer.from([0xff, 0xd9]), soi + 3);
      if (eoi === -1) break;
      const candidate = view.subarray(soi, eoi + 2);
      if (candidate.length >= 256 && readJpegDimensions(candidate) !== null) {
        candidates.push(Buffer.from(candidate));
      }
      offset = eoi + 2;
    }
    return selectLargestJpeg(candidates);
  } finally {
    await handle.close();
  }
}

/**
 * Extract an embedded JPEG preview from a RAW file without running full RAW demosaicing.
 * Primary path: ExifTool (`-b -PreviewImage` / `-b -JpgFromRaw`).
 * Secondary fallback: binary SOI/EOI scan for minimal containers.
 */
export async function extractRawEmbeddedPreview(
  rawFsPath: string,
  exiftool: ExifToolEngine,
): Promise<Buffer | null> {
  const fromExifTool = await exiftool.extractEmbeddedPreview(rawFsPath);
  if (fromExifTool) return fromExifTool;
  return scanHeaderForEmbeddedJpeg(rawFsPath);
}
