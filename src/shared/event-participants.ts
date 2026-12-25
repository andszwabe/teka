import { normalizeTitleQuery } from './title-matcher';
import type { EventComposition } from './types';

export interface EventParticipant {
  name: string;
  isSelf: boolean;
}

/**
 * Derives show composition strictly from participant count:
 *   0 participants -> 'solo'
 *   1 participant  -> 'duo'
 *   2+             -> 'group'
 * Note: An entry marked `isSelf` still counts toward the participant count (1 -> 'duo').
 */
export function deriveEventComposition(
  participants: ReadonlyArray<{ name: string }>,
): EventComposition {
  const count = participants.filter((p) => p.name.trim().length > 0).length;
  if (count === 0) return 'solo';
  if (count === 1) return 'duo';
  return 'group';
}

/**
 * Checks whether a person name matches any of the artist's own names (accent- and case-insensitive).
 */
export function isSelfPersonName(
  name: string,
  selfNames: ReadonlyArray<string | null | undefined>,
): boolean {
  const norm = normalizeTitleQuery(name);
  if (!norm) return false;
  return selfNames.some((s) => Boolean(s && normalizeTitleQuery(s) === norm));
}

/**
 * Filters and ranks people names (accent- and case-insensitive, prefix-first) from an archive pool.
 */
export function matchPeopleSuggestions(
  query: string,
  pool: ReadonlyArray<string>,
  limit = 8,
): string[] {
  if (limit <= 0) return [];
  const qNorm = normalizeTitleQuery(query);
  const unique = new Map<string, string>();
  for (const raw of pool) {
    const clean = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const key = normalizeTitleQuery(clean);
    if (!key) continue;
    if (!unique.has(key)) unique.set(key, clean);
  }

  if (!qNorm) {
    return Array.from(unique.values())
      .sort((a, b) => a.localeCompare(b))
      .slice(0, limit);
  }

  const scored: Array<{ name: string; tier: number; idx: number }> = [];
  for (const [norm, name] of unique.entries()) {
    const idx = norm.indexOf(qNorm);
    if (idx === -1) continue;
    let tier = 3;
    if (norm === qNorm) tier = 0;
    else if (norm.startsWith(qNorm)) tier = 1;
    else if (norm.split(/[\s\-_/]+/).some((w) => w.startsWith(qNorm))) tier = 2;
    scored.push({ name, tier, idx });
  }

  scored.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.idx !== b.idx) return a.idx - b.idx;
    return a.name.localeCompare(b.name);
  });

  return scored.slice(0, limit).map((s) => s.name);
}
