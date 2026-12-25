import crypto from 'node:crypto';
import fs from 'node:fs';
import { runWithRasterFallback } from '../imaging/decode';

import type { MediaFamily } from '../../shared/types';

/**
 * The file content-identity module (P-2 / A-22): ONE home for every hash a file can carry, so identity
 * is content, not a path (D-100). The index's `file_id` is derived here from the metadata-invariant
 * content hash when one is available — a renamed file keeps its identity, its provenance fingerprints
 * and its links — and falls back to a path hash only where no content hash exists (dataless files).
 */

/** Streaming lowercase SHA-256 hex digest over the raw bytes of `filePath`. */
export function hashFileStream(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk: Buffer | string) => {
      hash.update(chunk);
    });
    stream.on('error', (err) => {
      reject(err);
    });
    stream.on('end', () => {
      resolve(hash.digest('hex').toLowerCase());
    });
  });
}

const PARTIAL_HASH_BYTES = 64 * 1024;

/**
 * Fast binary fingerprint over the first and last 64 KB of a materialized file (the head/tail sample).
 * Never call on SF_DATALESS cloud-only files.
 */
export async function hashSample(rawFsPath: string): Promise<string> {
  const handle = await fs.promises.open(rawFsPath, 'r');
  try {
    const st = await handle.stat();
    const hash = crypto.createHash('sha256');
    hash.update(String(st.size));

    if (st.size <= PARTIAL_HASH_BYTES * 2) {
      const buf = Buffer.allocUnsafe(st.size);
      const { bytesRead } = await handle.read(buf, 0, st.size, 0);
      hash.update(buf.subarray(0, bytesRead));
    } else {
      const head = Buffer.allocUnsafe(PARTIAL_HASH_BYTES);
      const tail = Buffer.allocUnsafe(PARTIAL_HASH_BYTES);
      const hRead = await handle.read(head, 0, PARTIAL_HASH_BYTES, 0);
      const tRead = await handle.read(
        tail,
        0,
        PARTIAL_HASH_BYTES,
        Math.max(0, st.size - PARTIAL_HASH_BYTES),
      );
      hash.update(head.subarray(0, hRead.bytesRead));
      hash.update(tail.subarray(0, tRead.bytesRead));
    }

    return hash.digest('hex');
  } finally {
    await handle.close();
  }
}

function findJpegScanOffset(buf: Buffer): number | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 2 <= buf.length) {
    while (offset < buf.length && buf[offset] !== 0xff) offset++;
    while (offset < buf.length && buf[offset] === 0xff) offset++;
    if (offset >= buf.length) return null;

    const marker = buf[offset++];
    if (marker === 0xda) {
      return offset - 2;
    }
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > buf.length) return null;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2) return null;
    offset += segLen;
  }
  return null;
}

function hashPngIdatChunks(buf: Buffer): string | null {
  if (buf.length < 16 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
    return null;
  }
  const hash = crypto.createHash('sha256');
  let offset = 8;
  let sawIdat = false;
  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) break;
    if (type === 'IDAT') {
      hash.update(buf.subarray(dataStart, dataEnd));
      sawIdat = true;
    }
    offset = dataEnd + 4;
  }
  return sawIdat ? `png-idat:${hash.digest('hex')}` : null;
}

/**
 * The metadata-invariant image content hash — identical before and after ExifTool XMP/IPTC embedding,
 * computed without needless pixel decoding when container scan streams are available (JPEG entropy
 * scan, PNG IDAT chunks). This is the content key `file_id` derives from.
 */
export async function hashImageData(
  rawFsPath: string,
  mediaFamily: MediaFamily,
): Promise<string> {
  const buf = await fs.promises.readFile(rawFsPath);

  if (mediaFamily === 'raster') {
    const sosOffset = findJpegScanOffset(buf);
    if (sosOffset !== null) {
      const scanHash = crypto.createHash('sha256').update(buf.subarray(sosOffset)).digest('hex');
      return `jpeg-scan:${scanHash}`;
    }

    const pngHash = hashPngIdatChunks(buf);
    if (pngHash) return pngHash;

    // Fallback for TIFF, HEIC, and other rasters: decoded raw pixel hash.
    try {
      const { data, info } = await runWithRasterFallback(
        rawFsPath,
        { failOn: 'none', limitInputPixels: false },
        (input) => input.raw().toBuffer({ resolveWithObject: true }),
      );
      const pxHash = crypto
        .createHash('sha256')
        .update(`${info.width}x${info.height}x${info.channels}:`)
        .update(data)
        .digest('hex');
      return `raw-pixels:${pxHash}`;
    } catch {
      // Fall through to raw file hash for non-decodable rasters (e.g., PSD/corrupt HEIC).
    }
  }

  return `file:${crypto.createHash('sha256').update(buf).digest('hex')}`;
}

/**
 * The indexed file identity: content-keyed when a content hash exists, path-keyed otherwise.
 * Content-keyed ids survive renames, moves and full index rebuilds — the same bytes in a new place
 * re-derive the same id. The path fallback is the 24-hex id the index used before P-2.
 *
 * Identical bytes can legitimately exist at two paths (a copy is a duplicate, not one file), so the
 * Nth file sharing one content key gets a deterministic ordinal suffix — same rule ingest uses for
 * session asset ids. The ordinal is assigned by canonical path order at scan time; a full rebuild
 * re-derives it. The ordinal never hides a content match: `image_data_hash` stays on the row.
 *
 * A sync-conflict copy (`photo (1).jpg`) is keyed by its content plus its marker, never by the bare
 * content key: it can then neither take the original's id nor shift another file's ordinal, whichever
 * of the two was indexed first.
 *
 * Limit: two ORDINARY names holding identical bytes still share one ordinal sequence. A live index
 * keeps the id it gave first, a rebuild numbers them by path. No content-only id can tell which of
 * them came first, and adding the path would break the id on every rename.
 */
export function deriveFileId(
  imageDataHash: string | null,
  canonicalNfcPath: string,
  duplicateOrdinal = 0,
  conflictMarker: string | null = null,
): string {
  if (imageDataHash) {
    const contentKey = conflictMarker ? `${imageDataHash}#conflict${conflictMarker}` : imageDataHash;
    const key = duplicateOrdinal === 0 ? contentKey : `${contentKey}#${duplicateOrdinal}`;
    return crypto.createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 24);
  }
  return crypto.createHash('sha256').update(canonicalNfcPath, 'utf8').digest('hex').slice(0, 24);
}
