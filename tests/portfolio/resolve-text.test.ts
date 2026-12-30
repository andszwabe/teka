import { describe, expect, it } from 'vitest';
import {
  PARAGRAPH_BREAK_WEIGHT,
  TEXT_TIER_BODY_SIZE_PX,
  classifyTextTier,
  formatArtworkDetails,
  formatCaption,
  measureAndClassifyText,
  measureTextLength,
  measureTextPartsLength,
  normalizeText,
  resolveCaption,
  resolveDescription,
  resolveShotText,
  resolveTitle,
  splitParagraphs,
  textTierForLength,
} from '../../src/core/portfolio/text';
import type { TextSource } from '../../src/core/portfolio/types';

describe('text normalization, length measurement, and tier boundaries', () => {
  it('treats empty, null, undefined, and whitespace-only strings as absent', () => {
    for (const empty of [undefined, null, '', '   ', '\t\n\r\n', '\u00A0  \t']) {
      expect(normalizeText(empty)).toBeUndefined();
      expect(splitParagraphs(empty)).toEqual([]);
      expect(measureTextLength(empty)).toBe(0);
      expect(classifyTextTier(empty)).toBe('none');
    }
  });

  it('normalizes CRLF and trims outer whitespace while preserving Polish diacritics', () => {
    const raw = '  \r\nŻółty pejzaż\r\nŁódź, gęślą jaźń.\r\n\r\nDrugi akapit.\t  ';
    expect(normalizeText(raw)).toBe('Żółty pejzaż\nŁódź, gęślą jaźń.\n\nDrugi akapit.');
    expect(splitParagraphs(raw)).toEqual([
      'Żółty pejzaż\nŁódź, gęślą jaźń.',
      'Drugi akapit.',
    ]);
  });

  it.each([
    { length: -5, tier: 'none', bodySizePx: null },
    { length: Number.NaN, tier: 'none', bodySizePx: null },
    { length: 0, tier: 'none', bodySizePx: null },
    { length: 1, tier: 'S', bodySizePx: 14 },
    { length: 280, tier: 'S', bodySizePx: 14 },
    { length: 281, tier: 'M', bodySizePx: 14 },
    { length: 900, tier: 'M', bodySizePx: 14 },
    { length: 901, tier: 'L', bodySizePx: 14 },
    { length: 1500, tier: 'L', bodySizePx: 14 },
    { length: 1501, tier: 'XL', bodySizePx: 14 },
  ] as const)('classifies length $length as tier $tier ($bodySizePx px)', ({ length, tier, bodySizePx }) => {
    expect(textTierForLength(length)).toBe(tier);
    expect(TEXT_TIER_BODY_SIZE_PX[tier]).toBe(bodySizePx);
  });

  it('measures Unicode characters accurately and adds 60 per blank-line paragraph break', () => {
    expect(PARAGRAPH_BREAK_WEIGHT).toBe(60);

    // Polish text character counting
    const polish = 'Żółć gęślą jaźń';
    expect(measureTextLength(polish)).toBe(15);

    // Exact S/M boundary via paragraph break: 219 + 60 + 1 = 280 (S), 220 + 60 + 1 = 281 (M)
    const boundaryS = `${'ą'.repeat(219)}\n\nć`;
    const boundaryM = `${'ą'.repeat(220)}\n\nć`;
    expect(measureAndClassifyText(boundaryS)).toEqual({
      length: 280,
      tier: 'S',
      bodySizePx: 14,
      paragraphCount: 2,
    });
    expect(measureAndClassifyText(boundaryM)).toEqual({
      length: 281,
      tier: 'M',
      bodySizePx: 14,
      paragraphCount: 2,
    });

    // Trailing blank lines do not add a break
    expect(measureTextLength(`${'ź'.repeat(220)}\n\n   `)).toBe(220);

    // CRLF blank line, spaces on blank line, and triple newline each count as 1 break (+60)
    expect(measureTextLength('aa\r\n\r\nbb')).toBe(64);
    expect(measureTextLength('aa\n   \nbb')).toBe(64);
    expect(measureTextLength('aa\n\n\nbb')).toBe(64);

    // Three paragraphs add 2 * 60 = 120
    expect(measureTextLength('aa\n\nbb\n\ncc')).toBe(6 + 120);

    // measureTextPartsLength joins non-empty blocks with paragraph breaks
    expect(measureTextPartsLength(['   ', 'Pierwszy', null, 'Drugi'])).toBe(8 + 5 + 60);
    expect(measureTextPartsLength([undefined, '', '  '])).toBe(0);

    // M/L and L/XL string boundaries
    expect(classifyTextTier('ł'.repeat(900))).toBe('M');
    expect(classifyTextTier('ł'.repeat(901))).toBe('L');
    expect(classifyTextTier('ł'.repeat(1500))).toBe('L');
    expect(classifyTextTier('ł'.repeat(1501))).toBe('XL');
  });
});

describe('caption formatting', () => {
  it.each([
    {
      name: 'all parts present',
      parts: { year: '2024', medium: 'olej na płótnie', dimensions: '120 × 90 cm' },
      expected: '2024, olej na płótnie, 120 × 90 cm',
    },
    {
      name: 'year and medium only',
      parts: { year: '2024', medium: 'olej na płótnie', dimensions: null },
      expected: '2024, olej na płótnie',
    },
    {
      name: 'year and dimensions only',
      parts: { year: '2024', medium: '   ', dimensions: '120 × 90 cm' },
      expected: '2024, 120 × 90 cm',
    },
    {
      name: 'medium and dimensions only',
      parts: { year: '', medium: 'akryl na papierze', dimensions: '70 × 50 cm' },
      expected: 'akryl na papierze, 70 × 50 cm',
    },
    {
      name: 'year only',
      parts: { year: '2023', medium: null, dimensions: undefined },
      expected: '2023',
    },
    {
      name: 'medium only',
      parts: { year: undefined, medium: 'brąz patynowany', dimensions: '' },
      expected: 'brąz patynowany',
    },
    {
      name: 'dimensions only',
      parts: { year: '\t', medium: ' ', dimensions: '40 × 30 × 15 cm' },
      expected: '40 × 30 × 15 cm',
    },
    {
      name: 'all parts missing or whitespace',
      parts: { year: '', medium: '  ', dimensions: '\n' },
      expected: undefined,
    },
  ])('formats caption ($name)', ({ parts, expected }) => {
    expect(formatCaption(parts)).toBe(expected);
  });

  it('supports custom separator without leaving dangling delimiters', () => {
    expect(formatCaption({ year: '2025', medium: '', dimensions: '100 × 80 cm' }, ' · ')).toBe(
      '2025 · 100 × 80 cm',
    );
    expect(formatCaption(undefined)).toBeUndefined();
  });

  it('extracts separate year and meta details and strips duplicate leading year from caption fallback', () => {
    expect(
      formatArtworkDetails({
        year: '2024',
        medium: 'oil on linen',
        dimensions: '120 × 90 cm',
        caption: '2024, oil on linen, 120 × 90 cm',
      }),
    ).toEqual({ year: '2024', meta: 'oil on linen, 120 × 90 cm' });

    expect(formatArtworkDetails({ year: '2024', medium: null, dimensions: '120 × 90 cm' })).toEqual({
      year: '2024',
      meta: '120 × 90 cm',
    });

    expect(formatArtworkDetails({ year: null, medium: 'charcoal on paper', dimensions: null })).toEqual({
      meta: 'charcoal on paper',
    });

    expect(
      formatArtworkDetails({ year: '2025', medium: null, dimensions: null, caption: '2025, drypoint' }),
    ).toEqual({ year: '2025', meta: 'drypoint' });

    expect(
      formatArtworkDetails({ year: '2025', medium: null, dimensions: null, caption: '2025 · etching' }),
    ).toEqual({ year: '2025', meta: 'etching' });

    expect(
      formatArtworkDetails({ year: '2025', medium: null, dimensions: null, caption: '2025' }),
    ).toEqual({ year: '2025' });

    expect(
      formatArtworkDetails({ year: '2025', medium: null, dimensions: null, caption: 'Archive print' }),
    ).toEqual({ year: '2025', meta: 'Archive print' });

    expect(formatArtworkDetails(undefined)).toEqual({});
  });
});

describe('title, description, and caption fallback rules', () => {
  const work = {
    title: 'Żółty pejzaż — cykl z Łodzi',
    description: 'Studium światła i faktury opracowane dla wystawy w Example Gallery.',
    year: '2024',
    medium: 'olej na płótnie',
    dimensions: '140 × 100 cm',
  };

  it.each<{
    name: string;
    textSource: TextSource;
    shotTitle?: string;
    workTitle?: string;
    expected: { value: string; source: 'photo' | 'artwork' } | undefined;
  }>([
    {
      name: 'auto prefers shot title',
      textSource: 'auto',
      shotTitle: 'Detal prawej krawędzi',
      workTitle: work.title,
      expected: { value: 'Detal prawej krawędzi', source: 'photo' },
    },
    {
      name: 'auto falls back to artwork title when shot title is whitespace',
      textSource: 'auto',
      shotTitle: '   \n ',
      workTitle: work.title,
      expected: { value: work.title, source: 'artwork' },
    },
    {
      name: 'auto omits title when both absent',
      textSource: 'auto',
      shotTitle: '',
      workTitle: '  ',
      expected: undefined,
    },
    {
      name: 'photo mode omits artwork title when shot title missing',
      textSource: 'photo',
      shotTitle: undefined,
      workTitle: work.title,
      expected: undefined,
    },
    {
      name: 'artwork mode ignores shot title',
      textSource: 'artwork',
      shotTitle: 'Detal',
      workTitle: work.title,
      expected: { value: work.title, source: 'artwork' },
    },
  ])('resolveTitle: $name', ({ textSource, shotTitle, workTitle, expected }) => {
    expect(resolveTitle({ title: shotTitle }, { title: workTitle }, textSource)).toEqual(expected);
  });

  it('resolves artwork description only on first work slide while keeping shot description on all slides', () => {
    const shotWithDesc = { description: 'Widok instalacji w świetle dziennym.' };
    const shotWithoutDesc = { description: '   ' };

    // First slide: artwork description used when shot description absent
    expect(
      resolveDescription(shotWithoutDesc, work, { textSource: 'auto', isFirstWorkSlide: true }),
    ).toEqual({ value: work.description, source: 'artwork' });

    // Subsequent slide: artwork description suppressed; shot description still shown
    expect(
      resolveDescription(shotWithoutDesc, work, { textSource: 'auto', isFirstWorkSlide: false }),
    ).toBeUndefined();
    expect(
      resolveDescription(shotWithDesc, work, { textSource: 'auto', isFirstWorkSlide: false }),
    ).toEqual({ value: shotWithDesc.description, source: 'photo' });

    // Artwork source on subsequent slide yields undefined
    expect(
      resolveDescription(shotWithDesc, work, { textSource: 'artwork', isFirstWorkSlide: false }),
    ).toBeUndefined();

    // Photo source ignores artwork description even on first slide
    expect(
      resolveDescription(shotWithoutDesc, work, { textSource: 'photo', isFirstWorkSlide: true }),
    ).toBeUndefined();
  });

  it('resolves title and description independently and obeys visibility flags', () => {
    const shot = {
      title: 'Zbliżenie faktury',
      description: '   ',
      caption: '   ',
    };

    // Shot title + Artwork description + Artwork formatted caption
    expect(resolveShotText(shot, work, { isFirstWorkSlide: true })).toEqual({
      title: { value: 'Zbliżenie faktury', source: 'photo' },
      description: { value: work.description, source: 'artwork' },
      caption: { value: '2024, olej na płótnie, 140 × 100 cm', source: 'artwork' },
    });

    // Subsequent slide keeps shot title, omits artwork description and artwork caption
    expect(resolveShotText(shot, work, { isFirstWorkSlide: false })).toEqual({
      title: { value: 'Zbliżenie faktury', source: 'photo' },
    });

    // resolveTitle and resolveCaption suppress artwork values on non-first slides while keeping shot values
    expect(resolveTitle({}, work, { textSource: 'auto', isFirstWorkSlide: false })).toBeUndefined();
    expect(resolveTitle({ title: 'Detal' }, work, { textSource: 'auto', isFirstWorkSlide: false })).toEqual({
      value: 'Detal',
      source: 'photo',
    });
    expect(resolveTitle({ title: 'Detal' }, work, { textSource: 'artwork', isFirstWorkSlide: false })).toBeUndefined();

    expect(resolveCaption({}, work, { textSource: 'auto', isFirstWorkSlide: false })).toBeUndefined();
    expect(resolveCaption({ caption: 'Widok pracowni' }, work, { textSource: 'auto', isFirstWorkSlide: false })).toEqual({
      value: 'Widok pracowni',
      source: 'photo',
    });
    expect(resolveCaption({ caption: 'Widok pracowni' }, work, { textSource: 'artwork', isFirstWorkSlide: false })).toBeUndefined();

    // Per-field artwork allowances override isFirstWorkSlide: false explicitly
    expect(
      resolveShotText(
        {},
        work,
        {
          isFirstWorkSlide: false,
          allowArtworkTitle: true,
          allowArtworkCaption: true,
          allowArtworkDescription: false,
        },
      ),
    ).toEqual({
      title: { value: work.title, source: 'artwork' },
      caption: { value: '2024, olej na płótnie, 140 × 100 cm', source: 'artwork' },
    });

    // Visibility toggles off suppress cleanly
    expect(
      resolveShotText(shot, work, {
        showTitle: false,
        showDescription: false,
        showCaption: false,
      }),
    ).toEqual({});

    // Caption falls back to work.caption when structured fields absent
    expect(resolveCaption({}, { caption: '2022, Marcel Broodthaers, druk' }, 'auto')).toEqual({
      value: '2022, Marcel Broodthaers, druk',
      source: 'artwork',
    });

    // Shot caption wins over work caption in auto and photo modes
    expect(resolveCaption({ caption: 'Widok pracowni' }, work, 'auto')).toEqual({
      value: 'Widok pracowni',
      source: 'photo',
    });
    expect(resolveCaption({ caption: 'Widok pracowni' }, work, 'artwork')).toEqual({
      value: '2024, olej na płótnie, 140 × 100 cm',
      source: 'artwork',
    });
  });
});
