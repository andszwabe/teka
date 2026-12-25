import type { CardGroup, StackFile } from './types';

/**
 * E5 — the D-132 ladder with D-133 Q-1 on top: verdict → pixels → re-edit → bytes → mtime →
 * filename. At most one master and one web leave a card; every other raster is kept on the card as
 * `other` and reported, never renamed and never dropped (core rule 4).
 *
 * Content is the gate, not the tie-breaker: `uncertain` and `divergent` files are never master and
 * never web. `unverified` files may be, but only when the card has no verified candidate at all —
 * a hint or a failed decode never demotes a sole image.
 */

/** A re-edit within 5 % of the largest candidate's area is a re-export of the same frame. */
export const REEDIT_AREA_BAND = 0.05;

/** Anything at or below 25 % of the largest area is in the web pixel family, never a master. */
export const WEB_FAMILY_AREA_FRACTION = 0.25;

function pixelArea(file: StackFile): number {
  if (!file.width || !file.height || file.width <= 0 || file.height <= 0) return 0;
  return file.width * file.height;
}

function hasVariantLabel(file: StackFile): boolean {
  return file.variantLabel !== null && file.variantLabel.length > 0;
}

function compareName(left: StackFile, right: StackFile): number {
  if (left.relativePath === right.relativePath) return 0;
  return left.relativePath < right.relativePath ? -1 : 1;
}

/**
 * One ranking of a candidate pool. The re-edit preference applies only inside the 5 % band around
 * the pool's largest area; outside it, area decides and the label cannot rescue a smaller file.
 * Byte size is compared within one format only — across extensions it says nothing.
 */
function rankPool(pool: ReadonlyArray<StackFile>): StackFile[] {
  const largestArea = pool.reduce((max, file) => Math.max(max, pixelArea(file)), 0);
  const bandFloor = largestArea * (1 - REEDIT_AREA_BAND);

  const isReeditCandidate = (file: StackFile): boolean =>
    hasVariantLabel(file) && pixelArea(file) > 0 && pixelArea(file) >= bandFloor;

  return [...pool].sort((left, right) => {
    const leftReedit = isReeditCandidate(left);
    const rightReedit = isReeditCandidate(right);
    if (leftReedit !== rightReedit) return leftReedit ? -1 : 1;

    const areaDiff = pixelArea(right) - pixelArea(left);
    if (areaDiff !== 0) return areaDiff;

    if (left.extension === right.extension && left.size !== right.size) {
      return right.size - left.size;
    }
    if (left.mtimeMs !== right.mtimeMs) return right.mtimeMs - left.mtimeMs;
    return compareName(left, right);
  });
}

function masterCandidates(rasters: ReadonlyArray<StackFile>): StackFile[] {
  const verified = rasters.filter((file) => file.verdict === 'verified');
  if (verified.length > 0) return verified;
  return rasters.filter((file) => file.verdict === 'unverified');
}

/**
 * Resolves the roles of one card in place. A sole raster is always the master, whatever its
 * verdict; a card whose only candidate is a small frame still gets a master rather than silence.
 */
export function assignCardRoles(card: CardGroup): void {
  const rasters = card.files.filter((file) => file.family === 'raster');

  for (const file of card.files) {
    file.role = null;
    if (file.family === 'raster') file.role = 'other';
    file.hintConflict = false;
  }

  const candidates = masterCandidates(rasters);
  if (candidates.length === 0) return;

  const largestArea = candidates.reduce((max, file) => Math.max(max, pixelArea(file)), 0);
  const masterPool = candidates.filter(
    (file) => pixelArea(file) > largestArea * WEB_FAMILY_AREA_FRACTION,
  );
  const master = rankPool(masterPool.length > 0 ? masterPool : candidates)[0];
  if (!master) return;
  master.role = 'master';

  const masterArea = pixelArea(master);
  if (masterArea > 0) {
    const webPool = candidates.filter(
      (file) =>
        file !== master &&
        pixelArea(file) > 0 &&
        pixelArea(file) <= masterArea * WEB_FAMILY_AREA_FRACTION,
    );
    const web = webPool.length > 0 ? rankPool(webPool)[0] : null;
    if (web) web.role = 'web';
  }

  for (const file of rasters) {
    if (file.verdict === 'pending') continue;
    if (file.qualityHint === 'high' && file.role !== 'master') {
      file.hintConflict = true;
    }
  }
}

/** Resolves roles card by card. Cards never exchange a file. */
export function assignRoles(cards: ReadonlyArray<CardGroup>): void {
  for (const card of cards) assignCardRoles(card);
}
