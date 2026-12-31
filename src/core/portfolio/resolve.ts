import { formatIntroLinks } from '../../shared/portfolio-intro';
import { resolveThemeChoice } from '../../shared/portfolio-themes';
import { PortfolioSchemaError } from './schema';
import {
  DEFAULT_LAYOUTS,
  DEFAULT_SETTINGS,
  type ImageFit,
  type Intro,
  type IntroOverride,
  type LayoutId,
  type LayoutRole,
  type Master,
  type MasterSettingsOverride,
  type PageFormat,
  type PairPhotosMode,
  type ResolvedValue,
  type RoleLayouts,
  type SettingSource,
  type Settings,
  type ShotId,
  type ShotSettingsOverride,
  type SlideAnchor,
  type SlideId,
  type SlideSettingsOverride,
  type Snapshot,
  type SnapshotArtist,
  type TextSource,
  type Version,
  type VersionSelection,
  type VersionSettingsOverride,
  type WorkId,
} from './types';

export const DEFAULT_SLIDE_LAYOUT = 'auto' as const;
export const DEFAULT_SLIDE_VARIANT = 'auto' as const;

export type SettingLevel = Exclude<SettingSource, 'default'>;
export type RoleLayoutSettingKey = 'layouts.opener' | 'layouts.pair' | 'layouts.wide';
export type TopLevelSettingKey =
  | 'pageFormat'
  | 'layouts'
  | 'pairPhotos'
  | 'maxPhotosPerWork'
  | 'background'
  | 'theme'
  | 'titleFont'
  | 'bodyFont'
  | 'layout'
  | 'variant'
  | 'showTitle'
  | 'showDescription'
  | 'showCaption'
  | 'textSource'
  | 'imageFit';
export type SettingKey = TopLevelSettingKey | RoleLayoutSettingKey;

export type MasterSettingKey =
  | 'pageFormat'
  | 'layouts'
  | RoleLayoutSettingKey
  | 'pairPhotos'
  | 'maxPhotosPerWork'
  | 'background'
  | 'theme'
  | 'titleFont'
  | 'bodyFont'
  | 'showTitle'
  | 'showDescription'
  | 'showCaption'
  | 'textSource'
  | 'imageFit';
export type VersionSettingKey = MasterSettingKey;
export type SlideSettingKey =
  | 'background'
  | 'layout'
  | 'variant'
  | 'showTitle'
  | 'showDescription'
  | 'showCaption'
  | 'textSource'
  | 'imageFit';
export type ShotSettingKey =
  | 'showTitle'
  | 'showDescription'
  | 'showCaption'
  | 'textSource'
  | 'imageFit';

export interface SettingValueMap {
  pageFormat: PageFormat;
  layouts: Partial<RoleLayouts>;
  'layouts.opener': LayoutId;
  'layouts.pair': LayoutId;
  'layouts.wide': LayoutId;
  pairPhotos: PairPhotosMode;
  maxPhotosPerWork: number;
  background: string;
  theme: string;
  titleFont: string;
  bodyFont: string;
  layout: 'auto' | LayoutId;
  variant: 'auto' | string;
  showTitle: boolean;
  showDescription: boolean;
  showCaption: boolean;
  textSource: TextSource;
  imageFit: ImageFit;
}

const PORTFOLIO_LEVELS: readonly SettingLevel[] = Object.freeze(['master', 'version']);
const SLIDE_COLOR_LEVELS: readonly SettingLevel[] = Object.freeze(['master', 'version', 'slide']);
const SLIDE_ONLY_LEVELS: readonly SettingLevel[] = Object.freeze(['slide']);
const ALL_LEVELS: readonly SettingLevel[] = Object.freeze(['master', 'version', 'slide', 'shot']);

/**
 * Exact inheritance levels permitted for each portfolio setting key.
 * Keys absent from higher/lower levels are ignored during resolution and rejected on write/reset.
 */
export const ALLOWED_SETTING_LEVELS: Readonly<Record<SettingKey, readonly SettingLevel[]>> =
  Object.freeze({
    pageFormat: PORTFOLIO_LEVELS,
    layouts: PORTFOLIO_LEVELS,
    'layouts.opener': PORTFOLIO_LEVELS,
    'layouts.pair': PORTFOLIO_LEVELS,
    'layouts.wide': PORTFOLIO_LEVELS,
    pairPhotos: PORTFOLIO_LEVELS,
    maxPhotosPerWork: PORTFOLIO_LEVELS,
    background: SLIDE_COLOR_LEVELS,
    theme: PORTFOLIO_LEVELS,
    titleFont: PORTFOLIO_LEVELS,
    bodyFont: PORTFOLIO_LEVELS,
    layout: SLIDE_ONLY_LEVELS,
    variant: SLIDE_ONLY_LEVELS,
    showTitle: ALL_LEVELS,
    showDescription: ALL_LEVELS,
    showCaption: ALL_LEVELS,
    textSource: ALL_LEVELS,
    imageFit: ALL_LEVELS,
  });

const LEVEL_LABELS: Readonly<Record<SettingLevel, string>> = {
  master: 'Master',
  version: 'Version',
  slide: 'a slide',
  shot: 'a photo',
};

const LAYOUT_ROLES: readonly LayoutRole[] = ['opener', 'pair', 'wide'];

export function isSettingAllowedAtLevel(key: SettingKey, level: SettingLevel): boolean {
  const allowed = ALLOWED_SETTING_LEVELS[key];
  return Array.isArray(allowed) && allowed.includes(level);
}

export function assertSettingAllowedAtLevel(key: SettingKey, level: SettingLevel): void {
  if (!isSettingAllowedAtLevel(key, level)) {
    const allowed = ALLOWED_SETTING_LEVELS[key] ?? [];
    const allowedText =
      allowed.length > 0
        ? allowed.map((item) => LEVEL_LABELS[item]).join(', ')
        : 'none';
    const message = `"${key}" cannot be set or reset on ${LEVEL_LABELS[level]}. Allowed levels: ${allowedText}.`;
    throw new PortfolioSchemaError(message, [{ path: key, message }]);
  }
}

export type ResolvedRoleLayouts = Record<LayoutRole, ResolvedValue<LayoutId>>;

export interface ResolvedPortfolioSettings {
  pageFormat: ResolvedValue<PageFormat>;
  layouts: ResolvedRoleLayouts;
  pairPhotos: ResolvedValue<PairPhotosMode>;
  maxPhotosPerWork: ResolvedValue<number>;
  background: ResolvedValue<string>;
  theme: ResolvedValue<string>;
  titleFont: ResolvedValue<string | undefined>;
  bodyFont: ResolvedValue<string | undefined>;
  showTitle: ResolvedValue<boolean>;
  showDescription: ResolvedValue<boolean>;
  showCaption: ResolvedValue<boolean>;
  textSource: ResolvedValue<TextSource>;
  imageFit: ResolvedValue<ImageFit>;
}

export interface ResolvedSlideSettings extends ResolvedPortfolioSettings {
  layout: ResolvedValue<'auto' | LayoutId>;
  variant: ResolvedValue<'auto' | string>;
}

export type ResolvedShotSettings = ResolvedSlideSettings;

export interface SettingsHierarchyInput {
  master?: MasterSettingsOverride;
  version?: VersionSettingsOverride;
  slide?: SlideSettingsOverride;
  shot?: ShotSettingsOverride;
}

export interface ResolvedIntro {
  heading: ResolvedValue<string>;
  body: ResolvedValue<string>;
  contact: ResolvedValue<string>;
  shotId: ResolvedValue<ShotId | undefined>;
}

export type ShotVisibilityStatus = 'visible' | 'excluded-by-master' | 'hidden-in-version';

export interface ResolvedShotVisibility {
  visible: boolean;
  status: ShotVisibilityStatus;
  source: 'default' | 'master' | 'version';
}

function readOwn<T>(obj: unknown, key: string): T | undefined {
  if (obj === null || typeof obj !== 'object') return undefined;
  if (!Object.prototype.hasOwnProperty.call(obj, key)) return undefined;
  const val = (obj as Record<string, unknown>)[key];
  return val !== undefined ? (val as T) : undefined;
}

function resolveFromLevels<T>(
  defaultValue: T,
  entries: ReadonlyArray<readonly [SettingLevel, T | undefined]>,
): ResolvedValue<T> {
  let result: ResolvedValue<T> = { value: defaultValue, source: 'default' };
  for (const [level, value] of entries) {
    if (value !== undefined) {
      result = { value, source: level };
    }
  }
  return result;
}

/**
 * Resolves settings across built-in default -> Master -> Version -> Slide -> Shot.
 * Only levels listed in `ALLOWED_SETTING_LEVELS` are read for each key; disallowed
 * keys injected on wrong levels are ignored. Explicit `false` overrides truthy values.
 */
export function resolveSettings(input: SettingsHierarchyInput): ResolvedSlideSettings {
  const { master, version, slide, shot } = input;
  const masterLayouts = readOwn<Partial<RoleLayouts>>(master, 'layouts');
  const versionLayouts = readOwn<Partial<RoleLayouts>>(version, 'layouts');

  // A Theme brings its own page colour until a colour is chosen.
  const themeBackground = resolveThemeChoice(
    { theme: readOwn<string>(master, 'theme') },
    { theme: readOwn<string>(version, 'theme') },
  ).theme.background;
  const fontSetting = (key: 'titleFont' | 'bodyFont'): ResolvedValue<string | undefined> =>
    resolveFromLevels<string | undefined>(undefined, [
      // A version that picks its own Theme starts from that Theme's fonts.
      ['master', readOwn<string>(version, 'theme') ? undefined : readOwn<string>(master, key)],
      ['version', readOwn<string>(version, key)],
    ]);

  return {
    theme: resolveFromLevels(DEFAULT_SETTINGS.theme, [
      ['master', readOwn<string>(master, 'theme')],
      ['version', readOwn<string>(version, 'theme')],
    ]),
    titleFont: fontSetting('titleFont'),
    bodyFont: fontSetting('bodyFont'),
    pageFormat: resolveFromLevels(DEFAULT_SETTINGS.pageFormat, [
      ['master', readOwn<PageFormat>(master, 'pageFormat')],
      ['version', readOwn<PageFormat>(version, 'pageFormat')],
    ]),
    layouts: {
      opener: resolveFromLevels(DEFAULT_LAYOUTS.opener, [
        ['master', readOwn<LayoutId>(masterLayouts, 'opener')],
        ['version', readOwn<LayoutId>(versionLayouts, 'opener')],
      ]),
      pair: resolveFromLevels(DEFAULT_LAYOUTS.pair, [
        ['master', readOwn<LayoutId>(masterLayouts, 'pair')],
        ['version', readOwn<LayoutId>(versionLayouts, 'pair')],
      ]),
      wide: resolveFromLevels(DEFAULT_LAYOUTS.wide, [
        ['master', readOwn<LayoutId>(masterLayouts, 'wide')],
        ['version', readOwn<LayoutId>(versionLayouts, 'wide')],
      ]),
    },
    pairPhotos: resolveFromLevels(DEFAULT_SETTINGS.pairPhotos, [
      ['master', readOwn<PairPhotosMode>(master, 'pairPhotos')],
      ['version', readOwn<PairPhotosMode>(version, 'pairPhotos')],
    ]),
    maxPhotosPerWork: resolveFromLevels(DEFAULT_SETTINGS.maxPhotosPerWork, [
      ['master', readOwn<number>(master, 'maxPhotosPerWork')],
      ['version', readOwn<number>(version, 'maxPhotosPerWork')],
    ]),
    background: resolveFromLevels(themeBackground, [
      ['master', readOwn<string>(master, 'background')],
      ['version', readOwn<string>(version, 'background')],
      ['slide', readOwn<string>(slide, 'background')],
    ]),
    layout: resolveFromLevels<'auto' | LayoutId>(DEFAULT_SLIDE_LAYOUT, [
      ['slide', readOwn<'auto' | LayoutId>(slide, 'layout')],
    ]),
    variant: resolveFromLevels<'auto' | string>(DEFAULT_SLIDE_VARIANT, [
      ['slide', readOwn<'auto' | string>(slide, 'variant')],
    ]),
    showTitle: resolveFromLevels(DEFAULT_SETTINGS.showTitle, [
      ['master', readOwn<boolean>(master, 'showTitle')],
      ['version', readOwn<boolean>(version, 'showTitle')],
      ['slide', readOwn<boolean>(slide, 'showTitle')],
      ['shot', readOwn<boolean>(shot, 'showTitle')],
    ]),
    showDescription: resolveFromLevels(DEFAULT_SETTINGS.showDescription, [
      ['master', readOwn<boolean>(master, 'showDescription')],
      ['version', readOwn<boolean>(version, 'showDescription')],
      ['slide', readOwn<boolean>(slide, 'showDescription')],
      ['shot', readOwn<boolean>(shot, 'showDescription')],
    ]),
    showCaption: resolveFromLevels(DEFAULT_SETTINGS.showCaption, [
      ['master', readOwn<boolean>(master, 'showCaption')],
      ['version', readOwn<boolean>(version, 'showCaption')],
      ['slide', readOwn<boolean>(slide, 'showCaption')],
      ['shot', readOwn<boolean>(shot, 'showCaption')],
    ]),
    textSource: resolveFromLevels(DEFAULT_SETTINGS.textSource, [
      ['master', readOwn<TextSource>(master, 'textSource')],
      ['version', readOwn<TextSource>(version, 'textSource')],
      ['slide', readOwn<TextSource>(slide, 'textSource')],
      ['shot', readOwn<TextSource>(shot, 'textSource')],
    ]),
    imageFit: resolveFromLevels(DEFAULT_SETTINGS.imageFit, [
      ['master', readOwn<ImageFit>(master, 'imageFit')],
      ['version', readOwn<ImageFit>(version, 'imageFit')],
      ['slide', readOwn<ImageFit>(slide, 'imageFit')],
      ['shot', readOwn<ImageFit>(shot, 'imageFit')],
    ]),
  };
}

function toPortfolioSettings(resolved: ResolvedSlideSettings): ResolvedPortfolioSettings {
  return {
    pageFormat: resolved.pageFormat,
    layouts: resolved.layouts,
    pairPhotos: resolved.pairPhotos,
    maxPhotosPerWork: resolved.maxPhotosPerWork,
    background: resolved.background,
    theme: resolved.theme,
    titleFont: resolved.titleFont,
    bodyFont: resolved.bodyFont,
    showTitle: resolved.showTitle,
    showDescription: resolved.showDescription,
    showCaption: resolved.showCaption,
    textSource: resolved.textSource,
    imageFit: resolved.imageFit,
  };
}

export function resolveMasterSettings(master: Pick<Master, 'settings'>): ResolvedPortfolioSettings {
  return toPortfolioSettings(resolveSettings({ master: master.settings }));
}

export function resolveVersionSettings(
  master: Pick<Master, 'settings'>,
  version: Pick<Version, 'settings'>,
): ResolvedPortfolioSettings {
  return toPortfolioSettings(resolveSettings({ master: master.settings, version: version.settings }));
}

export function resolveSlideSettings(
  master: Pick<Master, 'settings'>,
  version: Pick<Version, 'settings' | 'slides'>,
  slideId?: SlideId,
): ResolvedSlideSettings {
  const slide = slideId !== undefined ? readOwn<Version['slides'][SlideId]>(version.slides, slideId) : undefined;
  return resolveSettings({
    master: master.settings,
    version: version.settings,
    slide: slide?.settings,
  });
}

/**
 * The first slide always shows the artist's name unless that slide explicitly hides its title.
 * Global Master or Version `showTitle: false` applies to work/project slides only.
 */
export function resolveIntroShowTitle(
  introSettings: Pick<ResolvedSlideSettings, 'showTitle'>,
): ResolvedValue<boolean> {
  if (introSettings.showTitle.source === 'slide') {
    return introSettings.showTitle;
  }
  return { value: true, source: 'default' };
}

export function resolveShotSettings(
  master: Pick<Master, 'settings'>,
  version: Pick<Version, 'settings' | 'slides' | 'shots'>,
  slideId: SlideId | undefined,
  shotId: ShotId,
): ResolvedShotSettings {
  const slide = slideId !== undefined ? readOwn<Version['slides'][SlideId]>(version.slides, slideId) : undefined;
  const shot = readOwn<ShotSettingsOverride>(version.shots, shotId);
  return resolveSettings({
    master: master.settings,
    version: version.settings,
    slide: slide?.settings,
    shot,
  });
}

export function unwrapResolvedSettings(
  resolved: ResolvedSlideSettings,
): Settings & { layout: 'auto' | LayoutId; variant: 'auto' | string } {
  return {
    pageFormat: resolved.pageFormat.value,
    layouts: {
      opener: resolved.layouts.opener.value,
      pair: resolved.layouts.pair.value,
      wide: resolved.layouts.wide.value,
    },
    pairPhotos: resolved.pairPhotos.value,
    maxPhotosPerWork: resolved.maxPhotosPerWork.value,
    background: resolved.background.value,
    theme: resolved.theme.value,
    ...(resolved.titleFont.value !== undefined ? { titleFont: resolved.titleFont.value } : {}),
    ...(resolved.bodyFont.value !== undefined ? { bodyFont: resolved.bodyFont.value } : {}),
    layout: resolved.layout.value,
    variant: resolved.variant.value,
    showTitle: resolved.showTitle.value,
    showDescription: resolved.showDescription.value,
    showCaption: resolved.showCaption.value,
    textSource: resolved.textSource.value,
    imageFit: resolved.imageFit.value,
  };
}

function roleFromSettingKey(key: SettingKey): LayoutRole | null {
  if (key === 'layouts.opener') return 'opener';
  if (key === 'layouts.pair') return 'pair';
  if (key === 'layouts.wide') return 'wide';
  return null;
}

function deletePortfolioSettingKey(target: MasterSettingsOverride, key: SettingKey): void {
  const role = roleFromSettingKey(key);
  if (role !== null) {
    if (target.layouts) {
      delete target.layouts[role];
      if (Object.keys(target.layouts).length === 0) {
        delete target.layouts;
      }
    }
    return;
  }
  delete (target as Record<string, unknown>)[key];
}

function assignPortfolioSettingKey<K extends MasterSettingKey>(
  target: MasterSettingsOverride,
  key: K,
  value: SettingValueMap[K],
): void {
  const role = roleFromSettingKey(key);
  if (role !== null) {
    target.layouts = { ...(target.layouts ?? {}), [role]: value as LayoutId };
    return;
  }
  if (key === 'layouts') {
    const incoming = value as Partial<RoleLayouts>;
    const nextLayouts: Partial<RoleLayouts> = {};
    for (const r of LAYOUT_ROLES) {
      const layoutId = readOwn<LayoutId>(incoming, r);
      if (layoutId !== undefined) {
        nextLayouts[r] = layoutId;
      }
    }
    if (Object.keys(nextLayouts).length === 0) {
      delete target.layouts;
    } else {
      target.layouts = nextLayouts;
    }
    return;
  }
  (target as Record<string, unknown>)[key] = value;
}

/**
 * Deletes a setting override from Master only (never mutates input).
 */
export function resetMasterSetting(master: Master, key: SettingKey): Master {
  assertSettingAllowedAtLevel(key, 'master');
  const next = structuredClone(master);
  deletePortfolioSettingKey(next.settings, key);
  return next;
}

/**
 * Sets a setting override on Master (never mutates input).
 */
export function setMasterSetting<K extends MasterSettingKey>(
  master: Master,
  key: K,
  value: SettingValueMap[K],
): Master {
  assertSettingAllowedAtLevel(key, 'master');
  const next = structuredClone(master);
  assignPortfolioSettingKey(next.settings, key, value);
  return next;
}

/**
 * Deletes a setting override from Version only (never mutates input).
 */
export function resetVersionSetting(version: Version, key: SettingKey): Version {
  assertSettingAllowedAtLevel(key, 'version');
  const next = structuredClone(version);
  deletePortfolioSettingKey(next.settings, key);
  return next;
}

/**
 * Sets a setting override on Version (never mutates input).
 */
export function setVersionSetting<K extends VersionSettingKey>(
  version: Version,
  key: K,
  value: SettingValueMap[K],
): Version {
  assertSettingAllowedAtLevel(key, 'version');
  const next = structuredClone(version);
  assignPortfolioSettingKey(next.settings, key, value);
  return next;
}

/**
 * Deletes a setting override from a single Slide only, preserving its pinned `shots` list.
 * If the slide is absent from `version.slides`, returns a clone unchanged.
 */
export function resetSlideSetting(version: Version, slideId: SlideId, key: SettingKey): Version {
  assertSettingAllowedAtLevel(key, 'slide');
  const next = structuredClone(version);
  const slide = readOwn<Version['slides'][SlideId]>(next.slides, slideId);
  if (!slide) return next;
  delete (slide.settings as Record<string, unknown>)[key];
  return next;
}

export interface SetSlideTargetOptions {
  shots?: readonly ShotId[];
  anchor?: SlideAnchor;
}

/**
 * Sets a setting override on a single Slide, preserving its existing pinned `shots` list.
 * Creating a new slide adjustment requires either non-empty `shots` (for photo slides)
 * or an `anchor` (for text slides like `intro`, `project-opener`, `work-text`, `continuation`).
 * Never mutates input.
 */
export function setSlideSetting<K extends SlideSettingKey>(
  version: Version,
  slideId: SlideId,
  key: K,
  value: SettingValueMap[K],
  target?: readonly ShotId[] | SetSlideTargetOptions,
): Version {
  assertSettingAllowedAtLevel(key, 'slide');
  const next = structuredClone(version);
  const existing = readOwn<Version['slides'][SlideId]>(next.slides, slideId);
  const targetOptions: SetSlideTargetOptions = Array.isArray(target)
    ? { shots: target }
    : (target as SetSlideTargetOptions | undefined) ?? {};
  const shots = targetOptions.shots ?? [];
  const anchor = targetOptions.anchor;

  if (existing) {
    (existing.settings as Record<string, unknown>)[key] = value;
    if (anchor !== undefined && existing.anchor === undefined) {
      existing.anchor = structuredClone(anchor);
    }
    return next;
  }

  if (anchor !== undefined) {
    if (anchor.kind === 'work' && shots.length === 0) {
      const message = 'Photo slides require at least one photo id to pin the slide adjustment.';
      throw new PortfolioSchemaError(message, [{ path: `slides.${slideId}.shots`, message }]);
    }
    next.slides[slideId] = {
      shots: [...shots],
      settings: { [key]: value } as SlideSettingsOverride,
      anchor: structuredClone(anchor),
    };
    return next;
  }

  if (shots.length === 0) {
    const message =
      'Creating a new slide adjustment requires photo ids for a photo slide or an anchor for a text slide.';
    throw new PortfolioSchemaError(message, [{ path: `slides.${slideId}.shots`, message }]);
  }

  next.slides[slideId] = {
    shots: [...shots],
    settings: { [key]: value } as SlideSettingsOverride,
  };
  return next;
}

/**
 * Deletes a setting override from a single Shot only. Removes the shot entry if no overrides remain.
 * If the shot is absent from `version.shots`, returns a clone unchanged.
 */
export function resetShotSetting(version: Version, shotId: ShotId, key: SettingKey): Version {
  assertSettingAllowedAtLevel(key, 'shot');
  const next = structuredClone(version);
  const shot = readOwn<ShotSettingsOverride>(next.shots, shotId);
  if (!shot) return next;
  delete (shot as Record<string, unknown>)[key];
  if (Object.keys(shot).length === 0) {
    delete next.shots[shotId];
  }
  return next;
}

/**
 * Sets a setting override on a single Shot (never mutates input).
 */
export function setShotSetting<K extends ShotSettingKey>(
  version: Version,
  shotId: ShotId,
  key: K,
  value: SettingValueMap[K],
): Version {
  assertSettingAllowedAtLevel(key, 'shot');
  const next = structuredClone(version);
  const existing = readOwn<ShotSettingsOverride>(next.shots, shotId);
  if (existing) {
    (existing as Record<string, unknown>)[key] = value;
  } else {
    next.shots[shotId] = { [key]: value } as ShotSettingsOverride;
  }
  return next;
}

/**
 * Resolves the first slide's fields: Version text, then Master text, then Me (`source: 'default'`),
 * then empty. Empty strings in `versionIntro` explicitly override; blank Master text does not.
 * `artist` holds what Me offers, with only the Master's chosen links. `shotId: null` clears the photo.
 */
export function resolveIntro(
  masterIntro: Intro,
  versionIntro?: IntroOverride,
  artist?: SnapshotArtist,
): ResolvedIntro {
  const fromMe = {
    heading: artist?.name ?? '',
    body: artist?.bio ?? '',
    contact: formatIntroLinks(artist?.links ?? []),
  };
  const resolveTextField = (field: 'heading' | 'body' | 'contact'): ResolvedValue<string> => {
    const versionValue = readOwn<string>(versionIntro, field);
    if (versionValue !== undefined) {
      return { value: versionValue, source: 'version' };
    }
    if (!masterIntro[field].trim() && fromMe[field]) {
      return { value: fromMe[field], source: 'default' };
    }
    return { value: masterIntro[field], source: 'master' };
  };

  let shotId: ResolvedValue<ShotId | undefined>;
  const hasVersionShot =
    versionIntro !== undefined &&
    Object.prototype.hasOwnProperty.call(versionIntro, 'shotId') &&
    versionIntro.shotId !== undefined;
  if (hasVersionShot) {
    shotId = {
      value: versionIntro.shotId === null ? undefined : versionIntro.shotId,
      source: 'version',
    };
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
  const seen = new Set<T>();
  const out: T[] = [];
  for (const item of items) {
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/**
 * Deduplicates Master order stably. When `availableWorkIds` is provided, keeps ordered IDs
 * still present first, then appends newly available IDs in their given order.
 */
export function resolveMasterOrder(
  masterOrder: readonly WorkId[],
  availableWorkIds?: readonly WorkId[],
): WorkId[] {
  const canonicalMaster = dedupeStable(masterOrder);
  if (availableWorkIds === undefined) return canonicalMaster;

  const available = dedupeStable(availableWorkIds);
  const availableSet = new Set(available);
  const out: WorkId[] = [];
  const added = new Set<WorkId>();

  for (const id of canonicalMaster) {
    if (!availableSet.has(id)) continue;
    out.push(id);
    added.add(id);
  }
  for (const id of available) {
    if (added.has(id)) continue;
    out.push(id);
    added.add(id);
  }
  return out;
}

/**
 * Checks whether a work belongs to a Version's selection.
 * `follow` includes every Master work except `selection.ids`; `chosen` includes only `selection.ids`.
 */
export function isWorkSelected(
  workId: WorkId,
  selection: VersionSelection,
  masterWorkSet?: ReadonlySet<WorkId>,
): boolean {
  if (masterWorkSet && !masterWorkSet.has(workId)) return false;
  if (selection.mode === 'follow') {
    return !selection.ids.includes(workId);
  }
  return selection.ids.includes(workId);
}

/**
 * Resolves the selected works from `masterOrder` in Master order.
 * `follow` excludes `selection.ids`; `chosen` includes only `selection.ids` present in Master.
 */
export function resolveVersionSelection(
  masterOrder: readonly WorkId[],
  selection: VersionSelection,
): WorkId[] {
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
  masterOrder: readonly WorkId[],
  versionOrder?: readonly WorkId[],
): WorkId[] {
  const canonicalMaster = dedupeStable(masterOrder);
  if (versionOrder === undefined) return canonicalMaster;

  const masterSet = new Set(canonicalMaster);
  const result: WorkId[] = [];
  const present = new Set<WorkId>();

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
  masterOrder: readonly WorkId[],
  version: Pick<Version, 'selection' | 'order'>,
  availableWorkIds?: readonly WorkId[],
): WorkId[] {
  const effectiveMaster = resolveMasterOrder(masterOrder, availableWorkIds);
  const selected = resolveVersionSelection(effectiveMaster, version.selection);
  return resolveVersionOrder(selected, version.order);
}

/**
 * Resolves shot visibility: Master exclusion hides everywhere; Version hiding hides there only.
 */
export function resolveShotVisibility(
  shotId: ShotId,
  masterExcludedShots: readonly ShotId[],
  versionHiddenShots?: readonly ShotId[],
): ResolvedShotVisibility {
  if (masterExcludedShots.includes(shotId)) {
    return { visible: false, status: 'excluded-by-master', source: 'master' };
  }
  if (versionHiddenShots && versionHiddenShots.includes(shotId)) {
    return { visible: false, status: 'hidden-in-version', source: 'version' };
  }
  return { visible: true, status: 'visible', source: 'default' };
}

export function isShotVisible(
  shotId: ShotId,
  masterExcludedShots: readonly ShotId[],
  versionHiddenShots?: readonly ShotId[],
): boolean {
  return resolveShotVisibility(shotId, masterExcludedShots, versionHiddenShots).visible;
}

export function filterVisibleShots<T extends { id: ShotId }>(
  shots: readonly T[],
  masterExcludedShots: readonly ShotId[],
  versionHiddenShots?: readonly ShotId[],
): T[] {
  const excludedSet = new Set(masterExcludedShots);
  const hiddenSet = versionHiddenShots ? new Set(versionHiddenShots) : undefined;
  return shots.filter((shot) => !excludedSet.has(shot.id) && !hiddenSet?.has(shot.id));
}

export function filterVisibleShotIds(
  shotIds: readonly ShotId[],
  masterExcludedShots: readonly ShotId[],
  versionHiddenShots?: readonly ShotId[],
): ShotId[] {
  const excludedSet = new Set(masterExcludedShots);
  const hiddenSet = versionHiddenShots ? new Set(versionHiddenShots) : undefined;
  return shotIds.filter((id) => !excludedSet.has(id) && !hiddenSet?.has(id));
}

/**
 * Returns a snapshot without the works left out in Master, and without projects that only held
 * those works. A photo that also belongs to an included work stays with that work.
 * Does not mutate the input snapshot.
 */
export function filterSnapshotExcludedWorks(
  snapshot: Snapshot,
  masterExcludedWorks: readonly WorkId[] | undefined,
): Snapshot {
  if (!masterExcludedWorks || masterExcludedWorks.length === 0) return snapshot;
  const leftOut = new Set(masterExcludedWorks);
  return {
    ...snapshot,
    works: snapshot.works.filter((work) => !leftOut.has(work.id)),
    projects: snapshot.projects.flatMap((project) => {
      const workIds = project.workIds.filter((id) => !leftOut.has(id));
      if (workIds.length === project.workIds.length) return [project];
      return workIds.length > 0 ? [{ ...project, workIds }] : [];
    }),
  };
}

/**
 * Returns a snapshot with Master-excluded and Version-hidden shots removed from every work,
 * applying the same visibility rules as `composeDeck`. Does not mutate the input snapshot.
 */
export function filterSnapshotVisibleShots(
  snapshot: Snapshot,
  masterExcludedShots: readonly ShotId[],
  versionHiddenShots?: readonly ShotId[],
): Snapshot {
  if (
    masterExcludedShots.length === 0 &&
    (!versionHiddenShots || versionHiddenShots.length === 0)
  ) {
    return snapshot;
  }
  return {
    ...snapshot,
    works: snapshot.works.map((work) => ({
      ...work,
      shots: filterVisibleShots(work.shots, masterExcludedShots, versionHiddenShots),
    })),
  };
}
