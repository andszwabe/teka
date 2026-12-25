import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

/**
 * Create a solid-color RGB JPEG buffer using sharp.
 */
export async function makeJpegBuffer(
  width = 320,
  height = 240,
  color = { r: 180, g: 60, b: 45 },
): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: color },
  })
    .jpeg({ quality: 90 })
    .toBuffer();
}

/**
 * Create a 16-bit RGB TIFF buffer using sharp.
 */
export async function make16BitTiffBuffer(
  width = 320,
  height = 240,
  color = { r: 40, g: 120, b: 90 },
): Promise<Buffer> {
  const pixelCount = width * height;
  const raw16 = new Uint16Array(pixelCount * 3);
  const r16 = Math.round((color.r / 255) * 65535);
  const g16 = Math.round((color.g / 255) * 65535);
  const b16 = Math.round((color.b / 255) * 65535);
  for (let i = 0; i < pixelCount; i++) {
    raw16[i * 3] = r16;
    raw16[i * 3 + 1] = g16;
    raw16[i * 3 + 2] = b16;
  }
  return sharp(raw16, {
    raw: { width, height, channels: 3 },
  })
    .toColorspace('rgb16')
    .tiff({ compression: 'none' })
    .toBuffer();
}

const PLATE_SIZE = 96;
const PLATE_BLOCK = 8;

function seededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state;
  };
}

/**
 * A low-frequency block plate, nearest-upscaled so the same seed produces the same 64×64 PDQ feed
 * at any resolution. A flat colour has PDQ quality 0 and can never verify as a derivative; this
 * plate keeps quality high, so a delivered master/web pair really is one picture at two sizes.
 */
export async function makePlateJpegBuffer(
  width: number,
  height: number,
  seed: number,
  quality = 95,
): Promise<Buffer> {
  const blocks = PLATE_SIZE / PLATE_BLOCK;
  const random = seededRng(seed);
  const colours: Array<[number, number, number]> = [];
  for (let index = 0; index < blocks * blocks; index += 1) {
    colours.push([random() % 256, random() % 256, random() % 256]);
  }

  const raw = Buffer.alloc(PLATE_SIZE * PLATE_SIZE * 3);
  for (let y = 0; y < PLATE_SIZE; y += 1) {
    for (let x = 0; x < PLATE_SIZE; x += 1) {
      const colour = colours[Math.floor(y / PLATE_BLOCK) * blocks + Math.floor(x / PLATE_BLOCK)];
      const offset = (y * PLATE_SIZE + x) * 3;
      raw[offset] = colour[0];
      raw[offset + 1] = colour[1];
      raw[offset + 2] = colour[2];
    }
  }

  return sharp(raw, { raw: { width: PLATE_SIZE, height: PLATE_SIZE, channels: 3 } })
    .resize(width, height, { kernel: 'nearest' })
    .jpeg({ quality })
    .toBuffer();
}

/** The same plate as a 16-bit TIFF, for a master that must content-verify against its JPEG web. */
export async function makePlateTiffBuffer(
  width: number,
  height: number,
  seed: number,
): Promise<Buffer> {
  return sharp(await makePlateJpegBuffer(width, height, seed))
    .toColorspace('rgb16')
    .tiff({ compression: 'none' })
    .toBuffer();
}

/**
 * Build a minimal Canon CR3 (ISO BMFF) container holding a real embedded JPEG inside a
 * Canon `uuid` (85c0b687-820f-11e0-8111-f4ce462b6a48) -> `PRVW` box.
 * ExifTool (`-b -PreviewImage`) recognizes this exact structure and extracts the JPEG!
 */
export async function makeSyntheticCr3Buffer(width = 320, height = 240): Promise<Buffer> {
  const jpeg = await makeJpegBuffer(width, height, { r: 95, g: 110, b: 145 });

  // ftyp box: major brand 'crx ', minor 1, compatible 'crx ', 'isom'
  const ftyp = makeIsoBox('ftyp', Buffer.from('crx \x00\x00\x00\x01crx isom', 'latin1'));

  // PRVW box: 4 bytes version/flags (0), 2 bytes unknown (0), 2 bytes width, 2 bytes height,
  // 2 bytes unknown (0), 4 bytes jpegSize, followed by JPEG bytes
  const prvwHeader = Buffer.alloc(16);
  prvwHeader.writeUInt32BE(0, 0);
  prvwHeader.writeUInt16BE(0, 4);
  prvwHeader.writeUInt16BE(width, 6);
  prvwHeader.writeUInt16BE(height, 8);
  prvwHeader.writeUInt16BE(0, 10);
  prvwHeader.writeUInt32BE(jpeg.length, 12);
  const prvw = makeIsoBox('PRVW', Buffer.concat([prvwHeader, jpeg]));

  // Canon preview UUID: eaf42b5e-1c98-4b88-b9fb-b7dc406e4d16
  const canonPrvwUuid = Buffer.from('eaf42b5e1c984b88b9fbb7dc406e4d16', 'hex');
  const uuidPrvw = makeIsoBox('uuid', Buffer.concat([canonPrvwUuid, prvw]));

  // Minimal mdat box
  const mdat = makeIsoBox('mdat', Buffer.alloc(16));

  return Buffer.concat([ftyp, uuidPrvw, mdat]);
}

function makeIsoBox(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length, 0);
  header.write(type, 4, 4, 'ascii');
  return Buffer.concat([header, payload]);
}

/**
 * Create a minimal valid .docx (ZIP with [Content_Types].xml) or mock document bytes.
 */
export function makeMinimalDocxBuffer(): Buffer {
  // Minimal valid ZIP local header signature so tools recognize it as a binary docx container
  return Buffer.from('PK\x03\x04\x14\x00\x00\x00\x00\x00mock-docx-content', 'latin1');
}

export function createTempDir(prefix = 'teka-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function cleanupTempDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

/**
 * True when the temp filesystem resolves NFC and NFD spellings of a name to the same entry
 * (e.g. APFS), so a fixture cannot hold both.
 */
export function isNormalizationInsensitiveFs(): boolean {
  const dir = createTempDir('teka-probe-');
  try {
    fs.writeFileSync(path.join(dir, 'e\u0301'), '');
    return fs.existsSync(path.join(dir, '\u00e9'));
  } finally {
    cleanupTempDir(dir);
  }
}
