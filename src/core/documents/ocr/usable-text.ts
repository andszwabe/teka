/** Decides whether a page's own text can be used, so OCR runs only when it cannot. */

/** Private-use, replacement, unassigned and control characters: what a broken font map leaves. */
const BROKEN = /[\p{Co}\p{Cn}\p{Cc}\uFFFD]/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** Dot leaders, rules and ornaments are a normal part of good text. */
const LEADERS = /([.\-_·•*=~…—–])\1{2,}/g;
/** Fewer characters than this are too few to call a page's text broken. */
const ENOUGH = 8;

const charactersOf = (texts: readonly string[]): string[] =>
  Array.from(texts.join('').replace(/\s+/g, '').replace(LEADERS, ''));

/** The page does hold text, and it cannot be used: what a broken font map leaves. */
export const hasBrokenText = (texts: readonly string[]): boolean =>
  charactersOf(texts).length >= ENOUGH && !hasUsableText(texts);

export function hasUsableText(texts: readonly string[]): boolean {
  const characters = charactersOf(texts);
  if (characters.length === 0) return false;
  const broken = characters.filter((c) => BROKEN.test(c)).length;
  const readable = characters.filter((c) => LETTER_OR_DIGIT.test(c)).length;
  return broken / characters.length < 0.1 && readable / characters.length >= 0.5;
}
