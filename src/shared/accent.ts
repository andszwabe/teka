/**
 * The vault's accent colour: the TEKA name, large titles, main buttons and progress bars. Everything
 * else stays monochrome. Only the chosen colour is stored; the shade for each theme is derived here.
 * `null` is the default black-and-white look.
 */
import type { Theme } from './theme';

export const ACCENT_PRESETS: ReadonlyArray<{ name: string; value: string }> = [
  { name: 'Red', value: '#c0392b' },
  { name: 'Orange', value: '#d35400' },
  { name: 'Ochre', value: '#b7860b' },
  { name: 'Green', value: '#2e7d4f' },
  { name: 'Teal', value: '#0f7c86' },
  { name: 'Blue', value: '#2456c8' },
  { name: 'Violet', value: '#6b46b8' },
  { name: 'Rose', value: '#b83a6b' },
];

/** WCAG AA for ordinary text, so the small label of a button is readable too. */
export const ACCENT_MIN_CONTRAST = 4.5;

/** WCAG AA for large text: portfolio slide titles, including the photo-only name caption. */
export const TITLE_MIN_CONTRAST = 3;

/** The surface in `tokens.css` that leaves a colour the least contrast: hovered rows. */
export const ACCENT_WORST_SURFACE: Readonly<Record<Theme, string>> = {
  light: '#ececec',
  dark: '#2f2f2f',
};

const ON_ACCENT = ['#ffffff', '#111111'] as const;

/** `#rrggbb` in lower case, or null for anything else. */
export function normalizeAccent(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(clean) ? clean : null;
}

type Rgb = readonly [number, number, number];

const toRgb = (hex: string): Rgb => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

const toHex = (rgb: Rgb): string =>
  `#${rgb.map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;

function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

export interface AccentShade {
  /** The accent as used in this theme: for text, button fills and progress bars. */
  color: string;
  /** Text on top of `color`. */
  onColor: string;
}

/** Mixes `accent` towards black (0) or white (255) just as far as `against` needs. */
function readableShade(
  accent: string,
  against: string,
  to: 0 | 255,
  minContrast: number = ACCENT_MIN_CONTRAST,
): string {
  const from = toRgb(accent);
  let color = accent;
  for (let step = 1; step <= 100; step += 1) {
    if (contrastRatio(color, against) >= minContrast) break;
    const [r, g, b] = from.map((channel) => channel + ((to - channel) * step) / 100);
    color = toHex([r, g, b]);
  }
  return color;
}

/** The accent as text on a page of any colour (`#rrggbb`). */
export function accentOnBackground(
  accent: string,
  background: string,
  minContrast: number = ACCENT_MIN_CONTRAST,
): string {
  const to = contrastRatio(background, '#ffffff') > contrastRatio(background, '#000000') ? 255 : 0;
  return readableShade(accent, background, to, minContrast);
}

/** A portfolio's `accent` setting: follow TEKA's colour, no colour, or its own `#rrggbb`. */
export const PORTFOLIO_ACCENT_TEKA = 'teka';
export const PORTFOLIO_ACCENT_NONE = 'none';

/** The colour a portfolio uses, or null for none. `tekaAccent` is the vault's saved colour. */
export function resolvePortfolioAccent(setting: string, tekaAccent: string | null): string | null {
  return normalizeAccent(setting === PORTFOLIO_ACCENT_TEKA ? tekaAccent : setting);
}

/**
 * The colour, darkened (light theme) or lightened (dark theme) just as far as it takes to be readable.
 */
export function accentShade(accent: string, theme: Theme): AccentShade {
  const color = readableShade(accent, ACCENT_WORST_SURFACE[theme], theme === 'dark' ? 255 : 0);
  const [white, black] = ON_ACCENT;
  const onColor = contrastRatio(color, white) >= contrastRatio(color, black) ? white : black;
  return { color, onColor };
}

export const ACCENT_CSS_VARIABLES = ['--brand-text', '--accent-bg', '--accent-fg'] as const;

/** The part of an element's style that is needed; a parameter, so tests can use a stub. */
export interface AccentTarget {
  style?: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
}

export function applyAccent(target: AccentTarget, accent: string | null, theme: Theme): void {
  const variables = accentCssVariables(accent, theme);
  for (const name of ACCENT_CSS_VARIABLES) {
    const value = variables[name];
    if (value) target.style?.setProperty(name, value);
    else target.style?.removeProperty(name);
  }
}

/** What to set over the monochrome defaults in `tokens.css`; empty for the default look. */
export function accentCssVariables(
  accent: string | null,
  theme: Theme,
): Partial<Record<(typeof ACCENT_CSS_VARIABLES)[number], string>> {
  const chosen = normalizeAccent(accent);
  if (!chosen) return {};
  const { color, onColor } = accentShade(chosen, theme);
  return { '--brand-text': color, '--accent-bg': color, '--accent-fg': onColor };
}
