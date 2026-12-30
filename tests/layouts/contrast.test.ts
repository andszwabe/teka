import { describe, expect, it } from 'vitest';
import {
  computeAutoForeground,
  computeMutedForeground,
  contrastRatio,
  normalizeHexColor,
  relativeLuminance,
  resolveBodyFontSizePx,
} from '../../src/core/layouts';

describe('Layouts contrast and typography helpers', () => {
  it('normalizes 3-digit and 6-digit hex colours and rejects invalid input', () => {
    expect(normalizeHexColor('#fff')).toBe('#FFFFFF');
    expect(normalizeHexColor('#1a2b3c')).toBe('#1A2B3C');
    expect(normalizeHexColor(' #d9d9d9 ')).toBe('#D9D9D9');
    expect(normalizeHexColor('rgb(0,0,0)')).toBeNull();
    expect(normalizeHexColor('#12345')).toBeNull();
    expect(normalizeHexColor('')).toBeNull();
  });

  it('computes WCAG relative luminance and contrast ratio accurately', () => {
    expect(relativeLuminance('#000000')).toBeCloseTo(0, 6);
    expect(relativeLuminance('#FFFFFF')).toBeCloseTo(1, 6);
    expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 2);
    expect(contrastRatio('#111111', '#FFFFFF')).toBeGreaterThan(18);
  });

  it('selects #111111 or #FFFFFF for standard swatches and #000000 when neither reaches 4.5:1', () => {
    expect(computeAutoForeground('#FFFFFF')).toBe('#111111');
    expect(computeAutoForeground('#F7F6F3')).toBe('#111111');
    expect(computeAutoForeground('#D9D9D9')).toBe('#111111');
    expect(computeAutoForeground('#111111')).toBe('#FFFFFF');
    expect(computeAutoForeground('#000000')).toBe('#FFFFFF');
    expect(computeAutoForeground('#222')).toBe('#FFFFFF');

    // Mid-grey where neither #111111 nor #FFFFFF achieves 4.5:1 contrast.
    expect(contrastRatio('#7A7A7A', '#111111')).toBeLessThan(4.5);
    expect(contrastRatio('#7A7A7A', '#FFFFFF')).toBeLessThan(4.5);
    expect(computeAutoForeground('#7A7A7A')).toBe('#000000');
  });

  it('keeps muted foreground at or above 4.5:1 whenever primary foreground reaches 4.5:1', () => {
    for (const bg of ['#FFFFFF', '#F7F6F3', '#D9D9D9', '#111111', '#1D2B36']) {
      const fg = computeAutoForeground(bg);
      const muted = computeMutedForeground(bg, fg);
      expect(contrastRatio(bg, muted)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('maps text tiers to 18/16/14px and applies fit-check fontSizeStep with 12px floor', () => {
    expect(resolveBodyFontSizePx('S')).toBe(18);
    expect(resolveBodyFontSizePx('M')).toBe(16);
    expect(resolveBodyFontSizePx('L')).toBe(14);
    expect(resolveBodyFontSizePx('XL')).toBe(14);
    expect(resolveBodyFontSizePx('none')).toBe(14);

    expect(resolveBodyFontSizePx('S', 1)).toBe(16);
    expect(resolveBodyFontSizePx('M', 1)).toBe(14);
    expect(resolveBodyFontSizePx('L', 1)).toBe(12);
    expect(resolveBodyFontSizePx('L', 5)).toBe(12);
  });
});
