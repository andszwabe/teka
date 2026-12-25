/**
 * D-145: the interface scale changes how big the app's own text and controls are. It is
 * deliberately separate from grid zoom (`gridColumns`), which changes how many pictures fit.
 *
 * Stored as an app-level preference, so it follows the person rather than the archive. The
 * stored value is untrusted: absent, junk or out of range all load as `1` — never throw.
 */
import type { AppSettings } from './types';

export const INTERFACE_SCALE_MIN = 0.8;
export const INTERFACE_SCALE_MAX = 1.4;
export const INTERFACE_SCALE_STEP = 0.1;
export const INTERFACE_SCALE_DEFAULT = 1;

/** The seven offered stops, from 80% to 140%. */
export const INTERFACE_SCALE_STOPS: readonly number[] = [
  0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4,
];

export function isInterfaceScale(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= INTERFACE_SCALE_MIN &&
    value <= INTERFACE_SCALE_MAX
  );
}

export function normalizeInterfaceScale(value: unknown): number {
  if (!isInterfaceScale(value)) return INTERFACE_SCALE_DEFAULT;
  // Snap to the 0.1 stop and keep floating point noise out of the saved value.
  return Math.round(Math.round(value / INTERFACE_SCALE_STEP) * INTERFACE_SCALE_STEP * 10) / 10;
}

export function formatInterfaceScale(value: unknown): string {
  return `${Math.round(normalizeInterfaceScale(value) * 100)}%`;
}

/**
 * The narrow slice of `window.teka` the interface scale needs. Keeping it a parameter (rather
 * than reaching for the global) lets tests drive the renderer's call path through a stub.
 */
export interface InterfaceScaleBridge {
  getAppSettings(): Promise<AppSettings>;
  saveAppSettings(settings: AppSettings): Promise<AppSettings>;
  setInterfaceScale(factor: number): void;
}

/**
 * Startup path: read the stored AppSettings, then apply the scale through the preload before the
 * React tree paints. Called once from `main.tsx`; the App component must not apply it again, or a
 * reload would zoom twice.
 */
export async function loadAndApplyInterfaceScale(
  bridge: InterfaceScaleBridge,
): Promise<number> {
  const settings = await bridge.getAppSettings();
  const factor = normalizeInterfaceScale(settings?.interfaceScale);
  bridge.setInterfaceScale(factor);
  return factor;
}

/**
 * A user choice: apply immediately (no Save needed to see it) and persist through the existing
 * `saveAppSettings` path so it survives a restart. The newest stored settings are read first so
 * the write cannot clobber an unrelated preference changed elsewhere.
 */
export async function changeInterfaceScale(
  next: unknown,
  bridge: InterfaceScaleBridge,
): Promise<AppSettings> {
  const factor = normalizeInterfaceScale(next);
  bridge.setInterfaceScale(factor);
  const latest = await bridge.getAppSettings();
  return bridge.saveAppSettings({ ...latest, interfaceScale: factor });
}
