import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { resolveExifToolPaths } from '../../src/core/metadata/exiftool-adapter';

const execFileAsync = promisify(execFile);

export const ADVERSARIAL_FOREIGN_KEYWORDS = {
  phrase: 'night sky',
  colonPrefix: 'client:museum',
  allDigits: '1984',
  nfdPolish: 'Ło\u0301dz\u0301',
  exact64Bytes: 'ł'.repeat(32), // 32 chars * 2 UTF-8 bytes = 64 bytes
  over64Bytes75: 'a'.repeat(75), // 75 UTF-8 bytes in XMP-dc:Subject
} as const;

export const LEGACY_TOKENS_SIX = [
  'type:artwork',
  'shot:wall',
  'dest:website',
  'event:gallery',
  'show:solo',
  'worktype:painting',
] as const;

export const LOOKALIKE_FOREIGN_KEYWORDS_FIVE = [
  'type:monograph',
  'shot:overhead',
  'dest:museum-archive',
  'event:opening-night',
  'worktype:commissioned',
] as const;

/**
 * Create a solid-color RGB PNG buffer using sharp.
 */
export async function makePngBuffer(
  width = 160,
  height = 120,
  color = { r: 60, g: 110, b: 145 },
): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: color },
  })
    .png()
    .toBuffer();
}

/**
 * Builds a minimal, TIFF 6.0 / DNG 1.4 compliant 8x8 uncompressed RGB `.dng` buffer
 * (strictly ascending IFD0 tags, even offsets, DNGVersion 1.4.0.0) that passes `exiftool -validate`.
 */
export function makeMinimalDngBuffer(): Buffer {
  const width = 8;
  const height = 8;
  const pixelBytes = width * height * 3; // 192 bytes

  interface IfdEntry {
    tag: number;
    type: number; // 1=BYTE, 2=ASCII, 3=SHORT, 4=LONG, 5=RATIONAL, 10=SRATIONAL
    count: number;
    inlineValue?: number;
    inlineBytes?: Buffer;
    extData?: Buffer;
  }

  const bitsPerSample = Buffer.alloc(6);
  bitsPerSample.writeUInt16LE(8, 0);
  bitsPerSample.writeUInt16LE(8, 2);
  bitsPerSample.writeUInt16LE(8, 4);

  const res72 = Buffer.alloc(8);
  res72.writeUInt32LE(72, 0);
  res72.writeUInt32LE(1, 4);

  const uniqueModel = Buffer.from('TEKA Test\0', 'ascii'); // 10 bytes (even)

  const colorMatrix = Buffer.alloc(9 * 8);
  for (let i = 0; i < 9; i++) {
    const diag = i === 0 || i === 4 || i === 8 ? 10000 : 0;
    colorMatrix.writeInt32LE(diag, i * 8);
    colorMatrix.writeInt32LE(10000, i * 8 + 4);
  }

  const pixels = Buffer.alloc(pixelBytes, 128);

  const entries: IfdEntry[] = [
    { tag: 0x00fe, type: 4, count: 1, inlineValue: 0 }, // NewSubfileType
    { tag: 0x0100, type: 4, count: 1, inlineValue: width }, // ImageWidth
    { tag: 0x0101, type: 4, count: 1, inlineValue: height }, // ImageLength
    { tag: 0x0102, type: 3, count: 3, extData: bitsPerSample }, // BitsPerSample
    { tag: 0x0103, type: 3, count: 1, inlineValue: 1 }, // Compression = Uncompressed
    { tag: 0x0106, type: 3, count: 1, inlineValue: 34892 }, // PhotometricInterpretation = LinearRaw
    { tag: 0x0111, type: 4, count: 1, extData: pixels }, // StripOffsets
    { tag: 0x0112, type: 3, count: 1, inlineValue: 1 }, // Orientation
    { tag: 0x0115, type: 3, count: 1, inlineValue: 3 }, // SamplesPerPixel
    { tag: 0x0116, type: 4, count: 1, inlineValue: height }, // RowsPerStrip
    { tag: 0x0117, type: 4, count: 1, inlineValue: pixelBytes }, // StripByteCounts
    { tag: 0x011a, type: 5, count: 1, extData: res72 }, // XResolution
    { tag: 0x011b, type: 5, count: 1, extData: res72 }, // YResolution
    { tag: 0x0128, type: 3, count: 1, inlineValue: 2 }, // ResolutionUnit = inch
    { tag: 0xc612, type: 1, count: 4, inlineBytes: Buffer.from([1, 4, 0, 0]) }, // DNGVersion
    { tag: 0xc613, type: 1, count: 4, inlineBytes: Buffer.from([1, 1, 0, 0]) }, // DNGBackwardVersion
    { tag: 0xc614, type: 2, count: uniqueModel.length, extData: uniqueModel }, // UniqueCameraModel
    { tag: 0xc621, type: 10, count: 9, extData: colorMatrix }, // ColorMatrix1
  ];

  const ifdStart = 8;
  const ifdSize = 2 + entries.length * 12 + 4;
  let cursor = ifdStart + ifdSize;
  const offsets = new Map<IfdEntry, number>();
  const extBuffers: Buffer[] = [];

  for (const entry of entries) {
    if (!entry.extData) continue;
    offsets.set(entry, cursor);
    extBuffers.push(entry.extData);
    cursor += entry.extData.length;
    if (cursor % 2 !== 0) {
      extBuffers.push(Buffer.from([0]));
      cursor += 1;
    }
  }

  const headerAndIfd = Buffer.alloc(ifdStart + ifdSize);
  // TIFF little-endian header
  headerAndIfd.write('II', 0, 2, 'ascii');
  headerAndIfd.writeUInt16LE(42, 2);
  headerAndIfd.writeUInt32LE(ifdStart, 4);

  headerAndIfd.writeUInt16LE(entries.length, ifdStart);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const pos = ifdStart + 2 + i * 12;
    headerAndIfd.writeUInt16LE(entry.tag, pos);
    headerAndIfd.writeUInt16LE(entry.type, pos + 2);
    headerAndIfd.writeUInt32LE(entry.count, pos + 4);
    if (entry.extData) {
      headerAndIfd.writeUInt32LE(offsets.get(entry)!, pos + 8);
    } else if (entry.inlineBytes) {
      entry.inlineBytes.copy(headerAndIfd, pos + 8, 0, 4);
    } else {
      headerAndIfd.writeUInt32LE(entry.inlineValue ?? 0, pos + 8);
    }
  }
  // Next IFD offset = 0
  headerAndIfd.writeUInt32LE(0, ifdStart + 2 + entries.length * 12);

  return Buffer.concat([headerAndIfd, ...extBuffers]);
}

/**
 * Seeds metadata on a temp test fixture externally via vendored ExifTool
 * (simulating Lightroom / Photo Mechanic / Capture One files arriving in TEKA).
 */
export async function seedExternalExifTool(
  filePath: string,
  args: string[],
  configPath?: string,
): Promise<void> {
  const { perlPath, exiftoolPath } = resolveExifToolPaths();
  const fullArgs = [
    exiftoolPath,
    ...(configPath ? ['-config', configPath] : []),
    '-overwrite_original',
    '-codedcharacterset=utf8',
    '-charset',
    'utf8',
    '-charset',
    'filename=utf8',
    '-charset',
    'iptc=UTF8',
    '-IPTC:CodedCharacterSet=UTF8',
    ...args,
    filePath,
  ];
  await execFileAsync(perlPath, fullArgs);
}

/**
 * Seeds all adversarial foreign keywords + valid Photoshop:IPTCDigest onto a temp fixture.
 */
export async function seedAdversarialFixture(filePath: string): Promise<void> {
  const shared64OrLess = [
    ADVERSARIAL_FOREIGN_KEYWORDS.phrase,
    ADVERSARIAL_FOREIGN_KEYWORDS.colonPrefix,
    ADVERSARIAL_FOREIGN_KEYWORDS.allDigits,
    ADVERSARIAL_FOREIGN_KEYWORDS.nfdPolish,
    ADVERSARIAL_FOREIGN_KEYWORDS.exact64Bytes,
  ];
  const args: string[] = [];
  for (const kw of shared64OrLess) {
    args.push(`-XMP-dc:Subject+=${kw}`, `-IPTC:Keywords+=${kw}`);
  }
  args.push(`-XMP-dc:Subject+=${ADVERSARIAL_FOREIGN_KEYWORDS.over64Bytes75}`);
  args.push('-Photoshop:IPTCDigest=new');
  await seedExternalExifTool(filePath, args);
}

/**
 * Writes a temporary Perl ExifTool config registering an unrelated `XMP-foreign` namespace
 * alongside `XMP-teka` for unknown-namespace survival tests.
 */
export function makeForeignNamespaceConfig(dir: string): string {
  const configPath = path.join(dir, 'foreign.config');
  const content = `%Image::ExifTool::UserDefined = (
    'Image::ExifTool::XMP::Main' => {
        foreign => {
            SubDirectory => {
                TagTable => 'Image::ExifTool::UserDefined::foreign',
            },
        },
    },
);

%Image::ExifTool::UserDefined::foreign = (
    GROUPS    => { 0 => 'XMP', 1 => 'XMP-foreign', 2 => 'Image' },
    NAMESPACE => { 'foreign' => 'http://ns.example.com/foreign/1.0/' },
    WRITABLE  => 'string',
    Note      => { Writable => 'string' },
);

require Image::ExifTool::XMP;
Image::ExifTool::XMP::RegisterNamespace(\\%Image::ExifTool::UserDefined::foreign);

1;
`;
  fs.writeFileSync(configPath, content, 'utf8');
  return configPath;
}
