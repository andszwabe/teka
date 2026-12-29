/**
 * Light or dark. Kept with the app settings, so it follows the person and survives a restart. The
 * stored value is untrusted: anything unknown loads as `light`.
 */
import type { AppSettings } from './types';

export type Theme = 'light' | 'dark';

export const THEME_DEFAULT: Theme = 'light';

export function normalizeTheme(value: unknown): Theme {
  return value === 'dark' ? 'dark' : THEME_DEFAULT;
}

/** The narrow slice of `window.teka` the theme needs; a parameter, so tests can use a stub. */
export interface ThemeBridge {
  getAppSettings(): Promise<AppSettings>;
  saveAppSettings(settings: AppSettings): Promise<AppSettings>;
}

/** Startup path: read before the first paint, so a dark window never flashes light. */
export async function loadTheme(bridge: Pick<ThemeBridge, 'getAppSettings'>): Promise<Theme> {
  return normalizeTheme((await bridge.getAppSettings())?.theme);
}

/** Reads the newest settings first, so the write cannot undo another preference. */
export async function saveTheme(theme: Theme, bridge: ThemeBridge): Promise<AppSettings> {
  const latest = await bridge.getAppSettings();
  return bridge.saveAppSettings({ ...latest, theme });
}
