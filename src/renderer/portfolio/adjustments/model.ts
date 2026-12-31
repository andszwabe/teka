/**
 * Pure helpers for Slide and Photo adjustments. They mirror the engine's set and reset calls, which the
 * window cannot import; tests keep the two equal and check the pins against the composer.
 */
import type {
  PortfolioDeckSlide,
  PortfolioLayoutRole,
  PortfolioLayoutSummary,
  PortfolioMaster,
  PortfolioShotSettings,
  PortfolioSlideSettings,
  PortfolioSnapshotWork,
  PortfolioVersion,
} from '../../../shared/ipc';
import { BUILT_IN_SETTINGS } from '../version/model';

export type ShotKey = keyof PortfolioShotSettings;
export type SlideKey = keyof PortfolioSlideSettings;

export interface Level<T> {
  value: T;
  /** True when this level has its own value. */
  own: boolean;
  /** Where an inherited value comes from. */
  from: 'slide' | 'version' | 'Master' | 'default';
}

export function slideValue<K extends ShotKey | 'background'>(
  key: K,
  master: PortfolioMaster,
  version: PortfolioVersion,
  slideId: string,
  slideKind?: PortfolioDeckSlide['kind'],
): Level<PortfolioSlideSettings[K]> {
  type V = PortfolioSlideSettings[K];
  const own = version.slides[slideId]?.settings[key] as V | undefined;
  if (slideKind === 'intro' && key === 'showTitle') {
    return {
      value: (own ?? true) as V,
      own: own !== undefined,
      from: 'default',
    };
  }
  const fromVersion = version.settings[key] as V | undefined;
  const value =
    own ??
    fromVersion ??
    (master.settings[key] as V | undefined) ??
    (BUILT_IN_SETTINGS[key] as unknown as V);
  return { value, own: own !== undefined, from: fromVersion !== undefined ? 'version' : 'Master' };
}

export function photoValue<K extends ShotKey>(
  key: K,
  master: PortfolioMaster,
  version: PortfolioVersion,
  slideId: string,
  shotId: string,
): Level<PortfolioShotSettings[K]> {
  type V = PortfolioShotSettings[K];
  const own = version.shots[shotId]?.[key] as V | undefined;
  const slide = slideValue(key, master, version, slideId);
  return {
    value: own ?? (slide.value as V),
    own: own !== undefined,
    from: slide.own ? 'slide' : slide.from,
  };
}

/** What keeps an adjustment attached to its page: the photos on it, or for a text page its source. */
export function pinTarget(slide: PortfolioDeckSlide, hidden: ReadonlySet<string>) {
  // The introduction is matched by its source even when it has a photo.
  const shots =
    slide.kind === 'work'
      ? slide.images.map((i) => i.shotId).filter((id) => !hidden.has(id))
      : [];
  if (shots.length > 0) return { shots };
  return {
    shots,
    anchor: { kind: slide.kind, sourceId: slide.sourceId, pageIndex: slide.pageIndex },
  };
}

/** Sets or (with `undefined`) resets values on one slide. Setting pins it; resetting keeps the pin. */
export function withSlideValues(
  version: PortfolioVersion,
  slide: PortfolioDeckSlide,
  values: Partial<Record<SlideKey, unknown>>,
): PortfolioVersion {
  // The engine saves `anchor` on text pages; the window's type does not list it.
  const existing = version.slides[slide.id] as
    | (PortfolioVersion['slides'][string] & { anchor?: unknown })
    | undefined;
  const settings: Record<string, unknown> = { ...existing?.settings };
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete settings[key];
    else settings[key] = value;
  }
  if (!existing && Object.keys(settings).length === 0) return version;
  const target = pinTarget(slide, new Set(version.hiddenShots));
  const adjustment = existing
    ? { ...existing, ...(existing.anchor || !target.anchor ? {} : { anchor: target.anchor }) }
    : target;
  return {
    ...version,
    slides: { ...version.slides, [slide.id]: { ...adjustment, settings } },
  };
}

export function withPhotoValue(
  version: PortfolioVersion,
  shotId: string,
  key: ShotKey,
  value: unknown,
): PortfolioVersion {
  const own: Record<string, unknown> = { ...version.shots[shotId] };
  if (value === undefined) delete own[key];
  else own[key] = value;
  const shots = { ...version.shots, [shotId]: own as Partial<PortfolioShotSettings> };
  if (Object.keys(own).length === 0) delete shots[shotId];
  return { ...version, shots };
}

export function withPhotoHidden(
  version: PortfolioVersion,
  shotId: string,
  hidden: boolean,
): PortfolioVersion {
  const others = version.hiddenShots.filter((id) => id !== shotId);
  return { ...version, hiddenShots: hidden ? [...others, shotId] : others };
}

export function withoutSlide(version: PortfolioVersion, slideId: string): PortfolioVersion {
  const slides = { ...version.slides };
  delete slides[slideId];
  return { ...version, slides };
}

export function withoutPinnedPhoto(
  version: PortfolioVersion,
  slideId: string,
  shotId: string,
): PortfolioVersion {
  const adjustment = version.slides[slideId];
  if (!adjustment) return version;
  const shots = adjustment.shots.filter((id) => id !== shotId);
  return { ...version, slides: { ...version.slides, [slideId]: { ...adjustment, shots } } };
}

/** Photo adjustments whose photo is not in the vault's portfolio any more. */
export function lostPhotoAdjustments(
  version: PortfolioVersion,
  works: readonly PortfolioSnapshotWork[],
): string[] {
  const known = new Set(works.flatMap((w) => w.shots.map((s) => s.id)));
  return Object.keys(version.shots).filter((id) => !known.has(id));
}

export function withoutPhotoAdjustment(
  version: PortfolioVersion,
  shotId: string,
): PortfolioVersion {
  const shots = { ...version.shots };
  delete shots[shotId];
  return { ...version, shots };
}

/** The engine's photo counts for its own Layouts. Custom Layouts are assumed to match their role. */
export const ROLE_IMAGES: Record<PortfolioLayoutRole, { min: number; max: number }> = {
  opener: { min: 0, max: 1 },
  pair: { min: 2, max: 2 },
  wide: { min: 1, max: 1 },
};

const VARIANT_NAMES: Record<string, string> = {
  'photo-right': 'Text left, photo right',
  'text-only': 'Text only',
  intro: 'Introduction',
  'photo-only': 'Photo only',
  'equal-height': 'Side by side',
  'text-below': 'Text below',
  'text-left': 'Text left',
  'full-bleed': 'Photo to the edges',
};

export interface LayoutChoice {
  layoutId: string;
  variant: string;
  label: string;
  /** Why it cannot be used on this slide, or null when it can. */
  reason: string | null;
}

function reasonFor(
  role: PortfolioLayoutRole,
  variant: string,
  slide: PortfolioDeckSlide,
): string | null {
  const count = slide.images.length;
  const { min, max } = ROLE_IMAGES[role];
  if (count < min) return min === 1 ? 'Needs one photo' : `Needs ${min} photos`;
  if (count > max) return max === 1 ? 'Takes one photo only' : `Takes ${max} photos at most`;
  if (variant === 'intro' && slide.kind !== 'intro') return 'Only for the introduction';
  if (variant === 'text-only' && count > 0) return 'Would leave the photo out';
  if (role === 'opener' && count === 0 && variant !== 'text-only' && variant !== 'intro') {
    return 'Needs one photo';
  }
  if ((variant === 'photo-only' || variant === 'full-bleed') && slide.text.description) {
    return 'No room for the description';
  }
  return null;
}

export function layoutChoices(
  layouts: readonly PortfolioLayoutSummary[],
  slide: PortfolioDeckSlide,
): LayoutChoice[] {
  return layouts
    .filter((l) => l.valid)
    .flatMap((l) =>
      l.variants.map((variant) => {
        const name = VARIANT_NAMES[variant] ?? variant;
        return {
          layoutId: l.id,
          variant,
          label: l.builtIn ? name : `${l.name}: ${name}`,
          reason: reasonFor(l.role, variant, slide),
        };
      }),
    );
}
