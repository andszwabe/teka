import fs from 'node:fs';
import path from 'node:path';

export interface ParsedTrc {
  kind: 'linear' | 'gamma' | 'lut' | 'para';
  gamma?: number;
  lut?: Float64Array;
  paraType?: number;
  paraParams?: number[];
}

export interface ParsedIccProfile {
  description: string;
  colorSpace: string;
  versionMajor: number;
  versionMinor: number;
  isMatrixRgb: boolean;
  rXYZ?: [number, number, number];
  gXYZ?: [number, number, number];
  bXYZ?: [number, number, number];
  wtpt?: [number, number, number];
  bkpt?: [number, number, number];
  rTRC?: ParsedTrc;
  gTRC?: ParsedTrc;
  bTRC?: ParsedTrc;
}

/**
 * Exact D50 Bradford-adapted RGB -> XYZ(D50) matrices (ICC v2/v4 specification values).
 */
export const SRGB_TO_XYZ_D50: readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
] = [
  [0.4360747, 0.3850649, 0.1430804],
  [0.2225045, 0.7168786, 0.0606169],
  [0.0139322, 0.0971045, 0.7141733],
];

export const XYZ_D50_TO_SRGB: readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
] = invert3x3(SRGB_TO_XYZ_D50);

export const PROPHOTO_TO_XYZ_D50: readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
] = [
  [0.7976749, 0.1351917, 0.0313534],
  [0.2880402, 0.7118741, 0.0000857],
  [0.0, 0.0, 0.82521],
];

export const ADOBE_RGB_TO_XYZ_D50: readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
] = [
  [0.6097559, 0.2052401, 0.149224],
  [0.3111242, 0.625656, 0.0632197],
  [0.0194811, 0.0608902, 0.7448387],
];

export const D50_WHITE: readonly [number, number, number] = [0.9642, 1.0, 0.8249];

export function invert3x3(
  m: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ],
): [
  [number, number, number],
  [number, number, number],
  [number, number, number],
] {
  const [a, b, c] = m[0];
  const [d, e, f] = m[1];
  const [g, h, i] = m[2];
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const H = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  return [
    [A / det, D / det, G / det],
    [B / det, E / det, H / det],
    [C / det, F / det, I / det],
  ];
}

export function multiply3x3(
  a: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ],
  b: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ],
): [
  [number, number, number],
  [number, number, number],
  [number, number, number],
] {
  const out: [[number, number, number], [number, number, number], [number, number, number]] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r][c] = a[r][0] * b[0][c] + a[r][1] * b[1][c] + a[r][2] * b[2][c];
    }
  }
  return out;
}

const PROPHOTO_TO_SRGB_MAT = multiply3x3(XYZ_D50_TO_SRGB, PROPHOTO_TO_XYZ_D50);
const ADOBE_TO_SRGB_MAT = multiply3x3(XYZ_D50_TO_SRGB, ADOBE_RGB_TO_XYZ_D50);

export function proPhotoLinearToLinearSrgb(
  r: number,
  g: number,
  b: number,
): [number, number, number] {
  const m = PROPHOTO_TO_SRGB_MAT;
  return [
    m[0][0] * r + m[0][1] * g + m[0][2] * b,
    m[1][0] * r + m[1][1] * g + m[1][2] * b,
    m[2][0] * r + m[2][1] * g + m[2][2] * b,
  ];
}

export function adobeRgbLinearToLinearSrgb(
  r: number,
  g: number,
  b: number,
): [number, number, number] {
  const m = ADOBE_TO_SRGB_MAT;
  return [
    m[0][0] * r + m[0][1] * g + m[0][2] * b,
    m[1][0] * r + m[1][1] * g + m[1][2] * b,
    m[2][0] * r + m[2][1] * g + m[2][2] * b,
  ];
}

export function evalTrc(trc: ParsedTrc, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;

  if (trc.kind === 'linear') return x;
  if (trc.kind === 'gamma') return Math.pow(x, trc.gamma ?? 2.2);

  if (trc.kind === 'lut' && trc.lut && trc.lut.length >= 2) {
    const pos = x * (trc.lut.length - 1);
    const idx = Math.floor(pos);
    const frac = pos - idx;
    if (idx >= trc.lut.length - 1) return trc.lut[trc.lut.length - 1];
    return trc.lut[idx] + frac * (trc.lut[idx + 1] - trc.lut[idx]);
  }

  if (trc.kind === 'para' && trc.paraParams) {
    const p = trc.paraParams;
    const g = p[0] ?? 1;
    const type = trc.paraType ?? 0;
    if (type === 0) return Math.pow(x, g);
    if (type === 1) {
      const [a, b] = [p[1] ?? 1, p[2] ?? 0];
      return x >= -b / a ? Math.pow(a * x + b, g) : 0;
    }
    if (type === 2) {
      const [a, b, c] = [p[1] ?? 1, p[2] ?? 0, p[3] ?? 0];
      return x >= -b / a ? Math.pow(a * x + b, g) + c : c;
    }
    if (type === 3) {
      const [a, b, c, d] = [p[1] ?? 1, p[2] ?? 0, p[3] ?? 0, p[4] ?? 0];
      return x >= d ? Math.pow(a * x + b, g) : c * x;
    }
    if (type === 4) {
      const [a, b, c, d, e, f] = [
        p[1] ?? 1,
        p[2] ?? 0,
        p[3] ?? 0,
        p[4] ?? 0,
        p[5] ?? 0,
        p[6] ?? 0,
      ];
      return x >= d ? Math.pow(a * x + b, g) + e : c * x + f;
    }
  }

  return x;
}

function readS15Fixed16(buf: Buffer, offset: number): number {
  return buf.readInt32BE(offset) / 65536;
}

function writeS15Fixed16(val: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeInt32BE(Math.round(val * 65536), 0);
  return b;
}

function parseXyzTag(buf: Buffer, offset: number): [number, number, number] {
  return [
    readS15Fixed16(buf, offset + 8),
    readS15Fixed16(buf, offset + 12),
    readS15Fixed16(buf, offset + 16),
  ];
}

function parseTrcTag(buf: Buffer, offset: number): ParsedTrc {
  const sig = buf.subarray(offset, offset + 4).toString('ascii');
  if (sig === 'curv') {
    const count = buf.readUInt32BE(offset + 8);
    if (count === 0) return { kind: 'linear' };
    if (count === 1) {
      const gamma = buf.readUInt16BE(offset + 12) / 256;
      return { kind: 'gamma', gamma };
    }
    const lut = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      lut[i] = buf.readUInt16BE(offset + 12 + i * 2) / 65535;
    }
    return { kind: 'lut', lut };
  }

  if (sig === 'para') {
    const paraType = buf.readUInt16BE(offset + 8);
    const paramCounts = [1, 3, 4, 5, 7];
    const count = paramCounts[paraType] ?? 1;
    const paraParams: number[] = [];
    for (let i = 0; i < count; i++) {
      paraParams.push(readS15Fixed16(buf, offset + 12 + i * 4));
    }
    return { kind: 'para', paraType, paraParams };
  }

  return { kind: 'linear' };
}

function parseDescTag(buf: Buffer, offset: number, size: number): string {
  const sig = buf.subarray(offset, offset + 4).toString('ascii');
  if (sig === 'desc') {
    const asciiLen = buf.readUInt32BE(offset + 8);
    return buf
      .subarray(offset + 12, offset + 12 + Math.max(0, asciiLen - 1))
      .toString('ascii')
      .replace(/\0+$/, '');
  }
  if (sig === 'mluc') {
    const recCount = buf.readUInt32BE(offset + 8);
    if (recCount > 0) {
      const strLen = buf.readUInt32BE(offset + 20);
      const strOff = buf.readUInt32BE(offset + 24);
      const slice = buf.subarray(offset + strOff, offset + strOff + strLen);
      // UTF-16BE decode
      const chars: string[] = [];
      for (let i = 0; i + 1 < slice.length; i += 2) {
        chars.push(String.fromCharCode(slice.readUInt16BE(i)));
      }
      return chars.join('').replace(/\0+$/, '');
    }
  }
  return buf.subarray(offset + 8, offset + Math.min(size, 64)).toString('ascii').replace(/\0+/g, '');
}

/**
 * Parses an ICC v2/v4 profile buffer, extracting header metadata and RGB matrix+TRC tags.
 */
export function parseIccProfile(buf: Buffer): ParsedIccProfile {
  if (buf.length < 132 || buf.subarray(36, 40).toString('ascii') !== 'acsp') {
    throw new Error('Invalid ICC profile buffer (missing acsp signature).');
  }

  const versionMajor = buf[8];
  const versionMinor = (buf[9] >> 4) & 0x0f;
  const colorSpace = buf.subarray(16, 20).toString('ascii');
  const tagCount = buf.readUInt32BE(128);

  const profile: ParsedIccProfile = {
    description: '',
    colorSpace,
    versionMajor,
    versionMinor,
    isMatrixRgb: false,
  };

  for (let i = 0; i < tagCount; i++) {
    const entryOffset = 132 + i * 12;
    if (entryOffset + 12 > buf.length) break;
    const tagSig = buf.subarray(entryOffset, entryOffset + 4).toString('ascii');
    const dataOffset = buf.readUInt32BE(entryOffset + 4);
    const dataSize = buf.readUInt32BE(entryOffset + 8);
    if (dataOffset + dataSize > buf.length) continue;

    if (tagSig === 'desc') profile.description = parseDescTag(buf, dataOffset, dataSize);
    else if (tagSig === 'rXYZ') profile.rXYZ = parseXyzTag(buf, dataOffset);
    else if (tagSig === 'gXYZ') profile.gXYZ = parseXyzTag(buf, dataOffset);
    else if (tagSig === 'bXYZ') profile.bXYZ = parseXyzTag(buf, dataOffset);
    else if (tagSig === 'wtpt') profile.wtpt = parseXyzTag(buf, dataOffset);
    else if (tagSig === 'bkpt') profile.bkpt = parseXyzTag(buf, dataOffset);
    else if (tagSig === 'rTRC') profile.rTRC = parseTrcTag(buf, dataOffset);
    else if (tagSig === 'gTRC') profile.gTRC = parseTrcTag(buf, dataOffset);
    else if (tagSig === 'bTRC') profile.bTRC = parseTrcTag(buf, dataOffset);
  }

  profile.isMatrixRgb =
    colorSpace === 'RGB ' &&
    Boolean(
      profile.rXYZ &&
        profile.gXYZ &&
        profile.bXYZ &&
        profile.rTRC &&
        profile.gTRC &&
        profile.bTRC,
    );

  return profile;
}

function pad4(buf: Buffer): Buffer {
  const rem = buf.length % 4;
  return rem === 0 ? buf : Buffer.concat([buf, Buffer.alloc(4 - rem)]);
}

function makeXyzTagData(xyz: readonly [number, number, number]): Buffer {
  return Buffer.concat([
    Buffer.from('XYZ ', 'ascii'),
    Buffer.alloc(4),
    writeS15Fixed16(xyz[0]),
    writeS15Fixed16(xyz[1]),
    writeS15Fixed16(xyz[2]),
  ]);
}

function makeDescTagData(text: string): Buffer {
  const ascii = Buffer.from(`${text}\0`, 'ascii');
  const header = Buffer.alloc(12);
  header.write('desc', 0, 4, 'ascii');
  header.writeUInt32BE(ascii.length, 8);
  // Minimal ICC v2 desc trailing Unicode + ScriptCode blocks (all zero/empty)
  const tail = Buffer.alloc(8 + 2 + 1 + 67);
  return Buffer.concat([header, ascii, tail]);
}

function makeTextTagData(text: string): Buffer {
  return Buffer.concat([Buffer.from('text', 'ascii'), Buffer.alloc(4), Buffer.from(`${text}\0`, 'ascii')]);
}

function makeCurvLutTagData(count: number, fn: (x: number) => number): Buffer {
  const buf = Buffer.alloc(12 + count * 2);
  buf.write('curv', 0, 4, 'ascii');
  buf.writeUInt32BE(count, 8);
  for (let i = 0; i < count; i++) {
    const x = i / (count - 1);
    const y = Math.max(0, Math.min(1, fn(x)));
    buf.writeUInt16BE(Math.round(y * 65535), 12 + i * 2);
  }
  return buf;
}

function makeCurvGammaTagData(gamma: number): Buffer {
  const buf = Buffer.alloc(14);
  buf.write('curv', 0, 4, 'ascii');
  buf.writeUInt32BE(1, 8);
  buf.writeUInt16BE(Math.round(gamma * 256), 12);
  return buf;
}

function assembleRgbIccV2(params: {
  description: string;
  copyright: string;
  matrix: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  trcTag: Buffer;
}): Buffer {
  const rXYZ: [number, number, number] = [params.matrix[0][0], params.matrix[1][0], params.matrix[2][0]];
  const gXYZ: [number, number, number] = [params.matrix[0][1], params.matrix[1][1], params.matrix[2][1]];
  const bXYZ: [number, number, number] = [params.matrix[0][2], params.matrix[1][2], params.matrix[2][2]];

  const uniqueBlocks: Array<{ key: string; data: Buffer }> = [
    { key: 'desc', data: makeDescTagData(params.description) },
    { key: 'cprt', data: makeTextTagData(params.copyright) },
    { key: 'wtpt', data: makeXyzTagData(D50_WHITE) },
    { key: 'bkpt', data: makeXyzTagData([0, 0, 0]) },
    { key: 'rXYZ', data: makeXyzTagData(rXYZ) },
    { key: 'gXYZ', data: makeXyzTagData(gXYZ) },
    { key: 'bXYZ', data: makeXyzTagData(bXYZ) },
    { key: 'trc', data: params.trcTag },
  ];

  // Share single TRC payload across rTRC, gTRC, bTRC to stay well under 3 KB!
  const tagMap: Array<{ sig: string; blockKey: string }> = [
    { sig: 'desc', blockKey: 'desc' },
    { sig: 'cprt', blockKey: 'cprt' },
    { sig: 'wtpt', blockKey: 'wtpt' },
    { sig: 'bkpt', blockKey: 'bkpt' },
    { sig: 'rXYZ', blockKey: 'rXYZ' },
    { sig: 'gXYZ', blockKey: 'gXYZ' },
    { sig: 'bXYZ', blockKey: 'bXYZ' },
    { sig: 'rTRC', blockKey: 'trc' },
    { sig: 'gTRC', blockKey: 'trc' },
    { sig: 'bTRC', blockKey: 'trc' },
  ];

  const headerSize = 128;
  const tagTableSize = 4 + tagMap.length * 12;
  let currentOffset = headerSize + tagTableSize;
  const blockLocations = new Map<string, { offset: number; size: number }>();
  const bodyChunks: Buffer[] = [];

  for (const blk of uniqueBlocks) {
    blockLocations.set(blk.key, { offset: currentOffset, size: blk.data.length });
    const padded = pad4(blk.data);
    bodyChunks.push(padded);
    currentOffset += padded.length;
  }

  const totalSize = currentOffset;
  const header = Buffer.alloc(headerSize);
  header.writeUInt32BE(totalSize, 0);
  header.write('lcms', 4, 4, 'ascii');
  header[8] = 2; // version 2.1.0
  header[9] = 0x10;
  header.write('mntr', 12, 4, 'ascii');
  header.write('RGB ', 16, 4, 'ascii');
  header.write('XYZ ', 20, 4, 'ascii');
  header.writeUInt16BE(2026, 24);
  header.writeUInt16BE(1, 26);
  header.writeUInt16BE(1, 28);
  header.write('acsp', 36, 4, 'ascii');
  header.write('APPL', 40, 4, 'ascii');
  // PCS illuminant D50
  writeS15Fixed16(D50_WHITE[0]).copy(header, 68);
  writeS15Fixed16(D50_WHITE[1]).copy(header, 72);
  writeS15Fixed16(D50_WHITE[2]).copy(header, 76);

  const tagTable = Buffer.alloc(tagTableSize);
  tagTable.writeUInt32BE(tagMap.length, 0);
  tagMap.forEach((entry, idx) => {
    const loc = blockLocations.get(entry.blockKey)!;
    const off = 4 + idx * 12;
    tagTable.write(entry.sig, off, 4, 'ascii');
    tagTable.writeUInt32BE(loc.offset, off + 4);
    tagTable.writeUInt32BE(loc.size, off + 8);
  });

  return Buffer.concat([header, tagTable, ...bodyChunks]);
}

/**
 * Generates a compact (< 3 KB, ~2.5 KB) ICC v2.1.0 sRGB IEC61966-2.1 profile with
 * a shared 1024-entry exact piecewise sRGB transfer curve.
 */
export function buildCompactSrgbIccV2(): Buffer {
  const srgbTrc = makeCurvLutTagData(1024, (x) =>
    x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4),
  );
  return assembleRgbIccV2({
    description: 'sRGB IEC61966-2.1',
    copyright: 'Public Domain (CC0) compact sRGB v2 profile',
    matrix: SRGB_TO_XYZ_D50,
    trcTag: srgbTrc,
  });
}

/**
 * Generates an ICC v2.1.0 ProPhoto RGB (ROMM RGB) profile (gamma 1.8 with 1/512 linear toe).
 */
export function buildProPhotoRgbIccV2(): Buffer {
  const et = 1 / 512;
  const ppTrc = makeCurvLutTagData(1024, (x) => (x < 16 * et ? x / 16 : Math.pow(x, 1.8)));
  return assembleRgbIccV2({
    description: 'ProPhoto RGB',
    copyright: 'Public Domain (CC0) ProPhoto RGB v2 profile',
    matrix: PROPHOTO_TO_XYZ_D50,
    trcTag: ppTrc,
  });
}

/**
 * Generates an ICC v2.1.0 Adobe RGB (1998) profile (gamma 563/256 = 2.19921875).
 */
export function buildAdobeRgbIccV2(): Buffer {
  return assembleRgbIccV2({
    description: 'Adobe RGB (1998)',
    copyright: 'Public Domain (CC0) Adobe RGB v2 profile',
    matrix: ADOBE_RGB_TO_XYZ_D50,
    trcTag: makeCurvGammaTagData(563 / 256),
  });
}

export function getBundledCompactSrgbProfilePath(resourcesPathOverride?: string): string {
  const procResources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const resourcesBase =
    resourcesPathOverride ??
    process.env.TEKA_RESOURCES_PATH ??
    (typeof procResources === 'string' ? procResources : undefined);

  const candidates: string[] = [];
  if (resourcesBase) {
    candidates.push(path.join(resourcesBase, 'profiles', 'sRGB-v2-compact.icc'));
  }
  candidates.push(
    path.resolve(__dirname, 'profiles', 'sRGB-v2-compact.icc'),
    path.resolve(process.cwd(), 'src', 'core', 'imaging', 'profiles', 'sRGB-v2-compact.icc'),
  );
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

export function getBundledCompactSrgbProfileBuffer(): Buffer {
  const p = getBundledCompactSrgbProfilePath();
  if (fs.existsSync(p)) {
    return fs.readFileSync(p);
  }
  return buildCompactSrgbIccV2();
}
