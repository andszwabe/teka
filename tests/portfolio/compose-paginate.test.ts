import { describe, expect, it } from 'vitest';
import {
  maxTextTier,
  PAGINATE_THRESHOLDS,
  paginateText,
  splitSentences,
  stepDownTextTier,
} from '../../src/core/portfolio/paginate';
import { measureTextLength, PARAGRAPH_BREAK_WEIGHT } from '../../src/core/portfolio/text';

const POLISH_PANGRAM = 'Zażółć gęślą jaźń — ą ć ę ł ń ó ś ź ż Ą Ć Ę Ł Ń Ó Ś Ź Ż.';

describe('paginateText and helpers', () => {
  describe('splitSentences', () => {
    it('splits standard sentences while preserving decimals, versions, and emails', () => {
      const input =
        'Panel measures 2.5 m in width for v1.0. Contact studio@example.invalid for details! Is it framed?';
      expect(splitSentences(input)).toEqual([
        'Panel measures 2.5 m in width for v1.0.',
        'Contact studio@example.invalid for details!',
        'Is it framed?',
      ]);
    });

    it('handles Polish quotes, ellipsis, and stacked punctuation', () => {
      const input = '„Szkic z pracowni.” Drugie zdanie… Czy naprawdę?! Koniec.';
      expect(splitSentences(input)).toEqual([
        '„Szkic z pracowni.”',
        'Drugie zdanie…',
        'Czy naprawdę?!',
        'Koniec.',
      ]);
    });

    it('returns empty array for absent or whitespace-only text', () => {
      expect(splitSentences('')).toEqual([]);
      expect(splitSentences('   \n\t  ')).toEqual([]);
    });
  });

  describe('paginateText boundaries', () => {
    it('returns empty result for absent or whitespace text', () => {
      expect(paginateText(null)).toEqual({ pages: [], didSplit: false, splittable: false });
      expect(paginateText(undefined)).toEqual({ pages: [], didSplit: false, splittable: false });
      expect(paginateText('   \n\n\t  ')).toEqual({ pages: [], didSplit: false, splittable: false });
    });

    it('does not split at exactly 2100 characters and splits at 2101', () => {
      const exact2100 = `${'a'.repeat(1000)} ${'b'.repeat(1099)}`;
      expect(measureTextLength(exact2100)).toBe(PAGINATE_THRESHOLDS.FIRST_PAGE_MAX_LENGTH);
      const fit = paginateText(exact2100);
      expect(fit.didSplit).toBe(false);
      expect(fit.pages).toEqual([exact2100]);

      const len2101 = `${'a'.repeat(1000)} ${'b'.repeat(1100)}`;
      expect(measureTextLength(len2101)).toBe(2101);
      const split = paginateText(len2101);
      expect(split.didSplit).toBe(true);
      expect(split.pages.length).toBe(2);
      expect(split.pages.join(' ')).toBe(len2101);
    });

    it('uses 3000 as intro first-page limit (3000 fits, 3001 splits)', () => {
      expect(PAGINATE_THRESHOLDS.INTRO_FIRST_PAGE_MAX_LENGTH).toBe(3000);
      const exact3000 = `${'a'.repeat(1500)} ${'b'.repeat(1499)}`;
      expect(measureTextLength(exact3000)).toBe(3000);
      expect(
        paginateText(exact3000, {
          firstPageMaxLength: PAGINATE_THRESHOLDS.INTRO_FIRST_PAGE_MAX_LENGTH,
        }).didSplit,
      ).toBe(false);

      const len3001 = `${'a'.repeat(1500)} ${'b'.repeat(1500)}`;
      expect(measureTextLength(len3001)).toBe(3001);
      const split = paginateText(len3001, {
        firstPageMaxLength: PAGINATE_THRESHOLDS.INTRO_FIRST_PAGE_MAX_LENGTH,
      });
      expect(split.didSplit).toBe(true);
      expect(split.pages.length).toBe(2);
    });

    it('counts paragraph break weight (+60) when deciding split boundary', () => {
      const p1 = 'A'.repeat(1020);
      const p2 = 'B'.repeat(1021);
      const combined = `${p1}\n\n${p2}`;
      expect(measureTextLength(combined)).toBe(1020 + 1021 + PARAGRAPH_BREAK_WEIGHT);
      const res = paginateText(combined);
      expect(res.didSplit).toBe(true);
      expect(res.pages).toEqual([p1, p2]);
    });

    it('prefers paragraph boundaries over sentence boundaries', () => {
      const p1 = 'Pierwszy akapit. Drugie zdanie w akapicie.';
      const p2 = 'Drugi akapit krótki. Kolejne zdanie tutaj.';
      const res = paginateText(`${p1}\n\n${p2}`, {
        firstPageMaxLength: 80,
        continuationMaxLength: 200,
      });
      expect(res.pages).toEqual([p1, p2]);
    });

    it('splits continuation pages at 3000 vs 3001 effective length', () => {
      const lead = 'Lead paragraph.';
      const contExact = 'c'.repeat(1500) + ' ' + 'd'.repeat(1499);
      expect(measureTextLength(contExact)).toBe(3000);
      const fit = paginateText(`${lead}\n\n${contExact}`);
      expect(fit.pages.length).toBe(2);
      expect(fit.pages[0]).toBe(lead);
      expect(fit.pages[1]).toBe(contExact);

      const contOver = `${'c'.repeat(1500)} ${'d'.repeat(1500)}`;
      expect(measureTextLength(contOver)).toBe(3001);
      const split = paginateText(`${lead}\n\n${contOver}`);
      expect(split.pages.length).toBe(3);
      expect(split.pages[0]).toBe(lead);
      expect(split.pages[1]).toBe('c'.repeat(1500));
      expect(split.pages[2]).toBe('d'.repeat(1500));
    });

    it('falls back to sentence, then word, then Unicode code-point split without breaking Polish chars', () => {
      // Single paragraph, multiple sentences exceeding budget
      const s1 = `${POLISH_PANGRAM} `.repeat(3).trim();
      const s2 = 'Drugie zdanie po polsku: Łódź, Źdźbło, Żółty.';
      const bySentence = paginateText(`${s1} ${s2}`, {
        firstPageMaxLength: Array.from(s1).length + 5,
        continuationMaxLength: 3000,
      });
      expect(bySentence.pages).toEqual([s1, s2]);

      // Single giant sentence with words
      const words = `${'łąćęńóśźż '.repeat(6)}koniec`;
      const byWord = paginateText(words, {
        firstPageMaxLength: 25,
        continuationMaxLength: 25,
      });
      expect(byWord.didSplit).toBe(true);
      expect(byWord.pages.join(' ')).toBe(words);
      for (const page of byWord.pages) {
        expect(Array.from(page).length).toBeLessThanOrEqual(25);
      }

      // Single unbroken Polish token split strictly by Unicode code points
      const unbroken = 'ąęłńóśźż'.repeat(5);
      const byCodePoint = paginateText(unbroken, {
        firstPageMaxLength: 10,
        continuationMaxLength: 15,
      });
      expect(byCodePoint.pages.join('')).toBe(unbroken);
      expect(Array.from(byCodePoint.pages[0]).length).toBe(10);
      expect(Array.from(byCodePoint.pages[1]).length).toBe(15);
      expect(Array.from(byCodePoint.pages[2]).length).toBe(15);
    });

    it('handles forceSplit on paragraphs, sentences, words, and unsplittable single token', () => {
      const twoParas = 'Short first paragraph.\n\nShort second paragraph.';
      const paraRes = paginateText(twoParas, { forceSplit: true });
      expect(paraRes.didSplit).toBe(true);
      expect(paraRes.splittable).toBe(true);
      expect(paraRes.pages).toEqual(['Short first paragraph.', 'Short second paragraph.']);

      const twoSentences = 'First short sentence. Second short sentence.';
      const sentRes = paginateText(twoSentences, { forceSplit: true });
      expect(sentRes.didSplit).toBe(true);
      expect(sentRes.pages).toEqual(['First short sentence.', 'Second short sentence.']);

      const fourWords = 'alpha beta gamma delta';
      const wordRes = paginateText(fourWords, { forceSplit: true });
      expect(wordRes.didSplit).toBe(true);
      expect(wordRes.pages.join(' ')).toBe(fourWords);

      const singleToken = 'UnsplittableToken';
      const unsplittableRes = paginateText(singleToken, { forceSplit: true });
      expect(unsplittableRes).toEqual({
        pages: ['UnsplittableToken'],
        didSplit: false,
        splittable: false,
      });
    });
  });

  describe('tier helpers', () => {
    it('steps S -> M -> L and leaves none and XL unchanged', () => {
      expect(stepDownTextTier('none', 1)).toBe('none');
      expect(stepDownTextTier('S', 0)).toBe('S');
      expect(stepDownTextTier('S', 1)).toBe('M');
      expect(stepDownTextTier('S', 2)).toBe('L');
      expect(stepDownTextTier('S', 5)).toBe('L');
      expect(stepDownTextTier('M', 1)).toBe('L');
      expect(stepDownTextTier('L', 2)).toBe('L');
      expect(stepDownTextTier('XL', 2)).toBe('XL');
      expect(stepDownTextTier('S', -1)).toBe('S');
    });

    it('returns the larger tier', () => {
      expect(maxTextTier('none', 'S')).toBe('S');
      expect(maxTextTier('M', 'S')).toBe('M');
      expect(maxTextTier('L', 'XL')).toBe('XL');
    });
  });
});
