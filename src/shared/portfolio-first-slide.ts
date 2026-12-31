/**
 * Portfolio rules that both the composer and the screens need: the first slide's fields, a version's
 * work order and the text colour on a page. Pure, so the renderer can use them.
 */

import { formatIntroLinks, type IntroLink } from './portfolio-intro';

export interface FirstSlideIntro {
  heading: string;
  body: string;
  contact: string;
  shotId?: string;
}

/** `shotId: null` explicitly clears an inherited Master intro photo. */
export interface FirstSlideIntroOverride {
  heading?: string;
  body?: string;
  contact?: string;
  shotId?: string | null;
}

export interface FirstSlideArtist {
  name: string;
  bio: string | null;
  links?: IntroLink[];
}

export interface IntroValue<T> {
  value: T;
  source: 'default' | 'master' | 'version';
}

export interface ResolvedIntro {
  heading: IntroValue<string>;
  body: IntroValue<string>;
  contact: IntroValue<string>;
  shotId: IntroValue<string | undefined>;
}

/**
 * Resolves the first slide's fields: Version text, then Master text, then Me (`source: 'default'`),
 * then empty. Empty strings in `versionIntro` explicitly override; blank Master text does not.
 * `artist` holds what Me offers, with only the Master's chosen links. `shotId: null` clears the photo.
 */
export function resolveIntro(
  masterIntro: FirstSlideIntro,
  versionIntro?: FirstSlideIntroOverride,
  artist?: FirstSlideArtist,
): ResolvedIntro {
  const fromMe = {
    heading: artist?.name ?? '',
    body: artist?.bio ?? '',
    contact: formatIntroLinks(artist?.links ?? []),
  };
  const resolveTextField = (field: 'heading' | 'body' | 'contact'): IntroValue<string> => {
    const versionValue = versionIntro?.[field];
    if (versionValue !== undefined) {
      return { value: versionValue, source: 'version' };
    }
    if (!masterIntro[field].trim() && fromMe[field]) {
      return { value: fromMe[field], source: 'default' };
    }
    return { value: masterIntro[field], source: 'master' };
  };

  let shotId: IntroValue<string | undefined>;
  if (versionIntro?.shotId !== undefined) {
    shotId = { value: versionIntro.shotId ?? undefined, source: 'version' };
  } else if (masterIntro.shotId !== undefined) {
    shotId = { value: masterIntro.shotId, source: 'master' };
  } else {
    shotId = { value: undefined, source: 'default' };
  }

  return {
    heading: resolveTextField('heading'),
    body: resolveTextField('body'),
    contact: resolveTextField('contact'),
    shotId,
  };
}

function dedupeStable<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}

/**
 * Deduplicates Master order stably. When `availableWorkIds` is provided, keeps ordered IDs
 * still present first, then appends newly available IDs in their given order.
 */
export function resolveMasterOrder(
  masterOrder: readonly string[],
  availableWorkIds?: readonly string[],
): string[] {
  const canonicalMaster = dedupeStable(masterOrder);
  if (availableWorkIds === undefined) return canonicalMaster;

  const available = dedupeStable(availableWorkIds);
  const availableSet = new Set(available);
  return dedupeStable([...canonicalMaster.filter((id) => availableSet.has(id)), ...available]);
}

/**
 * Resolves the selected works from `masterOrder` in Master order.
 * `follow` excludes `selection.ids`; `chosen` includes only `selection.ids` present in Master.
 */
export function resolveVersionSelection(
  masterOrder: readonly string[],
  selection: { mode: 'follow' | 'chosen'; ids: readonly string[] },
): string[] {
  const canonicalMaster = dedupeStable(masterOrder);
  const idSet = new Set(selection.ids);
  if (selection.mode === 'follow') {
    return canonicalMaster.filter((workId) => !idSet.has(workId));
  }
  return canonicalMaster.filter((workId) => idSet.has(workId));
}

/**
 * Resolves a Version's work order against `masterOrder`.
 * - When `versionOrder` is absent (`undefined`), follows `masterOrder`.
 * - Stale IDs (not in `masterOrder`) and duplicates are dropped stably.
 * - Works missing from `versionOrder` insert immediately after their Master predecessor
 *   (or at index 0 when there is no predecessor), preserving Master relative order for runs.
 */
export function resolveVersionOrder(
  masterOrder: readonly string[],
  versionOrder?: readonly string[],
): string[] {
  const canonicalMaster = dedupeStable(masterOrder);
  if (versionOrder === undefined) return canonicalMaster;

  const masterSet = new Set(canonicalMaster);
  const result: string[] = [];
  const present = new Set<string>();

  for (const workId of versionOrder) {
    if (!masterSet.has(workId) || present.has(workId)) continue;
    result.push(workId);
    present.add(workId);
  }

  for (let i = 0; i < canonicalMaster.length; i += 1) {
    const workId = canonicalMaster[i];
    if (present.has(workId)) continue;
    if (i === 0) {
      result.unshift(workId);
    } else {
      const predecessor = canonicalMaster[i - 1];
      const predIdx = result.indexOf(predecessor);
      if (predIdx === -1) {
        result.unshift(workId);
      } else {
        result.splice(predIdx + 1, 0, workId);
      }
    }
    present.add(workId);
  }

  return result;
}

/**
 * Resolves the final ordered work IDs for a Version:
 * effective Master order -> version selection -> version order fallback.
 */
export function resolveVersionWorks(
  masterOrder: readonly string[],
  version: {
    selection: { mode: 'follow' | 'chosen'; ids: readonly string[] };
    order?: readonly string[];
  },
  availableWorkIds?: readonly string[],
): string[] {
  const effectiveMaster = resolveMasterOrder(masterOrder, availableWorkIds);
  const selected = resolveVersionSelection(effectiveMaster, version.selection);
  return resolveVersionOrder(selected, version.order);
}

const HEX_SHORT_RE = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/;
const HEX_LONG_RE = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/;
export const CONTRAST_MIN_RATIO = 4.5;

function parseHexRgb(hex: string): [number, number, number] | null {
  const trimmed = hex.trim();
  const shortMatch = HEX_SHORT_RE.exec(trimmed);
  if (shortMatch) {
    return [
      Number.parseInt(`${shortMatch[1]}${shortMatch[1]}`, 16),
      Number.parseInt(`${shortMatch[2]}${shortMatch[2]}`, 16),
      Number.parseInt(`${shortMatch[3]}${shortMatch[3]}`, 16),
    ];
  }
  const longMatch = HEX_LONG_RE.exec(trimmed);
  if (longMatch) {
    return [
      Number.parseInt(longMatch[1], 16),
      Number.parseInt(longMatch[2], 16),
      Number.parseInt(longMatch[3], 16),
    ];
  }
  return null;
}

function srgbToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(rgb: [number, number, number]): number {
  return (
    0.2126 * srgbToLinear(rgb[0]) +
    0.7152 * srgbToLinear(rgb[1]) +
    0.0722 * srgbToLinear(rgb[2])
  );
}

function contrastRatio(lumA: number, lumB: number): number {
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

const DARK_TEXT_LUM = relativeLuminance([0x11, 0x11, 0x11]);
const LIGHT_TEXT_LUM = relativeLuminance([0xff, 0xff, 0xff]);

/**
 * Picks `#111111` or `#FFFFFF`, whichever gives higher WCAG contrast against `background`.
 * Falls back to `#000000` when neither reaches 4.5:1.
 */
export function computeForegroundColor(background: string): string {
  const rgb = parseHexRgb(background);
  if (!rgb) return '#111111';
  const bgLum = relativeLuminance(rgb);
  const darkContrast = contrastRatio(bgLum, DARK_TEXT_LUM);
  const lightContrast = contrastRatio(bgLum, LIGHT_TEXT_LUM);
  if (Math.max(darkContrast, lightContrast) < CONTRAST_MIN_RATIO) {
    return '#000000';
  }
  return darkContrast >= lightContrast ? '#111111' : '#FFFFFF';
}
