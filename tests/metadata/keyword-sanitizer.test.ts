import { describe, expect, it } from 'vitest';
import { buildKeywordPatchArgs } from '../../src/core/metadata/write-plan';
import {
  assertValidKeyword,
  dedupeKeywords,
  extractLegacyTekaTokens,
  isLegacyTekaToken,
  KeywordValidationError,
  MAX_KEYWORD_UTF8_BYTES,
  normalizeKeywordKey,
  sanitizeKeyword,
  sanitizeKeywordDraft,
  utf8ByteLength,
} from '../../src/shared/keywords';
import { LEGACY_TOKENS_SIX, LOOKALIKE_FOREIGN_KEYWORDS_FIVE } from '../fixtures/metadata-fixtures';

describe('Test #3: Shared keyword sanitizer, 64-byte UTF-8 truncation guard, and closed legacy vocabulary', () => {
  it('rejects >64 UTF-8 bytes without silent truncation (both ASCII and multi-byte Polish)', () => {
    const ascii70 = 'a'.repeat(70);
    const resAscii = sanitizeKeyword(ascii70);
    expect(resAscii.ok).toBe(false);
    if (!resAscii.ok) {
      expect(resAscii.reason).toBe('too_long_utf8_bytes');
      expect(resAscii.byteLength).toBe(70);
    }

    // 33 Polish 'Ł' characters = 33 chars, 66 UTF-8 bytes (> 64 bytes!)
    const polish66Bytes = 'Ł'.repeat(33);
    expect(polish66Bytes.length).toBe(33);
    expect(utf8ByteLength(polish66Bytes)).toBe(66);
    const resPolishOver = sanitizeKeyword(polish66Bytes);
    expect(resPolishOver.ok).toBe(false);
    if (!resPolishOver.ok) {
      expect(resPolishOver.reason).toBe('too_long_utf8_bytes');
      expect(resPolishOver.byteLength).toBe(66);
    }

    // 32 Polish 'Ł' characters = 64 UTF-8 bytes (exact boundary -> accepted)
    const polish64Bytes = 'Ł'.repeat(32);
    const resExact = sanitizeKeyword(polish64Bytes);
    expect(resExact).toEqual({
      ok: true,
      value: polish64Bytes,
      byteLength: MAX_KEYWORD_UTF8_BYTES,
    });

    // Write plan throws KeywordValidationError before ExifTool can ever be invoked
    expect(() => assertValidKeyword(ascii70)).toThrow(KeywordValidationError);
    expect(() => buildKeywordPatchArgs({ add: [polish66Bytes] })).toThrow(KeywordValidationError);
  });

  it('enforces Obsidian hashtag rules (# stripping, space->hyphen, disallowed chars, all-digits guard, nested /)', () => {
    expect(sanitizeKeyword('  ##Oil Study!!  ')).toEqual({
      ok: true,
      value: 'Oil-Study',
      byteLength: 9,
    });

    expect(sanitizeKeyword('#series/2026/Łódź study')).toEqual({
      ok: true,
      value: 'series/2026/Łódź-study',
      byteLength: utf8ByteLength('series/2026/Łódź-study'),
    });

    expect(sanitizeKeyword('1984')).toMatchObject({
      ok: false,
      reason: 'all_digits',
    });

    expect(sanitizeKeyword('y1984')).toEqual({
      ok: true,
      value: 'y1984',
      byteLength: 5,
    });

    expect(sanitizeKeyword('   ### --- ///   ')).toMatchObject({
      ok: false,
      reason: 'empty',
    });

    // Live keystroke sanitizer preserves trailing '-' or '/' while typing
    expect(sanitizeKeywordDraft('#series/2026 ')).toBe('series/2026-');
    expect(sanitizeKeywordDraft('###night  sky!')).toBe('night-sky');
  });

  it('deduplicates NFC case-insensitively while preserving the first spelling seen', () => {
    expect(normalizeKeywordKey('Ło\u0301dz\u0301')).toBe('łódź');
    expect(dedupeKeywords(['Ło\u0301dz\u0301', 'łódź', 'Oil-Study', 'oil-study', '  '])).toEqual([
      'Ło\u0301dz\u0301',
      'Oil-Study',
    ]);
  });

  it('matches ONLY the exact closed legacy token vocabulary and never look-alikes or project:*', () => {
    for (const token of LEGACY_TOKENS_SIX) {
      expect(isLegacyTekaToken(token)).toBe(true);
    }
    expect(isLegacyTekaToken('teka:auto-jpeg')).toBe(true);
    expect(isLegacyTekaToken('event-year:2026')).toBe(true);
    expect(isLegacyTekaToken('event-open:2026-03-01')).toBe(true);
    expect(isLegacyTekaToken('event-close:2026-05-02')).toBe(true);
    expect(isLegacyTekaToken('shot:installation view')).toBe(true);

    for (const foreign of [
      ...LOOKALIKE_FOREIGN_KEYWORDS_FIVE,
      'project:legacy-tag',
      'client:museum',
      'event-year:9999',
      'event-open:not-a-date',
      '1984',
    ]) {
      expect(isLegacyTekaToken(foreign)).toBe(false);
    }

    expect(
      extractLegacyTekaTokens([
        'client:museum',
        'type:artwork',
        'type:monograph',
        'shot:wall',
        'shot:overhead',
      ]),
    ).toEqual(['type:artwork', 'shot:wall']);
  });
});
