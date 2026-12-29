import { describe, expect, it } from 'vitest';
import { sanitizeSlugAscii } from '../../src/core/naming/engine';
import { canonicalNameKey, foldToLatin } from '../../src/shared/name-key';
import {
  findExactTitleMatch,
  matchTitleCandidates,
  type TitleCandidate,
} from '../../src/shared/title-matcher';

function keysOf(titles: readonly string[]): string[] {
  return titles.map((title) => canonicalNameKey(title));
}

describe('canonicalNameKey', () => {
  it.each([
    {
      why: 'leading dash, inner dashes, trailing space and comma/bang are separators, not identity',
      titles: ['-no title bajka', ' no-title-bajka', 'No title bajka ', 'No — title, bajka!'],
      key: 'no title bajka',
    },
    {
      why: 'Polish diacritics and case fold; a dash between them is a word break',
      titles: ['Bez tytułu', 'Bez Tytułu', 'bez—tytułu'],
      key: 'bez tytulu',
    },
    {
      why: 'curly quotes meet the straight apostrophe',
      titles: ["Who's Afraid of Red", 'Who\u2019s Afraid of Red'],
      key: "who's afraid of red",
    },
    {
      why: 'underscores, slashes and sentence punctuation are separators',
      titles: ['Noc_światła/02', 'Noc światła 02', 'Noc — światła: 02'],
      key: 'noc swiatla 02',
    },
  ])('collapses "$why" to one key', ({ titles, key }) => {
    expect(keysOf(titles)).toEqual(titles.map(() => key));
  });

  it('keeps real distinctions: ordinal suffixes never collapse', () => {
    expect(canonicalNameKey('Bajka')).not.toBe(canonicalNameKey('Bajka II'));
    expect(canonicalNameKey('Bajka')).toBe('bajka');
    expect(canonicalNameKey('Bajka II')).toBe('bajka ii');
    expect(canonicalNameKey('Study 1')).not.toBe(canonicalNameKey('Study 2'));
  });

  it('shares a key for a terminal ?/! while the display strings stay different', () => {
    const withPunctuation = "Who's Afraid of Red?";
    const withoutPunctuation = "Who's Afraid of Red";
    expect(canonicalNameKey(withPunctuation)).toBe(canonicalNameKey(withoutPunctuation));
    expect(withPunctuation).not.toBe(withoutPunctuation);
    // The key strips it; nothing here mutates what the user typed.
    expect(withPunctuation.endsWith('?')).toBe(true);
  });

  it('keeps non-Latin titles non-empty, distinct and stable', () => {
    const cyrillic = canonicalNameKey('Кассовый зал');
    const cjk = canonicalNameKey('展厅');
    expect(cyrillic).not.toBe('');
    expect(cjk).not.toBe('');
    expect(cyrillic).not.toBe(cjk);
    expect(canonicalNameKey('Кассовый зал')).toBe(cyrillic);
    expect(canonicalNameKey('展厅')).toBe(cjk);
  });

  it('returns an empty key only when nothing but punctuation was typed', () => {
    expect(canonicalNameKey('')).toBe('');
    expect(canonicalNameKey('   ')).toBe('');
    expect(canonicalNameKey('— ?!')).toBe('');
  });
});

describe('foldToLatin', () => {
  it.each([
    ['ĄĆĘŁŃÓŚŹŻ ąćęłńóśźż', 'ACELNOSZZ acelnoszz'],
    ['ÄÖÜß äöü ẞ', 'AOUss aou SS'],
    ['Øre Åse Æther Œuvre Đặng Þór', 'Ore Ase Aether Oeuvre Dang Thor'],
    ['İzmir Işık Ħamrun Əli', 'Izmir Isik Hamrun Ali'],
    ['Ǿ', 'O'],
  ])('writes %s as %s, keeping capitals', (typed, latin) => {
    expect(foldToLatin(typed)).toBe(latin);
    expect(foldToLatin(typed.normalize('NFD'))).toBe(latin);
  });

  it('leaves letters without a Latin form alone', () => {
    expect(foldToLatin('Марія 山田')).toBe('Марія 山田'.normalize('NFKD').replace(/\p{M}/gu, ''));
  });
});

describe('sanitizeSlugAscii derives from the key', () => {
  it('turns the key into one hyphenated ASCII stem, with unchanged fixture output', () => {
    expect(sanitizeSlugAscii('no-title-bajka')).toBe('no-title-bajka');
    expect(sanitizeSlugAscii('No — title, bajka!')).toBe('no-title-bajka');
    expect(sanitizeSlugAscii('bez tytułu')).toBe('bez-tytulu');
    expect(sanitizeSlugAscii('Żółć i biel — 40%')).toBe('zolc-i-biel-40');
    expect(sanitizeSlugAscii('26_soft-horizon_view_01')).toBe('26-soft-horizon-view-01');
    expect(sanitizeSlugAscii("Who's Afraid of Red?")).toBe('who-s-afraid-of-red');
    expect(sanitizeSlugAscii('  —  ')).toBe('');
  });

  it('drops non-ASCII only at the filename layer, never at the key layer', () => {
    expect(canonicalNameKey('Кассовый зал')).not.toBe('');
    expect(sanitizeSlugAscii('Кассовый зал')).toBe('');
  });
});

describe('title matching on the canonical key', () => {
  const candidates: TitleCandidate[] = [
    {
      invNo: 'TK-26-ARC01',
      title: '-no title bajka',
      creator: null,
      year: '2026',
      medium: null,
      heightCm: null,
      widthCm: null,
      depthCm: null,
      dimensionsRaw: null,
      copyright: null,
      source: 'archive',
    },
    {
      invNo: 'TK-26-ARC02',
      title: 'Bez tytułu',
      creator: null,
      year: '2026',
      medium: null,
      heightCm: null,
      widthCm: null,
      depthCm: null,
      dimensionsRaw: null,
      copyright: null,
      source: 'archive',
    },
  ];

  it('finds the existing work across dash/space/punctuation variants (dedup)', () => {
    expect(findExactTitleMatch(' no-title-bajka', candidates)?.invNo).toBe('TK-26-ARC01');
    expect(findExactTitleMatch('No — title, bajka!', candidates)?.invNo).toBe('TK-26-ARC01');
    expect(findExactTitleMatch('bez-tytulu', candidates)?.invNo).toBe('TK-26-ARC02');
  });

  it('suggests the same work while the user is still typing a variant', () => {
    expect(matchTitleCandidates('no-title', candidates).map((c) => c.invNo)).toEqual([
      'TK-26-ARC01',
    ]);
    expect(matchTitleCandidates('Bez Tytułu', candidates).map((c) => c.invNo)).toEqual([
      'TK-26-ARC02',
    ]);
  });

  it('keeps exact and prefix tiers on the key', () => {
    expect(matchTitleCandidates('No title bajka', candidates)[0]?.invNo).toBe('TK-26-ARC01');
    expect(matchTitleCandidates('bajka ii', candidates)).toEqual([]);
  });
});
