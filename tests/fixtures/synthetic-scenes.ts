import sharp from 'sharp';

/** Drawn scenes for the pre-classifier. Everything is generated at test time; no photo is stored. */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string;
}

const WIDTH = 1200;
const HEIGHT = 800;

/** Deterministic grain, so a drawn wall is not perfectly flat. */
const grain = (i: number): number => ((i * 7919) % 5) - 2;

export async function drawScene(
  background: string,
  shapes: string,
  size: { width: number; height: number } = { width: WIDTH, height: HEIGHT },
): Promise<Buffer> {
  const { width, height } = size;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="${background}"/>${shapes}</svg>`;
  const { data, info } = await sharp(Buffer.from(svg))
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += 1) {
    data[i] = Math.min(255, Math.max(0, data[i] + grain(Math.floor(i / 3))));
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } })
    .jpeg({ quality: 92 })
    .toBuffer();
}

export const box = ({ x, y, w, h, fill }: Box): string =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;

const PICTURES = [
  { x: 150, y: 220, w: 200, h: 240, fill: '#7a3b2e' },
  { x: 480, y: 240, w: 240, h: 180, fill: '#2f4a63' },
  { x: 850, y: 210, w: 180, h: 260, fill: '#4b5a34' },
];

const FLOOR = { x: 0, y: 620, w: WIDTH, h: HEIGHT - 620, fill: '#6f665c' };

/** A light wall, a darker floor and three pictures hung apart. */
export const exhibitionView = (): Promise<Buffer> =>
  drawScene('#e4e2de', [FLOOR, ...PICTURES].map(box).join(''));

/** One picture photographed with an even border of wall. */
export const singleArtwork = (): Promise<Buffer> =>
  drawScene(
    '#e4e2de',
    box({ x: 200, y: 130, w: 800, h: 540, fill: '#3c2a22' }) +
      box({ x: 260, y: 190, w: 680, h: 420, fill: '#a8603a' }),
  );

/** A canvas that fills the whole frame: no wall, no floor. */
export const fullFrameArtwork = (): Promise<Buffer> => {
  const colours = ['#8c2f22', '#21476b', '#c79a3b', '#35523a', '#191919', '#d8cdbb'];
  let shapes = '';
  for (let i = 0; i < 60; i += 1) {
    shapes += box({
      x: (i % 10) * 120,
      y: Math.floor(i / 10) * 134,
      w: 120,
      h: 134,
      fill: colours[(i * 5 + Math.floor(i / 10)) % colours.length],
    });
  }
  return drawScene('#8c2f22', shapes);
};

export const blankWall = (): Promise<Buffer> => drawScene('#e4e2de', '');

/** A full-frame painting of a grey-brown room: painted wall, floor, and two pictures on that wall. */
export const paintingOfARoom = (): Promise<Buffer> =>
  drawScene('#8f887a', [FLOOR, ...PICTURES.slice(0, 2)].map(box).join('').replace('#6f665c', '#4a3f33'));

export const darkRoom = (): Promise<Buffer> =>
  drawScene(
    '#1c1b1a',
    [{ ...FLOOR, fill: '#141312' }, ...PICTURES.map((entry) => ({ ...entry, fill: '#232120' }))]
      .map(box)
      .join(''),
  );

/** One sculpture standing on the floor: a work and a room at once. */
export const sculptureOnFloor = (): Promise<Buffer> =>
  drawScene('#e4e2de', box(FLOOR) + '<ellipse cx="600" cy="480" rx="130" ry="230" fill="#3a3532"/>');

/** Sky over land: a horizon is not a floor with pictures above it. */
export const landscape = (): Promise<Buffer> =>
  drawScene(
    '#cfd6dc',
    box({ ...FLOOR, fill: '#54603a' }) + '<circle cx="820" cy="200" r="60" fill="#f3d9a0"/>',
  );

/** Two matching panels with a narrow gap. */
export const diptychInRoom = (): Promise<Buffer> =>
  drawScene(
    '#e4e2de',
    [
      FLOOR,
      { x: 370, y: 200, w: 220, h: 300, fill: '#7a3b2e' },
      { x: 610, y: 200, w: 220, h: 300, fill: '#7a3b2e' },
    ]
      .map(box)
      .join(''),
  );

/** A white page with several pictures: not a wall. */
export const cataloguePage = (): Promise<Buffer> =>
  drawScene('#ffffff', PICTURES.map(box).join(''));
