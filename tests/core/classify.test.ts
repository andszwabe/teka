import { describe, expect, it } from 'vitest';
import {
  RAW_EXTENSIONS,
  isReadOnlyMasterExtension,
  isWritableMetadataExtension,
  metadataWriteStrategy,
  type MetadataWriteStrategy,
} from '../../src/core/scanner/classify';

describe('metadataWriteStrategy and allowlist classification', () => {
  it('classifies embedded containers, index-only containers, proprietary RAWs, and refused extensions', () => {
    const cases: Array<[string, MetadataWriteStrategy, boolean]> = [
      // Index-only containers (now refused)
      ['.heic', 'refused', false],
      ['.heif', 'refused', false],
      // Embedded containers
      ['.avif', 'embedded', true],
      ['.webp', 'embedded', true],
      ['.tif', 'embedded', true],
      ['.tiff', 'embedded', true],
      ['.jpg', 'embedded', true],
      ['.jpeg', 'embedded', true],
      ['.png', 'embedded', true],
      ['.dng', 'embedded', true],
      // Proprietary RAWs stay strictly refused / read-only
      ['.cr3', 'refused', false],
      ['.nef', 'refused', false],
      ['.arw', 'refused', false],
      // Unknown / non-image extensions
      ['.txt', 'refused', false],
      ['.pdf', 'refused', false],
      ['.csv', 'refused', false],
      ['', 'refused', false],
      ['.unknown', 'refused', false],
    ];

    for (const [ext, expectedStrategy, expectedWritable] of cases) {
      expect(metadataWriteStrategy(ext), ext).toBe(expectedStrategy);
      expect(isWritableMetadataExtension(ext), ext).toBe(expectedWritable);
    }
  });

  it('keeps every proprietary RAW in RAW_EXTENSIONS refused', () => {
    for (const ext of RAW_EXTENSIONS) {
      if (ext === '.dng') {
        expect(metadataWriteStrategy(ext)).toBe('embedded');
        expect(isWritableMetadataExtension(ext)).toBe(true);
      } else {
        expect(metadataWriteStrategy(ext)).toBe('refused');
        expect(isWritableMetadataExtension(ext)).toBe(false);
      }
    }
  });

  it('is case-insensitive across all strategies', () => {
    const variants: Array<[string, MetadataWriteStrategy]> = [
      ['.HEIC', 'refused'],
      ['.Heif', 'refused'],
      ['.AVIF', 'embedded'],
      ['.WebP', 'embedded'],
      ['.TIF', 'embedded'],
      ['.TIFF', 'embedded'],
      ['.JPG', 'embedded'],
      ['.JPEG', 'embedded'],
      ['.PNG', 'embedded'],
      ['.DNG', 'embedded'],
      ['.CR3', 'refused'],
      ['.NEF', 'refused'],
      ['.ARW', 'refused'],
      ['.TXT', 'refused'],
    ];

    for (const [ext, expected] of variants) {
      expect(metadataWriteStrategy(ext), ext).toBe(expected);
      expect(isWritableMetadataExtension(ext), ext).toBe(expected === 'embedded');
    }
  });

  it('verifies isReadOnlyMasterExtension correctly', () => {
    expect(isReadOnlyMasterExtension('.heic')).toBe(true);
    expect(isReadOnlyMasterExtension('.heif')).toBe(true);
    expect(isReadOnlyMasterExtension('.HEIC')).toBe(true);
    expect(isReadOnlyMasterExtension('.Heif')).toBe(true);

    expect(isReadOnlyMasterExtension('.jpg')).toBe(false);
    expect(isReadOnlyMasterExtension('.tif')).toBe(false);
    expect(isReadOnlyMasterExtension('.cr3')).toBe(false);
    expect(isReadOnlyMasterExtension('.avif')).toBe(false);
    expect(isReadOnlyMasterExtension('.webp')).toBe(false);
    expect(isReadOnlyMasterExtension('.txt')).toBe(false);
  });
});
