import { describe, expect, it } from 'vitest';
import { resolveChipBlurCommit } from '../../src/shared/chip-input';

/**
 * The rule: leaving a chip field commits what is in it. Enter is a shortcut, not a requirement —
 * typing `oil on canvas` and clicking the next card must keep the value.
 */
describe('chip commit on blur', () => {
  it('commits a typed value that is not already a chip', () => {
    expect(resolveChipBlurCommit('oil on canvas', [])).toBe('oil on canvas');
    expect(resolveChipBlurCommit('  linen  ', ['oil on canvas'])).toBe('linen');
  });

  it('commits nothing for empty input or whitespace', () => {
    expect(resolveChipBlurCommit('', [])).toBe(null);
    expect(resolveChipBlurCommit('   ', ['charcoal'])).toBe(null);
  });

  it('does not add a chip the field already holds, in any casing', () => {
    expect(resolveChipBlurCommit('charcoal', ['charcoal'])).toBe(null);
    expect(resolveChipBlurCommit('  CHARCOAL ', ['Charcoal'])).toBe(null);
    expect(resolveChipBlurCommit('on canvas', ['on canvas', 'charcoal'])).toBe(null);
  });

  it('keeps the artist’s diacritics and collapses inner whitespace', () => {
    expect(resolveChipBlurCommit('papier   czerpany', [])).toBe('papier czerpany');
    expect(resolveChipBlurCommit('Żółć', [])).toBe('Żółć');
  });
});
