/**
 * Says which caption belongs to which picture. The order of trust: figure numbers, words such as
 * "left" or "opposite", then where the caption stands, with the document's usual placing counting.
 */
import type {
  Box,
  CaptionPair,
  CaptionPlacement,
  PageLayout,
  PagePictureBox,
  TextBlock,
} from '../../../shared/pdf-layout';
import { gapBetween } from './layout';
import { DIRECTIONS, OTHER_PAGE, SEVERAL } from './words';

/** Further than this from its picture, in points, a caption on the same page is not trusted. */
const FAR = 90;

/** How far the only caption of a page may stand from its only picture. */
const FAR_ALONE = 240;

interface Picture extends PagePictureBox {
  page: number;
}

type Side = (typeof DIRECTIONS)[number]['side'];

/** Top row first, then left to right. */
const readingOrder = (a: { page: number; box: Box }, b: { page: number; box: Box }): number =>
  a.page - b.page || (Math.abs(a.box[1] - b.box[1]) > 20 ? a.box[1] - b.box[1] : a.box[0] - b.box[0]);

function placementOf(caption: Box, picture: Box): CaptionPlacement | null {
  if (caption[1] >= picture[3] - 4) return 'below';
  if (caption[3] <= picture[1] + 4) return 'above';
  if (caption[0] >= picture[2] - 4) return 'right';
  if (caption[2] <= picture[0] + 4) return 'left';
  return null;
}

/** Lower is better: the space between them, less for lining up and for the usual placing. */
function cost(caption: TextBlock, picture: Box, usual: CaptionPlacement | null): number {
  const [x0, y0, x1] = caption.box;
  const aligned =
    Math.abs(x0 - picture[0]) < 6 ||
    Math.abs(x1 - picture[2]) < 6 ||
    Math.abs(y0 - picture[1]) < 6 ||
    Math.abs((x0 + x1) / 2 - (picture[0] + picture[2]) / 2) < 6;
  const side = placementOf(caption.box, picture);
  const habit = usual ? (side === usual ? -12 : 12) : side === 'below' ? -6 : 0;
  return gapBetween(caption.box, picture) - (aligned ? 8 : 0) + habit;
}

/** The pages seen side by side in a bound book: 2 with 3, 4 with 5. */
const spreadOf = (page: number): number => (page === 1 ? 1 : page - (page % 2) + 1);

/** "left" and "right" are read at the start of a caption or in brackets, never from a title. */
function sideOf(caption: TextBlock): Side | null {
  const lead = /^[^\p{L}]*([\p{L} à-]{2,24})\s*:|\(([^)]{2,40})\)/u.exec(caption.text);
  const words = lead?.[1] ?? lead?.[2];
  return (words && DIRECTIONS.find((d) => d.pattern.test(words))?.side) || null;
}

const toSide = (pictures: Picture[], side: Side): Picture => {
  const key = (p: Picture): number =>
    side === 'left' ? p.box[0] : side === 'right' ? -p.box[2] : side === 'top' ? p.box[1] : -p.box[3];
  return [...pictures].sort((a, b) => a.page - b.page || key(a) - key(b))[0];
};

export function pairCaptions(pages: PageLayout[]): {
  pairs: CaptionPair[];
  placement: CaptionPlacement | null;
} {
  const captions = pages.flatMap((p) => p.blocks.filter((b) => b.role === 'caption'));
  const pictures: Picture[] = pages.flatMap((p) =>
    p.pictures.map((picture) => ({ ...picture, page: p.page })),
  );
  const done = new Set<string>();
  const taken = new Set<Picture>();
  const pairs: CaptionPair[] = [];
  const pair = (caption: TextBlock, found: Picture[], method: CaptionPair['method']): void => {
    done.add(caption.id);
    for (const picture of found) taken.add(picture);
    pairs.push({
      captionId: caption.id,
      pictures: found.map(({ page, index }) => ({ page, index })),
      method,
    });
  };
  const free = (page: number): Picture[] => pictures.filter((p) => p.page === page && !taken.has(p));
  const open = (): TextBlock[] => captions.filter((c) => !done.has(c.id));

  // 1. A number printed beside a picture, and the caption carrying the same number.
  for (const page of pages) {
    for (const label of page.blocks.filter((b) => b.role === 'figure-number')) {
      const picture = free(page.page)
        .map((p) => ({ p, gap: gapBetween(label.box, p.box) }))
        .filter(({ gap }) => gap < 30)
        .sort((a, b) => a.gap - b.gap)[0]?.p;
      const caption = open().find((c) => c.figure === label.figure);
      if (picture && caption) pair(caption, [picture], 'figure-number');
    }
  }

  // 2. Numbered captions and unnumbered pictures on one spread, as many of each: in reading order.
  for (const spread of new Set(pages.map((p) => spreadOf(p.page)))) {
    const numbered = open()
      .filter((c) => spreadOf(c.page) === spread && c.figure !== null)
      .sort((a, b) => a.figure! - b.figure!);
    const here = pictures.filter((p) => spreadOf(p.page) === spread && !taken.has(p));
    // A single number beside several pictures says nothing about which one.
    if (numbered.length === 0 || numbered.length !== here.length) continue;
    here.sort(readingOrder);
    numbered.forEach((caption, i) => pair(caption, [here[i]], 'figure-number'));
  }

  // 3. Words that name a side.
  for (const caption of open()) {
    const side = sideOf(caption);
    if (!side) continue;
    const same = free(caption.page);
    const found = same.length
      ? same
      : pictures.filter((p) => spreadOf(p.page) === spreadOf(caption.page) && !taken.has(p));
    if (found.length) pair(caption, [toSide(found, side)], 'direction');
  }

  // 4. Where it stands. The plain cases show the document's habit, which then settles the rest.
  const placements = new Map<CaptionPlacement, number>();
  for (const caption of open()) {
    const near = free(caption.page).filter((p) => gapBetween(caption.box, p.box) < FAR);
    const side = near.length === 1 ? placementOf(caption.box, near[0].box) : null;
    if (side) placements.set(side, (placements.get(side) ?? 0) + 1);
  }
  const usual = [...placements].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const choices = open()
    .flatMap((caption) =>
      free(caption.page)
        .filter((p) => gapBetween(caption.box, p.box) < FAR && !OTHER_PAGE.test(caption.text))
        .map((picture) => ({ caption, picture, cost: cost(caption, picture.box, usual) })),
    )
    .sort((a, b) => a.cost - b.cost);
  for (const { caption, picture } of choices) {
    if (!done.has(caption.id) && !taken.has(picture)) pair(caption, [picture], 'position');
  }

  // One caption for several pictures: the page's only caption, and it says so or spans them all.
  for (const page of pages) {
    const own = captions.filter((c) => c.page === page.page);
    const rest = free(page.page);
    if (own.length !== 1 || rest.length === 0) continue;
    const [caption] = own;
    const existing = pairs.find((p) => p.captionId === caption.id);
    const all = pictures.filter((p) => p.page === page.page);
    const left = Math.min(...all.map((p) => p.box[0]));
    const right = Math.max(...all.map((p) => p.box[2]));
    const under = all.every((p) => p.box[3] <= caption.box[1] + 4);
    const middle = (caption.box[0] + caption.box[2]) / 2;
    const centred = under && Math.abs(middle - (left + right) / 2) < (right - left) * 0.08;
    if (!existing || !(SEVERAL.test(caption.text) || centred)) continue;
    for (const picture of rest) {
      taken.add(picture);
      existing.pictures.push({ page: picture.page, index: picture.index });
    }
  }

  // One caption and one picture on a page, further apart than usual: paired, but to be checked.
  for (const page of pages) {
    const own = captions.filter((c) => c.page === page.page);
    const here = pictures.filter((p) => p.page === page.page);
    if (own.length !== 1 || here.length !== 1) continue;
    const [caption] = own;
    const [picture] = here;
    if (done.has(caption.id) || taken.has(picture) || OTHER_PAGE.test(caption.text)) continue;
    if (gapBetween(caption.box, picture.box) <= FAR_ALONE) pair(caption, [picture], 'only-on-page');
  }

  // 5. Captions on a page without pictures speak for the page beside it.
  for (const spread of new Set(pages.map((p) => spreadOf(p.page)))) {
    const text = open()
      .filter((c) => spreadOf(c.page) === spread)
      .filter((c) => OTHER_PAGE.test(c.text) || !pictures.some((p) => p.page === c.page));
    const beside = pictures.filter(
      (p) => spreadOf(p.page) === spread && !taken.has(p) && text.every((c) => c.page !== p.page),
    );
    if (text.length === 0 || beside.length === 0) continue;
    beside.sort(readingOrder);
    if (text.length === 1) pair(text[0], beside, 'facing-page');
    else if (text.length === beside.length) {
      text.sort(readingOrder).forEach((caption, i) => pair(caption, [beside[i]], 'facing-page'));
    }
  }

  return { pairs, placement: usual };
}
