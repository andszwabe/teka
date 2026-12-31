import { resolveThemeChoice, type PortfolioFont } from '../../shared/portfolio-themes';
import { buildSlideId } from './ids';
import {
  maxTextTier,
  PAGINATE_THRESHOLDS,
  paginateText,
  stepDownTextTier,
} from './paginate';
import {
  filterSnapshotExcludedWorks,
  filterVisibleShots,
  resolveIntro,
  resolveIntroShowTitle,
  resolveSettings,
  resolveShotSettings,
  resolveSlideSettings,
  resolveVersionSettings,
  resolveVersionWorks,
  type ResolvedShotSettings,
  type ResolvedSlideSettings,
} from './resolve';
import {
  classifyOrientation,
  ORIENTATION_HORIZONTAL_MIN,
  ORIENTATION_VERTICAL_MAX,
} from './snapshot';
import {
  formatArtworkDetails,
  measureAndClassifyText,
  normalizeText,
  resolveShotText,
} from './text';
import {
  PORTFOLIO_SCHEMA_VERSION,
  type Deck,
  type DeckImage,
  type DeckSlide,
  type DeckText,
  type DeckTheme,
  type DeckWarning,
  type FitCheckHint,
  type LayoutId,
  type LayoutManifest,
  type LayoutRole,
  type Master,
  type Orientation,
  type PageFormat,
  type ProjectId,
  type SettingSource,
  type ShotId,
  type SlideAdjustment,
  type SlideId,
  type SlideKind,
  type SlideSettingsOverride,
  type Snapshot,
  type SnapshotProject,
  type SnapshotShot,
  type SnapshotWork,
  type TextTier,
  type Version,
  type WorkId,
} from './types';

export const COMPOSER_THRESHOLDS = Object.freeze({
  orientationVerticalMax: ORIENTATION_VERTICAL_MAX,
  orientationHorizontalMin: ORIENTATION_HORIZONTAL_MIN,
  pairLookahead: 2,
  mixedPairMaxRatioSum: 1.9,
  fullBleedMinRatio: 1.7,
  fullBleedMaxRatio: 1.86,
  fullBleedMaxCrop: 0.05,
  projectOpenerMinWorks: 2,
  firstPageMaxLength: PAGINATE_THRESHOLDS.FIRST_PAGE_MAX_LENGTH,
  introFirstPageMaxLength: PAGINATE_THRESHOLDS.INTRO_FIRST_PAGE_MAX_LENGTH,
  continuationMaxLength: PAGINATE_THRESHOLDS.CONTINUATION_MAX_LENGTH,
  maxFitCheckPasses: PAGINATE_THRESHOLDS.MAX_FIT_CHECK_PASSES,
  contrastMinRatio: 4.5,
  ratioTolerance: 1e-6,
});

export const BUILT_IN_LAYOUT_MANIFESTS: Readonly<Record<LayoutRole, LayoutManifest>> = Object.freeze({
  opener: {
    schema: 1,
    id: 'opener',
    name: 'Text + photo',
    role: 'opener',
    variants: ['photo-right', 'text-only', 'intro', 'photo-only'],
    images: { min: 0, max: 1 },
    textTiers: ['none', 'S', 'M', 'L', 'XL'],
  },
  pair: {
    schema: 1,
    id: 'pair',
    name: 'Two photos',
    role: 'pair',
    variants: ['equal-height'],
    images: { min: 2, max: 2 },
    textTiers: ['none', 'S'],
  },
  wide: {
    schema: 1,
    id: 'wide',
    name: 'One wide photo',
    role: 'wide',
    variants: ['text-below', 'text-left', 'full-bleed'],
    images: { min: 1, max: 1 },
    textTiers: ['none', 'S', 'M'],
  },
});

export interface ComposeDeckInput {
  snapshot: Snapshot;
  master: Master;
  version: Version;
  fitHints?: readonly FitCheckHint[];
  layouts?: ReadonlyMap<LayoutId, LayoutManifest> | Readonly<Record<LayoutId, LayoutManifest>>;
  /** This computer's added fonts; a choice naming any other added font falls back. */
  addedFonts?: readonly PortfolioFont[];
}

const YEAR_RE = /\b(\d{4})\b/;
const HEX_SHORT_RE = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/;
const HEX_LONG_RE = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/;

function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parseYearNumber(
  year: string | null | undefined,
  openingDate?: string | null,
  closingDate?: string | null,
): number | null {
  for (const candidate of [year, openingDate, closingDate]) {
    if (typeof candidate !== 'string') continue;
    const match = YEAR_RE.exec(candidate);
    if (match) return Number.parseInt(match[1], 10);
  }
  return null;
}

function compareNullableNumberDesc(a: number | null, b: number | null): number {
  if (a !== null && b !== null) return b - a;
  if (a !== null) return -1;
  if (b !== null) return 1;
  return 0;
}

function compareNullableStringDesc(a: string | null, b: string | null): number {
  if (a !== null && b !== null) return compareCodePoint(b, a);
  if (a !== null) return -1;
  if (b !== null) return 1;
  return 0;
}

/**
 * Classifies a numeric aspect ratio (`width / height`):
 * vertical `< 0.9`, square `0.9–1.15`, horizontal `> 1.15`.
 */
export function classifyRatio(ratio: number): Orientation {
  if (!Number.isFinite(ratio) || ratio <= 0) return 'square';
  if (ratio < COMPOSER_THRESHOLDS.orientationVerticalMax) return 'vertical';
  if (ratio <= COMPOSER_THRESHOLDS.orientationHorizontalMin) return 'square';
  return 'horizontal';
}

function effectiveRatio(shot: SnapshotShot): number {
  if (
    Number.isFinite(shot.width) &&
    Number.isFinite(shot.height) &&
    shot.width > 0 &&
    shot.height > 0
  ) {
    return shot.width / shot.height;
  }
  return Number.isFinite(shot.ratio) && shot.ratio > 0 ? shot.ratio : 1;
}

function effectiveOrientation(shot: SnapshotShot): Orientation {
  if (
    Number.isFinite(shot.width) &&
    Number.isFinite(shot.height) &&
    shot.width > 0 &&
    shot.height > 0
  ) {
    return classifyOrientation(shot.width, shot.height);
  }
  return classifyRatio(shot.ratio);
}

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
  if (Math.max(darkContrast, lightContrast) < COMPOSER_THRESHOLDS.contrastMinRatio) {
    return '#000000';
  }
  return darkContrast >= lightContrast ? '#111111' : '#FFFFFF';
}

function sortProjectsNewestFirst(projects: readonly SnapshotProject[]): SnapshotProject[] {
  return [...projects].sort((a, b) => {
    const yearCmp = compareNullableNumberDesc(
      parseYearNumber(a.year, a.openingDate, a.closingDate),
      parseYearNumber(b.year, b.openingDate, b.closingDate),
    );
    if (yearCmp !== 0) return yearCmp;
    const openCmp = compareNullableStringDesc(a.openingDate, b.openingDate);
    if (openCmp !== 0) return openCmp;
    const closeCmp = compareNullableStringDesc(a.closingDate, b.closingDate);
    if (closeCmp !== 0) return closeCmp;
    return compareCodePoint(a.id, b.id);
  });
}

function compareWorksNewestFirst(a: SnapshotWork, b: SnapshotWork): number {
  const yearCmp = compareNullableNumberDesc(parseYearNumber(a.year), parseYearNumber(b.year));
  if (yearCmp !== 0) return yearCmp;
  return compareCodePoint(a.id, b.id);
}

/**
 * Computes the default Master work order from a Snapshot:
 * projects newest first (each project's works newest first, ties by ID),
 * then remaining standalone works newest first, ties by ID. Undated goes last.
 */
export function resolveDefaultWorkOrder(snapshot: Snapshot): WorkId[] {
  const workById = new Map<WorkId, SnapshotWork>();
  for (const work of snapshot.works) {
    workById.set(work.id, work);
  }

  const ordered: WorkId[] = [];
  const seen = new Set<WorkId>();
  const sortedProjects = sortProjectsNewestFirst(snapshot.projects);

  for (const project of sortedProjects) {
    const projectWorks = Array.from(new Set(project.workIds))
      .map((id) => workById.get(id))
      .filter((w): w is SnapshotWork => w !== undefined)
      .sort(compareWorksNewestFirst);
    for (const work of projectWorks) {
      if (seen.has(work.id)) continue;
      seen.add(work.id);
      ordered.push(work.id);
    }
  }

  const sortedWorks = [...snapshot.works].sort(compareWorksNewestFirst);
  for (const work of sortedWorks) {
    if (seen.has(work.id)) continue;
    seen.add(work.id);
    ordered.push(work.id);
  }

  return ordered;
}

export function formatWorksWithoutPhotosMessage(count: number): string {
  return count === 1
    ? "1 work has no photos and isn't shown."
    : `${count} works have no photos and aren't shown.`;
}

export function formatOrphanedPinsMessage(count: number): string {
  return count === 1
    ? '1 adjustment no longer applies.'
    : `${count} adjustments no longer apply.`;
}

function mergeFitHints(fitHints?: readonly FitCheckHint[]): Map<SlideId, FitCheckHint> {
  const merged = new Map<SlideId, FitCheckHint>();
  if (!fitHints) return merged;
  for (const hint of fitHints) {
    const existing = merged.get(hint.slideId);
    if (!existing) {
      merged.set(hint.slideId, { ...hint });
      continue;
    }
    const fontSizeStep =
      existing.fontSizeStep !== undefined || hint.fontSizeStep !== undefined
        ? Math.max(existing.fontSizeStep ?? 0, hint.fontSizeStep ?? 0)
        : undefined;
    merged.set(hint.slideId, {
      slideId: hint.slideId,
      ...(fontSizeStep !== undefined ? { fontSizeStep } : {}),
      ...(existing.forceSplit || hint.forceSplit ? { forceSplit: true } : {}),
      ...(existing.overflows || hint.overflows ? { overflows: true } : {}),
    });
  }
  return merged;
}

function lookupLayoutManifest(
  layoutId: LayoutId,
  customLayouts?: ComposeDeckInput['layouts'],
): LayoutManifest | undefined {
  if (customLayouts) {
    if (customLayouts instanceof Map) {
      const found = customLayouts.get(layoutId);
      if (found) return found;
    } else if (Object.prototype.hasOwnProperty.call(customLayouts, layoutId)) {
      return (customLayouts as Readonly<Record<LayoutId, LayoutManifest>>)[layoutId];
    }
  }
  if (Object.prototype.hasOwnProperty.call(BUILT_IN_LAYOUT_MANIFESTS, layoutId)) {
    return BUILT_IN_LAYOUT_MANIFESTS[layoutId as LayoutRole];
  }
  return undefined;
}

function buildTheme(background: string, format: PageFormat): DeckTheme {
  return {
    background,
    foreground: computeForegroundColor(background),
    format,
  };
}

function orderShotsCoverFirst(shots: readonly SnapshotShot[]): SnapshotShot[] {
  const covers: SnapshotShot[] = [];
  const rest: SnapshotShot[] = [];
  for (const shot of shots) {
    if (shot.isCover) covers.push(shot);
    else rest.push(shot);
  }
  return covers.length > 0 ? [...covers, ...rest] : [...shots];
}

function isVerticalOrSquare(orientation: Orientation): boolean {
  return orientation === 'vertical' || orientation === 'square';
}

function isShortTier(tier: TextTier): boolean {
  return tier === 'none' || tier === 'S';
}

function pageAspectRatio(format: PageFormat): number {
  return format === 'a4-landscape' ? 297 / 210 : 16 / 9;
}

function fullBleedCropFraction(ratio: number, format: PageFormat): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 1;
  const pageRatio = pageAspectRatio(format);
  return 1 - Math.min(ratio / pageRatio, pageRatio / ratio);
}

function isFullBleedEligible(ratio: number, format: PageFormat): boolean {
  const tol = COMPOSER_THRESHOLDS.ratioTolerance;
  return (
    ratio >= COMPOSER_THRESHOLDS.fullBleedMinRatio - tol &&
    ratio <= COMPOSER_THRESHOLDS.fullBleedMaxRatio + tol &&
    fullBleedCropFraction(ratio, format) <= COMPOSER_THRESHOLDS.fullBleedMaxCrop + tol
  );
}

interface ArtworkTextAllowance {
  allowArtworkTitle: boolean;
  allowArtworkDescription: boolean;
  allowArtworkCaption: boolean;
}

function isExplicitTextOverride(source: SettingSource, allowSlideLevel: boolean): boolean {
  return source === 'shot' || (allowSlideLevel && source === 'slide');
}

function computeArtworkAllowance(
  shotSettings: ResolvedShotSettings,
  isFirstWorkSlide: boolean,
  allowSlideLevel = true,
): ArtworkTextAllowance {
  if (isFirstWorkSlide) {
    return {
      allowArtworkTitle: true,
      allowArtworkDescription: true,
      allowArtworkCaption: true,
    };
  }
  const explicitArtworkSource =
    shotSettings.textSource.value === 'artwork' &&
    isExplicitTextOverride(shotSettings.textSource.source, allowSlideLevel);
  return {
    allowArtworkTitle:
      explicitArtworkSource ||
      (shotSettings.showTitle.value &&
        isExplicitTextOverride(shotSettings.showTitle.source, allowSlideLevel)),
    allowArtworkDescription:
      explicitArtworkSource ||
      (shotSettings.showDescription.value &&
        isExplicitTextOverride(shotSettings.showDescription.source, allowSlideLevel)),
    allowArtworkCaption:
      explicitArtworkSource ||
      (shotSettings.showCaption.value &&
        isExplicitTextOverride(shotSettings.showCaption.source, allowSlideLevel)),
  };
}

function hasOwnSlideAdjustment(version: Version, slideId: SlideId): boolean {
  return Object.prototype.hasOwnProperty.call(version.slides, slideId);
}

interface ShotOwner {
  workIndex: number;
  work: SnapshotWork;
  shot: SnapshotShot;
  shotIndex: number;
}

interface ResolvedPinGroup {
  slideId: SlideId;
  items: ShotOwner[];
  anchorWorkIndex: number;
  anchorShotIndex: number;
}

interface WorkGroup {
  anchorShotIndex: number;
  isPinned: boolean;
  pinSlideId?: SlideId;
  items: ShotOwner[];
}

interface ComposeContext {
  master: Master;
  version: Version;
  format: PageFormat;
  hintBySlideId: Map<SlideId, FitCheckHint>;
  reservedPhotoPinIds: Set<SlideId>;
  consumedPinIds: Set<SlideId>;
  usedSlideIds: Set<SlideId>;
  workFirstSlideEmitted: Set<WorkId>;
  warnings: DeckWarning[];
  slides: DeckSlide[];
  customLayouts?: ComposeDeckInput['layouts'];
}

function allocateUniqueSlideId(
  ctx: ComposeContext,
  kind: SlideKind,
  sourceId: string,
  leadShotId?: ShotId | null,
  pageIndex = 0,
): SlideId {
  const natural = buildSlideId(kind, sourceId, leadShotId, pageIndex);
  if (!ctx.reservedPhotoPinIds.has(natural) && !ctx.usedSlideIds.has(natural)) {
    return natural;
  }
  for (let attempt = 1; ; attempt += 1) {
    const candidate = buildSlideId(kind, sourceId, `${leadShotId ?? ''}\x1f${attempt}`, pageIndex);
    if (!ctx.reservedPhotoPinIds.has(candidate) && !ctx.usedSlideIds.has(candidate)) {
      return candidate;
    }
  }
}

function findMatchingTextSlideAdjustment(
  ctx: ComposeContext,
  kind: SlideKind,
  sourceId: string,
  leadShotId?: ShotId | null,
  pageIndex = 0,
): { slideId: SlideId; adjustment: SlideAdjustment; naturalId: SlideId } | null {
  const naturalId = buildSlideId(kind, sourceId, leadShotId, pageIndex);
  if (
    hasOwnSlideAdjustment(ctx.version, naturalId) &&
    !ctx.reservedPhotoPinIds.has(naturalId) &&
    !ctx.consumedPinIds.has(naturalId) &&
    !ctx.usedSlideIds.has(naturalId)
  ) {
    return {
      slideId: naturalId,
      adjustment: ctx.version.slides[naturalId],
      naturalId,
    };
  }

  const normalizedLead = leadShotId ?? null;
  let fallbackMatch: SlideId | null = null;
  for (const slideId of Object.keys(ctx.version.slides).sort(compareCodePoint)) {
    if (
      ctx.reservedPhotoPinIds.has(slideId) ||
      ctx.consumedPinIds.has(slideId) ||
      ctx.usedSlideIds.has(slideId)
    ) {
      continue;
    }
    const adj = ctx.version.slides[slideId];
    if (adj.shots.length > 0 || !adj.anchor) continue;
    if (adj.anchor.kind !== kind) continue;
    if (adj.anchor.sourceId !== sourceId) continue;
    if ((adj.anchor.pageIndex ?? 0) !== pageIndex) continue;

    if ((adj.anchor.leadShotId ?? null) === normalizedLead) {
      return { slideId, adjustment: adj, naturalId };
    }
    if (fallbackMatch === null) {
      fallbackMatch = slideId;
    }
  }

  if (fallbackMatch !== null) {
    return {
      slideId: fallbackMatch,
      adjustment: ctx.version.slides[fallbackMatch],
      naturalId,
    };
  }

  return null;
}

function resolveTextSlideBinding(
  ctx: ComposeContext,
  kind: SlideKind,
  sourceId: string,
  leadShotId?: ShotId | null,
  pageIndex = 0,
): { slideId: SlideId; isPinned: boolean; hint: FitCheckHint | undefined } {
  const matched = findMatchingTextSlideAdjustment(ctx, kind, sourceId, leadShotId, pageIndex);
  if (matched) {
    ctx.consumedPinIds.add(matched.slideId);
    ctx.usedSlideIds.add(matched.slideId);
    return {
      slideId: matched.slideId,
      isPinned: true,
      hint: ctx.hintBySlideId.get(matched.slideId) ?? ctx.hintBySlideId.get(matched.naturalId),
    };
  }

  const slideId = allocateUniqueSlideId(ctx, kind, sourceId, leadShotId, pageIndex);
  ctx.usedSlideIds.add(slideId);
  return {
    slideId,
    isPinned: false,
    hint: ctx.hintBySlideId.get(slideId),
  };
}

function resolveSlideSettingsWithOverride(
  master: Master,
  version: Version,
  slideId: SlideId,
  override?: SlideSettingsOverride,
): ResolvedSlideSettings {
  if (!override) return resolveSlideSettings(master, version, slideId);
  const existing = hasOwnSlideAdjustment(version, slideId)
    ? version.slides[slideId].settings
    : undefined;
  return resolveSettings({
    master: master.settings,
    version: version.settings,
    slide: { ...(existing ?? {}), ...override },
  });
}

function resolveShotSettingsWithOverride(
  master: Master,
  version: Version,
  slideId: SlideId,
  shotId: ShotId,
  override?: SlideSettingsOverride,
): ResolvedShotSettings {
  if (!override) return resolveShotSettings(master, version, slideId, shotId);
  const existing = hasOwnSlideAdjustment(version, slideId)
    ? version.slides[slideId].settings
    : undefined;
  const shot = Object.prototype.hasOwnProperty.call(version.shots, shotId)
    ? version.shots[shotId]
    : undefined;
  return resolveSettings({
    master: master.settings,
    version: version.settings,
    slide: { ...(existing ?? {}), ...override },
    shot,
  });
}

function resolveSlideLayout(
  ctx: ComposeContext,
  autoRole: LayoutRole,
  autoVariant: string,
  imageCount: number,
  slideId: SlideId,
  slideSettings: ResolvedSlideSettings,
  options?: { hasDescription?: boolean },
): { role: LayoutRole; layoutId: LayoutId; variant: string } {
  let role: LayoutRole = autoRole;
  let layoutId: LayoutId = slideSettings.layouts[autoRole].value;
  let variant: string = autoVariant;
  let fellBackFromLayout = false;

  // Validate default/role layout image count (B2) so even role overrides cannot silently drop photos.
  const roleManifest = lookupLayoutManifest(layoutId, ctx.customLayouts);
  if (
    roleManifest &&
    (imageCount < roleManifest.images.min || imageCount > roleManifest.images.max)
  ) {
    const builtIn = BUILT_IN_LAYOUT_MANIFESTS[autoRole];
    if (
      layoutId !== builtIn.id &&
      imageCount >= builtIn.images.min &&
      imageCount <= builtIn.images.max
    ) {
      layoutId = builtIn.id;
      ctx.warnings.push({
        kind: 'layout-fallback',
        slideId,
        message:
          "The chosen layout doesn't fit the number of photos on this slide, so TEKA used the default layout instead.",
      });
    }
  }

  if (slideSettings.layout.value !== 'auto') {
    const requestedLayout = slideSettings.layout.value;
    const manifest = lookupLayoutManifest(requestedLayout, ctx.customLayouts);
    if (manifest) {
      const compatible =
        imageCount >= manifest.images.min && imageCount <= manifest.images.max;
      if (!compatible) {
        fellBackFromLayout = true;
        ctx.warnings.push({
          kind: 'layout-fallback',
          slideId,
          message:
            "The chosen layout doesn't fit the number of photos on this slide, so TEKA used the default layout instead.",
        });
      } else {
        layoutId = requestedLayout;
        role = manifest.role;
        if (!manifest.variants.includes(variant)) {
          if (manifest.role === 'opener') {
            variant = imageCount === 0 ? 'text-only' : 'photo-right';
          } else {
            variant = manifest.variants[0] ?? autoVariant;
          }
        }
      }
    } else {
      layoutId = requestedLayout;
    }
  }

  const activeManifest = lookupLayoutManifest(layoutId, ctx.customLayouts);
  if (slideSettings.variant.value !== 'auto' && !fellBackFromLayout) {
    const requestedVariant = slideSettings.variant.value;
    if (activeManifest && !activeManifest.variants.includes(requestedVariant)) {
      ctx.warnings.push({
        kind: 'layout-fallback',
        slideId,
        message:
          "The chosen layout style isn't available for this layout, so TEKA used the default style instead.",
      });
    } else {
      variant = requestedVariant;
    }
  }

  // Guard: wide/full-bleed cannot display a description, so fall back cleanly rather than dropping text.
  if (role === 'wide' && variant === 'full-bleed' && options?.hasDescription) {
    const safeDefault = autoVariant !== 'full-bleed' ? autoVariant : 'text-below';
    variant =
      activeManifest && !activeManifest.variants.includes(safeDefault)
        ? activeManifest.variants.find((v) => v !== 'full-bleed') ?? safeDefault
        : safeDefault;
    ctx.warnings.push({
      kind: 'layout-fallback',
      slideId,
      message:
        "Full-bleed style doesn't show a description, so TEKA used a style with room for the text instead.",
    });
  }

  return { role, layoutId, variant };
}

function recordOverflowIfNeeded(
  ctx: ComposeContext,
  slideId: SlideId,
  hint: FitCheckHint | undefined,
  unsplittableForceSplit: boolean,
  workId?: WorkId,
): void {
  if (hint?.overflows || unsplittableForceSplit) {
    ctx.warnings.push({
      kind: 'text-overflow',
      slideId,
      ...(workId !== undefined ? { workId } : {}),
      message:
        'Some text may still not fit on this slide. Consider shortening it or adjusting the slide layout.',
    });
  }
}

function emitContinuations(
  ctx: ComposeContext,
  params: {
    sourceId: string;
    leadShotId: ShotId | null;
    title: string | undefined;
    chunks: readonly string[];
    parentTier: TextTier;
    parentShowDescription: boolean;
    workId?: WorkId;
  },
): void {
  const queue = params.chunks.slice();
  let pageIndex = 1;

  while (queue.length > 0) {
    let chunk = queue.shift()!;
    const { slideId: contId, isPinned, hint: contHint } = resolveTextSlideBinding(
      ctx,
      'continuation',
      params.sourceId,
      params.leadShotId,
      pageIndex,
    );

    const contSettings = resolveSlideSettings(ctx.master, ctx.version, contId);
    const contTier = stepDownTextTier(params.parentTier, contHint?.fontSizeStep ?? 0);

    let unsplittable = false;
    if (contHint?.forceSplit) {
      const split = paginateText(chunk, {
        firstPageMaxLength: COMPOSER_THRESHOLDS.continuationMaxLength,
        continuationMaxLength: COMPOSER_THRESHOLDS.continuationMaxLength,
        forceSplit: true,
      });
      if (split.didSplit) {
        chunk = split.pages[0];
        queue.unshift(...split.pages.slice(1));
      } else {
        unsplittable = true;
      }
    }

    const effectiveShowTitle =
      contSettings.showTitle.source === 'slide' ? contSettings.showTitle.value : false;
    const effectiveShowDescription =
      contSettings.showDescription.source === 'slide'
        ? contSettings.showDescription.value
        : params.parentShowDescription;

    const text: DeckText = {};
    if (effectiveShowTitle && params.title !== undefined) {
      text.title = params.title;
    }
    if (effectiveShowDescription) {
      text.description = chunk;
    }

    if (!isPinned && text.title === undefined && text.description === undefined) {
      pageIndex += 1;
      continue;
    }

    recordOverflowIfNeeded(ctx, contId, contHint, unsplittable, params.workId);

    const { role, layoutId, variant } = resolveSlideLayout(
      ctx,
      'opener',
      'text-only',
      0,
      contId,
      contSettings,
    );

    ctx.slides.push({
      id: contId,
      kind: 'continuation',
      sourceId: params.sourceId,
      role,
      layoutId,
      variant,
      tier: contTier,
      pinned: isPinned,
      pageIndex,
      text,
      images: [],
      theme: buildTheme(contSettings.background.value, ctx.format),
    });

    pageIndex += 1;
  }
}

interface BuiltDeckImage {
  image: DeckImage;
  descriptionTier: TextTier;
  titleSource?: 'photo' | 'artwork';
  descriptionSource?: 'photo' | 'artwork';
  captionSource?: 'photo' | 'artwork';
  allowArtworkCaption: boolean;
  showCaption: boolean;
  textSource: 'auto' | 'photo' | 'artwork';
}

function buildDeckImage(
  ctx: ComposeContext,
  slideId: SlideId,
  shot: SnapshotShot,
  work: SnapshotWork,
  isFirstWorkSlide: boolean,
  descriptionOverride?: string | null,
  slideSettingsOverride?: SlideSettingsOverride,
  allowSlideLevel = true,
): BuiltDeckImage {
  const shotSettings = resolveShotSettingsWithOverride(
    ctx.master,
    ctx.version,
    slideId,
    shot.id,
    slideSettingsOverride,
  );
  const allowance = computeArtworkAllowance(shotSettings, isFirstWorkSlide, allowSlideLevel);
  const shotText = resolveShotText(shot, work, {
    showTitle: shotSettings.showTitle.value,
    showDescription: shotSettings.showDescription.value,
    showCaption: shotSettings.showCaption.value,
    textSource: shotSettings.textSource.value,
    isFirstWorkSlide,
    ...allowance,
  });

  const description =
    descriptionOverride === undefined
      ? shotText.description?.value
      : descriptionOverride ?? undefined;
  const title = shotText.title?.value;
  const caption = shotText.caption?.value;

  const image: DeckImage = {
    shotId: shot.id,
    workId: work.id,
    src: shot.imageKey,
    alt: title ?? normalizeText(work.title) ?? '',
    ratio: effectiveRatio(shot),
    orientation: effectiveOrientation(shot),
    fit: shotSettings.imageFit.value,
    ...(title !== undefined ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(caption !== undefined ? { caption } : {}),
    showTitle: shotSettings.showTitle.value,
    showDescription: shotSettings.showDescription.value,
    showCaption: shotSettings.showCaption.value,
  };

  return {
    image,
    descriptionTier: measureAndClassifyText(description).tier,
    ...(shotText.title ? { titleSource: shotText.title.source } : {}),
    ...(shotText.description ? { descriptionSource: shotText.description.source } : {}),
    ...(shotText.caption ? { captionSource: shotText.caption.source } : {}),
    allowArtworkCaption: allowance.allowArtworkCaption,
    showCaption: shotSettings.showCaption.value,
    textSource: shotSettings.textSource.value,
  };
}

function resolveCandidateDescriptionTier(
  master: Master,
  version: Version,
  shot: SnapshotShot,
  work: SnapshotWork,
  isFirstWorkSlide: boolean,
): TextTier {
  const shotSettings = resolveShotSettings(master, version, undefined, shot.id);
  const allowance = computeArtworkAllowance(shotSettings, isFirstWorkSlide, false);
  const shotText = resolveShotText(shot, work, {
    showTitle: false,
    showDescription: shotSettings.showDescription.value,
    showCaption: false,
    textSource: shotSettings.textSource.value,
    isFirstWorkSlide,
    ...allowance,
  });
  return measureAndClassifyText(shotText.description?.value).tier;
}

function emitWorkTextAndWide(
  ctx: ComposeContext,
  work: SnapshotWork,
  shot: SnapshotShot,
  wideSlideId: SlideId,
  widePinned: boolean,
  rawDesc: string | undefined,
  rawTier: TextTier,
  wideTitle: string | undefined,
  parentShowTitle: boolean,
  parentShowDescription: boolean,
  wideSettingsOverride?: SlideSettingsOverride,
): void {
  const { slideId: workTextId, isPinned: workTextPinned, hint: workTextHint } =
    resolveTextSlideBinding(ctx, 'work-text', work.id, shot.id, 0);

  const workTextSettings = resolveSlideSettings(ctx.master, ctx.version, workTextId);
  const workTextTier = stepDownTextTier(rawTier, workTextHint?.fontSizeStep ?? 0);

  const paginated = paginateText(rawDesc, {
    firstPageMaxLength: COMPOSER_THRESHOLDS.firstPageMaxLength,
    continuationMaxLength: COMPOSER_THRESHOLDS.continuationMaxLength,
    forceSplit: Boolean(workTextHint?.forceSplit),
  });

  const unsplittable = Boolean(workTextHint?.forceSplit && !paginated.didSplit);
  recordOverflowIfNeeded(ctx, workTextId, workTextHint, unsplittable, work.id);

  const textLayout = resolveSlideLayout(
    ctx,
    'opener',
    'text-only',
    0,
    workTextId,
    workTextSettings,
  );

  const effectiveShowTitle =
    workTextSettings.showTitle.source === 'slide'
      ? workTextSettings.showTitle.value
      : parentShowTitle;
  const effectiveShowDescription =
    workTextSettings.showDescription.source === 'slide'
      ? workTextSettings.showDescription.value
      : parentShowDescription;

  const workTextBody: DeckText = {};
  if (effectiveShowTitle && wideTitle !== undefined) {
    workTextBody.title = wideTitle;
  }
  if (workTextSettings.showCaption.value && workTextSettings.textSource.value !== 'photo') {
    const details = formatArtworkDetails(work);
    if (details.year !== undefined) workTextBody.year = details.year;
    if (details.meta !== undefined) workTextBody.meta = details.meta;
  }
  if (effectiveShowDescription && paginated.pages[0] !== undefined) {
    workTextBody.description = paginated.pages[0];
  }

  ctx.slides.push({
    id: workTextId,
    kind: 'work-text',
    sourceId: work.id,
    role: textLayout.role,
    layoutId: textLayout.layoutId,
    variant: textLayout.variant,
    tier: workTextTier,
    pinned: workTextPinned,
    pageIndex: 0,
    text: workTextBody,
    images: [],
    theme: buildTheme(workTextSettings.background.value, ctx.format),
  });

  ctx.workFirstSlideEmitted.add(work.id);

  if (effectiveShowDescription && paginated.pages.length > 1) {
    emitContinuations(ctx, {
      sourceId: work.id,
      leadShotId: shot.id,
      title: workTextBody.title,
      chunks: paginated.pages.slice(1),
      parentTier: workTextTier,
      parentShowDescription: effectiveShowDescription,
      workId: work.id,
    });
  }

  // Emit the following photo slide as non-first so it never repeats the work title or artwork caption.
  const wideSettings = resolveSlideSettingsWithOverride(
    ctx.master,
    ctx.version,
    wideSlideId,
    wideSettingsOverride,
  );
  const wideHint = ctx.hintBySlideId.get(wideSlideId);
  recordOverflowIfNeeded(ctx, wideSlideId, wideHint, false, work.id);

  const built = buildDeckImage(
    ctx,
    wideSlideId,
    shot,
    work,
    false,
    null,
    wideSettingsOverride,
    false,
  );
  const wideText: DeckText = {};
  if (built.image.title !== undefined) {
    wideText.title = built.image.title;
    delete built.image.title;
  }

  const orient = effectiveOrientation(shot);
  const hasVisibleTextOrCaption =
    wideText.title !== undefined || built.image.caption !== undefined;
  const autoRole: LayoutRole = orient === 'horizontal' ? 'wide' : 'opener';
  const autoVariant =
    orient === 'horizontal'
      ? !hasVisibleTextOrCaption && isFullBleedEligible(effectiveRatio(shot), ctx.format)
        ? 'full-bleed'
        : 'text-below'
      : 'photo-only';

  const wideLayout = resolveSlideLayout(
    ctx,
    autoRole,
    autoVariant,
    1,
    wideSlideId,
    wideSettings,
    { hasDescription: false },
  );

  if (wideLayout.role === 'wide' && wideLayout.variant === 'full-bleed') {
    delete built.image.caption;
  } else if (
    ((wideLayout.role === 'opener' && wideLayout.variant !== 'photo-only') ||
      (wideLayout.role === 'wide' && wideLayout.variant !== 'full-bleed')) &&
    built.captionSource !== 'photo'
  ) {
    delete built.image.caption;
  }

  ctx.slides.push({
    id: wideSlideId,
    kind: 'work',
    sourceId: work.id,
    role: wideLayout.role,
    layoutId: wideLayout.layoutId,
    variant: wideLayout.variant,
    tier: 'none',
    pinned: widePinned,
    pageIndex: 0,
    text: wideText,
    images: [built.image],
    theme: buildTheme(wideSettings.background.value, ctx.format),
  });
}

function emitSingleShotWorkSlide(
  ctx: ComposeContext,
  owner: ShotOwner,
  slideId: SlideId,
  isPinned: boolean,
  inheritedSlideSettings?: SlideSettingsOverride,
): void {
  const { work, shot } = owner;
  const isFirstWorkSlide = !ctx.workFirstSlideEmitted.has(work.id);
  const slideSettings = resolveSlideSettingsWithOverride(
    ctx.master,
    ctx.version,
    slideId,
    inheritedSlideSettings,
  );
  const shotSettings = resolveShotSettingsWithOverride(
    ctx.master,
    ctx.version,
    slideId,
    shot.id,
    inheritedSlideSettings,
  );

  const orient = effectiveOrientation(shot);
  const pinnedWorkTextMatch = isFirstWorkSlide
    ? findMatchingTextSlideAdjustment(ctx, 'work-text', work.id, shot.id, 0)
    : null;
  const effectiveShowDescription =
    pinnedWorkTextMatch?.adjustment.settings.showDescription === true
      ? true
      : shotSettings.showDescription.value;

  const allowance = computeArtworkAllowance(shotSettings, isFirstWorkSlide, true);
  const shotText = resolveShotText(shot, work, {
    showTitle: shotSettings.showTitle.value,
    showDescription: effectiveShowDescription,
    showCaption: shotSettings.showCaption.value,
    textSource: shotSettings.textSource.value,
    isFirstWorkSlide,
    ...allowance,
  });

  const rawDesc = shotText.description?.value;
  const rawTier = measureAndClassifyText(rawDesc).tier;

  // Explicit work-text pin splits text onto its own slide before the photo (preserves M6).
  if (
    pinnedWorkTextMatch !== null &&
    (shotText.description !== undefined ||
      shotText.title !== undefined ||
      shotText.caption !== undefined)
  ) {
    emitWorkTextAndWide(
      ctx,
      work,
      shot,
      slideId,
      isPinned,
      rawDesc,
      rawTier,
      shotText.title?.value,
      shotSettings.showTitle.value,
      effectiveShowDescription,
      inheritedSlideSettings,
    );
    return;
  }

  const hint = ctx.hintBySlideId.get(slideId);
  const tier = stepDownTextTier(rawTier, hint?.fontSizeStep ?? 0);
  const paginated = paginateText(rawDesc, {
    firstPageMaxLength: COMPOSER_THRESHOLDS.firstPageMaxLength,
    continuationMaxLength: COMPOSER_THRESHOLDS.continuationMaxLength,
    forceSplit: Boolean(hint?.forceSplit),
  });

  const unsplittable = Boolean(hint?.forceSplit && !paginated.didSplit);
  recordOverflowIfNeeded(ctx, slideId, hint, unsplittable, work.id);

  const page0Desc = paginated.pages[0];
  const built = buildDeckImage(
    ctx,
    slideId,
    shot,
    work,
    isFirstWorkSlide,
    page0Desc ?? null,
    inheritedSlideSettings,
    true,
  );

  // B1: promote title and description to slide.text once and omit them from images[0].
  const text: DeckText = {};
  if (built.image.title !== undefined) {
    text.title = built.image.title;
    delete built.image.title;
  }
  if (page0Desc !== undefined) {
    text.description = page0Desc;
    delete built.image.description;
  }

  const includeArtworkDetails =
    built.allowArtworkCaption && built.showCaption && built.textSource !== 'photo';
  const artworkDetails = includeArtworkDetails ? formatArtworkDetails(work) : {};
  const hasDescription = page0Desc !== undefined;
  const hasVisibleTextOrCaption =
    text.title !== undefined ||
    hasDescription ||
    artworkDetails.year !== undefined ||
    artworkDetails.meta !== undefined ||
    built.image.caption !== undefined;

  // Auto layout selection: never pick wide/text-left automatically; never emit an empty opener.
  let autoRole: LayoutRole;
  let autoVariant: string;
  if (orient === 'horizontal') {
    if (hasDescription && rawTier !== 'S') {
      autoRole = 'opener';
      autoVariant = 'photo-right';
    } else if (
      !isFirstWorkSlide &&
      !hasVisibleTextOrCaption &&
      isFullBleedEligible(effectiveRatio(shot), ctx.format)
    ) {
      autoRole = 'wide';
      autoVariant = 'full-bleed';
    } else {
      autoRole = 'wide';
      autoVariant = 'text-below';
    }
  } else {
    autoRole = 'opener';
    autoVariant = hasDescription ? 'photo-right' : 'photo-only';
  }

  const { role, layoutId, variant } = resolveSlideLayout(
    ctx,
    autoRole,
    autoVariant,
    1,
    slideId,
    slideSettings,
    { hasDescription },
  );

  if (role === 'wide' && variant === 'full-bleed') {
    delete built.image.caption;
  } else {
    if (artworkDetails.year !== undefined) text.year = artworkDetails.year;
    if (artworkDetails.meta !== undefined) text.meta = artworkDetails.meta;
    const templateUsesTextMeta =
      (role === 'opener' && variant !== 'photo-only') ||
      (role === 'wide' && variant !== 'full-bleed');
    if (templateUsesTextMeta && built.captionSource !== 'photo') {
      delete built.image.caption;
    }
  }

  ctx.slides.push({
    id: slideId,
    kind: 'work',
    sourceId: work.id,
    role,
    layoutId,
    variant,
    tier,
    pinned: isPinned,
    pageIndex: 0,
    text,
    images: [built.image],
    theme: buildTheme(slideSettings.background.value, ctx.format),
  });

  ctx.workFirstSlideEmitted.add(work.id);

  if (paginated.pages.length > 1) {
    emitContinuations(ctx, {
      sourceId: work.id,
      leadShotId: shot.id,
      title: text.title,
      chunks: paginated.pages.slice(1),
      parentTier: tier,
      parentShowDescription: shotSettings.showDescription.value,
      workId: work.id,
    });
  }
}

function emitMultiShotWorkSlide(
  ctx: ComposeContext,
  items: readonly ShotOwner[],
  slideId: SlideId,
  isPinned: boolean,
  inheritedSlideSettings?: SlideSettingsOverride,
): void {
  const lead = items[0];
  const allSameWork = items.every((item) => item.work.id === lead.work.id);
  const slideSettings = resolveSlideSettingsWithOverride(
    ctx.master,
    ctx.version,
    slideId,
    inheritedSlideSettings,
  );
  const hint = ctx.hintBySlideId.get(slideId);

  const builtImages: BuiltDeckImage[] = [];
  const seenWorksInSlide = new Set<WorkId>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const firstForThisShot =
      !ctx.workFirstSlideEmitted.has(item.work.id) && !seenWorksInSlide.has(item.work.id);
    const allowSlideLevel = !seenWorksInSlide.has(item.work.id);
    seenWorksInSlide.add(item.work.id);
    builtImages.push(
      buildDeckImage(
        ctx,
        slideId,
        item.shot,
        item.work,
        firstForThisShot,
        undefined,
        inheritedSlideSettings,
        allowSlideLevel,
      ),
    );
  }

  for (const workId of seenWorksInSlide) {
    ctx.workFirstSlideEmitted.add(workId);
  }

  let rawTier: TextTier = 'none';
  for (const built of builtImages) {
    rawTier = maxTextTier(rawTier, built.descriptionTier);
  }

  const tier = stepDownTextTier(rawTier, hint?.fontSizeStep ?? 0);
  const text: DeckText = {};
  let continuations: string[] = [];
  let unsplittable = false;

  if (allSameWork) {
    const leadBuilt = builtImages[0];
    if (leadBuilt?.titleSource === 'artwork' && leadBuilt.image.title !== undefined) {
      text.title = leadBuilt.image.title;
      delete leadBuilt.image.title;
    }
    if (
      leadBuilt?.allowArtworkCaption &&
      leadBuilt.showCaption &&
      leadBuilt.textSource !== 'photo'
    ) {
      const details = formatArtworkDetails(lead.work);
      if (details.year !== undefined) text.year = details.year;
      if (details.meta !== undefined) text.meta = details.meta;
    }
    const leadDesc = leadBuilt?.image.description;
    if (leadDesc !== undefined) {
      const paginated = paginateText(leadDesc, {
        firstPageMaxLength: COMPOSER_THRESHOLDS.firstPageMaxLength,
        continuationMaxLength: COMPOSER_THRESHOLDS.continuationMaxLength,
        forceSplit: Boolean(hint?.forceSplit),
      });
      unsplittable = Boolean(hint?.forceSplit && !paginated.didSplit);
      if (paginated.pages[0] !== undefined) {
        if (leadBuilt.descriptionSource === 'artwork') {
          // B1: promote artwork description to slide.text once; omit from image caption.
          text.description = paginated.pages[0];
          delete leadBuilt.image.description;
        } else {
          // Shot-specific description stays on that photo only (not duplicated into slide header).
          leadBuilt.image.description = paginated.pages[0];
        }
      }
      continuations = paginated.pages.slice(1);
    } else if (hint?.forceSplit) {
      unsplittable = true;
    }
  } else if (hint?.forceSplit) {
    unsplittable = true;
  }

  recordOverflowIfNeeded(ctx, slideId, hint, unsplittable, lead.work.id);

  const { role, layoutId, variant } = resolveSlideLayout(
    ctx,
    'pair',
    'equal-height',
    builtImages.length,
    slideId,
    slideSettings,
    { hasDescription: text.description !== undefined },
  );

  ctx.slides.push({
    id: slideId,
    kind: 'work',
    sourceId: lead.work.id,
    role,
    layoutId,
    variant,
    tier,
    pinned: isPinned,
    pageIndex: 0,
    text,
    images: builtImages.map((b) => b.image),
    theme: buildTheme(slideSettings.background.value, ctx.format),
  });

  if (continuations.length > 0) {
    emitContinuations(ctx, {
      sourceId: lead.work.id,
      leadShotId: lead.shot.id,
      title: text.title,
      chunks: continuations,
      parentTier: tier,
      parentShowDescription: true,
      workId: lead.work.id,
    });
  }
}

function emitWorkGroup(ctx: ComposeContext, group: WorkGroup): void {
  const lead = group.items[0];
  let slideId: SlideId;
  let isPinned: boolean;
  if (group.isPinned && group.pinSlideId) {
    slideId = group.pinSlideId;
    isPinned = true;
  } else {
    slideId = allocateUniqueSlideId(ctx, 'work', lead.work.id, lead.shot.id, 0);
    isPinned = false;
  }
  ctx.usedSlideIds.add(slideId);

  if (group.items.length === 1) {
    emitSingleShotWorkSlide(ctx, lead, slideId, isPinned);
    return;
  }

  const slideSettings = resolveSlideSettings(ctx.master, ctx.version, slideId);
  const explicitManifest =
    slideSettings.layout.value !== 'auto'
      ? lookupLayoutManifest(slideSettings.layout.value, ctx.customLayouts)
      : undefined;
  const explicitAcceptsAll =
    explicitManifest !== undefined &&
    group.items.length >= explicitManifest.images.min &&
    group.items.length <= explicitManifest.images.max;

  const configuredPair = lookupLayoutManifest(slideSettings.layouts.pair.value, ctx.customLayouts);
  const pairManifest =
    configuredPair && configuredPair.images.max >= BUILT_IN_LAYOUT_MANIFESTS.pair.images.min
      ? configuredPair
      : BUILT_IN_LAYOUT_MANIFESTS.pair;
  const maxPerSlide = Math.max(1, pairManifest.images.max);

  if (explicitAcceptsAll || group.items.length <= maxPerSlide) {
    emitMultiShotWorkSlide(ctx, group.items, slideId, isPinned);
    return;
  }

  // B2: split pins/groups with more photos than the layout supports so no photo is ever silently lost.
  ctx.warnings.push({
    kind: 'layout-fallback',
    slideId,
    workId: lead.work.id,
    message:
      'This slide had more photos than the layout supports, so TEKA split the extra photos onto another slide.',
  });

  const chunks: ShotOwner[][] = [];
  for (let i = 0; i < group.items.length; i += maxPerSlide) {
    chunks.push(group.items.slice(i, i + maxPerSlide));
  }

  const basePinSettings = isPinned ? ctx.version.slides[slideId]?.settings : undefined;
  const overflowSettings: SlideSettingsOverride | undefined = basePinSettings
    ? (() => {
        const copy: SlideSettingsOverride = { ...basePinSettings };
        delete copy.layout;
        delete copy.variant;
        return copy;
      })()
    : undefined;

  chunks.forEach((chunk, chunkIdx) => {
    const chunkSlideId =
      chunkIdx === 0
        ? slideId
        : allocateUniqueSlideId(ctx, 'work', chunk[0].work.id, chunk[0].shot.id, chunkIdx);
    ctx.usedSlideIds.add(chunkSlideId);
    const chunkOverride = chunkIdx === 0 ? undefined : overflowSettings;
    if (chunk.length === 1) {
      emitSingleShotWorkSlide(ctx, chunk[0], chunkSlideId, isPinned, chunkOverride);
    } else {
      emitMultiShotWorkSlide(ctx, chunk, chunkSlideId, isPinned, chunkOverride);
    }
  });
}

function emitOmittedWorkTextSlide(ctx: ComposeContext, work: SnapshotWork): void {
  const { slideId, isPinned, hint } = resolveTextSlideBinding(ctx, 'work-text', work.id, null, 0);
  const slideSettings = resolveSlideSettings(ctx.master, ctx.version, slideId);
  const resolved = resolveShotText(undefined, work, {
    showTitle: slideSettings.showTitle.value,
    showDescription: slideSettings.showDescription.value,
    showCaption: slideSettings.showCaption.value,
    textSource: 'artwork',
    isFirstWorkSlide: true,
  });

  const rawDesc = resolved.description?.value;
  const rawTier = measureAndClassifyText(rawDesc).tier;
  const tier = stepDownTextTier(rawTier, hint?.fontSizeStep ?? 0);

  const paginated = paginateText(rawDesc, {
    firstPageMaxLength: COMPOSER_THRESHOLDS.firstPageMaxLength,
    continuationMaxLength: COMPOSER_THRESHOLDS.continuationMaxLength,
    forceSplit: Boolean(hint?.forceSplit),
  });

  const unsplittable = Boolean(hint?.forceSplit && !paginated.didSplit);
  recordOverflowIfNeeded(ctx, slideId, hint, unsplittable, work.id);

  const { role, layoutId, variant } = resolveSlideLayout(
    ctx,
    'opener',
    'text-only',
    0,
    slideId,
    slideSettings,
  );

  const text: DeckText = {};
  if (resolved.title !== undefined) text.title = resolved.title.value;
  if (paginated.pages[0] !== undefined) text.description = paginated.pages[0];
  if (slideSettings.showCaption.value && slideSettings.textSource.value !== 'photo') {
    const details = formatArtworkDetails(work);
    if (details.year !== undefined) text.year = details.year;
    if (details.meta !== undefined) text.meta = details.meta;
  }

  if (
    !isPinned &&
    text.title === undefined &&
    text.description === undefined &&
    text.year === undefined &&
    text.meta === undefined
  ) {
    return;
  }

  ctx.slides.push({
    id: slideId,
    kind: 'work-text',
    sourceId: work.id,
    role,
    layoutId,
    variant,
    tier,
    pinned: isPinned,
    pageIndex: 0,
    text,
    images: [],
    theme: buildTheme(slideSettings.background.value, ctx.format),
  });

  ctx.workFirstSlideEmitted.add(work.id);

  if (paginated.pages.length > 1) {
    emitContinuations(ctx, {
      sourceId: work.id,
      leadShotId: null,
      title: text.title,
      chunks: paginated.pages.slice(1),
      parentTier: tier,
      parentShowDescription: slideSettings.showDescription.value,
      workId: work.id,
    });
  }
}

function groupUnpinnedShots(
  master: Master,
  version: Version,
  work: SnapshotWork,
  workIndex: number,
  unpinnedShots: readonly { shot: SnapshotShot; shotIndex: number }[],
  pairPhotos: 'auto' | 'never',
  firstIsWorkFirst: boolean,
): WorkGroup[] {
  if (unpinnedShots.length === 0) return [];

  const n = unpinnedShots.length;
  const used = new Array<boolean>(n).fill(false);
  const orients = unpinnedShots.map((entry) => effectiveOrientation(entry.shot));
  const ratios = unpinnedShots.map((entry) => effectiveRatio(entry.shot));
  const tiers = unpinnedShots.map((entry, idx) =>
    resolveCandidateDescriptionTier(
      master,
      version,
      entry.shot,
      work,
      idx === 0 ? firstIsWorkFirst : false,
    ),
  );

  const groups: WorkGroup[] = [];
  const makeOwner = (idx: number): ShotOwner => ({
    workIndex,
    work,
    shot: unpinnedShots[idx].shot,
    shotIndex: unpinnedShots[idx].shotIndex,
  });

  // Steps 2 & 3: handle the first unpinned shot explicitly.
  used[0] = true;
  if (isVerticalOrSquare(orients[0])) {
    if (isShortTier(tiers[0]) && pairPhotos === 'auto') {
      let pairedIdx = -1;
      const limit = Math.min(n - 1, COMPOSER_THRESHOLDS.pairLookahead);
      for (let j = 1; j <= limit; j += 1) {
        if (!used[j] && isVerticalOrSquare(orients[j]) && isShortTier(tiers[j])) {
          pairedIdx = j;
          break;
        }
      }
      if (pairedIdx !== -1) {
        used[pairedIdx] = true;
        groups.push({
          anchorShotIndex: unpinnedShots[0].shotIndex,
          isPinned: false,
          items: [makeOwner(0), makeOwner(pairedIdx)],
        });
      } else {
        groups.push({
          anchorShotIndex: unpinnedShots[0].shotIndex,
          isPinned: false,
          items: [makeOwner(0)],
        });
      }
    } else {
      groups.push({
        anchorShotIndex: unpinnedShots[0].shotIndex,
        isPinned: false,
        items: [makeOwner(0)],
      });
    }
  } else {
    // Step 3: first shot is horizontal — stays single (variant/split decided on emit).
    groups.push({
      anchorShotIndex: unpinnedShots[0].shotIndex,
      isPinned: false,
      items: [makeOwner(0)],
    });
  }

  // Step 4: pair remaining vertical/square shots (lookahead <= 2, both none/S).
  if (pairPhotos === 'auto') {
    for (let i = 1; i < n; i += 1) {
      if (used[i]) continue;
      if (!isVerticalOrSquare(orients[i]) || !isShortTier(tiers[i])) continue;
      const limit = Math.min(n - 1, i + COMPOSER_THRESHOLDS.pairLookahead);
      for (let j = i + 1; j <= limit; j += 1) {
        if (used[j]) continue;
        if (isVerticalOrSquare(orients[j]) && isShortTier(tiers[j])) {
          used[i] = true;
          used[j] = true;
          groups.push({
            anchorShotIndex: unpinnedShots[i].shotIndex,
            isPinned: false,
            items: [makeOwner(i), makeOwner(j)],
          });
          break;
        }
      }
    }

    // Step 5: leftover vertical may join a horizontal within lookahead 2 if ratio sum <= 1.9 (both none/S).
    for (let i = 1; i < n; i += 1) {
      if (used[i] || !isShortTier(tiers[i])) continue;
      if (orients[i] !== 'vertical' && orients[i] !== 'horizontal') continue;
      const targetOrient: Orientation = orients[i] === 'vertical' ? 'horizontal' : 'vertical';
      const limit = Math.min(n - 1, i + COMPOSER_THRESHOLDS.pairLookahead);
      for (let j = i + 1; j <= limit; j += 1) {
        if (used[j] || !isShortTier(tiers[j])) continue;
        if (orients[j] !== targetOrient) continue;
        if (
          ratios[i] + ratios[j] <=
          COMPOSER_THRESHOLDS.mixedPairMaxRatioSum + COMPOSER_THRESHOLDS.ratioTolerance
        ) {
          used[i] = true;
          used[j] = true;
          groups.push({
            anchorShotIndex: unpinnedShots[i].shotIndex,
            isPinned: false,
            items: [makeOwner(i), makeOwner(j)],
          });
          break;
        }
      }
    }
  }

  // Step 7: remaining shots get single slides.
  for (let i = 1; i < n; i += 1) {
    if (used[i]) continue;
    used[i] = true;
    groups.push({
      anchorShotIndex: unpinnedShots[i].shotIndex,
      isPinned: false,
      items: [makeOwner(i)],
    });
  }

  return groups;
}

function sharesProject(a: SnapshotWork, b: SnapshotWork): boolean {
  if (a.projectIds.length === 0 || b.projectIds.length === 0) return false;
  const setA = new Set(a.projectIds);
  return b.projectIds.some((pid) => setA.has(pid));
}

function emitProjectOpener(ctx: ComposeContext, project: SnapshotProject): void {
  const description = normalizeText(project.description);
  if (description === undefined) return;

  const { slideId: openerId, isPinned, hint } = resolveTextSlideBinding(
    ctx,
    'project-opener',
    project.id,
    null,
    0,
  );

  const slideSettings = resolveSlideSettings(ctx.master, ctx.version, openerId);
  const effectiveBody = slideSettings.showDescription.value ? description : undefined;
  const rawTier = measureAndClassifyText(effectiveBody).tier;
  const tier = stepDownTextTier(rawTier, hint?.fontSizeStep ?? 0);

  const paginated = paginateText(effectiveBody, {
    firstPageMaxLength: COMPOSER_THRESHOLDS.firstPageMaxLength,
    continuationMaxLength: COMPOSER_THRESHOLDS.continuationMaxLength,
    forceSplit: Boolean(hint?.forceSplit),
  });

  const unsplittable = Boolean(hint?.forceSplit && !paginated.didSplit);
  recordOverflowIfNeeded(ctx, openerId, hint, unsplittable);

  const { role, layoutId, variant } = resolveSlideLayout(
    ctx,
    'opener',
    'text-only',
    0,
    openerId,
    slideSettings,
  );

  const text: DeckText = {};
  const projectTitle = normalizeText(project.title);
  if (slideSettings.showTitle.value && projectTitle !== undefined) {
    text.title = projectTitle;
  }
  if (slideSettings.showCaption.value) {
    const projYear = normalizeText(project.year);
    if (projYear !== undefined) text.year = projYear;
    const projMeta = [project.venue, project.city, project.country]
      .map((part) => normalizeText(part))
      .filter((part): part is string => part !== undefined)
      .join(', ');
    if (projMeta.length > 0) text.meta = projMeta;
  }
  if (paginated.pages[0] !== undefined) {
    text.description = paginated.pages[0];
  }

  if (
    !isPinned &&
    text.title === undefined &&
    text.description === undefined &&
    text.meta === undefined
  ) {
    return;
  }

  ctx.slides.push({
    id: openerId,
    kind: 'project-opener',
    sourceId: project.id,
    role,
    layoutId,
    variant,
    tier,
    pinned: isPinned,
    pageIndex: 0,
    text,
    images: [],
    theme: buildTheme(slideSettings.background.value, ctx.format),
  });

  if (paginated.pages.length > 1) {
    emitContinuations(ctx, {
      sourceId: project.id,
      leadShotId: null,
      title: text.title,
      chunks: paginated.pages.slice(1),
      parentTier: tier,
      parentShowDescription: slideSettings.showDescription.value,
    });
  }
}

/**
 * Deterministically composes a `Deck` from an allowlisted `Snapshot`, `Master`, `Version`,
 * optional renderer `fitHints`, and optional custom `layouts` manifests.
 * Never mutates inputs; never uses randomness or timestamps; never drops or repeats a visible shot.
 */
export function composeDeck(input: ComposeDeckInput): Deck {
  const { master, version } = input;
  // Works left out in Master are gone from here on, so no intro, pin or project can reach them.
  const snapshot = filterSnapshotExcludedWorks(input.snapshot, master.excludedWorks);
  const versionSettings = resolveVersionSettings(master, version);
  const format = versionSettings.pageFormat.value;
  const pairPhotos = versionSettings.pairPhotos.value;
  const maxPhotosPerWork = versionSettings.maxPhotosPerWork.value;

  // M1: reserve all slide IDs belonging to pins that list photos so automatic slides never reuse them.
  const reservedPhotoPinIds = new Set<SlideId>();
  for (const slideId of Object.keys(version.slides)) {
    if (version.slides[slideId].shots.length > 0) {
      reservedPhotoPinIds.add(slideId);
    }
  }

  const ctx: ComposeContext = {
    master,
    version,
    format,
    hintBySlideId: mergeFitHints(input.fitHints),
    reservedPhotoPinIds,
    consumedPinIds: new Set<SlideId>(),
    usedSlideIds: new Set<SlideId>(),
    workFirstSlideEmitted: new Set<WorkId>(),
    warnings: [],
    slides: [],
    customLayouts: input.layouts,
  };

  const defaultWorkOrder = resolveDefaultWorkOrder(snapshot);
  const workById = new Map<WorkId, SnapshotWork>();
  const allSnapshotShotsById = new Map<ShotId, { shot: SnapshotShot; work: SnapshotWork }>();
  for (const work of snapshot.works) {
    workById.set(work.id, work);
  }
  for (const workId of defaultWorkOrder) {
    const work = workById.get(workId);
    if (!work) continue;
    for (const shot of orderShotsCoverFirst(work.shots)) {
      if (!allSnapshotShotsById.has(shot.id)) {
        allSnapshotShotsById.set(shot.id, { shot, work });
      }
    }
  }

  const projectById = new Map<ProjectId, SnapshotProject>();
  const sortedProjects = sortProjectsNewestFirst(snapshot.projects);
  for (const project of sortedProjects) {
    projectById.set(project.id, project);
  }
  const projectOrderIndex = new Map<ProjectId, number>();
  sortedProjects.forEach((project, idx) => {
    projectOrderIndex.set(project.id, idx);
  });

  const excludedSet = new Set<ShotId>(master.excludedShots);
  const hiddenSet = new Set<ShotId>(version.hiddenShots);
  const usedShotIds = new Set<ShotId>();

  // Step A: Intro slide.
  const naturalIntroSlideId = buildSlideId('intro', 'intro', null, 0);
  const resolvedIntro = resolveIntro(master.intro, version.intro, snapshot.artist);
  const introHeading = normalizeText(resolvedIntro.heading.value);
  const introBody = normalizeText(resolvedIntro.body.value);
  const introContact = normalizeText(resolvedIntro.contact.value);
  let introUsedShotId: ShotId | null = null;

  // Every deck opens with this name slide, even while there is nothing to put on it.
  {
    const { slideId: introSlideId, isPinned, hint: introHint } = resolveTextSlideBinding(
      ctx,
      'intro',
      'intro',
      null,
      0,
    );

    const introSettings = resolveSlideSettings(master, version, introSlideId);
    const requestedIntroShotId = resolvedIntro.shotId.value;
    const introShotEntry =
      requestedIntroShotId !== undefined &&
      !excludedSet.has(requestedIntroShotId) &&
      !hiddenSet.has(requestedIntroShotId) &&
      !usedShotIds.has(requestedIntroShotId)
        ? allSnapshotShotsById.get(requestedIntroShotId)
        : undefined;

    if (introShotEntry) {
      usedShotIds.add(introShotEntry.shot.id);
      introUsedShotId = introShotEntry.shot.id;
    } else if (requestedIntroShotId !== undefined) {
      const isHidden =
        excludedSet.has(requestedIntroShotId) ||
        hiddenSet.has(requestedIntroShotId) ||
        input.snapshot.works.some((w) => w.shots.some((s) => s.id === requestedIntroShotId));
      ctx.warnings.push({
        kind: 'missing-intro-photo',
        slideId: introSlideId,
        shotId: requestedIntroShotId,
        message: isHidden
          ? 'The intro photo is hidden, so TEKA showed the intro without a photo.'
          : 'The chosen intro photo is no longer available, so TEKA showed the intro without a photo.',
      });
    }

    const showTitle = resolveIntroShowTitle(introSettings).value;
    const effectiveBody = introSettings.showDescription.value ? introBody : undefined;
    const rawTier = measureAndClassifyText(effectiveBody).tier;
    const tier = stepDownTextTier(rawTier, introHint?.fontSizeStep ?? 0);

    const paginated = paginateText(effectiveBody, {
      firstPageMaxLength: COMPOSER_THRESHOLDS.introFirstPageMaxLength,
      continuationMaxLength: COMPOSER_THRESHOLDS.continuationMaxLength,
      forceSplit: Boolean(introHint?.forceSplit),
    });

    const unsplittable = Boolean(introHint?.forceSplit && !paginated.didSplit);
    recordOverflowIfNeeded(ctx, introSlideId, introHint, unsplittable);

    const images: DeckImage[] = [];
    if (introShotEntry) {
      const { shot, work } = introShotEntry;
      const shotSettings = resolveShotSettings(master, version, introSlideId, shot.id);
      const shotText = resolveShotText(shot, work, {
        showTitle: shotSettings.showTitle.source === 'shot' ? shotSettings.showTitle.value : false,
        showDescription:
          shotSettings.showDescription.source === 'shot'
            ? shotSettings.showDescription.value
            : false,
        showCaption:
          shotSettings.showCaption.source === 'shot' ? shotSettings.showCaption.value : false,
        textSource: shotSettings.textSource.value,
        isFirstWorkSlide: true,
      });
      const showShotTitle =
        shotSettings.showTitle.source === 'shot' && shotSettings.showTitle.value;
      const showShotDesc =
        shotSettings.showDescription.source === 'shot' && shotSettings.showDescription.value;
      const showShotCaption =
        shotSettings.showCaption.source === 'shot' && shotSettings.showCaption.value;

      images.push({
        shotId: shot.id,
        workId: work.id,
        src: shot.imageKey,
        alt: normalizeText(shot.title) ?? introHeading ?? '',
        ratio: effectiveRatio(shot),
        orientation: effectiveOrientation(shot),
        fit: shotSettings.imageFit.value,
        ...(shotText.title ? { title: shotText.title.value } : {}),
        ...(shotText.description ? { description: shotText.description.value } : {}),
        ...(shotText.caption ? { caption: shotText.caption.value } : {}),
        showTitle: showShotTitle,
        showDescription: showShotDesc,
        showCaption: showShotCaption,
      });
    }

    const { role, layoutId, variant } = resolveSlideLayout(
      ctx,
      'opener',
      images.length > 0 ? 'intro' : 'text-only',
      images.length,
      introSlideId,
      introSettings,
    );

    const text: DeckText = {};
    if (showTitle && introHeading !== undefined) text.title = introHeading;
    if (paginated.pages[0] !== undefined) text.description = paginated.pages[0];
    if (introContact !== undefined) text.contact = introContact;

    ctx.slides.push({
      id: introSlideId,
      kind: 'intro',
      sourceId: 'intro',
      role,
      layoutId,
      variant,
      tier,
      pinned: isPinned,
      pageIndex: 0,
      text,
      images,
      theme: buildTheme(introSettings.background.value, format),
    });
    if (snapshot.artist.profileUnreadable) {
      ctx.warnings.push({
        kind: 'artist-profile-unreadable',
        slideId: introSlideId,
        message:
          'TEKA could not read your artist profile, so the first slide has no bio or links from Me. ' +
          'Nothing was changed. Wait for your sync app to finish, then open Portfolio again.',
      });
    }

    if (paginated.pages.length > 1) {
      emitContinuations(ctx, {
        sourceId: 'intro',
        leadShotId: null,
        title: showTitle ? introHeading : undefined,
        chunks: paginated.pages.slice(1),
        parentTier: tier,
        parentShowDescription: introSettings.showDescription.value,
      });
    }
  }

  // Ordered works and visible shots.
  const orderedWorkIds = resolveVersionWorks(master.order, version, defaultWorkOrder);
  const renderableWorks: Array<{ work: SnapshotWork; visibleShots: SnapshotShot[] }> = [];
  const pinnedTextOnlyWorkIds = new Set<WorkId>();

  for (const workId of orderedWorkIds) {
    const work = workById.get(workId);
    if (!work) continue;
    const orderedShots = orderShotsCoverFirst(work.shots);
    const visibleShots = filterVisibleShots(orderedShots, master.excludedShots, version.hiddenShots);
    if (visibleShots.length === 0) {
      const pinnedWorkText = findMatchingTextSlideAdjustment(ctx, 'work-text', work.id, null, 0);
      if (pinnedWorkText !== null) {
        const pinSettings = resolveSlideSettings(master, version, pinnedWorkText.slideId);
        const pinText = resolveShotText(undefined, work, {
          showTitle: pinSettings.showTitle.value,
          showDescription: pinSettings.showDescription.value,
          showCaption: pinSettings.showCaption.value,
          textSource: 'artwork',
          isFirstWorkSlide: true,
        });
        if (
          pinText.title !== undefined ||
          pinText.description !== undefined ||
          pinText.caption !== undefined
        ) {
          pinnedTextOnlyWorkIds.add(work.id);
          renderableWorks.push({ work, visibleShots: [] });
          continue;
        }
      }
      ctx.warnings.push({
        kind: 'work-without-photos',
        workId: work.id,
        message: `"${normalizeText(work.title) ?? 'Untitled work'}" has no photos and isn't shown.`,
      });
      continue;
    }
    renderableWorks.push({ work, visibleShots });
  }

  // Step B: Pre-assign photo-bearing pins deterministically.
  const shotOwnerById = new Map<ShotId, ShotOwner>();
  renderableWorks.forEach((entry, workIndex) => {
    entry.visibleShots.forEach((shot, shotIndex) => {
      if (!shotOwnerById.has(shot.id)) {
        shotOwnerById.set(shot.id, { workIndex, work: entry.work, shot, shotIndex });
      }
    });
  });

  const candidatePins = Object.keys(version.slides)
    .filter((slideId) => slideId !== naturalIntroSlideId && version.slides[slideId].shots.length > 0)
    .map((slideId) => {
      const adjustment = version.slides[slideId];
      let earliestWork = Infinity;
      let earliestShot = Infinity;
      for (const shotId of adjustment.shots) {
        const owner = shotOwnerById.get(shotId);
        if (!owner || usedShotIds.has(shotId)) continue;
        if (
          owner.workIndex < earliestWork ||
          (owner.workIndex === earliestWork && owner.shotIndex < earliestShot)
        ) {
          earliestWork = owner.workIndex;
          earliestShot = owner.shotIndex;
        }
      }
      return { slideId, adjustment, earliestWork, earliestShot };
    })
    .sort((a, b) => {
      if (a.earliestWork !== b.earliestWork) return a.earliestWork - b.earliestWork;
      if (a.earliestShot !== b.earliestShot) return a.earliestShot - b.earliestShot;
      return compareCodePoint(a.slideId, b.slideId);
    });

  const pinsByWorkId = new Map<WorkId, ResolvedPinGroup[]>();
  const pinnedShotCountByWork = new Map<WorkId, number>();
  const earliestPinPosByWork = new Map<WorkId, { anchorWorkIndex: number; anchorShotIndex: number }>();

  for (const candidate of candidatePins) {
    const seenInPin = new Set<ShotId>();
    const kept: ShotOwner[] = [];
    const dropped: ShotId[] = [];

    for (const shotId of candidate.adjustment.shots) {
      if (seenInPin.has(shotId)) continue;
      seenInPin.add(shotId);
      const owner = shotOwnerById.get(shotId);
      if (!owner || usedShotIds.has(shotId)) {
        dropped.push(shotId);
      } else {
        kept.push(owner);
      }
    }

    if (kept.length === 0) {
      // Leave unconsumed so Step E emits a single orphaned-pin warning.
      continue;
    }

    // M3: preserve the stored pin order for display; compute the placement anchor separately.
    let anchor = kept[0];
    for (let i = 1; i < kept.length; i += 1) {
      const item = kept[i];
      if (
        item.workIndex < anchor.workIndex ||
        (item.workIndex === anchor.workIndex && item.shotIndex < anchor.shotIndex)
      ) {
        anchor = item;
      }
    }

    for (const item of kept) {
      usedShotIds.add(item.shot.id);
      // M2: credit every work participating in a cross-work pin.
      pinnedShotCountByWork.set(item.work.id, (pinnedShotCountByWork.get(item.work.id) ?? 0) + 1);
      const prev = earliestPinPosByWork.get(item.work.id);
      if (
        !prev ||
        anchor.workIndex < prev.anchorWorkIndex ||
        (anchor.workIndex === prev.anchorWorkIndex && anchor.shotIndex < prev.anchorShotIndex)
      ) {
        earliestPinPosByWork.set(item.work.id, {
          anchorWorkIndex: anchor.workIndex,
          anchorShotIndex: anchor.shotIndex,
        });
      }
    }
    ctx.consumedPinIds.add(candidate.slideId);

    for (const droppedShotId of dropped) {
      ctx.warnings.push({
        kind: 'missing-shot-in-pin',
        slideId: candidate.slideId,
        workId: anchor.work.id,
        shotId: droppedShotId,
        message: 'A photo from this slide adjustment is no longer available and was left out.',
      });
    }

    const list = pinsByWorkId.get(anchor.work.id);
    const resolvedPin: ResolvedPinGroup = {
      slideId: candidate.slideId,
      items: kept,
      anchorWorkIndex: anchor.workIndex,
      anchorShotIndex: anchor.shotIndex,
    };
    if (list) list.push(resolvedPin);
    else pinsByWorkId.set(anchor.work.id, [resolvedPin]);
  }

  // Step C: Identify active works (including cross-work pinned works & M4 text-only fallbacks)
  // and qualifying project openers.
  interface PreparedWork {
    workIndex: number;
    work: SnapshotWork;
    workPins: ResolvedPinGroup[];
    unpinnedShots: Array<{ shot: SnapshotShot; shotIndex: number }>;
    earliestPinAnchor: number;
    earliestUnpinnedAnchor: number;
    pendingOpeners: SnapshotProject[];
    isCrossWorkCandidate: boolean;
    textOnlyFallback: boolean;
  }

  const activeEntries: Array<{
    work: SnapshotWork;
    visibleShots: SnapshotShot[];
    workIndex: number;
    unpinnedShots: Array<{ shot: SnapshotShot; shotIndex: number }>;
    textOnlyFallback: boolean;
  }> = [];

  for (let workIndex = 0; workIndex < renderableWorks.length; workIndex += 1) {
    const entry = renderableWorks[workIndex];
    if (pinnedTextOnlyWorkIds.has(entry.work.id)) {
      activeEntries.push({ ...entry, workIndex, unpinnedShots: [], textOnlyFallback: true });
      continue;
    }
    // M2: count all pinned photos belonging to this work (including those in cross-work pins).
    const pinnedShotCountInThisWork = pinnedShotCountByWork.get(entry.work.id) ?? 0;
    const unpinnedBudget = Math.max(0, maxPhotosPerWork - pinnedShotCountInThisWork);
    const unpinnedShots: Array<{ shot: SnapshotShot; shotIndex: number }> = [];
    let cappedCount = 0;
    for (let shotIndex = 0; shotIndex < entry.visibleShots.length; shotIndex += 1) {
      const shot = entry.visibleShots[shotIndex];
      if (usedShotIds.has(shot.id)) continue;
      if (unpinnedShots.length < unpinnedBudget) {
        usedShotIds.add(shot.id);
        unpinnedShots.push({ shot, shotIndex });
      } else {
        cappedCount += 1;
      }
    }

    if (cappedCount > 0) {
      const workTitle = normalizeText(entry.work.title) ?? 'Untitled work';
      const shownCount = pinnedShotCountInThisWork + unpinnedShots.length;
      const hiddenPhrase =
        cappedCount === 1
          ? "1 more photo wasn't shown"
          : `${cappedCount} more photos weren't shown`;
      ctx.warnings.push({
        kind: 'photos-capped',
        workId: entry.work.id,
        message: `"${workTitle}" is limited to ${shownCount} ${shownCount === 1 ? 'photo' : 'photos'}, so ${hiddenPhrase}. Raise the photo limit or hide photos you don't need.`,
      });
    }

    if (pinnedShotCountInThisWork > 0 || unpinnedShots.length > 0) {
      activeEntries.push({ ...entry, workIndex, unpinnedShots, textOnlyFallback: false });
      continue;
    }

    // M4: all photos of this work were claimed by the intro or another slide (pin or earlier work).
    const claimedByIntro =
      introUsedShotId !== null && entry.visibleShots.some((shot) => shot.id === introUsedShotId);
    const workTitle = normalizeText(entry.work.title) ?? 'Untitled work';
    ctx.warnings.push({
      kind: 'work-omitted',
      workId: entry.work.id,
      message: claimedByIntro
        ? `"${workTitle}" has no remaining photos for its own slide because its photo is used on the intro slide.`
        : `"${workTitle}" has no remaining photos for its own slide because its photos are already shown on another slide.`,
    });

    const fallbackMatch = findMatchingTextSlideAdjustment(ctx, 'work-text', entry.work.id, null, 0);
    const fallbackSettings = fallbackMatch
      ? resolveSlideSettings(master, version, fallbackMatch.slideId)
      : versionSettings;
    const fallbackText = resolveShotText(undefined, entry.work, {
      showTitle: fallbackSettings.showTitle.value,
      showDescription: fallbackSettings.showDescription.value,
      showCaption: fallbackSettings.showCaption.value,
      textSource: 'artwork',
      isFirstWorkSlide: true,
    });

    if (fallbackText.description !== undefined || fallbackText.caption !== undefined) {
      activeEntries.push({ ...entry, workIndex, unpinnedShots: [], textOnlyFallback: true });
    }
  }

  const projectWorkCount = new Map<ProjectId, number>();
  for (const entry of activeEntries) {
    for (const projectId of new Set(entry.work.projectIds)) {
      projectWorkCount.set(projectId, (projectWorkCount.get(projectId) ?? 0) + 1);
    }
  }

  const qualifyingProjectIds = new Set<ProjectId>();
  for (const [projectId, count] of projectWorkCount.entries()) {
    const project = projectById.get(projectId);
    if (!project) continue;
    if (normalizeText(project.description) === undefined) continue;
    if (count >= COMPOSER_THRESHOLDS.projectOpenerMinWorks) {
      qualifyingProjectIds.add(projectId);
    }
  }

  // Step D: Prepare per-work metadata and pending project openers.
  const emittedOpeners = new Set<ProjectId>();
  const preparedWorks: PreparedWork[] = [];

  for (const entry of activeEntries) {
    const workPins = [...(pinsByWorkId.get(entry.work.id) ?? [])].sort(
      (a, b) => a.anchorShotIndex - b.anchorShotIndex || compareCodePoint(a.slideId, b.slideId),
    );

    const candidateProjectIds = new Set<ProjectId>(entry.work.projectIds);
    for (const pin of workPins) {
      for (const item of pin.items) {
        for (const pid of item.work.projectIds) {
          candidateProjectIds.add(pid);
        }
      }
    }

    const sortedProjectIds = Array.from(candidateProjectIds)
      .filter((pid) => qualifyingProjectIds.has(pid) && !emittedOpeners.has(pid))
      .sort((a, b) => (projectOrderIndex.get(a) ?? 0) - (projectOrderIndex.get(b) ?? 0));

    const pendingOpeners: SnapshotProject[] = [];
    for (const pid of sortedProjectIds) {
      emittedOpeners.add(pid);
      const proj = projectById.get(pid);
      if (proj) pendingOpeners.push(proj);
    }

    const pinnedShotCountInThisWork = pinnedShotCountByWork.get(entry.work.id) ?? 0;
    const unpinnedShots = entry.unpinnedShots;

    const earliestPinAnchor = workPins.length > 0 ? workPins[0].anchorShotIndex : Infinity;
    const earliestUnpinnedAnchor =
      unpinnedShots.length > 0 ? unpinnedShots[0].shotIndex : Infinity;

    const isCrossWorkCandidate =
      pairPhotos === 'auto' &&
      !entry.textOnlyFallback &&
      pinnedShotCountInThisWork === 0 &&
      workPins.length === 0 &&
      unpinnedShots.length === 1 &&
      effectiveOrientation(unpinnedShots[0].shot) === 'vertical' &&
      isShortTier(
        resolveCandidateDescriptionTier(
          master,
          version,
          unpinnedShots[0].shot,
          entry.work,
          true,
        ),
      );

    preparedWorks.push({
      workIndex: entry.workIndex,
      work: entry.work,
      workPins,
      unpinnedShots,
      earliestPinAnchor,
      earliestUnpinnedAnchor,
      pendingOpeners,
      isCrossWorkCandidate,
      textOnlyFallback: entry.textOnlyFallback,
    });
  }

  // Emit slides with Step 6 (consecutive single-photo vertical works in same project).
  for (let i = 0; i < preparedWorks.length; i += 1) {
    const current = preparedWorks[i];
    for (const project of current.pendingOpeners) {
      emitProjectOpener(ctx, project);
    }

    if (current.textOnlyFallback) {
      emitOmittedWorkTextSlide(ctx, current.work);
      continue;
    }

    const next = i + 1 < preparedWorks.length ? preparedWorks[i + 1] : undefined;
    if (
      next &&
      current.isCrossWorkCandidate &&
      next.isCrossWorkCandidate &&
      next.pendingOpeners.length === 0 &&
      sharesProject(current.work, next.work)
    ) {
      const ownerA: ShotOwner = {
        workIndex: current.workIndex,
        work: current.work,
        shot: current.unpinnedShots[0].shot,
        shotIndex: current.unpinnedShots[0].shotIndex,
      };
      const ownerB: ShotOwner = {
        workIndex: next.workIndex,
        work: next.work,
        shot: next.unpinnedShots[0].shot,
        shotIndex: next.unpinnedShots[0].shotIndex,
      };
      const pairSlideId = allocateUniqueSlideId(ctx, 'work', ownerA.work.id, ownerA.shot.id, 0);
      ctx.usedSlideIds.add(pairSlideId);
      emitMultiShotWorkSlide(ctx, [ownerA, ownerB], pairSlideId, false);
      i += 1;
      continue;
    }

    const earliestPinPos = earliestPinPosByWork.get(current.work.id);
    const pinPrecedesUnpinned =
      earliestPinPos !== undefined &&
      (earliestPinPos.anchorWorkIndex < current.workIndex ||
        (earliestPinPos.anchorWorkIndex === current.workIndex &&
          earliestPinPos.anchorShotIndex < current.earliestUnpinnedAnchor));
    const firstIsWorkFirst = !pinPrecedesUnpinned && !ctx.workFirstSlideEmitted.has(current.work.id);

    const autoGroups = groupUnpinnedShots(
      master,
      version,
      current.work,
      current.workIndex,
      current.unpinnedShots,
      pairPhotos,
      firstIsWorkFirst,
    );

    const allGroups: WorkGroup[] = [
      ...current.workPins.map((pin) => ({
        anchorShotIndex: pin.anchorShotIndex,
        isPinned: true,
        pinSlideId: pin.slideId,
        items: pin.items,
      })),
      ...autoGroups,
    ].sort((a, b) => {
      if (a.anchorShotIndex !== b.anchorShotIndex) return a.anchorShotIndex - b.anchorShotIndex;
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      return compareCodePoint(a.pinSlideId ?? '', b.pinSlideId ?? '');
    });

    for (const group of allGroups) {
      emitWorkGroup(ctx, group);
    }
  }

  // Step E: Report any unconsumed slide adjustments as orphaned pins.
  for (const slideId of Object.keys(version.slides).sort(compareCodePoint)) {
    if (ctx.consumedPinIds.has(slideId)) continue;
    ctx.warnings.push({
      kind: 'orphaned-pin',
      slideId,
      message: 'This slide adjustment no longer applies.',
    });
  }

  const look = resolveThemeChoice(master.settings, version.settings, input.addedFonts);
  for (const message of look.problems) ctx.warnings.push({ kind: 'theme-fallback', message });

  return {
    fonts: { title: look.titleFont, body: look.bodyFont },
    schema: PORTFOLIO_SCHEMA_VERSION,
    versionId: version.id,
    versionName: version.name,
    format,
    slides: ctx.slides,
    warnings: ctx.warnings,
  };
}

function orientationLetter(orientation: Orientation): string {
  if (orientation === 'vertical') return 'V';
  if (orientation === 'horizontal') return 'H';
  return 'Sq';
}

/**
 * Produces a concise, human-readable listing of a composed `Deck` for reviews and tests.
 */
export function formatDeckListing(deck: Deck): string {
  const lines: string[] = [
    `${deck.versionName} (${deck.versionId}, ${deck.format}) — ${deck.slides.length} slides, ${deck.warnings.length} warnings`,
  ];

  deck.slides.forEach((slide, index) => {
    const imgSummary =
      slide.images.length === 0
        ? '0'
        : `${slide.images.length}(${slide.images
            .map((img) => `${orientationLetter(img.orientation)}:${img.ratio.toFixed(2)}`)
            .join(',')})`;
    const pageTag = slide.pageIndex > 0 ? ` p${slide.pageIndex}` : '';
    const pinTag = slide.pinned ? ' [pinned]' : '';
    const titlePart = slide.text.title ? ` "${slide.text.title}"` : '';
    const workIds = Array.from(
      new Set(slide.images.map((img) => img.workId).filter((id): id is WorkId => id !== undefined)),
    );
    const crossTag = workIds.length > 1 ? ` [${workIds.join('+')}]` : '';
    lines.push(
      `  ${index + 1}. [${slide.kind}] ${slide.layoutId}/${slide.variant} tier=${slide.tier} bg=${slide.theme.background} fg=${slide.theme.foreground} imgs=${imgSummary}${pageTag}${pinTag}${crossTag}${titlePart}`,
    );
  });

  if (deck.warnings.length > 0) {
    lines.push('Warnings:');
    for (const warning of deck.warnings) {
      lines.push(`  ! [${warning.kind}] ${warning.message}`);
    }
  }

  return lines.join('\n');
}
