import { describe, expect, it } from 'vitest';
import {
  detectSchemes,
  folderContext,
  nameEvidence,
  type NameLink,
  type SchemeKind,
  type SchemeReport,
} from '../../src/core/ingest/stacking';

const report = (paths: string[]): SchemeReport =>
  detectSchemes(paths.map((relativePath) => ({ relativePath })));

const linksOf = (paths: string[]): NameLink[] => report(paths).links;

const schemesOf = (result: SchemeReport): SchemeKind[] => result.schemes.map((s) => s.scheme);

const numbered = (count: number, name: (number: string) => string): string[] =>
  Array.from({ length: count }, (_, i) => name(String(i + 1).padStart(3, '0')));

const SIX = ['ABC7001', 'ABC7002', 'ABC7003', 'ABC7004', 'ABC7005', 'ABC7006'];

describe('name keys', () => {
  it('keeps digits and padding in the exact key', () => {
    expect(nameEvidence('Study  -_ 007').exactKey).toBe('study_007');
    expect(nameEvidence('Zażółć'.normalize('NFD')).exactKey).toBe('zażółć');
    expect(nameEvidence('_-_').exactKey).toBeNull();
  });

  it('records the quality markers it removes', () => {
    const name = nameEvidence('Web_Study_007_5000px-scaled');
    expect(name.variantKey).toBe('study_007');
    expect(name.prefixQuality).toBe('low');
    expect(name.markers.map((m) => m.text)).toEqual(['Web', 'scaled', '5000px']);
  });

  it('never makes an empty key, and keeps words that can tell works apart', () => {
    expect(nameEvidence('small').variantKey).toBeNull();
    expect(nameEvidence('Vase large').variantKey).toBeNull();
  });

  it('reads an edit phrase only after a series number', () => {
    expect(nameEvidence('Hr_Study_Example_003 fixed shadow').editKey).toBe('study_example_003');
    expect(nameEvidence('_ABC1495 fuxed shadow ss').editKey).toBe('abc1495');
    for (const name of ['2031_09_16 Opening night', 'Study 003 detail', '1968 moules', '16 moules']) {
      expect(nameEvidence(name).editKey, name).toBeNull();
    }
  });

  it('leaves transport folders and repeated roots out of matching only', () => {
    const folder = folderContext([
      'Docs',
      'Docs',
      'drive-download-20310101T101010Z-1-001',
      'edited',
    ]);
    expect(folder.matchScope).toBe('docs');
    expect(folder.rawPath).toContain('drive-download');
  });
});

describe('name links', () => {
  it('is strong for one name in two formats in one folder', () => {
    expect(linksOf(['Moules.jpg', 'Moules.tif'])).toEqual([
      { kind: 'exact', key: 'moules', strength: 'strong', paths: ['Moules.jpg', 'Moules.tif'] },
    ]);
  });

  it('does not make a bare counter in two folders a strong link', () => {
    expect(linksOf(['Opening/001.jpg', 'Closing/001.jpg'])[0].strength).toBe('weak');
  });

  it('strips an order or copy number only when a counterpart exists', () => {
    expect(linksOf(['1_ABC1495.jpg', '_ABC1495_5000px.jpg']).map((l) => l.kind)).toContain(
      'leading-order',
    );
    expect(linksOf(['Study_Moules_1.jpg', 'Study_Moules.jpg'])[0].kind).toBe('trailing-number');
    expect(linksOf(['1_Moules.jpg', '2_Casserole.jpg', 'Study_Pot_1.jpg'])).toEqual([]);
  });

  it('links an edit to its original', () => {
    const links = linksOf(['Study_003.jpg', 'Study_003 fixed shadow.jpg']);
    expect(links).toEqual([expect.objectContaining({ kind: 'edit', strength: 'supporting' })]);
  });

  it('only suggests for detail and view', () => {
    expect(linksOf(['Moules.jpg', 'Moules detail.jpg'])).toEqual([
      expect.objectContaining({ kind: 'title', strength: 'weak' }),
    ]);
    expect(linksOf(['IMG_8635.jpg', 'IMG_8635view.jpg'])).toEqual([
      expect.objectContaining({ kind: 'camera', strength: 'weak' }),
    ]);
  });

  it('keeps neighbouring camera counters, dated names and leading numbers apart', () => {
    expect(linksOf(['_ABC7028.jpg', '_ABC7029.jpg'])).toEqual([]);
    expect(
      linksOf([
        '2031_09_16 Show _ABC7001.jpg',
        '2031_09_16 Show _ABC7002.jpg',
        '2031_09_22 Show _ABC7003.jpg',
        '1_ABC7004.jpg',
        '2_ABC7005.jpg',
        '3_ABC7006.jpg',
      ]),
    ).toEqual([]);
  });

  it('does not link names that only share the artist and event words', () => {
    expect(
      linksOf(['Broodthaers Example Gallery.jpg', 'Example Gallery opening Broodthaers.jpg']),
    ).toEqual([]);
  });
});

describe('scheme detection', () => {
  const qualityPair = [
    ...SIX.map((n) => `Show/JPEG FULL sRGB/2031_09_16 Show _${n}.jpg`),
    ...SIX.map((n) => `Show/JPEG 4000px sRGB/2031_09_16 Show _${n}.jpg`),
  ];

  it('finds sibling quality folders', () => {
    const result = report(qualityPair);
    const found = result.schemes.find((s) => s.scheme === 'quality-folders');
    expect(found).toMatchObject({ scope: 'show', confidence: 1, flags: [] });
    expect(found?.groups).toHaveLength(6);
    expect(result.links.filter((l) => l.kind === 'exact').every((l) => l.strength === 'strong')).toBe(
      true,
    );
  });

  it('does not call two event folders with the same bare names a quality pair', () => {
    const result = report([
      ...numbered(6, (n) => `Opening/${n}.jpg`),
      ...numbered(6, (n) => `Closing/${n}.jpg`),
    ]);
    expect(schemesOf(result)).not.toContain('quality-folders');
    expect(result.schemes.flatMap((s) => s.flags)).toContain('shared-names-without-quality-folder');
  });

  it('needs enough one-to-one pairs', () => {
    const tooFew = qualityPair.filter((p) => !/700[56]/.test(p));
    expect(schemesOf(report(tooFew))).not.toContain('quality-folders');
    const lowOverlap = [
      ...numbered(10, (n) => `web/Pot_${n}.jpg`),
      ...numbered(5, (n) => `full/Pot_${n}.jpg`),
      ...numbered(5, (n) => `full/Vase_${n}.jpg`),
    ];
    expect(schemesOf(report(lowOverlap))).not.toContain('quality-folders');
  });

  it('finds Web_/Hr_ pairs across download folders, with edits beside them', () => {
    const title = 'Title_Broodthaers_Example';
    const result = report([
      ...numbered(6, (n) => `T/drive-download-20310101T101010Z-1-001/Web_${title}_${n}.jpg`),
      ...numbered(6, (n) => `T/drive-download-20310102T101010Z-1-001/Hr_${title}_${n}.jpg`),
      `T/drive-download-20310102T101010Z-1-001/Hr_${title}_003 fixed shadow.jpg`,
    ]);
    const found = result.schemes.find((s) => s.scheme === 'quality-prefix');
    expect(found?.groups).toHaveLength(6);
    expect(result.links.filter((l) => l.kind === 'edit')).toHaveLength(1);
  });

  it('reports several schemes in one delivery', () => {
    const result = report([
      ...numbered(5, (n) => `Docs/example-show-${n}-scaled.jpg`),
      ...SIX.map((n) => `hires/_${n}_POLA.jpg`),
      ...SIX.map((n) => `web/_${n}_POLA_5000px.jpg`),
      'edited/Screenshot 2031-01-01 at 10.00.00 Instagram.png',
      'edited/Screenshot 2031-01-02 at 10.00.00 Instagram.png',
      'edited/Moules 30x40 1968.jpg',
      'edited/Casserole 30x40 1969.jpg',
      'edited/Marmite detail.jpg',
      'misc/Moules.jpg',
      'notes.txt',
    ]);
    expect(new Set(schemesOf(result))).toEqual(
      new Set([
        'web-export',
        'quality-folders',
        'camera-series',
        'screenshots',
        'titled-works',
        'mixed',
      ]),
    );
    expect(result.files.map((f) => f.relativePath)).not.toContain('notes.txt');
  });

  it('gives the same report for any file order', () => {
    const paths = [...qualityPair, 'Show/Moules.tif', 'Show/Moules.jpg'];
    expect(report([...paths].reverse())).toEqual(report(paths));
  });
});
