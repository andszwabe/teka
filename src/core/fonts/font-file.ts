import zlib from 'node:zlib';

/**
 * Reads what TEKA needs to know about a font file (TrueType, OpenType or WOFF2): its names, weight,
 * style and whether its maker allows it inside documents. The file is only read, never changed.
 */

export type FontFormat = 'ttf' | 'otf' | 'woff2';

export interface FontFileInfo {
  format: FontFormat;
  family: string;
  style: string;
  fullName: string;
  /** CSS weight; with `weightMax` the file is variable and covers the whole range. */
  weight: number;
  weightMax?: number;
  italic: boolean;
  serif: boolean;
  /** OS/2 width class: 5 is normal, lower is condensed, higher is expanded. */
  width: number;
}

export type FontRefusal = 'unsupported' | 'damaged' | 'forbids-embedding';

export class FontFileError extends Error {
  constructor(
    readonly reason: FontRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'FontFileError';
  }
}

export const MAX_FONT_BYTES = 30 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 100 * 1024 * 1024;

const UNSUPPORTED = 'This is not a font TEKA can use. Choose a .ttf, .otf or .woff2 font file.';
const DAMAGED = 'This font file looks damaged. Download it again, or choose another font.';
const FORBIDS =
  'The maker of this font does not allow it to be put inside documents, so TEKA did not add it. Choose another font.';

const damaged = (): FontFileError => new FontFileError('damaged', DAMAGED);

/** Table tags in the order WOFF2 numbers them. */
const WOFF2_TAGS = [
  'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep',
  'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE',
  'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt',
  'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar',
  'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill',
];

function readSfntTables(data: Buffer): Map<string, Buffer> {
  const count = data.readUInt16BE(4);
  const tables = new Map<string, Buffer>();
  for (let i = 0; i < count; i += 1) {
    const at = 12 + i * 16;
    const tag = data.toString('latin1', at, at + 4);
    const offset = data.readUInt32BE(at + 8);
    const length = data.readUInt32BE(at + 12);
    if (offset + length > data.length) throw damaged();
    tables.set(tag, data.subarray(offset, offset + length));
  }
  return tables;
}

/** Only the tables read here (`name`, `OS/2`, `head`, `post`, `fvar`) are stored unchanged in WOFF2. */
function readWoff2Tables(data: Buffer): Map<string, Buffer> {
  if (data.toString('latin1', 4, 8) === 'ttcf') throw new FontFileError('unsupported', UNSUPPORTED);
  const count = data.readUInt16BE(12);
  const compressedSize = data.readUInt32BE(20);
  let at = 48;
  const base128 = (): number => {
    let value = 0;
    for (let i = 0; i < 5; i += 1) {
      const byte = data.readUInt8(at++);
      value = value * 128 + (byte & 0x7f);
      if ((byte & 0x80) === 0) return value;
    }
    throw damaged();
  };
  const entries: Array<{ tag: string; length: number }> = [];
  for (let i = 0; i < count; i += 1) {
    const flags = data.readUInt8(at++);
    let tag = WOFF2_TAGS[flags & 0x3f];
    if ((flags & 0x3f) === 63) {
      tag = data.toString('latin1', at, at + 4);
      at += 4;
    }
    if (tag === undefined) throw damaged();
    const version = flags >> 6;
    const original = base128();
    const transformed = tag === 'glyf' || tag === 'loca' ? version === 0 : version !== 0;
    entries.push({ tag, length: transformed ? base128() : original });
  }
  if (at + compressedSize > data.length) throw damaged();
  const unpacked = zlib.brotliDecompressSync(data.subarray(at, at + compressedSize), {
    maxOutputLength: MAX_UNPACKED_BYTES,
  });
  const tables = new Map<string, Buffer>();
  let offset = 0;
  for (const entry of entries) {
    if (offset + entry.length > unpacked.length) throw damaged();
    tables.set(entry.tag, unpacked.subarray(offset, offset + entry.length));
    offset += entry.length;
  }
  return tables;
}

function decodeUtf16Be(bytes: Buffer): string {
  return Buffer.from(bytes.subarray(0, bytes.length - (bytes.length % 2))).swap16().toString('utf16le');
}

/** Name records by id, preferring the Windows English record. */
function readNames(table: Buffer): Map<number, string> {
  const count = table.readUInt16BE(2);
  const strings = table.readUInt16BE(4);
  const found = new Map<number, { rank: number; text: string }>();
  for (let i = 0; i < count; i += 1) {
    const at = 6 + i * 12;
    const platform = table.readUInt16BE(at);
    const language = table.readUInt16BE(at + 4);
    const id = table.readUInt16BE(at + 6);
    const length = table.readUInt16BE(at + 8);
    const offset = strings + table.readUInt16BE(at + 10);
    const bytes = table.subarray(offset, offset + length);
    const rank = platform === 3 ? (language === 0x409 ? 3 : 2) : platform === 0 ? 2 : 1;
    const text = (platform === 1 ? bytes.toString('latin1') : decodeUtf16Be(bytes))
      .replace(/[\p{Cc}\p{Cf}]/gu, '')
      .trim()
      .slice(0, 100);
    if (text && rank > (found.get(id)?.rank ?? 0)) found.set(id, { rank, text });
  }
  return new Map([...found].map(([id, value]) => [id, value.text]));
}

function weightRange(fvar: Buffer): [number, number] | undefined {
  const start = fvar.readUInt16BE(4);
  const count = fvar.readUInt16BE(8);
  const size = fvar.readUInt16BE(10);
  for (let i = 0; i < count; i += 1) {
    const at = start + i * size;
    if (fvar.toString('latin1', at, at + 4) !== 'wght') continue;
    return [Math.round(fvar.readInt32BE(at + 4) / 65536), Math.round(fvar.readInt32BE(at + 12) / 65536)];
  }
  return undefined;
}

function parse(data: Buffer): FontFileInfo {
  const signature = data.toString('latin1', 0, 4);
  let format: FontFormat;
  let tables: Map<string, Buffer>;
  if (signature === '\x00\x01\x00\x00' || signature === 'true') {
    format = 'ttf';
    tables = readSfntTables(data);
  } else if (signature === 'OTTO') {
    format = 'otf';
    tables = readSfntTables(data);
  } else if (signature === 'wOF2') {
    format = 'woff2';
    tables = readWoff2Tables(data);
  } else {
    throw new FontFileError('unsupported', UNSUPPORTED);
  }

  const name = tables.get('name');
  const os2 = tables.get('OS/2');
  const head = tables.get('head');
  const hasShapes = tables.has('glyf') || tables.has('CFF ') || tables.has('CFF2');
  if (!name || !os2 || !head || !tables.has('cmap') || !hasShapes) throw damaged();

  // OS/2 fsType: 0x0002 alone means "restricted"; a less strict bit beside it wins. 0x0200 allows
  // only bitmaps, so the letter shapes may not travel with a document either.
  const fsType = os2.readUInt16BE(8);
  if ((fsType & 0x000e) === 0x0002 || (fsType & 0x0200) !== 0) {
    throw new FontFileError('forbids-embedding', FORBIDS);
  }

  const names = readNames(name);
  const family = names.get(16) ?? names.get(1);
  if (!family) throw damaged();
  const style = names.get(17) ?? names.get(2) ?? 'Regular';
  const fontClass = os2.readUInt16BE(30) >> 8;
  const italic = (os2.readUInt16BE(62) & 0x0001) !== 0 || (head.readUInt16BE(44) & 0x0002) !== 0;
  const fvar = tables.get('fvar');
  const range = fvar ? weightRange(fvar) : undefined;
  const weight = Math.min(1000, Math.max(1, os2.readUInt16BE(4) || 400));

  return {
    format,
    family,
    style,
    fullName: names.get(4) ?? `${family} ${style}`,
    weight: range ? range[0] : weight,
    ...(range && range[1] > range[0] ? { weightMax: range[1] } : {}),
    italic,
    width: os2.readUInt16BE(6) || 5,
    serif:
      (fontClass >= 1 && fontClass <= 7 && fontClass !== 6) ||
      (/serif/i.test(family) && !/sans/i.test(family)),
  };
}

export function readFontFile(data: Buffer): FontFileInfo {
  if (data.length > MAX_FONT_BYTES) {
    throw new FontFileError('unsupported', 'This font file is too large for TEKA. Choose a smaller one.');
  }
  try {
    return parse(data);
  } catch (err) {
    if (err instanceof FontFileError) throw err;
    throw damaged();
  }
}
