import type { TextSource, TextTier } from './types';

export const PARAGRAPH_BREAK_WEIGHT = 60;

export const TEXT_TIER_THRESHOLDS = Object.freeze({
  S_MAX: 280,
  M_MAX: 900,
  L_MAX: 1500,
});

export const TEXT_TIER_BODY_SIZE_PX: Readonly<Record<TextTier, number | null>> = Object.freeze({
  none: null,
  S: 14,
  M: 14,
  L: 14,
  XL: 14,
});

export interface CaptionParts {
  year?: string | null;
  medium?: string | null;
  dimensions?: string | null;
}

export interface TextShotInput {
  title?: string | null;
  description?: string | null;
  caption?: string | null;
}

export interface TextWorkInput extends CaptionParts {
  title?: string | null;
  description?: string | null;
  caption?: string | null;
}

export interface ResolvedTextValue {
  value: string;
  source: 'photo' | 'artwork';
}

export interface ResolveDescriptionOptions {
  textSource?: TextSource;
  isFirstWorkSlide?: boolean;
}

export type ResolveTextOptions = ResolveDescriptionOptions;

export interface ResolvedArtworkDetails {
  year?: string;
  meta?: string;
}

export interface ResolveShotTextOptions {
  showTitle?: boolean;
  showDescription?: boolean;
  showCaption?: boolean;
  textSource?: TextSource;
  isFirstWorkSlide?: boolean;
  allowArtworkTitle?: boolean;
  allowArtworkDescription?: boolean;
  allowArtworkCaption?: boolean;
}

export interface ResolvedShotText {
  title?: ResolvedTextValue;
  description?: ResolvedTextValue;
  caption?: ResolvedTextValue;
}

export interface TextMeasurement {
  length: number;
  tier: TextTier;
  bodySizePx: number | null;
  paragraphCount: number;
}

/**
 * Normalizes line endings (`\r\n`/`\r` -> `\n`) and trims outer whitespace.
 * Empty or whitespace-only values return `undefined` (no placeholders).
 */
export function normalizeText(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/\r\n?/g, '\n').trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Splits normalized text on blank-line paragraph breaks (one or more empty/whitespace lines).
 */
export function splitParagraphs(value: string | null | undefined): string[] {
  const normalized = normalizeText(value);
  if (normalized === undefined) return [];
  return normalized
    .split(/\n[ \t]*\n+/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
}

/**
 * Measures effective text length as character count (Unicode code points) plus
 * `PARAGRAPH_BREAK_WEIGHT` (60) for each paragraph break.
 */
export function measureTextLength(value: string | null | undefined): number {
  const paragraphs = splitParagraphs(value);
  if (paragraphs.length === 0) return 0;
  let charCount = 0;
  for (const paragraph of paragraphs) {
    charCount += Array.from(paragraph).length;
  }
  return charCount + (paragraphs.length - 1) * PARAGRAPH_BREAK_WEIGHT;
}

/**
 * Measures combined effective length across multiple optional text blocks separated by paragraph breaks.
 */
export function measureTextPartsLength(parts: ReadonlyArray<string | null | undefined>): number {
  const normalizedParts = parts
    .map((part) => normalizeText(part))
    .filter((part): part is string => part !== undefined);
  if (normalizedParts.length === 0) return 0;
  return measureTextLength(normalizedParts.join('\n\n'));
}

/**
 * Classifies an effective text length into tiers:
 * none (0), S (1–280), M (281–900), L (901–1500), XL (>1500).
 */
export function textTierForLength(length: number): TextTier {
  if (!Number.isFinite(length) || length <= 0) return 'none';
  if (length <= TEXT_TIER_THRESHOLDS.S_MAX) return 'S';
  if (length <= TEXT_TIER_THRESHOLDS.M_MAX) return 'M';
  if (length <= TEXT_TIER_THRESHOLDS.L_MAX) return 'L';
  return 'XL';
}

export function classifyTextTier(value: string | null | undefined): TextTier {
  return textTierForLength(measureTextLength(value));
}

export function measureAndClassifyText(value: string | null | undefined): TextMeasurement {
  const paragraphs = splitParagraphs(value);
  const length = measureTextLength(value);
  const tier = textTierForLength(length);
  return {
    length,
    tier,
    bodySizePx: TEXT_TIER_BODY_SIZE_PX[tier],
    paragraphCount: paragraphs.length,
  };
}

/**
 * Formats an artwork caption from year, medium, and dimensions.
 * Missing or whitespace-only parts and their separators disappear.
 */
export function formatCaption(parts: CaptionParts | undefined, separator = ', '): string | undefined {
  if (!parts) return undefined;
  const present = [parts.year, parts.medium, parts.dimensions]
    .map((part) => normalizeText(part))
    .filter((part): part is string => part !== undefined);
  return present.length > 0 ? present.join(separator) : undefined;
}

/**
 * Extracts separate `year` and `meta` (medium/dimensions, or caption fallback without a
 * duplicated leading year) for templates that render `Title (year)` and inline artwork details.
 */
export function formatArtworkDetails(
  work: TextWorkInput | undefined,
  separator = ', ',
): ResolvedArtworkDetails {
  if (!work) return {};
  const year = normalizeText(work.year);
  const metaParts = [work.medium, work.dimensions]
    .map((part) => normalizeText(part))
    .filter((part): part is string => part !== undefined);
  let meta: string | undefined = metaParts.length > 0 ? metaParts.join(separator) : undefined;

  if (meta === undefined) {
    const rawCaption = normalizeText(work.caption);
    if (rawCaption !== undefined) {
      if (year !== undefined) {
        if (rawCaption === year) {
          meta = undefined;
        } else if (rawCaption.startsWith(`${year}, `)) {
          meta = normalizeText(rawCaption.slice(year.length + 2));
        } else if (rawCaption.startsWith(`${year} · `)) {
          meta = normalizeText(rawCaption.slice(year.length + 3));
        } else {
          meta = rawCaption;
        }
      } else {
        meta = rawCaption;
      }
    }
  }

  return {
    ...(year !== undefined ? { year } : {}),
    ...(meta !== undefined ? { meta } : {}),
  };
}

/**
 * Resolves a slide/shot title independently: shot title always stays with that shot;
 * artwork title only appears on that work's first slide (`isFirstWorkSlide !== false`).
 * Respects `textSource`: `auto` | `photo` | `artwork`.
 */
export function resolveTitle(
  shot: TextShotInput | undefined,
  work: TextWorkInput | undefined,
  options: TextSource | ResolveTextOptions = 'auto',
): ResolvedTextValue | undefined {
  const textSource = typeof options === 'string' ? options : (options.textSource ?? 'auto');
  const isFirstWorkSlide = typeof options === 'string' ? true : (options.isFirstWorkSlide ?? true);
  const shotTitle = normalizeText(shot?.title);
  const workTitle = isFirstWorkSlide ? normalizeText(work?.title) : undefined;

  if (textSource === 'photo') {
    return shotTitle !== undefined ? { value: shotTitle, source: 'photo' } : undefined;
  }
  if (textSource === 'artwork') {
    return workTitle !== undefined ? { value: workTitle, source: 'artwork' } : undefined;
  }
  if (shotTitle !== undefined) return { value: shotTitle, source: 'photo' };
  if (workTitle !== undefined) return { value: workTitle, source: 'artwork' };
  return undefined;
}

/**
 * Resolves a description independently: shot description always stays with that shot;
 * artwork description only appears on that work's first slide (`isFirstWorkSlide !== false`).
 * Respects `textSource`: `auto` | `photo` | `artwork`.
 */
export function resolveDescription(
  shot: TextShotInput | undefined,
  work: TextWorkInput | undefined,
  options: ResolveDescriptionOptions = {},
): ResolvedTextValue | undefined {
  const textSource = options.textSource ?? 'auto';
  const isFirstWorkSlide = options.isFirstWorkSlide ?? true;
  const shotDescription = normalizeText(shot?.description);
  const workDescription = isFirstWorkSlide ? normalizeText(work?.description) : undefined;

  if (textSource === 'photo') {
    return shotDescription !== undefined ? { value: shotDescription, source: 'photo' } : undefined;
  }
  if (textSource === 'artwork') {
    return workDescription !== undefined ? { value: workDescription, source: 'artwork' } : undefined;
  }
  if (shotDescription !== undefined) return { value: shotDescription, source: 'photo' };
  if (workDescription !== undefined) return { value: workDescription, source: 'artwork' };
  return undefined;
}

/**
 * Resolves a caption: shot caption always stays with that shot; artwork caption
 * (`year, medium, dimensions` or `caption` fallback) only appears on that work's first slide
 * (`isFirstWorkSlide !== false`). Respects `textSource`.
 */
export function resolveCaption(
  shot: TextShotInput | undefined,
  work: TextWorkInput | undefined,
  options: TextSource | ResolveTextOptions = 'auto',
): ResolvedTextValue | undefined {
  const textSource = typeof options === 'string' ? options : (options.textSource ?? 'auto');
  const isFirstWorkSlide = typeof options === 'string' ? true : (options.isFirstWorkSlide ?? true);
  const shotCaption = normalizeText(shot?.caption);
  const workCaption = isFirstWorkSlide
    ? (formatCaption(work) ?? normalizeText(work?.caption))
    : undefined;

  if (textSource === 'photo') {
    return shotCaption !== undefined ? { value: shotCaption, source: 'photo' } : undefined;
  }
  if (textSource === 'artwork') {
    return workCaption !== undefined ? { value: workCaption, source: 'artwork' } : undefined;
  }
  if (shotCaption !== undefined) return { value: shotCaption, source: 'photo' };
  if (workCaption !== undefined) return { value: workCaption, source: 'artwork' };
  return undefined;
}

/**
 * Resolves title, description, and caption independently for a shot, respecting
 * visibility toggles (`showTitle`, `showDescription`, `showCaption`), `textSource`,
 * `isFirstWorkSlide` (artwork fields only on the work's first slide by default),
 * and explicit per-field artwork allowances.
 */
export function resolveShotText(
  shot: TextShotInput | undefined,
  work: TextWorkInput | undefined,
  options: ResolveShotTextOptions = {},
): ResolvedShotText {
  const textSource = options.textSource ?? 'auto';
  const showTitle = options.showTitle ?? true;
  const showDescription = options.showDescription ?? true;
  const showCaption = options.showCaption ?? true;
  const isFirstWorkSlide = options.isFirstWorkSlide ?? true;
  const allowTitle = options.allowArtworkTitle ?? isFirstWorkSlide;
  const allowDescription = options.allowArtworkDescription ?? isFirstWorkSlide;
  const allowCaption = options.allowArtworkCaption ?? isFirstWorkSlide;

  const resolved: ResolvedShotText = {};
  if (showTitle) {
    const title = resolveTitle(shot, work, { textSource, isFirstWorkSlide: allowTitle });
    if (title !== undefined) resolved.title = title;
  }
  if (showDescription) {
    const description = resolveDescription(shot, work, { textSource, isFirstWorkSlide: allowDescription });
    if (description !== undefined) resolved.description = description;
  }
  if (showCaption) {
    const caption = resolveCaption(shot, work, { textSource, isFirstWorkSlide: allowCaption });
    if (caption !== undefined) resolved.caption = caption;
  }
  return resolved;
}
