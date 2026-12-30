import type { PageFormat, TextTier } from '../portfolio/types';

const SHORT_HEX_RE = /^#([0-9a-fA-F]{3})$/;
const FULL_HEX_RE = /^#([0-9a-fA-F]{6})$/;

const MIN_WCAG_AA_CONTRAST = 4.5;

const TIER_BODY_PX: Readonly<Record<TextTier, number>> = {
  none: 14,
  S: 14,
  M: 14,
  L: 14,
  XL: 14,
};

/** Normalizes `#RGB` or `#RRGGBB` to uppercase `#RRGGBB`; returns `null` if invalid. */
export function normalizeHexColor(hex: string): string | null {
  if (typeof hex !== 'string') return null;
  const trimmed = hex.trim();
  const shortMatch = SHORT_HEX_RE.exec(trimmed);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].toUpperCase();
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  const fullMatch = FULL_HEX_RE.exec(trimmed);
  if (fullMatch) {
    return `#${fullMatch[1].toUpperCase()}`;
  }
  return null;
}

function hexToRgb(hex: string): [number, number, number] {
  const normalized = normalizeHexColor(hex);
  if (!normalized) {
    throw new Error(`Invalid hex colour: ${hex}`);
  }
  const r = Number.parseInt(normalized.slice(1, 3), 16);
  const g = Number.parseInt(normalized.slice(3, 5), 16);
  const b = Number.parseInt(normalized.slice(5, 7), 16);
  return [r, g, b];
}

function linearizeChannel(channel255: number): number {
  const c = channel255 / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2.1 relative luminance for a hex colour (`0` black to `1` white). */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return (
    0.2126 * linearizeChannel(r) +
    0.7152 * linearizeChannel(g) +
    0.0722 * linearizeChannel(b)
  );
}

/** WCAG 2.1 contrast ratio between two hex colours (`1` to `21`). */
export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Picks `#111111` or `#FFFFFF`, whichever contrasts more with `background`.
 * Falls back to `#000000` if neither reaches the WCAG 4.5:1 threshold.
 */
export function computeAutoForeground(background: string): '#111111' | '#FFFFFF' | '#000000' {
  const bg = normalizeHexColor(background) ?? '#FFFFFF';
  const darkContrast = contrastRatio(bg, '#111111');
  const lightContrast = contrastRatio(bg, '#FFFFFF');
  const best = darkContrast >= lightContrast ? '#111111' : '#FFFFFF';
  const bestRatio = Math.max(darkContrast, lightContrast);
  return bestRatio >= MIN_WCAG_AA_CONTRAST ? best : '#000000';
}

function mixHex(hexA: string, hexB: string, weightB: number): string {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const t = Math.min(1, Math.max(0, weightB));
  const toByte = (v: number): string => Math.round(v).toString(16).padStart(2, '0').toUpperCase();
  const r = r1 + (r2 - r1) * t;
  const g = g1 + (g2 - g1) * t;
  const b = b1 + (b2 - b1) * t;
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

/**
 * Computes a quiet secondary text colour blended toward the background while maintaining
 * at least 4.5:1 contrast whenever `foreground` itself reaches 4.5:1.
 */
export function computeMutedForeground(background: string, foreground: string): string {
  const bg = normalizeHexColor(background) ?? '#FFFFFF';
  const fg = normalizeHexColor(foreground) ?? computeAutoForeground(bg);
  if (contrastRatio(bg, fg) < MIN_WCAG_AA_CONTRAST) return fg;

  const candidates = [0.35, 0.25, 0.15];
  for (const weightBg of candidates) {
    const blended = mixHex(fg, bg, weightBg);
    if (contrastRatio(bg, blended) >= MIN_WCAG_AA_CONTRAST) {
      return blended;
    }
  }
  return fg;
}

/**
 * Resolves body text size in CSS pixels. Every tier is `14px` (`13px` on A4), lowered by `2px`
 * per fit-check step down to a `12px` floor. Intro pages start at `13px` and step by `1px`
 * down to `11px`.
 */
export function resolveBodyFontSizePx(
  tier: TextTier,
  fontSizeStep = 0,
  options: { format?: PageFormat; intro?: boolean } = {},
): number {
  const steps = Number.isFinite(fontSizeStep) && fontSizeStep > 0 ? Math.floor(fontSizeStep) : 0;
  if (options.intro) return Math.max(11, 13 - steps);
  const base = (TIER_BODY_PX[tier] ?? 14) - (options.format === 'a4-landscape' ? 1 : 0);
  return Math.max(12, base - steps * 2);
}
