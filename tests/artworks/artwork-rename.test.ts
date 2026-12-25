import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { planArtworkRename } from '../../src/core/artworks/artwork-rename';

/**
 * D-81 / sweep batch B4: renaming an artwork moves the folder, every file name inside it, and nothing else. The plan is
 * computed before anything is touched so a collision can stop the whole thing instead of half-moving a folder.
 */
describe('Artwork rename planning', () => {
  const root = '/archive/2026';
  const folder = path.join(root, 'nowy-obraz_40x30cm');

  const files = [
    path.join(folder, 'nowy-obraz_40x30cm_web_crop.jpg'),
    path.join(folder, 'nowy-obraz_40x30cm_master', 'nowy-obraz_40x30cm_master_crop.tif'),
    path.join(folder, 'nowy-obraz_40x30cm_master', 'nowy-obraz_40x30cm_master_detail_01.tif'),
  ];

  function input(overrides: Partial<Parameters<typeof planArtworkRename>[0]> = {}) {
    return {
      folderPath: folder,
      filePaths: files,
      newTitle: 'Ciche ogrody',
      year: '2026',
      heightCm: 40,
      widthCm: 30,
      ...overrides,
    };
  }

  it('moves the folder and every file name, keeping dimensions, tier, variant and sequence', () => {
    const plan = planArtworkRename(input());

    expect(plan.conflicts).toEqual([]);
    expect(plan.folderRename.to).toBe(path.join(root, 'ciche-ogrody_40x30cm'));
    expect(plan.fileRenames.map((r) => path.basename(r.to)).sort()).toEqual([
      'ciche-ogrody_40x30cm_master_crop.tif',
      'ciche-ogrody_40x30cm_master_detail_01.tif',
      'ciche-ogrody_40x30cm_web_crop.jpg',
    ]);
    // The master folder moves with the artwork: it carries the base too, so leaving it would split the shot.
    expect(plan.subfolderRenames.map((r) => path.basename(r.to))).toEqual([
      'ciche-ogrody_40x30cm_master',
    ]);
    // Files are renamed in place; the child folder moves afterwards and carries them along.
    const masterFile = plan.fileRenames.find((r) => r.to.endsWith('ciche-ogrody_40x30cm_master_crop.tif'))!;
    expect(path.basename(path.dirname(masterFile.to))).toBe('nowy-obraz_40x30cm_master');
  });

  it('refuses the rename when a sibling folder already carries the new name', () => {
    const plan = planArtworkRename(
      input({ siblingFolderNames: ['ciche-ogrody_40x30cm', 'inny-obraz_50x60cm'] }),
    );
    expect(plan.conflicts.join('\n')).toMatch(/already exists/);
    expect(plan.conflicts.join('\n')).toMatch(/merge two works/);
  });

  it('keeps decimal dimensions — they come from the artwork row now, not the folder label (R-05/R-06)', () => {
    const plan = planArtworkRename(input({ heightCm: 40.5, widthCm: 30.2 }));
    expect(plan.conflicts).toEqual([]);
    expect(plan.folderRename.to).toBe(path.join(root, 'ciche-ogrody_40.5x30.2cm'));
    expect(
      plan.fileRenames.map((r) => path.basename(r.to)).sort(),
    ).toEqual([
      'ciche-ogrody_40.5x30.2cm_master_crop.tif',
      'ciche-ogrody_40.5x30.2cm_master_detail_01.tif',
      'ciche-ogrody_40.5x30.2cm_web_crop.jpg',
    ]);
  });

  it('is a no-op when the title has not changed', () => {
    const plan = planArtworkRename(input({ newTitle: 'Nowy obraz' }));
    expect(plan.fileRenames).toEqual([]);
    expect(plan.folderRename.from).toBe(plan.folderRename.to);
    expect(plan.conflicts).toEqual([]);
  });

  it('keeps the frozen untitled date and counter when the title is cleared', () => {
    const untitledFolder = path.join(root, 'untitled-(2026-05-04)-01_40x30cm');
    const plan = planArtworkRename({
      folderPath: untitledFolder,
      filePaths: [path.join(untitledFolder, 'untitled-(2026-05-04)-01_40x30cm_web_crop.jpg')],
      newTitle: '',
      year: '2026',
      heightCm: 40,
      widthCm: 30,
      untitledWord: 'bez-tytulu',
    });
    // Same date and counter, the artist's own word: a title wiped by accident must not silently re-date the work.
    expect(plan.conflicts).toEqual([]);
    expect(plan.folderRename.to).toContain('bez-tytulu-(2026-05-04)-01_40x30cm');
  });

  it('refuses a folder with no files rather than renaming an empty directory', () => {
    const plan = planArtworkRename(input({ filePaths: [] }));
    expect(plan.conflicts.join('\n')).toMatch(/holds no files/);
  });
});
