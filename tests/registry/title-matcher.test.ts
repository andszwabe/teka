import { describe, expect, it } from 'vitest';
import {
  findExactTitleMatch,
  matchTitleCandidates,
  normalizeTitleQuery,
  resolveTitleSubmission,
  type TitleCandidate,
} from '../../src/shared/title-matcher';

const BASE_CANDIDATES: TitleCandidate[] = [
  {
    invNo: 'TK-26-ARC01',
    title: 'Światło nad wodą',
    creator: 'Katarzyna Kobro',
    year: '2026',
    medium: 'Olej na płótnie',
    heightCm: 100,
    widthCm: 120,
    depthCm: null,
    dimensionsRaw: '100 × 120 cm',
    copyright: '© Katarzyna Kobro',
    source: 'archive',
  },
  {
    invNo: 'TK-26-ARC02',
    title: 'Nocne światło',
    creator: 'Katarzyna Kobro',
    year: '2025',
    medium: 'Akryl na płótnie',
    heightCm: 80,
    widthCm: 60,
    depthCm: null,
    dimensionsRaw: '80 × 60 cm',
    copyright: null,
    source: 'archive',
  },
  {
    invNo: 'TK-26-ARC03',
    title: 'Przedświt w Łodzi',
    creator: 'Katarzyna Kobro',
    year: '2024',
    medium: 'Olej na płótnie',
    heightCm: 90,
    widthCm: 110,
    depthCm: null,
    dimensionsRaw: '90 × 110 cm',
    copyright: null,
    source: 'archive',
  },
  {
    invNo: 'TK-26-SES01',
    title: 'Światło poranne',
    creator: 'Katarzyna Kobro',
    year: '2026',
    medium: 'Olej na płótnie',
    heightCm: 70,
    widthCm: 90,
    depthCm: null,
    dimensionsRaw: '70 × 90 cm',
    copyright: null,
    source: 'session',
  },
];

describe('Title matcher & session artwork resolution', () => {
  it('resolves exact matches case-insensitively and prefers session entries over archive entries', () => {
    const candidates: TitleCandidate[] = [
      ...BASE_CANDIDATES,
      {
        ...BASE_CANDIDATES[0],
        invNo: 'TK-26-SES-EXACT',
        source: 'session',
      },
    ];

    const exact = findExactTitleMatch('światło nad wodą', candidates);
    expect(exact?.invNo).toBe('TK-26-SES-EXACT');
    expect(exact?.source).toBe('session');

    const submitted = resolveTitleSubmission('ŚWIATŁO NAD WODĄ', candidates, () => {
      throw new Error('Should not create duplicate on exact title match');
    });
    expect(submitted.kind).toBe('existing');
    if (submitted.kind === 'existing') {
      expect(submitted.candidate.invNo).toBe('TK-26-SES-EXACT');
    }
  });

  it('matches accented vs unaccented titles including Polish ł/Ł ("Swiatlo" vs "Światło")', () => {
    expect(normalizeTitleQuery('Światło')).toBe('swiatlo');
    expect(normalizeTitleQuery('Łódź')).toBe('lodz');

    const matches = matchTitleCandidates('Swiatlo', BASE_CANDIDATES);
    const titles = matches.map((m) => m.title);
    expect(titles).toContain('Światło poranne');
    expect(titles).toContain('Światło nad wodą');
    expect(titles).toContain('Nocne światło');

    const lodz = matchTitleCandidates('lodz', BASE_CANDIDATES);
    expect(lodz.map((m) => m.title)).toEqual(['Przedświt w Łodzi']);
  });

  it('orders results by exact > prefix > word-boundary > mid-word, session first, capped at 6', () => {
    const many: TitleCandidate[] = [
      {
        invNo: 'A1',
        title: 'Nadświat',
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
        invNo: 'A2',
        title: 'Cichy świat',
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
        invNo: 'A3',
        title: 'Świat w kolorze',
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
        invNo: 'S1',
        title: 'Świat z pracowni',
        creator: null,
        year: '2026',
        medium: null,
        heightCm: null,
        widthCm: null,
        depthCm: null,
        dimensionsRaw: null,
        copyright: null,
        source: 'session',
      },
      {
        invNo: 'A4',
        title: 'Świat',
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
        invNo: 'A5',
        title: 'Świat 5',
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
        invNo: 'A6',
        title: 'Świat 6',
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
        invNo: 'A7',
        title: 'Świat 7',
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

    const results = matchTitleCandidates('swiat', many);
    expect(results.length).toBe(6);
    // 1. Exact match first
    expect(results[0].invNo).toBe('A4');
    // 2. Prefix match — session entry beats archive prefix entries
    expect(results[1].invNo).toBe('S1');
    expect(results[1].source).toBe('session');

    // Also verify tier ordering without cap overflow
    const subset = many.slice(0, 5);
    const ordered = matchTitleCandidates('swiat', subset, 6).map((c) => c.invNo);
    expect(ordered).toEqual(['A4', 'S1', 'A3', 'A2', 'A1']);
  });

  it('handles empty input cleanly without returning suggestions or creating blank works', () => {
    expect(matchTitleCandidates('', BASE_CANDIDATES)).toEqual([]);
    expect(matchTitleCandidates('   ', BASE_CANDIDATES)).toEqual([]);
    expect(findExactTitleMatch('   ', BASE_CANDIDATES)).toBeNull();

    const submitted = resolveTitleSubmission('   ', BASE_CANDIDATES, () => {
      throw new Error('Must not create artwork for empty input');
    });
    expect(submitted).toEqual({ kind: 'empty' });
  });

  it('creates a new session artwork when no exact match exists', () => {
    const res = resolveTitleSubmission('  Nowy obraz  ', BASE_CANDIDATES, (cleanTitle) => ({
      invNo: 'TK-26-NEW01',
      title: cleanTitle,
      creator: 'Katarzyna Kobro',
      year: '2026',
      medium: 'Olej na płótnie',
      heightCm: null,
      widthCm: null,
      depthCm: null,
      dimensionsRaw: null,
      copyright: null,
    }));

    expect(res.kind).toBe('created');
    if (res.kind === 'created') {
      expect(res.artwork.invNo).toBe('TK-26-NEW01');
      expect(res.artwork.title).toBe('Nowy obraz');
    }
  });
});
