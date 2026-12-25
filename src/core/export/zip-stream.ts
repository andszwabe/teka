import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { toNfc } from '../naming/unicode';

/**
 * A ZIP writer that never holds the archive in memory.
 *
 * The previous two writers read every entry into a `Buffer`, deflated it (even a JPEG, which never shrinks) and kept
 * the parts in an array until the end, so a 20 x 40 MB share export peaked at roughly three times the payload and an
 * OOM was the outcome (A-P0-2). Here:
 *
 *   - already-compressed formats are STORED and streamed from disk in chunks — no full-file buffer, ever;
 *   - text entries are buffered only when they are small enough to be worth deflating, and deflated with known sizes;
 *   - entry payloads use a data descriptor (general-purpose bit 3), so the CRC and the sizes are computed while the
 *     bytes are written instead of in a second pass.
 *
 * Memory is bounded by one chunk plus the entry that is being deflated, not by the archive.
 */

/** 1 MiB chunks: big enough to keep syscalls cheap, small enough to bound peak memory. */
const CHUNK_BYTES = 1024 * 1024;

/**
 * Formats that are already compressed. Deflating them costs CPU and, for JPEG specifically, makes the entry larger.
 * This list is also the single place that decides STORE vs DEFLATE — do not scatter extension checks.
 */
export const ZIP_STORED_EXTENSIONS: ReadonlySet<string> = new Set([
  '.jpg',
  '.jpeg',
  '.jpe',
  '.png',
  '.webp',
  '.avif',
  '.heic',
  '.heif',
  '.gif',
  '.tif',
  '.tiff',
  '.psd',
  '.zip',
  '.gz',
  '.mp4',
  '.mov',
  '.pdf',
]);

/** Above this, even a deflatable entry is stored instead of held in memory. */
const BUFFERED_DEFLATE_LIMIT = 8 * 1024 * 1024;

const LOCAL_HEADER_SIG = 0x04034b50;
const CENTRAL_HEADER_SIG = 0x02014b50;
const END_OF_CENTRAL_SIG = 0x06054b50;
const DATA_DESCRIPTOR_SIG = 0x08074b50;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Buffer, seed = 0): number {
  let crc = (seed ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipStreamEntry {
  /** Path inside the archive, `/` separated. Normalised to NFC. */
  entryName: string;
  /** File on disk, streamed. One of `sourcePath` / `data` must be set. */
  sourcePath?: string;
  /** Small in-memory payload. */
  data?: Buffer;
}

export interface ZipStreamResult {
  entriesWritten: number;
  /** Raw bytes of the archive on disk. */
  archiveBytes: number;
  /** Sum of the entry payloads before compression. */
  payloadBytes: number;
  storedEntries: number;
  deflatedEntries: number;
}

interface CentralRecord {
  nameBuf: Buffer;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
  /** Data-descriptor entries carry bit 3 in the local header. */
  usedDescriptor: boolean;
}

/**
 * Writes to a stream and waits for it to drain, so backpressure is respected instead of ignored. The error listener
 * is installed once by the caller: adding one per write leaks listeners on a large archive.
 */
async function writeChunk(
  out: fs.WriteStream,
  chunk: Buffer,
  currentError: () => Error | null,
): Promise<void> {
  const failed = currentError();
  if (failed) throw failed;
  if (out.write(chunk)) return;
  await new Promise<void>((resolve) => {
    const onDrain = (): void => {
      cleanup();
      resolve();
    };
    const onClose = (): void => {
      cleanup();
      resolve();
    };
    const cleanup = (): void => {
      out.off('drain', onDrain);
      out.off('close', onClose);
    };
    out.once('drain', onDrain);
    out.once('close', onClose);
  });
  const afterWait = currentError();
  if (afterWait) throw afterWait;
}

function extOf(entryName: string): string {
  return path.extname(entryName).toLowerCase();
}

function assertZip32(sizeOrOffset: number, what: string): void {
  if (sizeOrOffset > 0xffffffff) {
    throw new Error(
      `ZIP64 is not supported: ${what} exceeds 4 GiB. Split the selection into smaller exports.`,
    );
  }
}

/**
 * Streams `entries` into a ZIP file and returns what was written. Entries are written in the given order, one at a
 * time; the caller can pass a generator so that nothing beyond the current entry is materialised.
 */
export async function writeZipStreaming(
  targetPath: string,
  entries: Iterable<ZipStreamEntry> | AsyncIterable<ZipStreamEntry>,
): Promise<ZipStreamResult> {
  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });

  const central: CentralRecord[] = [];
  let offset = 0;
  let payloadBytes = 0;
  let storedEntries = 0;
  let deflatedEntries = 0;

  const out = fs.createWriteStream(targetPath, { highWaterMark: CHUNK_BYTES });
  let streamError: Error | null = null;
  out.on('error', (err: Error) => {
    streamError = err;
  });
  const currentError = (): Error | null => streamError;
  const closed = new Promise<void>((resolve, reject) => {
    out.once('error', reject);
    out.once('close', () => resolve());
  });

  try {
    for await (const entry of entries) {
      const nameBuf = Buffer.from(toNfc(entry.entryName).replace(/\\/g, '/'), 'utf8');
      const ext = extOf(entry.entryName);
      const sourcePath = entry.sourcePath;
      const size = sourcePath ? (await fs.promises.stat(sourcePath)).size : (entry.data?.length ?? 0);

      // Small, non-precompressed entries are worth deflating: buffer them, so the header can carry the real values.
      const deflate = !ZIP_STORED_EXTENSIONS.has(ext) && size <= BUFFERED_DEFLATE_LIMIT;

      if (deflate) {
        const raw = sourcePath
          ? await fs.promises.readFile(sourcePath)
          : (entry.data as Buffer);
        const compressed = zlib.deflateRawSync(raw);
        const stored = compressed.length < raw.length;
        const payload = stored ? compressed : raw;
        const method = stored ? 8 : 0;
        const crc = crc32(raw);

        assertZip32(payload.length, `entry "${entry.entryName}"`);
        await writeChunk(out, buildLocalHeader(nameBuf, method, crc, payload.length, raw.length, false), currentError);
        await writeChunk(out, nameBuf, currentError);
        await writeChunk(out, payload, currentError);

        central.push({
          nameBuf,
          method,
          crc,
          compressedSize: payload.length,
          uncompressedSize: raw.length,
          localOffset: offset,
          usedDescriptor: false,
        });
        offset += 30 + nameBuf.length + payload.length;
        payloadBytes += raw.length;
        if (stored) deflatedEntries++;
        else storedEntries++;
        continue;
      }

      // Streaming path: STORE, CRC and sizes computed chunk by chunk, values carried in a data descriptor.
      const usedDescriptor = true;
      const localOffset = offset;
      assertZip32(localOffset, `offset of "${entry.entryName}"`);
      await writeChunk(out, buildLocalHeader(nameBuf, 0, 0, 0, 0, usedDescriptor), currentError);
      await writeChunk(out, nameBuf, currentError);
      offset += 30 + nameBuf.length;

      let crc = 0;
      let written = 0;
      const source: AsyncIterable<Buffer> = sourcePath
        ? fs.createReadStream(sourcePath, { highWaterMark: CHUNK_BYTES })
        : Readable_from(entry.data as Buffer);

      for await (const chunk of source) {
        crc = crc32(chunk, crc);
        written += chunk.length;
        payloadBytes += chunk.length;
        assertZip32(written, `entry "${entry.entryName}"`);
        await writeChunk(out, chunk, currentError);
      }
      offset += written;

      await writeChunk(out, buildDataDescriptor(crc, written, written), currentError);
      offset += 16;

      central.push({
        nameBuf,
        method: 0,
        crc,
        compressedSize: written,
        uncompressedSize: written,
        localOffset,
        usedDescriptor,
      });
      storedEntries++;
    }

    // Central directory
    const centralStart = offset;
    for (const record of central) {
      const header = Buffer.alloc(46);
      header.writeUInt32LE(CENTRAL_HEADER_SIG, 0);
      header.writeUInt16LE(20, 4); // version made by
      header.writeUInt16LE(20, 6); // version needed
      header.writeUInt16LE(record.usedDescriptor ? 0x0800 | 0x0008 : 0x0800, 8);
      header.writeUInt16LE(record.method, 10);
      header.writeUInt16LE(0, 12); // mod time
      header.writeUInt16LE(0x21, 14); // mod date (1980-01-01), keeps exports byte-stable
      header.writeUInt32LE(record.crc, 16);
      header.writeUInt32LE(record.compressedSize, 20);
      header.writeUInt32LE(record.uncompressedSize, 24);
      header.writeUInt16LE(record.nameBuf.length, 28);
      header.writeUInt16LE(0, 30); // extra length
      header.writeUInt16LE(0, 32); // comment length
      header.writeUInt16LE(0, 34); // disk number
      header.writeUInt16LE(0, 36); // internal attributes
      header.writeUInt32LE(0, 38); // external attributes
      header.writeUInt32LE(record.localOffset, 42);
      await writeChunk(out, header, currentError);
      await writeChunk(out, record.nameBuf, currentError);
      offset += 46 + record.nameBuf.length;
    }
    const centralSize = offset - centralStart;

    assertZip32(offset, 'archive');
    assertZip32(centralSize, 'central directory');
    if (central.length > 0xffff) {
      throw new Error('ZIP64 is not supported: more than 65535 entries in one export.');
    }

    const end = Buffer.alloc(22);
    end.writeUInt32LE(END_OF_CENTRAL_SIG, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(central.length, 8);
    end.writeUInt16LE(central.length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(centralStart, 16);
    end.writeUInt16LE(0, 20); // comment length
    await writeChunk(out, end, currentError);
    offset += end.length;

    await new Promise<void>((resolve) => out.end(() => resolve()));
    await closed;

    return {
      entriesWritten: central.length,
      archiveBytes: offset,
      payloadBytes,
      storedEntries,
      deflatedEntries,
    };
  } catch (err) {
    out.destroy();
    await closed.catch(() => undefined);
    await fs.promises.rm(targetPath, { force: true });
    throw err;
  }
}

function buildLocalHeader(
  nameBuf: Buffer,
  method: number,
  crc: number,
  compressedSize: number,
  uncompressedSize: number,
  usedDescriptor: boolean,
): Buffer {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(LOCAL_HEADER_SIG, 0);
  header.writeUInt16LE(20, 4); // version needed 2.0
  header.writeUInt16LE(usedDescriptor ? 0x0800 | 0x0008 : 0x0800, 6); // UTF-8 + optional descriptor
  header.writeUInt16LE(method, 8);
  header.writeUInt16LE(0, 10); // mod time
  header.writeUInt16LE(0x21, 12); // mod date
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(compressedSize, 18);
  header.writeUInt32LE(uncompressedSize, 22);
  header.writeUInt16LE(nameBuf.length, 26);
  header.writeUInt16LE(0, 28); // extra length
  return header;
}

function buildDataDescriptor(crc: number, compressedSize: number, uncompressedSize: number): Buffer {
  const descriptor = Buffer.alloc(16);
  descriptor.writeUInt32LE(DATA_DESCRIPTOR_SIG, 0);
  descriptor.writeUInt32LE(crc, 4);
  descriptor.writeUInt32LE(compressedSize, 8);
  descriptor.writeUInt32LE(uncompressedSize, 12);
  return descriptor;
}

/** One-shot async iterable over an in-memory buffer, chunked so the write path is identical. */
function Readable_from(buf: Buffer): AsyncIterable<Buffer> {
  return {
    async *[Symbol.asyncIterator]() {
      for (let start = 0; start < buf.length; start += CHUNK_BYTES) {
        yield buf.subarray(start, Math.min(start + CHUNK_BYTES, buf.length));
      }
    },
  };
}
