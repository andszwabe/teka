/** Pure helpers for the version screen. Inheritance here only says what to show; the engine resolves slides. */
import type {
  PortfolioDeckSlide,
  PortfolioSettings,
  PortfolioSettingsOverride,
  PortfolioVersion,
} from '../../../shared/ipc';
import { imageSrc } from '../shell/model';

/** Mirrors the engine's built-in values; a test keeps the two equal. */
export const BUILT_IN_SETTINGS: PortfolioSettings = {
  pageFormat: '16:9',
  layouts: { opener: 'opener', pair: 'pair', wide: 'wide' },
  pairPhotos: 'auto',
  maxPhotosPerWork: 8,
  background: '#FFFFFF',
  showTitle: true,
  showDescription: true,
  showCaption: true,
  textSource: 'auto',
  imageFit: 'contain',
};

export type PlainSettingKey = Exclude<keyof PortfolioSettings, 'layouts'>;

export interface Shown<T> {
  value: T;
  /** True when the version has its own value. */
  own: boolean;
}

export function shownSetting<K extends PlainSettingKey>(
  key: K,
  master: PortfolioSettingsOverride,
  version: PortfolioSettingsOverride,
): Shown<PortfolioSettings[K]> {
  const own = version[key] as PortfolioSettings[K] | undefined;
  if (own !== undefined) return { value: own, own: true };
  const inherited = master[key] as PortfolioSettings[K] | undefined;
  return { value: inherited ?? BUILT_IN_SETTINGS[key], own: false };
}

/** A copy of the version with one setting set, or removed so that it is inherited again. */
export function withSetting(
  version: PortfolioVersion,
  key: PlainSettingKey,
  value: unknown,
): PortfolioVersion {
  const settings: Record<string, unknown> = { ...version.settings };
  if (value === undefined) delete settings[key];
  else settings[key] = value;
  return { ...version, settings: settings as PortfolioSettingsOverride };
}

export function withRoleLayout(
  version: PortfolioVersion,
  role: keyof PortfolioSettings['layouts'],
  layoutId: string | undefined,
): PortfolioVersion {
  const layouts = { ...version.settings.layouts };
  if (layoutId === undefined) delete layouts[role];
  else layouts[role] = layoutId;
  const settings = { ...version.settings, layouts };
  if (Object.keys(layouts).length === 0) delete (settings as PortfolioSettingsOverride).layouts;
  return { ...version, settings };
}

/**
 * The order of the works in a version: its own order, with newer works placed after the work they
 * follow on Master. Without its own order it follows Master.
 */
export function versionOrder(masterOrder: readonly string[], own?: readonly string[]): string[] {
  const master = [...new Set(masterOrder)];
  if (!own) return master;
  const available = new Set(master);
  const result = [...new Set(own)].filter((id) => available.has(id));
  master.forEach((id, index) => {
    if (result.includes(id)) return;
    const before = index > 0 ? result.indexOf(master[index - 1]) : -1;
    result.splice(before + 1, 0, id);
  });
  return result;
}

export function isIncluded(version: PortfolioVersion, workId: string): boolean {
  const listed = version.selection.ids.includes(workId);
  return version.selection.mode === 'follow' ? !listed : listed;
}

export function withWorkIncluded(
  version: PortfolioVersion,
  workId: string,
  include: boolean,
): PortfolioVersion {
  const { mode } = version.selection;
  const ids = version.selection.ids.filter((id) => id !== workId);
  if (include === (mode === 'chosen')) ids.push(workId);
  return { ...version, selection: { mode, ids } };
}

/** Switches between "add new works by itself" and "only these", keeping what is included now. */
export function withFollow(
  version: PortfolioVersion,
  follow: boolean,
  workIds: readonly string[],
): PortfolioVersion {
  const mode = follow ? 'follow' : 'chosen';
  if (mode === version.selection.mode) return version;
  const ids = workIds.filter((id) => isIncluded(version, id) !== follow);
  return { ...version, selection: { mode, ids } };
}

/** The work a slide belongs to, or null for the introduction and project pages. */
export function slideWorkId(slide: PortfolioDeckSlide, workIds: ReadonlySet<string>): string | null {
  if (slide.kind === 'intro' || slide.kind === 'project-opener') return null;
  const id = slide.images[0]?.workId ?? slide.sourceId;
  return workIds.has(id) ? id : null;
}

export function deckImageSrc(src: string): string {
  return src.startsWith('img_') ? imageSrc(src) : src;
}

/** The engine's document with every page but one hidden. */
export function singleSlideDocument(html: string, slideId: string): string {
  const style = `<style>.teka-slide:not([data-slide-id=${JSON.stringify(slideId)}]){display:none!important}body{overflow:hidden}</style>`;
  return html.replace('</head>', () => `${style}</head>`);
}
