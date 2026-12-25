/**
 * RT-09 / N-26: `AOCreator` is the ordered list of display names, all equal. There is no "main artist" and no
 * group-work type; "joint effort" is derived — `count(creators) > 1` — never stored. Person ids exist only in the index.
 */

/** The creator fields an artwork entry or summary carries (`creators` is authoritative, `creator` its first-value mirror). */
export interface CreatorCarrier {
  creators?: readonly string[] | null;
  creator?: string | null;
}

function identityKey(name: string): string {
  return name.normalize('NFC').toLocaleLowerCase();
}

/**
 * Normalise a raw creator list to ordered display names: trimmed, NFC, blanks dropped, order kept. A name repeated
 * (same text ignoring case) is the same person credited twice, so only its first occurrence stays — otherwise a
 * duplicate would fake a joint effort. Names are never split on commas or semicolons: they may legitimately contain both.
 */
export function normalizeCreatorList(raw: Iterable<unknown>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const name = item.trim().normalize('NFC');
    if (name.length === 0) continue;
    const key = identityKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/** The work's creators in order: the list when present, else the single mirror, else none. */
export function resolveCreators(entry: CreatorCarrier | null | undefined): string[] {
  if (!entry) return [];
  if (entry.creators && entry.creators.length > 0) return normalizeCreatorList(entry.creators);
  return entry.creator ? normalizeCreatorList([entry.creator]) : [];
}

/** Joint effort is derived: a work credits more than one creator. */
export function isJointEffort(entry: CreatorCarrier | null | undefined): boolean {
  return resolveCreators(entry).length > 1;
}
