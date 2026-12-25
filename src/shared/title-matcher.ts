import type { ArtworkObjectEntry } from './types';
import { canonicalNameKey } from './name-key';

export type TitleCandidateSource = 'session' | 'archive';

/** How `matchTitleCandidates` found this candidate. `similar` is the typo tier. */
export type TitleMatchTier = 'exact' | 'prefix' | 'similar';

export interface TitleCandidate extends ArtworkObjectEntry {
  source: TitleCandidateSource;
  /**
   * Filled in by `matchTitleCandidates` only. Candidates built straight from a DB row (preload,
   * register, tests) carry no tier, so the field is optional rather than a second source of truth.
   */
  tier?: TitleMatchTier;
}

/**
 * Normalizes a title or query for case-, accent- and punctuation-insensitive matching.
 * Delegates to the one canonical key so suggestions and duplicate detection agree with the filename step.
 */
export function normalizeTitleQuery(input: string): string {
  return canonicalNameKey(input);
}

function matchTier(candidateNorm: string, queryNorm: string): number {
  if (candidateNorm === queryNorm) return 0;
  if (candidateNorm.startsWith(queryNorm)) return 1;
  const words = candidateNorm.split(/[\s\-_/]+/);
  if (words.some((w) => w.startsWith(queryNorm))) return 2;
  return 3;
}

/**
 * Levenshtein distance, abandoned as soon as it must exceed `max`. Only the caller's threshold
 * matters, so the function never does more work than a rejection needs.
 */
function editDistanceWithin(a: string, b: string, max: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;

  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    const aChar = a[i - 1];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = aChar === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > max) return max + 1;
    const swap = prev;
    prev = curr;
    curr = swap;
  }

  return prev[b.length] <= max ? prev[b.length] : max + 1;
}

/** Typo tolerance: short keys get one edit, longer keys two. */
function similarKey(a: string, b: string): number | null {
  const threshold = b.length < 8 ? 1 : 2;
  const distance = editDistanceWithin(a, b, threshold);
  return distance <= threshold ? distance : null;
}

/**
 * Filters and ranks artwork candidates against `query` using canonical-key substring matching
 * (case-, accent-, dash- and punctuation-insensitive). Session-created works take priority over archive
 * entries within the same match tier so repeated shots of a painting are assigned with Tab.
 */
export function matchTitleCandidates(
  query: string,
  candidates: readonly TitleCandidate[],
  limit = 6,
): TitleCandidate[] {
  const qNorm = normalizeTitleQuery(query);
  if (!qNorm || limit <= 0) return [];

  // Deduplicate by invNo, preferring session entries when both exist
  const uniqueByInv = new Map<string, TitleCandidate>();
  for (const c of candidates) {
    if (!c.title || !c.title.trim()) continue;
    const existing = uniqueByInv.get(c.invNo);
    if (!existing || (existing.source !== 'session' && c.source === 'session')) {
      uniqueByInv.set(c.invNo, c);
    }
  }

  const scored: Array<{
    candidate: TitleCandidate;
    tier: TitleMatchTier;
    rank: number;
    sourceRank: number;
    index: number;
  }> = [];

  for (const candidate of uniqueByInv.values()) {
    const cNorm = normalizeTitleQuery(candidate.title);
    const idx = cNorm.indexOf(qNorm);
    if (idx !== -1) {
      // Containment stays exactly what it was (exact > key-prefix > word-prefix > mid-word); only
      // the public tier collapses those four ranks into exact / prefix.
      const rank = matchTier(cNorm, qNorm);
      scored.push({
        candidate,
        tier: rank === 0 ? 'exact' : 'prefix',
        rank,
        sourceRank: candidate.source === 'session' ? 0 : 1,
        index: idx,
      });
      continue;
    }

    const distance = similarKey(cNorm, qNorm);
    if (distance === null) continue;
    scored.push({
      candidate,
      tier: 'similar',
      // Always below every containment tier, whatever the typo distance.
      rank: 4,
      sourceRank: candidate.source === 'session' ? 0 : 1,
      index: distance,
    });
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.sourceRank !== b.sourceRank) return a.sourceRank - b.sourceRank;
    if (a.index !== b.index) return a.index - b.index;
    return a.candidate.title.localeCompare(b.candidate.title);
  });

  return scored.slice(0, limit).map((s) => ({ ...s.candidate, tier: s.tier }));
}

/**
 * Finds an existing artwork matching `rawTitle` on the canonical name key (case-, accent-, dash- and
 * punctuation-insensitive), preferring session entries over archive entries. Never silently duplicates an
 * exact title — `-no title bajka` and ` no-title-bajka` are the same work.
 */
export function findExactTitleMatch(
  rawTitle: string,
  candidates: readonly TitleCandidate[],
): TitleCandidate | null {
  const target = canonicalNameKey(rawTitle);
  if (!target) return null;

  let archiveMatch: TitleCandidate | null = null;
  for (const c of candidates) {
    if (canonicalNameKey(c.title) === target) {
      if (c.source === 'session') return c;
      if (!archiveMatch) archiveMatch = c;
    }
  }
  return archiveMatch;
}

export type TitleResolutionResult =
  | { kind: 'empty' }
  | { kind: 'existing'; candidate: TitleCandidate }
  | { kind: 'created'; artwork: ArtworkObjectEntry };

/**
 * Resolves a submitted title string against known session + archive candidates:
 * - Empty input returns `{ kind: 'empty' }`.
 * - Case-insensitive exact match resolves to the existing artwork (no duplicate created).
 * - Otherwise invokes `createArtwork` to construct a new session artwork entry.
 */
export function resolveTitleSubmission(
  rawTitle: string,
  candidates: readonly TitleCandidate[],
  createArtwork: (cleanTitle: string) => ArtworkObjectEntry,
): TitleResolutionResult {
  const cleanTitle = rawTitle.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!cleanTitle) {
    return { kind: 'empty' };
  }
  const existing = findExactTitleMatch(cleanTitle, candidates);
  if (existing) {
    return { kind: 'existing', candidate: existing };
  }
  return {
    kind: 'created',
    artwork: createArtwork(cleanTitle),
  };
}

function normalizeYearToken(year: string | null | undefined): string | null {
  if (!year) return null;
  const trimmed = year.trim();
  if (!trimmed) return null;
  const m = trimmed.match(/\b(19|20)\d{2}\b/);
  return m ? m[0] : trimmed.toLowerCase();
}

/**
 * Resolves an artwork across deliveries ("same work, second show"):
 * Matches the canonical name key (case-, accent-, dash- and punctuation-insensitive) AND year.
 * - If `year` is supplied, matches candidates with the same year first, or undated candidates (`year == null`),
 *   never collapsing two works that explicitly carry different creation years.
 * - If `year` is omitted/null, matches any candidate with the same normalized title.
 * - Prefers `'session'` candidates over `'archive'` candidates.
 */
export function findArtworkByTitleAndYear(
  title: string,
  year: string | null | undefined,
  candidates: readonly TitleCandidate[],
): TitleCandidate | null {
  const targetTitle = normalizeTitleQuery(title);
  if (!targetTitle) return null;
  const targetYear = normalizeYearToken(year);

  let best: { candidate: TitleCandidate; tier: number } | null = null;
  for (const c of candidates) {
    if (!c.title || normalizeTitleQuery(c.title) !== targetTitle) continue;
    const candYear = normalizeYearToken(c.year);

    let yearTier: number;
    if (targetYear !== null) {
      if (candYear === targetYear) yearTier = 0;
      else if (candYear === null) yearTier = 2;
      else continue; // Different explicit year -> distinct artwork
    } else {
      yearTier = candYear === null ? 0 : 1;
    }

    const sourceTier = c.source === 'session' ? 0 : 1;
    const combinedTier = yearTier * 2 + sourceTier;
    if (!best || combinedTier < best.tier) {
      best = { candidate: c, tier: combinedTier };
    }
  }

  return best?.candidate ?? null;
}

export interface EventTitleCandidate {
  eventId: string;
  title: string;
  year?: string | null;
  openingDate?: string | null;
}

/**
 * Filters and ranks existing archive events against `query` using canonical-key matching
 * (`normalizeTitleQuery` + `matchTier`). Deduplicates by `eventId` so two shows with the
 * same name in different years remain distinct, ordered newest-first within the same match tier.
 */
export function matchEventCandidates<T extends EventTitleCandidate>(
  query: string,
  events: readonly T[],
  limit = 8,
): T[] {
  const qNorm = normalizeTitleQuery(query);
  if (!qNorm || limit <= 0) return [];

  const uniqueById = new Map<string, T>();
  for (const ev of events) {
    if (!ev.eventId || !ev.title || !ev.title.trim()) continue;
    if (!uniqueById.has(ev.eventId)) {
      uniqueById.set(ev.eventId, ev);
    }
  }

  const scored: Array<{
    event: T;
    tier: number;
    index: number;
    sortDate: string;
  }> = [];

  for (const event of uniqueById.values()) {
    const eNorm = normalizeTitleQuery(event.title);
    const idx = eNorm.indexOf(qNorm);
    if (idx === -1) continue;
    const sortDate = event.openingDate?.trim() || event.year?.trim() || '';
    scored.push({
      event,
      tier: matchTier(eNorm, qNorm),
      index: idx,
      sortDate,
    });
  }

  scored.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.index !== b.index) return a.index - b.index;
    if (a.sortDate !== b.sortDate) return b.sortDate.localeCompare(a.sortDate);
    const titleCmp = a.event.title.localeCompare(b.event.title);
    if (titleCmp !== 0) return titleCmp;
    return a.event.eventId.localeCompare(b.event.eventId);
  });

  return scored.slice(0, limit).map((s) => s.event);
}
