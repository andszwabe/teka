import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { planShotVariantAdd, planShotVariantRename } from '../../src/core/artworks/shot-filename-sync';

/**
 * A variant lives in two places at once: the XMP block and the file name. `Save Metadata` writes only the former, so
 * this plan is what keeps the folder honest afterwards. It is pure: the caller supplies the file list, and a plan with
 * any conflict carries no renames at all.
 */
describe('Shot variant rename planning', () => {
  const folder = '/archive/2026/nocne-2026_40x30cm';
  const masterDir = path.join(folder, 'nocne-2026_40x30cm_master');

  function shot(filePaths: readonly string[], overrides: Partial<Parameters<typeof planShotVariantRename>[0]> = {}) {
    return planShotVariantRename({
      folderPath: folder,
      filePaths,
      title: 'Nocne 2026',
      year: '2026',
      heightCm: 40,
      widthCm: 30,
      fromVariant: 'crop',
      toVariant: 'wall',
      ...overrides,
    });
  }

  it('renames every shot of the artwork crop → wall, keeping tier, folder, extension and sequence', () => {
    const plan = shot([
      path.join(folder, 'nocne-2026_40x30cm_master_crop.jpg'),
      path.join(folder, 'nocne-2026_40x30cm_web_crop.jpg'),
      path.join(masterDir, 'nocne-2026_40x30cm_master_crop.tif'),
      path.join(masterDir, 'nocne-2026_40x30cm_master_crop_02.tif'),
    ]);

    expect(plan.conflicts).toEqual([]);
    expect(plan.untouched).toEqual([]);
    expect(plan.fileRenames.map((rename) => path.basename(rename.to)).sort()).toEqual([
      'nocne-2026_40x30cm_master_wall.jpg',
      'nocne-2026_40x30cm_master_wall.tif',
      'nocne-2026_40x30cm_master_wall_02.tif',
      'nocne-2026_40x30cm_web_wall.jpg',
    ]);
    // Only the variant segment moves: the master file stays in the master folder, the web file stays flat.
    const masterFile = plan.fileRenames.find((rename) => rename.to.endsWith('_master_wall_02.tif'))!;
    expect(path.dirname(masterFile.to)).toBe(masterDir);
  });

  it('leaves another artwork’s file and a stray note untouched', () => {
    const foreign = path.join(folder, 'inny-obraz_30x20cm_master_crop.jpg');
    const note = path.join(folder, 'notes.txt');
    const plan = shot([
      path.join(folder, 'nocne-2026_40x30cm_master_crop.jpg'),
      path.join(folder, 'nocne-2026_40x30cm_web_crop.jpg'),
      foreign,
      note,
    ]);

    expect(plan.conflicts).toEqual([]);
    expect(plan.fileRenames).toHaveLength(2);
    expect(plan.untouched.sort()).toEqual([foreign, note].sort());
  });

  it('never overwrites an existing target and escalates to the next free sequence', () => {
    const taken = path.join(folder, 'nocne-2026_40x30cm_master_wall.jpg');
    const plan = shot([
      path.join(folder, 'nocne-2026_40x30cm_master_crop.jpg'),
      path.join(folder, 'nocne-2026_40x30cm_web_crop.jpg'),
      taken,
    ]);

    expect(plan.conflicts).toEqual([]);
    expect(plan.fileRenames.map((rename) => path.basename(rename.to)).sort()).toEqual([
      'nocne-2026_40x30cm_master_wall_02.jpg',
      'nocne-2026_40x30cm_web_wall.jpg',
    ]);
    // The occupied name is never listed as a target.
    expect(plan.fileRenames.some((rename) => rename.to === taken)).toBe(false);
  });

  it('removes the variant segment when the new variant is empty', () => {
    const verso = path.join(folder, 'nocne-2026_40x30cm_master_verso.jpg');
    const plan = shot(
      [
        path.join(folder, 'nocne-2026_40x30cm_master_crop.jpg'),
        path.join(folder, 'nocne-2026_40x30cm_web_crop.jpg'),
        path.join(masterDir, 'nocne-2026_40x30cm_master_crop_02.tif'),
        verso,
      ],
      { toVariant: null },
    );

    expect(plan.conflicts).toEqual([]);
    expect(plan.fileRenames.map((rename) => path.basename(rename.to)).sort()).toEqual([
      'nocne-2026_40x30cm_master.jpg',
      'nocne-2026_40x30cm_master_02.tif',
      'nocne-2026_40x30cm_web.jpg',
    ]);
    expect(plan.untouched).toEqual([verso]);
  });

  it('leaves files that carry no variant alone when the old variant is empty', () => {
    const plain = path.join(folder, 'nocne-2026_40x30cm_master.jpg');
    const plan = shot(
      [plain, path.join(folder, 'nocne-2026_40x30cm_web_crop.jpg')],
      { fromVariant: '', toVariant: 'wall' },
    );

    expect(plan.conflicts).toEqual([]);
    expect(plan.fileRenames).toEqual([]);
    expect(plan.untouched.sort()).toEqual([plain, path.join(folder, 'nocne-2026_40x30cm_web_crop.jpg')].sort());
  });

  it('detects collisions case-insensitively, so APFS cannot lose a file', () => {
    const upper = path.join(folder, 'nocne-2026_40x30cm_master_WALL.jpg');
    const plan = shot([path.join(folder, 'nocne-2026_40x30cm_master_crop.jpg'), upper]);

    expect(plan.conflicts).toEqual([]);
    expect(plan.fileRenames.map((rename) => path.basename(rename.to))).toEqual([
      'nocne-2026_40x30cm_master_wall_02.jpg',
    ]);
    expect(plan.untouched).toEqual([upper]);
  });

  it('refuses contradictory variants instead of guessing', () => {
    const files = [path.join(folder, 'nocne-2026_40x30cm_master_crop.jpg')];

    const same = shot(files, { fromVariant: 'Crop', toVariant: 'crop' });
    expect(same.fileRenames).toEqual([]);
    expect(same.conflicts.join('\n')).toMatch(/would not change/);

    const bothEmpty = shot(files, { fromVariant: '', toVariant: null });
    expect(bothEmpty.fileRenames).toEqual([]);
    expect(bothEmpty.conflicts.join('\n')).toMatch(/no variant to add or remove/);
  });

  it('refuses a file list that points outside the artwork folder', () => {
    const plan = shot([
      path.join(folder, 'nocne-2026_40x30cm_master_crop.jpg'),
      '/archive/2026/inny-obraz_30x20cm/inny-obraz_30x20cm_master_crop.jpg',
    ]);

    expect(plan.conflicts.length).toBeGreaterThan(0);
    expect(plan.conflicts.join('\n')).toMatch(/outside the artwork folder/);
    expect(plan.fileRenames).toEqual([]);
  });

  it('produces the same plan whatever order the files arrive in', () => {
    const files = [
      path.join(folder, 'nocne-2026_40x30cm_master_crop.jpg'),
      path.join(folder, 'nocne-2026_40x30cm_web_crop.jpg'),
      path.join(masterDir, 'nocne-2026_40x30cm_master_crop_02.tif'),
    ];

    expect(shot([...files].reverse())).toEqual(shot(files));
  });

  it('adds, changes, and clears imageVariant alongside shotVariant across master, web, and sidecars while leaving raw and camera originals untouched', () => {
    const rawFile = path.join(folder, 'nocne-2026_40x30cm_raw_crop.CR3');
    const cameraOriginal = path.join(folder, 'IMG_1234.CR3');

    // Add imageVariant while keeping shotVariant
    const added = shot(
      [
        path.join(folder, 'nocne-2026_40x30cm_master_crop.jpg'),
        path.join(folder, 'nocne-2026_40x30cm_web_crop.jpg'),
        path.join(folder, 'nocne-2026_40x30cm_master_crop.xmp'),
        path.join(folder, 'nocne-2026_40x30cm_master_crop.CR3.xmp'),
        path.join(folder, 'nocne-2026_40x30cm_master_crop_01.CR3.xmp'),
        path.join(masterDir, 'nocne-2026_40x30cm_master_crop_02.tif'),
        rawFile,
        cameraOriginal,
      ],
      { fromVariant: 'crop', fromImageVariant: null, toVariant: 'crop', toImageVariant: 'cutout' },
    );

    expect(added.conflicts).toEqual([]);
    expect(added.fileRenames.map((rename) => path.basename(rename.to)).sort()).toEqual([
      'nocne-2026_40x30cm_master_crop_cutout.CR3.xmp',
      'nocne-2026_40x30cm_master_crop_cutout.jpg',
      'nocne-2026_40x30cm_master_crop_cutout.xmp',
      'nocne-2026_40x30cm_master_crop_cutout_01.CR3.xmp',
      'nocne-2026_40x30cm_master_crop_cutout_02.tif',
      'nocne-2026_40x30cm_web_crop_cutout.jpg',
    ]);
    expect(added.untouched.sort()).toEqual([cameraOriginal, rawFile].sort());

    // Change both shotVariant and imageVariant
    const changed = shot(
      [
        path.join(folder, 'nocne-2026_40x30cm_master_crop_cutout.jpg'),
        path.join(folder, 'nocne-2026_40x30cm_web_crop_cutout.jpg'),
        path.join(folder, 'nocne-2026_40x30cm_master_crop_cutout.xmp'),
        path.join(folder, 'nocne-2026_40x30cm_master_crop_cutout.CR3.xmp'),
        path.join(folder, 'nocne-2026_40x30cm_master_crop_cutout_01.CR3.xmp'),
        rawFile,
        cameraOriginal,
      ],
      { fromVariant: 'crop', fromImageVariant: 'cutout', toVariant: 'wall', toImageVariant: 'framed' },
    );

    expect(changed.conflicts).toEqual([]);
    expect(changed.fileRenames.map((rename) => path.basename(rename.to)).sort()).toEqual([
      'nocne-2026_40x30cm_master_wall_framed.CR3.xmp',
      'nocne-2026_40x30cm_master_wall_framed.jpg',
      'nocne-2026_40x30cm_master_wall_framed.xmp',
      'nocne-2026_40x30cm_master_wall_framed_01.CR3.xmp',
      'nocne-2026_40x30cm_web_wall_framed.jpg',
    ]);
    expect(changed.untouched.sort()).toEqual([cameraOriginal, rawFile].sort());

    // Clear imageVariant while keeping shotVariant
    const cleared = shot(
      [
        path.join(folder, 'nocne-2026_40x30cm_master_wall_framed.jpg'),
        path.join(folder, 'nocne-2026_40x30cm_web_wall_framed.jpg'),
        path.join(folder, 'nocne-2026_40x30cm_master_wall_framed.xmp'),
        path.join(folder, 'nocne-2026_40x30cm_master_wall_framed.CR3.xmp'),
        path.join(folder, 'nocne-2026_40x30cm_master_wall_framed_01.CR3.xmp'),
        rawFile,
        cameraOriginal,
      ],
      { fromVariant: 'wall', fromImageVariant: 'framed', toVariant: 'wall', toImageVariant: null },
    );

    expect(cleared.conflicts).toEqual([]);
    expect(cleared.fileRenames.map((rename) => path.basename(rename.to)).sort()).toEqual([
      'nocne-2026_40x30cm_master_wall.CR3.xmp',
      'nocne-2026_40x30cm_master_wall.jpg',
      'nocne-2026_40x30cm_master_wall.xmp',
      'nocne-2026_40x30cm_master_wall_01.CR3.xmp',
      'nocne-2026_40x30cm_web_wall.jpg',
    ]);
    expect(cleared.untouched.sort()).toEqual([cameraOriginal, rawFile].sort());
  });

  it('deduplicates imageVariant matching shotVariant, master, or web', () => {
    const plainCrop = [path.join(folder, 'nocne-2026_40x30cm_master_crop.jpg')];

    for (const redundantImageVariant of ['crop', 'master', 'web']) {
      const rejected = shot(plainCrop, {
        fromVariant: 'crop',
        fromImageVariant: null,
        toVariant: 'crop',
        toImageVariant: redundantImageVariant,
      });
      expect(rejected.fileRenames).toEqual([]);
      expect(rejected.conflicts.join('\n')).toMatch(/would not change/);
    }

    const withCutout = [
      path.join(folder, 'nocne-2026_40x30cm_master_crop_cutout.jpg'),
      path.join(folder, 'nocne-2026_40x30cm_web_crop_cutout.jpg'),
      path.join(folder, 'nocne-2026_40x30cm_master_crop_cutout_01.CR3.xmp'),
    ];

    for (const redundantImageVariant of ['crop', 'master', 'web']) {
      const dropped = shot(withCutout, {
        fromVariant: 'crop',
        fromImageVariant: 'cutout',
        toVariant: 'crop',
        toImageVariant: redundantImageVariant,
      });
      expect(dropped.conflicts).toEqual([]);
      expect(dropped.fileRenames.map((rename) => path.basename(rename.to)).sort()).toEqual([
        'nocne-2026_40x30cm_master_crop.jpg',
        'nocne-2026_40x30cm_master_crop_01.CR3.xmp',
        'nocne-2026_40x30cm_web_crop.jpg',
      ]);
    }
  });

  it('refuses contradictory (fromVariant, fromImageVariant) and (toVariant, toImageVariant) pairs', () => {
    const files = [path.join(folder, 'nocne-2026_40x30cm_master_crop_cutout.jpg')];

    const samePair = shot(files, {
      fromVariant: 'Crop',
      fromImageVariant: 'Cutout',
      toVariant: 'crop',
      toImageVariant: 'cutout',
    });
    expect(samePair.fileRenames).toEqual([]);
    expect(samePair.conflicts.join('\n')).toMatch(/would not change/);

    const sameImageVariantOnly = shot([path.join(folder, 'nocne-2026_40x30cm_master_cutout.jpg')], {
      fromVariant: '',
      fromImageVariant: 'Cutout',
      toVariant: null,
      toImageVariant: 'cutout',
    });
    expect(sameImageVariantOnly.fileRenames).toEqual([]);
    expect(sameImageVariantOnly.conflicts.join('\n')).toMatch(/would not change/);

    const bothEmptyWithTierToken = shot([path.join(folder, 'nocne-2026_40x30cm_master.jpg')], {
      fromVariant: '',
      fromImageVariant: null,
      toVariant: '',
      toImageVariant: 'master',
    });
    expect(bothEmptyWithTierToken.fileRenames).toEqual([]);
    expect(bothEmptyWithTierToken.conflicts.join('\n')).toMatch(/no variant to add or remove/);
  });

  it('an untitled work in a folder named after its old title still renames its own files', () => {
    const foreign = path.join(folder, 'inny-obraz_30x20cm_master_crop.jpg');
    const files = [
      path.join(folder, 'nocne-2026_40x30cm_web_crop.JPG'),
      path.join(masterDir, 'nocne-2026_40x30cm_master_crop_02.tif'),
      foreign,
    ];
    const plan = shot(files, { title: '' });

    expect(plan.conflicts).toEqual([]);
    expect(plan.untouched).toEqual([foreign]);
    expect(plan.fileRenames.map((rename) => path.basename(rename.to)).sort()).toEqual([
      'nocne-2026_40x30cm_master_wall_02.tif',
      'nocne-2026_40x30cm_web_wall.JPG',
    ]);
  });

  it('uses the new folder name when the same save clears the title and renames the folder', () => {
    const plan = shot([path.join(folder, 'untitled-(2026-05-04)-01_40x30cm_web_crop.jpg')], {
      title: '',
      folderName: 'untitled-(2026-05-04)-01_40x30cm',
    });

    expect(plan.conflicts).toEqual([]);
    expect(plan.fileRenames.map((rename) => path.basename(rename.to))).toEqual([
      'untitled-(2026-05-04)-01_40x30cm_web_wall.jpg',
    ]);
  });

  describe('planShotVariantAdd', () => {
    function add(
      filePaths: readonly string[],
      overrides: Partial<Parameters<typeof planShotVariantAdd>[0]> = {},
    ) {
      return planShotVariantAdd({
        folderPath: folder,
        filePaths,
        title: 'Nocne 2026',
        year: '2026',
        heightCm: 40,
        widthCm: 30,
        fromVariant: '',
        toVariant: null,
        ...overrides,
      });
    }

    it('adds imageVariant alone to a plain shot while leaving raw and camera originals untouched', () => {
      const rawFile = path.join(folder, 'nocne-2026_40x30cm_raw.CR3');
      const cameraOriginal = path.join(folder, 'IMG_1234.CR3');

      const plan = add(
        [
          path.join(folder, 'nocne-2026_40x30cm_master.jpg'),
          path.join(folder, 'nocne-2026_40x30cm_web.jpg'),
          path.join(folder, 'nocne-2026_40x30cm_master.CR3.xmp'),
          rawFile,
          cameraOriginal,
        ],
        { toVariant: null, toImageVariant: 'cutout' },
      );

      expect(plan.conflicts).toEqual([]);
      expect(plan.fileRenames.map((rename) => path.basename(rename.to)).sort()).toEqual([
        'nocne-2026_40x30cm_master_cutout.CR3.xmp',
        'nocne-2026_40x30cm_master_cutout.jpg',
        'nocne-2026_40x30cm_web_cutout.jpg',
      ]);
      expect(plan.untouched.sort()).toEqual([cameraOriginal, rawFile].sort());
    });

    it('adds both shotVariant and imageVariant to a plain shot', () => {
      const existingVariant = path.join(folder, 'nocne-2026_40x30cm_master_crop.jpg');
      const plan = add(
        [
          path.join(folder, 'nocne-2026_40x30cm_master.jpg'),
          path.join(folder, 'nocne-2026_40x30cm_web.jpg'),
          path.join(folder, 'nocne-2026_40x30cm_master.CR3.xmp'),
          existingVariant,
        ],
        { toVariant: 'wall', toImageVariant: 'cutout' },
      );

      expect(plan.conflicts).toEqual([]);
      expect(plan.fileRenames.map((rename) => path.basename(rename.to)).sort()).toEqual([
        'nocne-2026_40x30cm_master_wall_cutout.CR3.xmp',
        'nocne-2026_40x30cm_master_wall_cutout.jpg',
        'nocne-2026_40x30cm_web_wall_cutout.jpg',
      ]);
      expect(plan.untouched).toEqual([existingVariant]);
    });
  });
});
