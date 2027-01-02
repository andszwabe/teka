/**
 * Puts the pictures of a scanned page back together as one page picture, without drawing the PDF,
 * and cuts one area out of it. No Electron.
 */
import sharp, { type OverlayOptions } from 'sharp';
import type { Box } from '../../../shared/pdf-pictures';

export interface PlacedImage {
  /** Where the whole picture stands, in points from the top left of the page as shown. */
  box: Box;
  width: number;
  height: number;
  channels: 1 | 3 | 4;
  data: Uint8Array;
}

export interface PageRaster {
  width: number;
  height: number;
  channels: 1 | 3;
  data: Buffer;
}

const rawImage = ({ data, width, height, channels }: Omit<PlacedImage, 'box'>) =>
  sharp(data, { raw: { width, height, channels }, limitInputPixels: false });

/** The page at `scale` pixels a point. Anything the pictures do not cover is white. */
export async function composePage(
  page: { width: number; height: number },
  images: readonly PlacedImage[],
  scale: number,
): Promise<PageRaster> {
  const width = Math.max(1, Math.round(page.width * scale));
  const height = Math.max(1, Math.round(page.height * scale));
  const layers: OverlayOptions[] = [];
  for (const image of images) {
    const [x0, y0, x1, y1] = image.box.map((v) => Math.round(v * scale));
    const [left, top] = [Math.max(0, x0), Math.max(0, y0)];
    const [right, bottom] = [Math.min(width, x1), Math.min(height, y1)];
    if (right <= left || bottom <= top) continue;
    const { data, info } = await rawImage(image)
      .resize(x1 - x0, y1 - y0, { fit: 'fill' })
      .extract({ left: left - x0, top: top - y0, width: right - left, height: bottom - top })
      .flatten({ background: '#ffffff' })
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true });
    layers.push({
      input: data,
      raw: { width: info.width, height: info.height, channels: info.channels },
      left,
      top,
      limitInputPixels: false,
    });
  }
  const sheet = await sharp({
    create: { width, height, channels: 3, background: '#ffffff' },
    limitInputPixels: false,
  })
    .composite(layers)
    .raw()
    .toBuffer({ resolveWithObject: true });
  // A grey scan stays grey.
  const grey = images.every((image) => image.channels === 1);
  // Laying pictures on the sheet adds an alpha channel, which the page has no use for.
  const { data, info } = await sharp(sheet.data, {
    raw: { width, height, channels: sheet.info.channels },
    limitInputPixels: false,
  })
    .removeAlpha()
    .toColourspace(grey ? 'b-w' : 'srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width, height, channels: info.channels === 1 ? 1 : 3, data };
}

/** The area given as parts of the page, from 0 to 1. */
export async function cutRegion(page: PageRaster, [x0, y0, x1, y1]: Box): Promise<PageRaster> {
  const left = Math.min(page.width - 1, Math.max(0, Math.round(x0 * page.width)));
  const top = Math.min(page.height - 1, Math.max(0, Math.round(y0 * page.height)));
  const width = Math.max(1, Math.min(page.width - left, Math.round((x1 - x0) * page.width)));
  const height = Math.max(1, Math.min(page.height - top, Math.round((y1 - y0) * page.height)));
  const { data, info } = await rawImage(page)
    .extract({ left, top, width, height })
    .toColourspace(page.channels === 1 ? 'b-w' : 'srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width, height, channels: info.channels === 1 ? 1 : 3, data };
}
