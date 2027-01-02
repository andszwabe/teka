/** Decides whether a page's own text can be used, so OCR runs only when it cannot. */

/** Private-use, replacement, unassigned and control characters: what a broken font map leaves. */
const BROKEN = /[\p{Co}\p{Cn}\p{Cc}\uFFFD]/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

export function hasUsableText(texts: readonly string[]): boolean {
  const characters = Array.from(texts.join('').replace(/\s+/g, ''));
  if (characters.length === 0) return false;
  const broken = characters.filter((c) => BROKEN.test(c)).length;
  const readable = characters.filter((c) => LETTER_OR_DIGIT.test(c)).length;
  return broken / characters.length < 0.1 && readable / characters.length >= 0.5;
}
