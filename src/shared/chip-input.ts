import { normalizeTitleQuery } from './title-matcher';

/**
 * A chip field must commit what the artist typed when they leave it, not only on Enter.
 *
 * The case this exists for: typing "oil on canvas" and clicking the next card. Before, the text
 * stayed in the input until Enter was pressed, and switching cards lost it.
 *
 * Returns the value to add, or `null` when there is nothing to add — empty input, or a value the
 * field already holds (compared the same way the suggestion list compares, so `Oil on canvas`
 * does not become a second chip next to `oil on canvas`).
 */
export function resolveChipBlurCommit(
  value: string,
  chips: readonly string[],
): string | null {
  const clean = value.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  const cleanNorm = normalizeTitleQuery(clean);
  if (!cleanNorm) return null;
  for (const chip of chips) {
    if (normalizeTitleQuery(chip) === cleanNorm) return null;
  }
  return clean;
}
