import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { createTempDir } from '../fixtures/helpers';
import { generatedPixels } from '../fixtures/generated-images';

/**
 * Generated deliveries with the folder and naming patterns the stacking rules were written for.
 * Every function writes a new temp folder and returns its path; the caller removes it with
 * `cleanupTempDir`. Pictures, names and modification times are the same on every run.
 */

const FULL = { width: 800, height: 600 };
/** Exactly a quarter of the full area: the largest size that still counts as a web file. */
const WEB = { width: 400, height: 300 };

const DELIVERY_TIME = new Date('2026-05-02T09:00:00.000Z');

/** The words every file of the shot series carries between its tier prefix and its number. */
export const SERIES_STEM = 'Open_Field_Meret_Oppenheim_Katarzyna_Kobro_indica_gallery';
export const SERIES_FOLDER = 'OPEN FIELD dokumentacja wystawy';
export const SERIES_SHOT_COUNT = 28;
export const SERIES_FILE_COUNT = 59;

export const SIBLING_FULL_FOLDER = 'JPEG FULL sRGB';
export const SIBLING_SIZED_FOLDER = 'JPEG 4000px sRGB';
/** Eight names, each delivered in both folders. The last one ends in `_1`, which is no sequence. */
export const SIBLING_FILE_NAMES: readonly string[] = [
  '2026_09_16 Repassage ABC _XYZ7008.jpg',
  '2026_09_16 Repassage ABC _XYZ7012.jpg',
  '2026_09_16 Repassage ABC _XYZ7019.jpg',
  '2026_09_16 Repassage ABC _XYZ7025.jpg',
  '2026_09_16 Repassage ABC _XYZ7031.jpg',
  '2026_09_16 Repassage ABC _XYZ7044.jpg',
  '2026_09_16 Repassage ABC _XYZ7050.jpg',
  '2026_09_22 Repassaga ABC1583_1.jpg',
];

/** A series with gaps, as a photographer's selection leaves it. */
export const SCALED_SERIES_NUMBERS: readonly string[] = [
  '001', '002', '004', '006', '009', '011', '013', '015', '017', '019', '021',
  '023', '026', '028', '030', '033', '036', '039', '042', '044', '046',
];
export const THUMB_NAME = 'FieldNotes-THUMB.jpg';

export function scaledSeriesName(number: string): string {
  return `field-notes-dokumentacja-${number}-scaled.jpg`;
}

/** NFC, as written in this file; the delivery holds the second copy of each name in NFD. */
export const POLISH_STEMS: readonly string[] = ['001', '002', '003'].map((number) =>
  `Zażółć gęślą jaźń ${number}`.normalize('NFC'),
);

interface PictureOptions {
  width: number;
  height: number;
  quality?: number;
  /** A slight tonal edit: a different file that is still the same frame. */
  retouched?: boolean;
}

async function writePicture(
  filePath: string,
  seed: number,
  options: PictureOptions,
): Promise<void> {
  // Every size is reduced from one full-size picture, the way an export is.
  const source = generatedPixels(seed, FULL.width, FULL.height);
  let image = sharp(source.data, {
    raw: { width: source.width, height: source.height, channels: 3 },
  });
  if (options.retouched) image = image.linear(0.95, 6);
  if (options.width !== FULL.width || options.height !== FULL.height) {
    image = image.resize(options.width, options.height, { fit: 'fill' });
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const encoded = filePath.endsWith('.png')
    ? image.png({ compressionLevel: 1 })
    : image.jpeg({ quality: options.quality ?? 90 });
  fs.writeFileSync(filePath, await encoded.toBuffer());
  fs.utimesSync(filePath, DELIVERY_TIME, DELIVERY_TIME);
}

/**
 * 59 files: 28 shots as `Web_`/`Hr_` pairs in two download folders, a re-edit of shot 009
 * (`fixed shadow`), a misspelt re-edit of shot 013 (`fuxed shadow`), and a file that carries shot
 * 013's name but shows another picture (`fuxed shadow ss`).
 */
export async function createShotSeriesDelivery(): Promise<string> {
  const root = createTempDir('teka-synthetic-series-');

  for (let shot = 1; shot <= SERIES_SHOT_COUNT; shot += 1) {
    const number = String(shot).padStart(3, '0');
    const folder = path.join(
      root,
      SERIES_FOLDER,
      shot <= SERIES_SHOT_COUNT / 2 ? 'drive-download-001' : 'drive-download-002',
    );
    const seed = 1000 + shot;
    await writePicture(path.join(folder, `Hr_${SERIES_STEM}_${number}.jpg`), seed, FULL);
    await writePicture(path.join(folder, `Web_${SERIES_STEM}_${number}.jpg`), seed, WEB);

    if (shot === 9) {
      await writePicture(path.join(folder, `Hr_${SERIES_STEM}_${number} fixed shadow.jpg`), seed, {
        ...FULL,
        retouched: true,
      });
    }
    if (shot === 13) {
      await writePicture(path.join(folder, `Hr_${SERIES_STEM}_${number} fuxed shadow.jpg`), seed, {
        ...FULL,
        retouched: true,
      });
      await writePicture(
        path.join(folder, `Hr_${SERIES_STEM}_${number} fuxed shadow ss.jpg`),
        1900,
        FULL,
      );
    }
  }
  return root;
}

/** 16 files: the same eight names in a full-size folder and a reduced-size folder. */
export async function createSiblingFoldersDelivery(): Promise<string> {
  const root = createTempDir('teka-synthetic-siblings-');
  for (const [index, name] of SIBLING_FILE_NAMES.entries()) {
    const seed = 2000 + index;
    await writePicture(path.join(root, SIBLING_FULL_FOLDER, name), seed, FULL);
    await writePicture(path.join(root, SIBLING_SIZED_FOLDER, name), seed, WEB);
  }
  return root;
}

/** 22 files: 21 single `-scaled` frames of one series, and one small `THUMB` that belongs to none. */
export async function createScaledSeriesDelivery(): Promise<string> {
  const root = createTempDir('teka-synthetic-scaled-');
  for (const [index, number] of SCALED_SERIES_NUMBERS.entries()) {
    await writePicture(path.join(root, scaledSeriesName(number)), 3000 + index, {
      width: 640,
      height: 480,
    });
  }
  await writePicture(path.join(root, THUMB_NAME), 3900, { width: 240, height: 320 });
  return root;
}

/**
 * Six files: three Polish names, once in NFC as a full-size JPEG and once in NFD as a reduced PNG.
 * The two spellings sit in different folders, so the delivery also exists on a file system that
 * treats them as one name.
 */
export async function createPolishNamesDelivery(): Promise<string> {
  const root = createTempDir('teka-synthetic-polish-');
  for (const [index, stem] of POLISH_STEMS.entries()) {
    const seed = 4000 + index;
    await writePicture(path.join(root, 'full', `${stem}.jpg`), seed, FULL);
    await writePicture(path.join(root, 'web', `${stem.normalize('NFD')}.png`), seed, WEB);
  }
  return root;
}
