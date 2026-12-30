import { buildSlideId } from './ids';
import {
  maxTextTier,
  PAGINATE_THRESHOLDS,
  paginateText,
  stepDownTextTier,
} from './paginate';
import {
  filterVisibleShots,
  resolveIntro,
  resolveShotSettings,
  resolveSlideSettings,
  resolveVersionSettings,
  resolveVersionWorks,
  type ResolvedSlideSettings,
} from './resolve';
import {
  classifyOrientation,
  ORIENTATION_HORIZONTAL_MIN,
  ORIENTATION_VERTICAL_MAX,
} from './snapshot';
import {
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
  type ShotId,
  type SlideId,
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
  mixedPairMaxRatioSum: 2.4,
  projectOpenerMinWorks: 2,
  firstPageMaxLength: PAGINATE_THRESHOLDS.FIRST_PAGE_MAX_LENGTH,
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
    variants: ['photo-right', 'text-only'],
    images: { min: 0, max: 1 },
    textTiers: ['none', 'S', 'M', 'L', 'XL'],
  },
  pair: {
    schema: 1,
    id: 'pair',
    name: 'Two photos',
    role: 'pair',
    variants: ['equal-height', 'captions-below'],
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
    textTiers: ['none', 'S', 'M', 'L', 'XL'],
  },
});

export interface ComposeDeckInput {
  snapshot: Snapshot;
  master: Master;
  version: Version;
  fitHints?: readonly FitCheckHint[];
  layouts?: ReadonlyMap<LayoutId, LayoutManifest> | Readonly<Record<LayoutId, LayoutManifest>>;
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
  consumedPinIds: Set<SlideId>;
  warnings: DeckWarning[];
  slides: DeckSlide[];
  customLayouts?: ComposeDeckInput['layouts'];
}

function resolveSlideLayout(
  ctx: ComposeContext,
  autoRole: LayoutRole,
  autoVariant: string,
  imageCount: number,
  slideId: SlideId,
  slideSettings: ResolvedSlideSettings,
): { role: LayoutRole; layoutId: LayoutId; variant: string } {
  let role: LayoutRole = autoRole;
  let layoutId: LayoutId = slideSettings.layouts[autoRole].value;
  let variant: string = autoVariant;
  let fellBackFromLayout = false;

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

  if (slideSettings.variant.value !== 'auto' && !fellBackFromLayout) {
    const requestedVariant = slideSettings.variant.value;
    const activeManifest = lookupLayoutManifest(layoutId, ctx.customLayouts);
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
    workId?: WorkId;
  },
): void {
  const queue = params.chunks.slice();
  let pageIndex = 1;

  while (queue.length > 0) {
    let chunk = queue.shift()!;
    const contId = buildSlideId('continuation', params.sourceId, params.leadShotId, pageIndex);
    const isPinned = hasOwnSlideAdjustment(ctx.version, contId);
    if (isPinned) ctx.consumedPinIds.add(contId);

    const contSettings = resolveSlideSettings(ctx.master, ctx.version, contId);
    const contHint = ctx.hintBySlideId.get(contId);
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

    recordOverflowIfNeeded(ctx, contId, contHint, unsplittable, params.workId);

    const { role, layoutId, variant } = resolveSlideLayout(
      ctx,
      'opener',
      'text-only',
      0,
      contId,
      contSettings,
    );

    const text: DeckText = {};
    if (contSettings.showTitle.value && params.title !== undefined) {
      text.title = params.title;
    }
    if (contSettings.showDescription.value) {
      text.description = chunk;
    }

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

function buildDeckImage(
  ctx: ComposeContext,
  slideId: SlideId,
  shot: SnapshotShot,
  work: SnapshotWork,
  isFirstWorkSlide: boolean,
  descriptionOverride?: string | null,
): { image: DeckImage; descriptionTier: TextTier } {
  const shotSettings = resolveShotSettings(ctx.master, ctx.version, slideId, shot.id);
  const shotText = resolveShotText(shot, work, {
    showTitle: shotSettings.showTitle.value,
    showDescription: shotSettings.showDescription.value,
    showCaption: shotSettings.showCaption.value,
    textSource: shotSettings.textSource.value,
    isFirstWorkSlide,
  });

  const description =
    descriptionOverride === undefined ? shotText.description?.value : descriptionOverride ?? undefined;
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
  const shotText = resolveShotText(shot, work, {
    showTitle: false,
    showDescription: shotSettings.showDescription.value,
    showCaption: false,
    textSource: shotSettings.textSource.value,
    isFirstWorkSlide,
  });
  return measureAndClassifyText(shotText.description?.value).tier;
}

function emitWorkTextAndWide(
  ctx: ComposeContext,
  work: SnapshotWork,
  shot: SnapshotShot,
  wideSlideId: SlideId,
  widePinned: boolean,
  isFirstWorkSlide: boolean,
  rawDesc: string,
  rawTier: TextTier,
  wideTitle: string | undefined,
): void {
  const workTextId = buildSlideId('work-text', work.id, shot.id, 0);
  const workTextPinned = hasOwnSlideAdjustment(ctx.version, workTextId);
  if (workTextPinned) ctx.consumedPinIds.add(workTextId);

  const workTextSettings = resolveSlideSettings(ctx.master, ctx.version, workTextId);
  const workTextHint = ctx.hintBySlideId.get(workTextId);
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

  const workTextBody: DeckText = {};
  if (workTextSettings.showTitle.value && wideTitle !== undefined) {
    workTextBody.title = wideTitle;
  }
  if (workTextSettings.showDescription.value && paginated.pages[0] !== undefined) {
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

  if (workTextSettings.showDescription.value && paginated.pages.length > 1) {
    emitContinuations(ctx, {
      sourceId: work.id,
      leadShotId: shot.id,
      title: workTextBody.title,
      chunks: paginated.pages.slice(1),
      parentTier: workTextTier,
      workId: work.id,
    });
  }

  // Now emit the wide photo slide without repeating the description.
  const wideSettings = resolveSlideSettings(ctx.master, ctx.version, wideSlideId);
  const wideHint = ctx.hintBySlideId.get(wideSlideId);
  recordOverflowIfNeeded(ctx, wideSlideId, wideHint, false, work.id);

  const { image } = buildDeckImage(ctx, wideSlideId, shot, work, isFirstWorkSlide, null);
  const wideLayout = resolveSlideLayout(
    ctx,
    'wide',
    'text-below',
    1,
    wideSlideId,
    wideSettings,
  );

  const wideText: DeckText = {};
  if (image.title !== undefined) {
    wideText.title = image.title;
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
    images: [image],
    theme: buildTheme(wideSettings.background.value, ctx.format),
  });
}

function emitSingleShotWorkSlide(
  ctx: ComposeContext,
  owner: ShotOwner,
  slideId: SlideId,
  isPinned: boolean,
  isFirstWorkSlide: boolean,
): void {
  const { work, shot } = owner;
  const slideSettings = resolveSlideSettings(ctx.master, ctx.version, slideId);
  const shotSettings = resolveShotSettings(ctx.master, ctx.version, slideId, shot.id);
  const shotText = resolveShotText(shot, work, {
    showTitle: shotSettings.showTitle.value,
    showDescription: shotSettings.showDescription.value,
    showCaption: shotSettings.showCaption.value,
    textSource: shotSettings.textSource.value,
    isFirstWorkSlide,
  });

  const orient = effectiveOrientation(shot);
  const rawDesc = shotText.description?.value;
  const rawTier = measureAndClassifyText(rawDesc).tier;
  const hasExplicitLayoutOverride = isPinned && slideSettings.layout.value !== 'auto';

  if (
    orient === 'horizontal' &&
    rawDesc !== undefined &&
    (rawTier === 'L' || rawTier === 'XL') &&
    !hasExplicitLayoutOverride
  ) {
    emitWorkTextAndWide(
      ctx,
      work,
      shot,
      slideId,
      isPinned,
      isFirstWorkSlide,
      rawDesc,
      rawTier,
      shotText.title?.value,
    );
    return;
  }

  const autoRole: LayoutRole = orient === 'horizontal' ? 'wide' : 'opener';
  const autoVariant =
    orient === 'horizontal'
      ? rawTier === 'M'
        ? 'text-left'
        : 'text-below'
      : 'photo-right';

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
  const { image } = buildDeckImage(
    ctx,
    slideId,
    shot,
    work,
    isFirstWorkSlide,
    page0Desc ?? null,
  );

  const { role, layoutId, variant } = resolveSlideLayout(
    ctx,
    autoRole,
    autoVariant,
    1,
    slideId,
    slideSettings,
  );

  const text: DeckText = {};
  if (image.title !== undefined) text.title = image.title;
  if (page0Desc !== undefined) text.description = page0Desc;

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
    images: [image],
    theme: buildTheme(slideSettings.background.value, ctx.format),
  });

  if (paginated.pages.length > 1) {
    emitContinuations(ctx, {
      sourceId: work.id,
      leadShotId: shot.id,
      title: text.title,
      chunks: paginated.pages.slice(1),
      parentTier: tier,
      workId: work.id,
    });
  }
}

function emitMultiShotWorkSlide(
  ctx: ComposeContext,
  items: readonly ShotOwner[],
  slideId: SlideId,
  isPinned: boolean,
  isFirstWorkSlide: boolean,
): void {
  const lead = items[0];
  const allSameWork = items.every((item) => item.work.id === lead.work.id);
  const slideSettings = resolveSlideSettings(ctx.master, ctx.version, slideId);
  const hint = ctx.hintBySlideId.get(slideId);

  const builtImages: Array<{ image: DeckImage; descriptionTier: TextTier }> = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const firstForThisShot = allSameWork ? (i === 0 ? isFirstWorkSlide : false) : true;
    builtImages.push(buildDeckImage(ctx, slideId, item.shot, item.work, firstForThisShot));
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
    const workTitle = normalizeText(lead.work.title);
    if (slideSettings.showTitle.value && workTitle !== undefined) {
      text.title = workTitle;
    }
    const leadDesc = builtImages[0]?.image.description;
    if (isFirstWorkSlide && leadDesc !== undefined) {
      const paginated = paginateText(leadDesc, {
        firstPageMaxLength: COMPOSER_THRESHOLDS.firstPageMaxLength,
        continuationMaxLength: COMPOSER_THRESHOLDS.continuationMaxLength,
        forceSplit: Boolean(hint?.forceSplit),
      });
      unsplittable = Boolean(hint?.forceSplit && !paginated.didSplit);
      if (paginated.pages[0] !== undefined) {
        text.description = paginated.pages[0];
        builtImages[0].image.description = paginated.pages[0];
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
      workId: lead.work.id,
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

    // Step 5: leftover vertical may join a horizontal if ratio sum <= 2.4 (both none/S).
    for (let i = 1; i < n; i += 1) {
      if (used[i] || !isShortTier(tiers[i])) continue;
      if (orients[i] !== 'vertical' && orients[i] !== 'horizontal') continue;
      const targetOrient: Orientation = orients[i] === 'vertical' ? 'horizontal' : 'vertical';
      for (let j = i + 1; j < n; j += 1) {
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

  const openerId = buildSlideId('project-opener', project.id, null, 0);
  const isPinned = hasOwnSlideAdjustment(ctx.version, openerId);
  if (isPinned) ctx.consumedPinIds.add(openerId);

  const slideSettings = resolveSlideSettings(ctx.master, ctx.version, openerId);
  const hint = ctx.hintBySlideId.get(openerId);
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
  if (paginated.pages[0] !== undefined) {
    text.description = paginated.pages[0];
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
    });
  }
}

/**
 * Deterministically composes a `Deck` from an allowlisted `Snapshot`, `Master`, `Version`,
 * optional renderer `fitHints`, and optional custom `layouts` manifests.
 * Never mutates inputs; never uses randomness or timestamps; never drops or repeats a visible shot.
 */
export function composeDeck(input: ComposeDeckInput): Deck {
  const { snapshot, master, version } = input;
  const versionSettings = resolveVersionSettings(master, version);
  const format = versionSettings.pageFormat.value;
  const pairPhotos = versionSettings.pairPhotos.value;
  const maxPhotosPerWork = versionSettings.maxPhotosPerWork.value;

  const ctx: ComposeContext = {
    master,
    version,
    format,
    hintBySlideId: mergeFitHints(input.fitHints),
    consumedPinIds: new Set<SlideId>(),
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
  const introSlideId = buildSlideId('intro', 'intro', null, 0);
  const resolvedIntro = resolveIntro(master.intro, version.intro);
  const introHeading = normalizeText(resolvedIntro.heading.value);
  const introBody = normalizeText(resolvedIntro.body.value);
  const introContact = normalizeText(resolvedIntro.contact.value);

  if (introHeading !== undefined || introBody !== undefined || introContact !== undefined) {
    const isPinned = hasOwnSlideAdjustment(version, introSlideId);
    if (isPinned) ctx.consumedPinIds.add(introSlideId);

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
    }

    const showTitle = introSettings.showTitle.value;
    const effectiveBody = introSettings.showDescription.value ? introBody : undefined;
    const introHint = ctx.hintBySlideId.get(introSlideId);
    const rawTier = measureAndClassifyText(effectiveBody).tier;
    const tier = stepDownTextTier(rawTier, introHint?.fontSizeStep ?? 0);

    const paginated = paginateText(effectiveBody, {
      firstPageMaxLength: COMPOSER_THRESHOLDS.firstPageMaxLength,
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
      images.length > 0 ? 'photo-right' : 'text-only',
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

    if (paginated.pages.length > 1) {
      emitContinuations(ctx, {
        sourceId: 'intro',
        leadShotId: null,
        title: showTitle ? introHeading : undefined,
        chunks: paginated.pages.slice(1),
        parentTier: tier,
      });
    }
  }

  // Ordered works and visible shots.
  const orderedWorkIds = resolveVersionWorks(master.order, version, defaultWorkOrder);
  const renderableWorks: Array<{ work: SnapshotWork; visibleShots: SnapshotShot[] }> = [];

  for (const workId of orderedWorkIds) {
    const work = workById.get(workId);
    if (!work) continue;
    const orderedShots = orderShotsCoverFirst(work.shots);
    const visibleShots = filterVisibleShots(orderedShots, master.excludedShots, version.hiddenShots);
    if (visibleShots.length === 0) {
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
    .filter((slideId) => slideId !== introSlideId && version.slides[slideId].shots.length > 0)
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

    kept.sort((a, b) => a.workIndex - b.workIndex || a.shotIndex - b.shotIndex);
    for (const item of kept) {
      usedShotIds.add(item.shot.id);
    }
    ctx.consumedPinIds.add(candidate.slideId);

    const anchor = kept[0];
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

  // Step C: Identify active works (those that will render >= 1 slide) and qualifying project openers.
  interface PreparedWork {
    workIndex: number;
    work: SnapshotWork;
    workPins: ResolvedPinGroup[];
    unpinnedShots: Array<{ shot: SnapshotShot; shotIndex: number }>;
    earliestPinAnchor: number;
    earliestUnpinnedAnchor: number;
    pendingOpeners: SnapshotProject[];
    isCrossWorkCandidate: boolean;
  }

  const activeEntries = renderableWorks
    .map((entry, workIndex) => ({ ...entry, workIndex }))
    .filter((entry) => {
      const hasPins = (pinsByWorkId.get(entry.work.id)?.length ?? 0) > 0;
      const hasUnclaimed = entry.visibleShots.some((shot) => !usedShotIds.has(shot.id));
      return hasPins || hasUnclaimed;
    });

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

  // Step D: Prepare per-work budgets and pending project openers.
  const emittedOpeners = new Set<ProjectId>();
  const preparedWorks: PreparedWork[] = [];

  for (const entry of activeEntries) {
    const sortedProjectIds = Array.from(new Set(entry.work.projectIds))
      .filter((pid) => qualifyingProjectIds.has(pid) && !emittedOpeners.has(pid))
      .sort((a, b) => (projectOrderIndex.get(a) ?? 0) - (projectOrderIndex.get(b) ?? 0));

    const pendingOpeners: SnapshotProject[] = [];
    for (const pid of sortedProjectIds) {
      emittedOpeners.add(pid);
      const proj = projectById.get(pid);
      if (proj) pendingOpeners.push(proj);
    }

    const workPins = [...(pinsByWorkId.get(entry.work.id) ?? [])].sort(
      (a, b) => a.anchorShotIndex - b.anchorShotIndex || compareCodePoint(a.slideId, b.slideId),
    );

    let pinnedShotCountInThisWork = 0;
    for (const pin of workPins) {
      for (const item of pin.items) {
        if (item.work.id === entry.work.id) pinnedShotCountInThisWork += 1;
      }
    }

    const unpinnedBudget = Math.max(0, maxPhotosPerWork - pinnedShotCountInThisWork);
    const unpinnedShots: Array<{ shot: SnapshotShot; shotIndex: number }> = [];
    for (let shotIndex = 0; shotIndex < entry.visibleShots.length; shotIndex += 1) {
      if (unpinnedShots.length >= unpinnedBudget) break;
      const shot = entry.visibleShots[shotIndex];
      if (usedShotIds.has(shot.id)) continue;
      usedShotIds.add(shot.id);
      unpinnedShots.push({ shot, shotIndex });
    }

    const earliestPinAnchor = workPins.length > 0 ? workPins[0].anchorShotIndex : Infinity;
    const earliestUnpinnedAnchor =
      unpinnedShots.length > 0 ? unpinnedShots[0].shotIndex : Infinity;

    const isCrossWorkCandidate =
      pairPhotos === 'auto' &&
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
    });
  }

  // Emit slides with Step 6 (consecutive single-photo vertical works in same project).
  for (let i = 0; i < preparedWorks.length; i += 1) {
    const current = preparedWorks[i];
    for (const project of current.pendingOpeners) {
      emitProjectOpener(ctx, project);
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
      const pairSlideId = buildSlideId('work', ownerA.work.id, ownerA.shot.id, 0);
      const isPinned = hasOwnSlideAdjustment(version, pairSlideId);
      if (isPinned) ctx.consumedPinIds.add(pairSlideId);
      emitMultiShotWorkSlide(ctx, [ownerA, ownerB], pairSlideId, isPinned, true);
      i += 1;
      continue;
    }

    const firstIsWorkFirst = current.earliestUnpinnedAnchor < current.earliestPinAnchor;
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

    allGroups.forEach((group, groupIdx) => {
      const isFirstWorkSlide = groupIdx === 0;
      if (group.items.length === 1) {
        const owner = group.items[0];
        const slideId =
          group.isPinned && group.pinSlideId
            ? group.pinSlideId
            : buildSlideId('work', owner.work.id, owner.shot.id, 0);
        const isPinned = group.isPinned || hasOwnSlideAdjustment(version, slideId);
        if (isPinned) ctx.consumedPinIds.add(slideId);
        emitSingleShotWorkSlide(ctx, owner, slideId, isPinned, isFirstWorkSlide);
      } else {
        const lead = group.items[0];
        const slideId =
          group.isPinned && group.pinSlideId
            ? group.pinSlideId
            : buildSlideId('work', lead.work.id, lead.shot.id, 0);
        const isPinned = group.isPinned || hasOwnSlideAdjustment(version, slideId);
        if (isPinned) ctx.consumedPinIds.add(slideId);
        emitMultiShotWorkSlide(ctx, group.items, slideId, isPinned, isFirstWorkSlide);
      }
    });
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

  return {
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
