import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildArtworkFilename } from '../../src/core/naming/engine';
import {
  TIER_TOKENS,
  isMasterTierFolder,
  stripTierToken,
  tierSubfolderSuffix,
  tierToken,
} from '../../src/core/naming/tiers';

/**
 * B1 of the terminology sweep (D-90, D-94): two tiers, `master` and `web`, lowercase, never localised.
 *
 * A camera original is not a tier: it never enters the archive. It stays in the import session's `raw/` folder under the
 * name the camera gave it, so there is no `_raw` token to produce or to parse.
 *
 * The tokens are not decoration — a flattened folder, a cross-vault search and the grouping of a shot's files all depend
 * on them, so the tests pin the produced names as well as the parsing rules.
 */
describe('Tier vocabulary: master and web', () => {
  it('publishes lowercase tokens and puts each tier in the right place', () => {
    expect(TIER_TOKENS).toEqual({ master: 'master', web: 'web' });
    expect(tierToken('master')).toBe('master');
    expect(tierToken('web')).toBe('web');
    // The web image sits flat in the artwork folder; the master gets its own child folder.
    expect(tierSubfolderSuffix('web')).toBeNull();
    expect(tierSubfolderSuffix('master')).toBe('_master');
  });

  it('names a shot\'s files as the owner specified', () => {
    const base = {
      title: 'Nocne',
      year: '2026',
      heightCm: 40,
      widthCm: 30,
      depthCm: null,
    };
    expect(buildArtworkFilename({ ...base, extension: '.tif', tier: 'master' })).toBe(
      'nocne_40x30cm_master.tif',
    );
    expect(buildArtworkFilename({ ...base, extension: '.jpg', tier: 'web' })).toBe(
      'nocne_40x30cm_web.jpg',
    );
    // A second shot of the same artwork keeps the tier token and gains a sequence.
    expect(
      buildArtworkFilename({ ...base, extension: '.tif', tier: 'master', sequence: 2 }),
    ).toBe('nocne_40x30cm_master_02.tif');
    // A variant sits between the token and the sequence.
    expect(
      buildArtworkFilename({ ...base, extension: '.jpg', tier: 'web', variant: 'crop', sequence: 1 }),
    ).toBe('nocne_40x30cm_web_crop_01.jpg');
  });

  it('strips the token so grouping and title parsing see one base', () => {
    expect(stripTierToken('nocne-2026_40x30cm_master')).toBe('nocne-2026_40x30cm');
    // The variant stays: `…_master_crop` and `…_master_detail` are two shots, and grouping must keep them apart.
    expect(stripTierToken('nocne-2026_40x30cm_master_crop')).toBe('nocne-2026_40x30cm_crop');
    // The sequence also stays: it is what separates two shots of the same artwork.
    expect(stripTierToken('nocne-2026_40x30cm_master_02')).toBe('nocne-2026_40x30cm_02');
    expect(stripTierToken('nocne-2026_40x30cm_web_01')).toBe('nocne-2026_40x30cm_01');
    expect(stripTierToken('26_soft-horizon_install_01_web')).toBe('26_soft-horizon_install_01');
  });

  it('does not mistake a title for a token', () => {
    // The regression this rule exists for: a delivered file called `studio_raw_only.cr3` is a title, not a token
    // followed by the variant `only`. Believing it collapsed the artwork base and split the shot.
    expect(stripTierToken('studio_raw_only')).toBe('studio_raw_only');
    expect(stripTierToken('web_of_lies')).toBe('web_of_lies');
    expect(stripTierToken('the_master_of_disguise')).toBe('the_master_of_disguise');
    // `raw` is not a token at all: camera originals keep their own names.
    expect(stripTierToken('DSC01234_raw')).toBe('DSC01234_raw');
  });

  it('recognises the master child folder and nothing else', () => {
    expect(isMasterTierFolder('nowy-obraz_40x30cm_master')).toBe(true);
    expect(isMasterTierFolder('nowy-obraz_40x30cm')).toBe(false);
    expect(isMasterTierFolder('nowy-obraz_40x30cm_raw')).toBe(false);
    // No compatibility with names an earlier build wrote: there are none (D-87).
    expect(isMasterTierFolder('nowy-obraz_40x30cm_UExp')).toBe(false);
    expect(stripTierToken('nowy-obraz_40x30cm_UExp')).toBe('nowy-obraz_40x30cm_UExp');
  });

  it('leaves no module in src/ writing a superseded token', () => {
    const root = path.join(__dirname, '..', '..', 'src');
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        if (path.basename(full) === 'tiers.ts') continue; // owns the token vocabulary
        const text = fs.readFileSync(full, 'utf8');
        if (/'UExp'|'URaw'|"UExp"|"URaw"|TIER_TOKENS\.share|TIER_TOKENS\.raw|fullExport|rawOriginal/.test(text)) {
          offenders.push(path.relative(root, full));
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
