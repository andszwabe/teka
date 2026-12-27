import { describe, expect, it } from 'vitest';
import * as mediaFormat from '../../src/shared/media-format';
import {
  formatMeasuredRoleLabel,
  formatPixelDimensions,
  formatStackComposition,
  type MediaFormatFileLike,
} from '../../src/shared/media-format';

describe('media-format', () => {
  it('does not export formatMegapixelsCompact', () => {
    expect('formatMegapixelsCompact' in mediaFormat).toBe(false);
  });

  it('formats master pixel dimensions as width × height px', () => {
    expect(formatPixelDimensions(8000, 6000)).toBe('8000 × 6000 px');
    expect(formatPixelDimensions(null, 6000)).toBeNull();
    expect(formatPixelDimensions(0, 6000)).toBeNull();
  });

  it('formats stack composition and roles with resolution and never outputs MP', () => {
    const samples: MediaFormatFileLike[][] = [
      [{ imageRole: 'master', pixelWidth: 8000, pixelHeight: 6000 }],
      [{ imageRole: 'master', pixelWidth: 12000, pixelHeight: 8000 }],
      [{ imageRole: 'master', pixelWidth: 2000, pixelHeight: 1500 }],
      [{ imageRole: 'master', pixelWidth: 800, pixelHeight: 600 }],
      [{ imageRole: 'master', pixelWidth: null, pixelHeight: null }],
      [
        { imageRole: 'master', pixelWidth: 8000, pixelHeight: 6000 },
        { imageRole: 'web', pixelWidth: 4000, pixelHeight: 3000 },
      ],
      [
        { imageRole: 'master', pixelWidth: 8000, pixelHeight: 6000 },
        { imageRole: 'web', pixelWidth: 4000, pixelHeight: 3000 },
        { imageRole: 'raw' },
      ],
      [{ imageRole: 'raw' }, { imageRole: 'sidecar' }, { imageRole: 'other' }],
    ];

    expect(formatStackComposition(samples[0])).toBe('8000 × 6000 px');
    expect(formatStackComposition(samples[5])).toBe('2 files · 8000 × 6000 px + 4000 px');
    expect(formatStackComposition(samples[6])).toBe(
      '3 files · 8000 × 6000 px + 4000 px + Uncompressed Raw',
    );
    expect(formatStackComposition(samples[4])).toBeNull();

    for (const files of samples) {
      const composition = formatStackComposition(files);
      if (composition !== null) {
        expect(composition).not.toContain('MP');
      }
      for (const file of files) {
        const dims = formatPixelDimensions(file.pixelWidth, file.pixelHeight);
        if (dims !== null) {
          expect(dims).not.toContain('MP');
        }
        expect(formatMeasuredRoleLabel(file)).not.toContain('MP');
      }
    }
  });
});
