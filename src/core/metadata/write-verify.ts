import fs from 'node:fs';
import path from 'node:path';
import type { FsEntryStat } from '../platform/types';
import type { ExifToolEngine, RawTagRecord } from './exiftool-adapter';
import {
  detectMalformedNamespaceWarnings,
  isKnownTekaProperty,
  parseTekaWritePlanArg,
  verifyPngXmpBeforeIdat,
} from './namespace';
import { normalizeIsoDate } from './reader';
import sharp from 'sharp';

export const XMP_APP1_MAX_BYTES = 65_502;
export const XMP_APP1_WARNING_BYTES = 56 * 1024;
export const XMP_SCAN_WINDOW_BYTES = 256 * 1024;
const SEVERE_VALIDATE_WARNING_RE = /format error|corrupt|truncated|bad format/i;
const JPEG_STANDARD_XMP_HEADER = Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'ascii');
const JPEG_EXTENDED_XMP_HEADER = Buffer.from('http://ns.adobe.com/xmp/extension/\0', 'ascii');


export class ConcurrentFileModificationError extends Error {
  readonly filePath: string;
  readonly beforeStat: FsEntryStat;
  readonly afterStat: FsEntryStat;

  constructor(filePath: string, beforeStat: FsEntryStat, afterStat: FsEntryStat) {
    super(
      `Concurrent external modification detected for ${path.basename(filePath)} (size/mtime/inode changed before commit).`,
    );
    this.name = 'ConcurrentFileModificationError';
    this.filePath = filePath;
    this.beforeStat = beforeStat;
    this.afterStat = afterStat;
  }
}

export type MetadataValidationStage =
  | 'pre_validate'
  | 'write'
  | 'post_validate'
  | 'digest'
  | 'teka_readback'
  | 'raw_tag_readback'
  | 'png_order'
  | 'raster'
  | 'namespace';

export class MetadataValidationError extends Error {
  readonly filePath: string;
  readonly stage: MetadataValidationStage;
  readonly details: string[];

  constructor(
    filePath: string,
    stage: MetadataValidationStage,
    details: string[],
    message?: string,
    options?: { cause?: unknown },
  ) {
    super(
      message ??
        `Metadata validation failed (${stage}) for ${path.basename(filePath)}: ${details.join('; ')}`,
      options,
    );
    this.name = 'MetadataValidationError';
    this.filePath = filePath;
    this.stage = stage;
    this.details = details;
  }
}



export interface LegacyCleanupPreview {
  totalFiles: number;
  affectedFiles: number;
  tokenCounts: Record<string, number>;
  totalTokensToRemove: number;
  affectedPaths: string[];
}

export interface LegacyCleanupResult {
  txId: string;
  processedFiles: number;
  cleanedFiles: number;
  tokensRemoved: number;
  skippedFiles: Array<{ filePath: string; reason: string }>;
}

export interface LegacyUndoResult {
  txId: string;
  restoredFiles: number;
  skippedFiles: Array<{ filePath: string; reason: string }>;
}

export interface JpegXmpApp1Stats {
  standardXmpBytes: number;
  standardApp1SegmentLength: number;
  headroomBytes: number;
  extendedXmpSegmentCount: number;
  extendedXmpBytes: number;
}

async function readWindow(
  handle: fs.promises.FileHandle,
  offset: number,
  length: number,
): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  const buf = Buffer.alloc(length);
  let totalRead = 0;
  while (totalRead < length) {
    const { bytesRead } = await handle.read(
      buf,
      totalRead,
      length - totalRead,
      offset + totalRead,
    );
    if (bytesRead === 0) break;
    totalRead += bytesRead;
  }
  return totalRead === length ? buf : buf.subarray(0, totalRead);
}

/**
 * Measures the serialized XMP packet size in bytes inside an in-memory buffer.
 */
export function measureXmpPacketBytesFromBuffer(buf: Buffer): number | null {
  const xpacketStart = buf.indexOf('<?xpacket begin');
  if (xpacketStart !== -1) {
    const endMarker = Buffer.from('<?xpacket end', 'ascii');
    const endIdx = buf.indexOf(endMarker, xpacketStart);
    if (endIdx !== -1) {
      const closeBracket = buf.indexOf('?>', endIdx);
      if (closeBracket !== -1) {
        return closeBracket + 2 - xpacketStart;
      }
    }
  }
  const metaStart = buf.indexOf('<x:xmpmeta');
  if (metaStart !== -1) {
    const metaEndMarker = Buffer.from('</x:xmpmeta>', 'ascii');
    const metaEnd = buf.indexOf(metaEndMarker, metaStart);
    if (metaEnd !== -1) {
      return metaEnd + metaEndMarker.length - metaStart;
    }
  }
  return null;
}

/**
 * Measures the serialized XMP packet size in bytes inside a media container using bounded reads,
 * used to warn when an embedded packet approaches the 64 KiB JPEG APP1 limit.
 */
export async function measureXmpPacketBytes(filePath: string): Promise<number | null> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const fileSize = (await handle.stat()).size;
    if (fileSize === 0) return null;

    const headLen = Math.min(fileSize, XMP_SCAN_WINDOW_BYTES);
    const headBuf = await readWindow(handle, 0, headLen);
    const headHit = measureXmpPacketBytesFromBuffer(headBuf);
    if (headHit !== null) return headHit;

    if (fileSize <= XMP_SCAN_WINDOW_BYTES) return null;

    const xpacketIdx = headBuf.indexOf('<?xpacket begin');
    const metaIdx = headBuf.indexOf('<x:xmpmeta');
    const startCandidates = [xpacketIdx, metaIdx].filter((idx) => idx !== -1);
    if (startCandidates.length > 0) {
      const startIdx = Math.min(...startCandidates);
      const contLen = Math.min(fileSize - startIdx, XMP_SCAN_WINDOW_BYTES);
      const contBuf = await readWindow(handle, startIdx, contLen);
      const contHit = measureXmpPacketBytesFromBuffer(contBuf);
      if (contHit !== null) return contHit;
    }

    const tailOffset = Math.max(headLen, fileSize - XMP_SCAN_WINDOW_BYTES);
    const tailBuf = await readWindow(handle, tailOffset, fileSize - tailOffset);
    const tailHit = measureXmpPacketBytesFromBuffer(tailBuf);
    if (tailHit !== null) return tailHit;

    if (
      tailOffset > headLen &&
      (tailBuf.indexOf('<?xpacket end') !== -1 || tailBuf.indexOf('</x:xmpmeta>') !== -1)
    ) {
      const prevStart = Math.max(headLen, tailOffset - XMP_SCAN_WINDOW_BYTES);
      const prevBuf = await readWindow(handle, prevStart, tailOffset - prevStart);
      const combinedHit = measureXmpPacketBytesFromBuffer(Buffer.concat([prevBuf, tailBuf]));
      if (combinedHit !== null) return combinedHit;
    }

    return null;
  } finally {
    await handle.close();
  }
}

/**
 * Inspects JPEG APP1 segments to measure standard XMP size, headroom below APP1 limit,
 * and ExtendedXMP chunks without reading image scan data.
 */
export async function inspectJpegXmpApp1(filePath: string): Promise<JpegXmpApp1Stats | null> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const fileSize = (await handle.stat()).size;
    if (fileSize < 2) return null;

    const soi = await readWindow(handle, 0, 2);
    if (soi.length < 2 || soi[0] !== 0xff || soi[1] !== 0xd8) {
      return null;
    }

    let standardXmpBytes = 0;
    let standardApp1SegmentLength = 0;
    let extendedXmpSegmentCount = 0;
    let extendedXmpBytes = 0;

    let offset = 2;
    while (offset + 2 <= fileSize) {
      const hdr = await readWindow(handle, offset, Math.min(64, fileSize - offset));
      if (hdr.length < 2 || hdr[0] !== 0xff) break;

      let pos = 1;
      while (pos < hdr.length && hdr[pos] === 0xff) {
        pos += 1;
      }
      if (pos >= hdr.length) {
        offset += hdr.length - 1;
        continue;
      }

      const marker = hdr[pos];
      offset += pos + 1;

      if (marker === 0xda || marker === 0xd9 || marker === 0x00) {
        break;
      }
      if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) {
        continue;
      }

      if (offset + 2 > fileSize) break;
      let segmentLength: number;
      if (pos + 2 < hdr.length) {
        segmentLength = hdr.readUInt16BE(pos + 1);
      } else {
        const lenBuf = await readWindow(handle, offset, 2);
        if (lenBuf.length < 2) break;
        segmentLength = lenBuf.readUInt16BE(0);
      }

      if (segmentLength < 2 || offset + segmentLength > fileSize) {
        break;
      }

      if (marker === 0xe1 && segmentLength >= 2 + JPEG_STANDARD_XMP_HEADER.length) {
        const prefixLen = Math.min(segmentLength - 2, JPEG_EXTENDED_XMP_HEADER.length);
        const prefix = await readWindow(handle, offset + 2, prefixLen);
        if (
          prefix.length >= JPEG_STANDARD_XMP_HEADER.length &&
          prefix.subarray(0, JPEG_STANDARD_XMP_HEADER.length).equals(JPEG_STANDARD_XMP_HEADER)
        ) {
          standardApp1SegmentLength = segmentLength;
          standardXmpBytes = segmentLength - 2 - JPEG_STANDARD_XMP_HEADER.length;
        } else if (
          prefix.length >= JPEG_EXTENDED_XMP_HEADER.length &&
          prefix.subarray(0, JPEG_EXTENDED_XMP_HEADER.length).equals(JPEG_EXTENDED_XMP_HEADER)
        ) {
          extendedXmpSegmentCount += 1;
          extendedXmpBytes += Math.max(0, segmentLength - 2 - JPEG_EXTENDED_XMP_HEADER.length - 40);
        }
      }

      offset += segmentLength;
    }

    return {
      standardXmpBytes,
      standardApp1SegmentLength,
      headroomBytes: XMP_APP1_MAX_BYTES - standardXmpBytes,
      extendedXmpSegmentCount,
      extendedXmpBytes,
    };
  } finally {
    await handle.close();
  }
}

export interface TekaRemovedValuesExpectation {
  readonly absent: readonly string[];
  readonly include?: readonly string[];
}

function isTekaRemovedValuesExpectation(value: unknown): value is TekaRemovedValuesExpectation {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Array.isArray((value as { absent?: unknown }).absent)
  );
}

/**
 * Extracts expected `XMP-teka:*` values from a write plan's CLI args and/or JSON payload
 * so post-write readback can verify every intended property.
 */
export function extractExpectedTekaFromWritePlan(
  jsonPayload?: Record<string, unknown>,
  args?: readonly string[],
): Record<string, unknown> {
  const expected: Record<string, unknown> = {};
  const assignedProps = new Set<string>();

  if (args) {
    for (const arg of args) {
      const parsed = parseTekaWritePlanArg(arg);
      if (!parsed) continue;
      if (!isKnownTekaProperty(parsed.property)) {
        throw new Error(`Unknown XMP-teka property in write plan args: ${parsed.property}`);
      }
      if (parsed.operator === '=') {
        assignedProps.add(parsed.property);
        expected[parsed.property] = parsed.value.length === 0 ? null : parsed.value;
      } else if (parsed.operator === '+=') {
        const existing = expected[parsed.property];
        if (isTekaRemovedValuesExpectation(existing)) {
          const nextAbsent = existing.absent.filter((v) => v !== parsed.value);
          const nextInclude = existing.include ? [...existing.include] : [];
          if (!nextInclude.includes(parsed.value)) nextInclude.push(parsed.value);
          expected[parsed.property] = { absent: nextAbsent, include: nextInclude };
        } else if (Array.isArray(existing)) {
          existing.push(parsed.value);
        } else if (typeof existing === 'string') {
          expected[parsed.property] = [existing, parsed.value];
        } else {
          expected[parsed.property] = [parsed.value];
        }
      } else if (parsed.operator === '-=') {
        const existing = expected[parsed.property];
        if (assignedProps.has(parsed.property)) {
          if (Array.isArray(existing)) {
            const remaining = existing.filter((v) => String(v) !== parsed.value);
            expected[parsed.property] = remaining.length > 0 ? remaining : null;
          } else if (typeof existing === 'string') {
            if (existing === parsed.value) expected[parsed.property] = null;
          }
        } else if (isTekaRemovedValuesExpectation(existing)) {
          const nextAbsent = existing.absent.includes(parsed.value)
            ? [...existing.absent]
            : [...existing.absent, parsed.value];
          const nextInclude = (existing.include ?? []).filter((v) => v !== parsed.value);
          expected[parsed.property] =
            nextInclude.length > 0
              ? { absent: nextAbsent, include: nextInclude }
              : { absent: nextAbsent };
        } else if (Array.isArray(existing)) {
          const nextInclude = existing.map((v) => String(v)).filter((v) => v !== parsed.value);
          expected[parsed.property] =
            nextInclude.length > 0
              ? { absent: [parsed.value], include: nextInclude }
              : { absent: [parsed.value] };
        } else {
          expected[parsed.property] = { absent: [parsed.value] };
        }
      }
    }
  }

  if (jsonPayload) {
    for (const [key, val] of Object.entries(jsonPayload)) {
      if (!key.startsWith('XMP-teka:')) continue;
      const prop = key.slice('XMP-teka:'.length);
      if (!isKnownTekaProperty(prop)) {
        throw new Error(`Unknown XMP-teka property in write plan JSON payload: ${prop}`);
      }
      if (val === undefined) continue;
      expected[prop] = Array.isArray(val) ? [...val] : val;
    }
  }

  return expected;
}

/**
 * Runs pre-write `-validate` and malformed-namespace checks on the source file.
 */
export async function validateSourceBeforeWrite(
  filePath: string,
  exiftool: ExifToolEngine,
): Promise<{ warnings: string[] }> {
  const val = await exiftool.validateFile(filePath);

  for (const w of val.warnings) {
    console.warn(`[TEKA][validate:before] ${path.basename(filePath)}: ${w}`);
  }

  const nsFindings = detectMalformedNamespaceWarnings(val.warnings, val.raw);
  if (nsFindings.length > 0) {
    throw new MetadataValidationError(filePath, 'namespace', nsFindings);
  }

  const fatalWarnings = val.warnings.filter((w) => SEVERE_VALIDATE_WARNING_RE.test(w));
  if (!val.valid || val.errors.length > 0 || fatalWarnings.length > 0) {
    const details = [...val.errors, ...fatalWarnings];
    for (const d of details) {
      console.error(`[TEKA][validate:before] ${path.basename(filePath)}: ${d}`);
    }
    throw new MetadataValidationError(filePath, 'pre_validate', details);
  }

  return { warnings: val.warnings };
}

function normalizeTagList(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val.map((v) => String(v));
  }
  if (val === undefined || val === null) {
    return [];
  }
  return [String(val)];
}

function tekaValuesMatch(prop: string, expected: unknown, actual: unknown): boolean {
  if (expected === null || expected === undefined) {
    if (actual === undefined || actual === null) return true;
    return Array.isArray(actual) && actual.length === 0;
  }

  if (Array.isArray(expected)) {
    const expList = expected.map((v) => String(v));
    const actList = normalizeTagList(actual);
    if (expList.length !== actList.length) return false;
    return expList.every((v, i) => v === actList[i]);
  }

  if (isTekaRemovedValuesExpectation(expected)) {
    const actList = normalizeTagList(actual);
    if (expected.absent.some((v) => actList.includes(v))) return false;
    if (expected.include && !expected.include.every((v) => actList.includes(v))) return false;
    return true;
  }

  if (actual === undefined || actual === null) return false;

  if (prop === 'EventOpen' || prop === 'EventClose') {
    const expDate = normalizeIsoDate(String(expected));
    const actDate = normalizeIsoDate(String(actual));
    return expDate !== null && expDate === actDate;
  }

  if (prop === 'StackOrder' || prop === 'EventYear') {
    const expNum = Number(expected);
    const actNum = Number(actual);
    return Number.isFinite(expNum) && expNum === actNum;
  }

  return String(actual) === String(expected);
}

/**
 * A3 readback sentinel: the tag MUST be absent after the write. Absence is asserted, not omitted —
 * a restore plan names every restorable tag it expects and marks the ones it expects gone.
 */
export const ABSENT_RAW_TAG: unique symbol = Symbol('teka.absentRawTag');

function isPlainObjectValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A3 deep comparator for a raw ExifTool value: object key order is irrelevant, array order is
 * retained (keyword lists are ordered data), every nested member must match, and a missing value
 * never equals a present one. Number/numeric-string twins compare equal because ExifTool emits a
 * numeric tag as either depending on the call shape.
 */
export function rawTagValuesEqual(expected: unknown, actual: unknown): boolean {
  if (expected === ABSENT_RAW_TAG || expected === null) {
    return actual === undefined || actual === null;
  }
  if (actual === undefined || actual === null) return false;

  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) return false;
    if (expected.length !== actual.length) return false;
    return expected.every((item, index) => rawTagValuesEqual(item, actual[index]));
  }

  if (isPlainObjectValue(expected) || isPlainObjectValue(actual)) {
    if (!isPlainObjectValue(expected) || !isPlainObjectValue(actual)) return false;
    const expectedKeys = Object.keys(expected).sort();
    const actualKeys = Object.keys(actual).sort();
    if (expectedKeys.length !== actualKeys.length) return false;
    return expectedKeys.every(
      (key, index) =>
        key === actualKeys[index] && rawTagValuesEqual(expected[key], actual[key]),
    );
  }

  if (expected === actual) return true;
  const bothNumeric =
    (typeof expected === 'number' || typeof expected === 'string') &&
    (typeof actual === 'number' || typeof actual === 'string') &&
    String(expected).trim().length > 0 &&
    String(actual).trim().length > 0 &&
    Number.isFinite(Number(expected)) &&
    Number.isFinite(Number(actual));
  return bothNumeric && Number(expected) === Number(actual);
}

/**
 * Verifies a staged output file in ONE ExifTool call plus raster decode,
 * PNG `iTXt`-before-`IDAT`, and APP1 packet-size checks before committing into the archive.
 */
export async function verifyStagedMetadataFile(params: {
  stagedPath: string;
  originalPath: string;
  exiftool: ExifToolEngine;
  stampIptcDigest?: boolean;
  expectedTeka?: Record<string, unknown>;
  /**
   * P4 H3/H4 seam: every expected raw `tag -> value` must deep-equal the post-write readback
   * (array order retained). A value of `ABSENT_RAW_TAG` (or `null`) asserts the tag is ABSENT —
   * omission from this map asserts nothing. `expectedTeka` keeps its historical, narrower
   * behaviour for existing callers.
   */
  expectedRawTags?: Record<string, unknown>;
}): Promise<{
  rawTags: RawTagRecord;
  warnings: string[];
  digestVerified: boolean;
  pngOrderVerified: boolean | null;
  xmpPacketBytes: number | null;
  xmpPacketSizeWarning: boolean;
}> {
  const { stagedPath, originalPath, exiftool, stampIptcDigest, expectedTeka, expectedRawTags } = params;
  const postVal = await exiftool.verifyWrittenFile(stagedPath);

  for (const w of postVal.warnings) {
    console.warn(`[TEKA][validate:after] ${path.basename(originalPath)}: ${w}`);
  }

  const nsFindings = detectMalformedNamespaceWarnings(postVal.warnings, postVal.raw);
  if (nsFindings.length > 0) {
    throw new MetadataValidationError(originalPath, 'namespace', nsFindings);
  }

  const fatalWarnings = postVal.warnings.filter((w) => SEVERE_VALIDATE_WARNING_RE.test(w));
  if (!postVal.valid || postVal.errors.length > 0 || fatalWarnings.length > 0) {
    const details = [...postVal.errors, ...fatalWarnings];
    for (const d of details) {
      console.error(`[TEKA][validate:after] ${path.basename(originalPath)}: ${d}`);
    }
    throw new MetadataValidationError(originalPath, 'post_validate', details);
  }

  let digestVerified = false;
  const currentDigest = postVal.raw['File:CurrentIPTCDigest'];
  const storedDigest = postVal.raw['Photoshop:IPTCDigest'];
  if (typeof currentDigest === 'string' && currentDigest.length > 0) {
    const hasStoredDigest = typeof storedDigest === 'string' && storedDigest.length > 0;
    if (stampIptcDigest !== false || hasStoredDigest) {
      if (storedDigest !== currentDigest) {
        const msg = `IPTC digest mismatch after write (stored=${String(storedDigest ?? 'missing')}, current=${currentDigest})`;
        console.error(`[TEKA][digest] ${path.basename(originalPath)}: ${msg}`);
        throw new MetadataValidationError(originalPath, 'digest', [msg]);
      }
      digestVerified = true;
    }
  }

  if (expectedTeka) {
    const mismatches: string[] = [];
    for (const [prop, expected] of Object.entries(expectedTeka)) {
      const actual = postVal.raw[`XMP-teka:${prop}`];
      if (!tekaValuesMatch(prop, expected, actual)) {
        mismatches.push(
          `XMP-teka:${prop} expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`,
        );
      }
    }
    if (mismatches.length > 0) {
      throw new MetadataValidationError(originalPath, 'teka_readback', mismatches);
    }
  }

  if (expectedRawTags) {
    const mismatches: string[] = [];
    for (const [tag, expected] of Object.entries(expectedRawTags)) {
      const actual = postVal.raw[tag];
      if (!rawTagValuesEqual(expected, actual)) {
        const expectedLabel =
          expected === ABSENT_RAW_TAG || expected === null
            ? '<absent>'
            : JSON.stringify(expected);
        mismatches.push(`${tag} expected=${expectedLabel} actual=${JSON.stringify(actual)}`);
      }
    }
    if (mismatches.length > 0) {
      throw new MetadataValidationError(originalPath, 'raw_tag_readback', mismatches);
    }
  }

  const ext = path.extname(stagedPath).toLowerCase();
  if (ext !== '.dng') {
    try {
      const imgMeta = await sharp(stagedPath, { failOn: 'none' }).metadata();
      if (!imgMeta.width || !imgMeta.height) {
        throw new MetadataValidationError(originalPath, 'raster', [
          `Staged raster verification returned empty dimensions (${imgMeta.width}x${imgMeta.height})`,
        ]);
      }
    } catch (err) {
      if (err instanceof MetadataValidationError) throw err;
      throw new MetadataValidationError(
        originalPath,
        'raster',
        [err instanceof Error ? err.message : String(err)],
        undefined,
        { cause: err },
      );
    }
  }

  let pngOrderVerified: boolean | null = null;
  if (ext === '.png') {
    const order = await verifyPngXmpBeforeIdat(stagedPath);
    if (!order.hasXmpChunk || !order.xmpBeforeIdat) {
      throw new MetadataValidationError(originalPath, 'png_order', [
        `PNG XMP iTXt chunk must precede first IDAT (hasXmp=${order.hasXmpChunk}, xmpOffset=${order.xmpOffset}, firstIdat=${order.firstIdatOffset})`,
      ]);
    }
    pngOrderVerified = true;
  }

  const xmpPacketBytes = await measureXmpPacketBytes(stagedPath).catch(() => null);
  const xmpPacketSizeWarning =
    xmpPacketBytes !== null && xmpPacketBytes > XMP_APP1_WARNING_BYTES;
  if (xmpPacketSizeWarning) {
    console.warn(
      `[TEKA][xmp-size] ${path.basename(originalPath)}: XMP packet is ${xmpPacketBytes} bytes (exceeds ${XMP_APP1_WARNING_BYTES}-byte threshold approaching 64 KiB APP1 limit).`,
    );
  }

  return {
    rawTags: postVal.raw,
    warnings: postVal.warnings,
    digestVerified,
    pngOrderVerified,
    xmpPacketBytes,
    xmpPacketSizeWarning,
  };
}
