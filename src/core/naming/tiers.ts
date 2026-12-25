/**
 * Tier tokens are the vocabulary that tells an artist, an OS file browser and an agent what a given image is, without
 * opening it.
 *
 * The two tiers (owner's decisions D-90 and D-94): `master` is the edited, colour-corrected image at the highest
 * resolution stored; `web` is the compressed image made for sending and posting. Lowercase throughout and never
 * localised — one fixed ASCII set for every user, or cross-vault search and uniqueness break.
 *
 * A camera original is not a tier: it never enters the archive. Originals live in the import session's `raw/` folder
 * under their camera names, untouched (docs/59).
 *
 * The token is not decoration on the end of a name — it is a grouping key. A web image lives flat in the artwork folder,
 * while master and raw live in their own child folders AND repeat the token in the filename, so the same set still
 * groups correctly if someone flattens the folder or searches across the whole vault.
 */
export const TIER_TOKENS = {
  /** The edited, colour-corrected image at the highest resolution stored. Stays in the vault. */
  master: 'master',
  /** The compressed image made for sending, posting and printing small. The one that is shared. */
  web: 'web',
} as const;

export type NamingTier = keyof typeof TIER_TOKENS;

/** Token for a tier, e.g. `master`, `web`, `raw`. */
export function tierToken(tier: NamingTier): string {
  return TIER_TOKENS[tier];
}

/** Child folder that holds a tier's files inside the artwork folder, or `null` for the folder root. */
export function tierSubfolderSuffix(tier: NamingTier): string | null {
  return tier === 'web' ? null : `_${TIER_TOKENS[tier]}`;
}

/**
 * Matches a tier token inside a stem, e.g. `nocne-2026_40x30cm_web` or `nocne-2026_40x30cm_master_01`.
 * Only for stems whose token sits where the namer puts it; use `stripTierToken()` for anything off disk.
 */
export const TIER_TOKEN_IN_STEM_RE = /_(master|web)(?=_|$)/i;

/** A segment that is a physical dimension, e.g. `40x30cm` or `45.5x60cm`. */
const DIMENSION_SEGMENT_RE = /^\d+(?:[.,]\d+)?x\d+(?:[.,]\d+)?cm$/i;

/** A segment that is nothing but a tier token. */
const TOKEN_SEGMENT_RE = /^(master|web)$/i;

/**
 * A bare word is not evidence of a tier: `studio_raw_only.cr3` is a title, not a raw token followed by a variant.
 * A token segment is only believed when it is where the namer puts it — last in the stem, immediately after the
 * dimensions, or followed by a sequence number (`…_master_01`).
 */
function isTokenSegmentPosition(segments: string[], index: number): boolean {
  const isLast = index === segments.length - 1;
  const afterDimensions = DIMENSION_SEGMENT_RE.test(segments[index - 1] ?? '');
  const beforeSequence = /^\d{1,3}$/.test(segments[index + 1] ?? '');
  return isLast || afterDimensions || beforeSequence;
}


/** Matches a master child folder (`<work>_master`). */
export function isMasterTierFolder(folderName: string): boolean {
  return /_master$/i.test(folderName);
}

/**
 * Strips a tier token from a stem so grouping and title parsing see the same base. A token is only removed where the
 * namer would have put it, so a delivered file whose title merely contains the word `raw` or `web` keeps its name.
 */
export function stripTierToken(stem: string): string {
  const segments = stem.split('_');
  for (let i = segments.length - 1; i >= 1; i--) {
    if (!TOKEN_SEGMENT_RE.test(segments[i])) continue;
    if (!isTokenSegmentPosition(segments, i)) continue;
    segments.splice(i, 1);
    return segments.join('_');
  }
  return stem;
}
