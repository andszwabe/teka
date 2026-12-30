import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isProprietaryRawExtension, metadataWriteStrategy } from '../scanner/classify';

export const TEKA_NAMESPACE_PREFIX = 'teka';
export const TEKA_NAMESPACE_URI = 'http://ns.teka.app/1.0/';

/**
 * Closed list of all 19 core properties registered in `packaging/teka.config`.
 */
export const TEKA_PROPERTIES = [
  'AssetType',
  'ShotVariant',
  'ImageVariant',
  'ShotNote',
  'ShotDescription',
  'StackOrder', // legacy: read as a fallback, never written (docs/60 §3)
  'Destinations',
  'ImportSession',
  'SourceRawHash',
  'SourceRawName',
  'EventID', // permanent event identity, `ev_<uuid>` (docs/60 §3)
  'EventKind',
  'EventYear',
  'EventOpen',
  'EventClose',
  'EventComposition',
  'WorkTypes',
  'MediumParts',
  'LockedFields',
] as const;

export type TekaPropertyName = (typeof TEKA_PROPERTIES)[number];

/**
 * Phase 2 provenance audit properties registered in `packaging/teka.config` (D-61).
 */
export const TEKA_PROVENANCE_PROPERTIES = [
  'SchemaVersion',
  'LinkStatus',
  'MatchMethod',
  'MatchConfidence',
  'MatchEvidence',
  'AssetPDQ',
  'MasterImageDataSHA256',
  'MetadataSeal',
] as const;

export type TekaProvenancePropertyName = (typeof TEKA_PROVENANCE_PROPERTIES)[number];

export const ALL_TEKA_PROPERTIES = [
  ...TEKA_PROPERTIES,
  ...TEKA_PROVENANCE_PROPERTIES,
] as const;

export type AllTekaPropertyName = (typeof ALL_TEKA_PROPERTIES)[number];
export const ALL_TEKA_PROPERTY_SET: ReadonlySet<string> = new Set(ALL_TEKA_PROPERTIES);

export function isKnownTekaProperty(name: string): name is AllTekaPropertyName {
  return ALL_TEKA_PROPERTY_SET.has(name);
}

export type TekaWritePlanArgOperator = '=' | '+=' | '-=';

export interface ParsedTekaWritePlanArg {
  property: string;
  operator: TekaWritePlanArgOperator;
  value: string;
}

const TEKA_ARG_PREFIX = '-XMP-teka:';
const TEKA_ARG_OPERATOR_RE = /\+=|-=|=/;

/**
 * Parses a single ExifTool CLI argument targeting the `XMP-teka:` namespace
 * (`-XMP-teka:<Property>=<value>`, `+=<value>`, or `-=<value>`).
 * Returns `null` for non-`XMP-teka:` arguments or arguments without a write operator.
 */
export function parseTekaWritePlanArg(arg: string): ParsedTekaWritePlanArg | null {
  if (!arg.startsWith(TEKA_ARG_PREFIX)) return null;
  const body = arg.slice(TEKA_ARG_PREFIX.length);
  const match = TEKA_ARG_OPERATOR_RE.exec(body);
  if (!match || match.index === undefined) return null;
  const operator = match[0] as TekaWritePlanArgOperator;
  const property = body.slice(0, match.index);
  const value = body.slice(match.index + operator.length);
  return { property, operator, value };
}

export const PROVENANCE_XMP_SCHEMA_VERSION = '1';
export const PROVENANCE_REGISTRY_ORG_ID = 'urn:teka:source-sha256:v1';

const URL_NAMESPACE_UUID = '6ba7b811-9dad-11d1-80b4-00c04fd430c8';

function uuidToBytes(uuid: string): Buffer {
  const hex = uuid.replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) {
    throw new Error(`Invalid UUID: ${uuid}`);
  }
  return Buffer.from(hex, 'hex');
}

function bytesToUuid(bytes: Buffer): string {
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

/**
 * Deterministic RFC 4122 §4.3 UUIDv5 generator using SHA-1.
 */
export function uuidv5(namespaceUuid: string, name: string): string {
  const nsBytes = uuidToBytes(namespaceUuid);
  const nameBytes = Buffer.from(name, 'utf8');
  const digest = crypto.createHash('sha1').update(nsBytes).update(nameBytes).digest();
  const out = Buffer.from(digest.subarray(0, 16));
  out[6] = (out[6] & 0x0f) | 0x50;
  out[8] = (out[8] & 0x3f) | 0x80;
  return bytesToUuid(out);
}

/**
 * TEKA's deterministic UUIDv5 namespace derived from `TEKA_NAMESPACE_URI`.
 */
export const TEKA_NS = uuidv5(URL_NAMESPACE_UUID, TEKA_NAMESPACE_URI);

/**
 * Derives `xmpMM:OriginalDocumentID` / `xmpMM:DerivedFromDocumentID` deterministically
 * from the source RAW file's SHA-256 hex digest.
 */
export function deriveSourceDocumentId(sourceSha256: string): string {
  return uuidv5(TEKA_NS, sourceSha256.trim().toLowerCase());
}

/**
 * Enforces TEKA's container metadata path guard via `metadataWriteStrategy(ext)`:
 * - `'embedded'` (`.tif`, `.tiff`, `.jpg`, `.jpeg`, `.png`, `.dng`, `.webp`, `.avif`): allowed.
 * - `'index-only'` (`.heic`, `.heif`): allowed (ingest copies & indexes without embedded write).
 * - `'refused'` (proprietary camera RAWs `.cr3`, `.nef`, `.arw`, `.rw2`, etc., and unknown extensions): throws.
 */
export function assertWritableMetadataPath(filePath: string): void {
  const ext = path.extname(filePath).toLowerCase();
  if (isProprietaryRawExtension(ext)) {
    throw new Error(
      `Refusing to write embedded metadata into proprietary RAW file (${ext}): ${path.basename(filePath)}. Proprietary RAW files are strictly read-only.`,
    );
  }
  if (metadataWriteStrategy(ext) === 'refused') {
    throw new Error(`Unsupported metadata write target extension (${ext}): ${filePath}`);
  }
}

export interface PngXmpOrderCheckResult {
  hasXmpChunk: boolean;
  xmpOffset: number | null;
  firstIdatOffset: number | null;
  xmpBeforeIdat: boolean;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_XMP_KEYWORD = Buffer.from('XML:com.adobe.xmp\0', 'ascii');
export const PNG_XMP_HEAD_WINDOW_BYTES = 64 * 1024;

async function readExactWindow(
  handle: fs.promises.FileHandle,
  offset: number,
  length: number,
): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  let totalRead = 0;
  while (totalRead < length) {
    const { bytesRead } = await handle.read(buf, totalRead, length - totalRead, offset + totalRead);
    if (bytesRead === 0) break;
    totalRead += bytesRead;
  }
  return buf.subarray(0, totalRead);
}

/**
 * Inspects a PNG byte buffer to verify whether its `iTXt` XMP chunk precedes the first `IDAT` chunk
 * (Apple Preview silently drops post-`IDAT` XMP chunks).
 */
export function inspectPngXmpChunkOrder(buf: Buffer): PngXmpOrderCheckResult {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Not a valid PNG byte stream (missing PNG signature).');
  }

  let offset = 8;
  let xmpOffset: number | null = null;
  let firstIdatOffset: number | null = null;

  while (offset + 12 <= buf.length) {
    const chunkLen = buf.readUInt32BE(offset);
    const chunkType = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const nextOffset = dataStart + chunkLen + 4;
    if (nextOffset > buf.length) break;

    if (chunkType === 'iTXt' && xmpOffset === null) {
      const dataEnd = dataStart + chunkLen;
      const chunkData = buf.subarray(dataStart, dataEnd);
      if (chunkData.length >= PNG_XMP_KEYWORD.length && chunkData.subarray(0, PNG_XMP_KEYWORD.length).equals(PNG_XMP_KEYWORD)) {
        xmpOffset = offset;
      }
    } else if (chunkType === 'IDAT' && firstIdatOffset === null) {
      firstIdatOffset = offset;
    }

    offset = nextOffset;
    if (chunkType === 'IEND') break;
  }

  const hasXmpChunk = xmpOffset !== null;
  const xmpBeforeIdat = xmpOffset !== null && firstIdatOffset !== null && xmpOffset < firstIdatOffset;

  return {
    hasXmpChunk,
    xmpOffset,
    firstIdatOffset,
    xmpBeforeIdat,
  };
}

export async function verifyPngXmpBeforeIdat(filePath: string): Promise<PngXmpOrderCheckResult> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const fileSize = (await handle.stat()).size;
    const headBuf = await readExactWindow(handle, 0, Math.min(fileSize, PNG_XMP_HEAD_WINDOW_BYTES));
    if (headBuf.length < 8 || !headBuf.subarray(0, 8).equals(PNG_SIGNATURE)) {
      throw new Error('Not a valid PNG byte stream (missing PNG signature).');
    }

    let offset = 8;
    let xmpOffset: number | null = null;
    let firstIdatOffset: number | null = null;

    while (offset + 12 <= fileSize) {
      const header =
        offset + 8 <= headBuf.length
          ? headBuf.subarray(offset, offset + 8)
          : await readExactWindow(handle, offset, 8);
      if (header.length < 8) break;

      const chunkLen = header.readUInt32BE(0);
      const chunkType = header.subarray(4, 8).toString('ascii');
      const dataStart = offset + 8;
      const nextOffset = dataStart + chunkLen + 4;
      if (nextOffset > fileSize) break;

      if (chunkType === 'iTXt' && xmpOffset === null && chunkLen >= PNG_XMP_KEYWORD.length) {
        const kw =
          dataStart + PNG_XMP_KEYWORD.length <= headBuf.length
            ? headBuf.subarray(dataStart, dataStart + PNG_XMP_KEYWORD.length)
            : await readExactWindow(handle, dataStart, PNG_XMP_KEYWORD.length);
        if (kw.equals(PNG_XMP_KEYWORD)) {
          xmpOffset = offset;
        }
      } else if (chunkType === 'IDAT' && firstIdatOffset === null) {
        firstIdatOffset = offset;
      }

      if (chunkType === 'IEND' || (xmpOffset !== null && firstIdatOffset !== null)) {
        break;
      }
      offset = nextOffset;
    }

    return {
      hasXmpChunk: xmpOffset !== null,
      xmpOffset,
      firstIdatOffset,
      xmpBeforeIdat: xmpOffset !== null && firstIdatOffset !== null && xmpOffset < firstIdatOffset,
    };
  } finally {
    await handle.close();
  }
}

const MALFORMED_NAMESPACE_PATTERNS: readonly RegExp[] = [
  /abobe\.com/i,
  /\(ttp:\/\//i,
  /https:\/\/ns\.teka\.app/i,
  /\binvalid\s+namespace\b/i,
  /\bbad\s+namespace\b/i,
  /\bmalformed\b.*\bnamespace\b/i,
];

/**
 * Detects poisoned or malformed XMP namespace URIs in ExifTool warnings or parsed tag records
 * (e.g. `abobe.com`, `(ttp://`, `https://ns.teka.app`).
 */
export function detectMalformedNamespaceWarnings(
  warnings: readonly string[],
  rawTags?: Record<string, unknown>,
): string[] {
  const findings: string[] = [];

  for (const w of warnings) {
    if (MALFORMED_NAMESPACE_PATTERNS.some((re) => re.test(w))) {
      findings.push(w);
    }
  }

  if (rawTags) {
    for (const [key, val] of Object.entries(rawTags)) {
      const text = typeof val === 'string' ? `${key}: ${val}` : key;
      if (MALFORMED_NAMESPACE_PATTERNS.some((re) => re.test(text))) {
        findings.push(text);
      }
    }
  }

  return findings;
}
