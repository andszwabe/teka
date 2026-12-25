import { describe, expect, it } from 'vitest';
import {
  MAX_FILENAME_CHARS,
  buildArtworkFilename,
  buildRenamedFileName,
  normalizeImageVariantForFilename,
} from '../../src/core/naming/engine';
import {
  ARTWORK_VARIANT_RE,
  ARTWORK_VIEW_VARIANT_RE,
  extractBaseStemNfc,
  looksLikeArtworkName,
  looksLikeExhibitionViewName,
  parseWorkInfoFromPath,
} from '../../src/core/naming/patterns';

describe('GAP-10: imageVariant naming, deduplication, and regex parsing', () => {
  const baseWork = {
    title: 'Nocne',
    year: '2026',
    heightCm: 40,
    widthCm: 30,
    depthCm: null,
  };

  it('normalizes and deduplicates imageVariant against shotVariant and tier tokens', () => {
    expect(normalizeImageVariantForFilename('No Background', 'wall')).toBe('no-background');
    expect(normalizeImageVariantForFilename('  Żółć / Print 2 ', 'crop')).toBe('zolc-print-2');
    expect(normalizeImageVariantForFilename('Crop', 'crop')).toBe('');
    expect(normalizeImageVariantForFilename('wall', 'WALL')).toBe('');
    expect(normalizeImageVariantForFilename('master', 'wall')).toBe('');
    expect(normalizeImageVariantForFilename('Web', 'wall')).toBe('');
    expect(normalizeImageVariantForFilename('   ', 'wall')).toBe('');
    expect(normalizeImageVariantForFilename(null, 'wall')).toBe('');
  });

  it('builds archive filenames with deduplicated imageVariant and supports {imageVariant} templates', () => {
    expect(
      buildArtworkFilename({
        ...baseWork,
        tier: 'master',
        variant: 'wall',
        imageVariant: 'No Background',
        extension: '.tif',
      }),
    ).toBe('nocne_40x30cm_master_wall_no-background.tif');

    expect(
      buildArtworkFilename({
        ...baseWork,
        tier: 'web',
        variant: 'wall',
        imageVariant: 'No Background',
        sequence: 2,
        extension: '.jpg',
      }),
    ).toBe('nocne_40x30cm_web_wall_no-background_02.jpg');

    // Matches shotVariant -> omitted rather than `_crop_crop`
    expect(
      buildArtworkFilename({
        ...baseWork,
        tier: 'web',
        variant: 'crop',
        imageVariant: 'Crop',
        extension: '.jpg',
      }),
    ).toBe('nocne_40x30cm_web_crop.jpg');

    // Matches tier token -> omitted
    expect(
      buildArtworkFilename({
        ...baseWork,
        tier: 'master',
        variant: 'wall',
        imageVariant: 'master',
        extension: '.tif',
      }),
    ).toBe('nocne_40x30cm_master_wall.tif');

    expect(
      buildArtworkFilename({
        ...baseWork,
        tier: 'web',
        variant: 'detail',
        imageVariant: 'Warm Grade',
        sequence: 1,
        extension: '.jpg',
        template: '{title}_{dims}_{tier}_{variant}_{imageVariant}_{seq}',
      }),
    ).toBe('nocne_40x30cm_web_detail_warm-grade_01.jpg');
  });

  it('preserves _dims, _tier, _variant, _imageVariant, and _01 vs _02 when clamping >100-char filenames', () => {
    const longWork = {
      title: 'Bardzo Dlugi Tytul Obrazu Ktory Przekracza Limit Znakow Na Dysku',
      year: '2026',
      heightCm: 100,
      widthCm: 120,
      depthCm: null,
    };

    const name01 = buildArtworkFilename({
      ...longWork,
      tier: 'web',
      variant: 'wall',
      imageVariant: 'wall-removed-warm-grade-edition-a',
      sequence: 1,
      extension: '.jpg',
    });
    const name02 = buildArtworkFilename({
      ...longWork,
      tier: 'web',
      variant: 'wall',
      imageVariant: 'wall-removed-warm-grade-edition-a',
      sequence: 2,
      extension: '.jpg',
    });

    expect(name01.length).toBeLessThanOrEqual(MAX_FILENAME_CHARS);
    expect(name02.length).toBeLessThanOrEqual(MAX_FILENAME_CHARS);
    expect(name01).not.toBe(name02);
    expect(name01).toContain('_100x120cm_web_wall_');
    expect(name01).toMatch(/_01\.jpg$/);
    expect(name02).toMatch(/_02\.jpg$/);

    const { baseStemNfc } = extractBaseStemNfc(name02);
    const parsed = parseWorkInfoFromPath(baseStemNfc, '');
    expect(parsed.dimensionsRaw).toBe('100 × 120 cm');
    expect(parsed.shotVariant).toBe('wall');
    expect(parsed.imageVariant).toBeTruthy();
  });

  it('preserves tier insertion in buildRenamedFileName for _<shotVariant>_<imageVariant>[_NN]', () => {
    expect(
      buildRenamedFileName(
        'stary-obraz_40x30cm_master_wall_no-background_01.tif',
        'nowy-tytul_40x30cm_wall_no-background_01',
      ),
    ).toBe('nowy-tytul_40x30cm_master_wall_no-background_01.tif');

    expect(
      buildRenamedFileName(
        'stary-obraz_40x30cm_web_view_cutout.jpg',
        'nowy-tytul_40x30cm_view_cutout',
      ),
    ).toBe('nowy-tytul_40x30cm_web_view_cutout.jpg');
  });

  it('parses all 6 canonical shotVariants plus optional imageVariant without misclassifying exhibition views or reserved tokens', () => {
    const cases: Array<{
      file: string;
      shotVariant: string | null;
      imageVariant: string | null;
    }> = [
      { file: 'work_40x30cm_master_crop.tif', shotVariant: 'crop', imageVariant: null },
      { file: 'work_40x30cm_web_wall_no-background.jpg', shotVariant: 'wall', imageVariant: 'no-background' },
      { file: 'work_40x30cm_web_wall_crop-square_02.jpg', shotVariant: 'wall', imageVariant: 'crop-square' },
      { file: 'work_40x30cm_web_view_cutout_01.jpg', shotVariant: 'view', imageVariant: 'cutout' },
      { file: 'work_40x30cm_master_detail_macro.tif', shotVariant: 'detail', imageVariant: 'macro' },
      { file: 'work_40x30cm_web_angle_left-side_03.jpg', shotVariant: 'angle', imageVariant: 'left-side' },
      { file: 'work_40x30cm_web_verso_stamp.jpg', shotVariant: 'verso', imageVariant: 'stamp' },
      { file: 'work_40x30cm_crop_01.jpg', shotVariant: 'crop', imageVariant: null },
    ];

    for (const c of cases) {
      const { baseStemNfc } = extractBaseStemNfc(c.file);
      const parsed = parseWorkInfoFromPath(baseStemNfc, '');
      expect(parsed.shotVariant).toBe(c.shotVariant);
      expect(parsed.imageVariant).toBe(c.imageVariant);
    }

    // Negative guards on ARTWORK_VARIANT_RE and ARTWORK_VIEW_VARIANT_RE
    expect(ARTWORK_VARIANT_RE.test('wall_40x30cm')).toBe(false);
    expect(ARTWORK_VARIANT_RE.test('wall_master')).toBe(false);
    const cropWallParsed = parseWorkInfoFromPath('work_40x30cm_crop_wall', '');
    expect(cropWallParsed.shotVariant).toBe('wall');
    expect(cropWallParsed.imageVariant).toBeNull();
    expect(ARTWORK_VARIANT_RE.test('26_soft-horizon_view_01')).toBe(false);
    expect(ARTWORK_VIEW_VARIANT_RE.test('26_soft-horizon_view_01')).toBe(true);

    const seqOnly = parseWorkInfoFromPath(extractBaseStemNfc('work_40x30cm_web_crop_01.jpg').baseStemNfc, '');
    expect(seqOnly.shotVariant).toBe('crop');
    expect(seqOnly.imageVariant).toBeNull();

    // Classification safety: `26_soft-horizon_view_01` stays an exhibition view, never an artwork
    expect(looksLikeArtworkName('26_soft-horizon_view_01', '26_repassage_soft-horizon')).toBe(false);
    expect(looksLikeExhibitionViewName('26_soft-horizon_view_01', '26_repassage_soft-horizon')).toBe(true);
    expect(looksLikeArtworkName('work_40x30cm_wall_no-background', 'work_40x30cm')).toBe(true);
  });
});
