import crypto from 'node:crypto';
import type {
  LayoutId,
  ShotId,
  ShotIdentityFile,
  ShotIdentityRef,
  SlideId,
  SlideKind,
  VersionId,
  WorkId,
} from './types';

const SLUG_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const WHITESPACE_RE = /\s/;
const MAX_WORK_ID_LENGTH = 256;
const MAX_SHOT_ID_LENGTH = 256;
const MAX_SLIDE_ID_LENGTH = 128;
const MAX_SLUG_LENGTH = 64;

const POLISH_STROKE_MAP: Record<string, string> = {
  ł: 'l',
  Ł: 'L',
};

const ROLE_PRIORITY: Record<string, number> = {
  master: 0,
  web: 1,
  raw: 2,
  other: 3,
  sidecar: 4,
};

function shortSha256(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 16);
}

function uniqueSorted(values: Iterable<string>): string[] {
  return Array.from(new Set(values)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function nonEmptyTrimmed(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function isValidWorkId(value: unknown): value is WorkId {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_WORK_ID_LENGTH &&
    value.trim() === value &&
    !hasControlChar(value)
  );
}

export function isValidShotId(value: unknown): value is ShotId {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_SHOT_ID_LENGTH &&
    value.trim() === value &&
    !hasControlChar(value)
  );
}

export function isValidSlideId(value: unknown): value is SlideId {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_SLIDE_ID_LENGTH &&
    !hasControlChar(value) &&
    !WHITESPACE_RE.test(value) &&
    !value.includes('/') &&
    !value.includes('\\')
  );
}

export function isValidVersionId(value: unknown): value is VersionId {
  return typeof value === 'string' && SLUG_ID_RE.test(value);
}

export function isValidLayoutId(value: unknown): value is LayoutId {
  return typeof value === 'string' && SLUG_ID_RE.test(value);
}

/**
 * Generates a filename-safe lowercase `VersionId` slug from a human-readable name,
 * transliterating diacritics (including Polish `ł`/`Ł`) and resolving collisions with `-2`, `-3`, ...
 */
export function slugifyVersionId(name: string, existingIds?: ReadonlySet<string>): VersionId {
  const folded = name
    .replace(/[łŁ]/g, (ch) => POLISH_STROKE_MAP[ch] ?? ch)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  const base = (folded || 'portfolio').slice(0, MAX_SLUG_LENGTH).replace(/-+$/g, '') || 'portfolio';
  if (!existingIds || !existingIds.has(base)) return base;

  for (let n = 2; ; n += 1) {
    const suffix = `-${n}`;
    const trimmedBase = base.slice(0, MAX_SLUG_LENGTH - suffix.length).replace(/-+$/g, '') || 'p';
    const candidate = `${trimmedBase}${suffix}`;
    if (!existingIds.has(candidate)) return candidate;
  }
}

/**
 * Deterministic slide identifier: `sl_<16hex>` over a NUL-delimited tuple so field boundaries
 * never collide. Retained once pinned inside `Version.slides`.
 */
export function buildSlideId(
  kind: SlideKind,
  sourceId: string,
  leadShotId?: ShotId | null,
  pageIndex = 0,
): SlideId {
  const parts = [kind, sourceId, leadShotId ?? ''];
  if (pageIndex > 0) parts.push(String(pageIndex));
  return `sl_${shortSha256(parts.join('\0'))}`;
}

function fileContentToken(file: ShotIdentityFile): string | null {
  const imageHash = nonEmptyTrimmed(file.imageDataHash);
  if (imageHash) return `img:${imageHash}`;
  const sampleHash = nonEmptyTrimmed(file.headTailHash);
  if (sampleHash) return `sample:${sampleHash}`;
  return null;
}

function fileAnchorToken(file: ShotIdentityFile): string | null {
  const content = fileContentToken(file);
  if (content) return content;
  const docId = nonEmptyTrimmed(file.xmpDocId);
  if (docId) return `doc:${docId}`;
  const origId = nonEmptyTrimmed(file.originalDocumentId);
  if (origId) return `orig:${origId}`;
  return null;
}

function roleRank(role: string | undefined): number {
  if (!role) return 3;
  return ROLE_PRIORITY[role] ?? 3;
}

/**
 * Extracts sorted, deduplicated durable identity tokens across all files of a shot (no paths).
 */
export function extractShotIdentityTokens(files: readonly ShotIdentityFile[]): {
  documentIds: string[];
  contentHashes: string[];
  originalDocumentIds: string[];
} {
  const documentIds: string[] = [];
  const contentHashes: string[] = [];
  const originalDocumentIds: string[] = [];

  for (const file of files) {
    const docId = nonEmptyTrimmed(file.xmpDocId);
    if (docId) documentIds.push(docId);
    const imageHash = nonEmptyTrimmed(file.imageDataHash);
    if (imageHash) contentHashes.push(`img:${imageHash}`);
    const sampleHash = nonEmptyTrimmed(file.headTailHash);
    if (sampleHash) contentHashes.push(`sample:${sampleHash}`);
    const origId = nonEmptyTrimmed(file.originalDocumentId);
    if (origId) originalDocumentIds.push(origId);
  }

  return {
    documentIds: uniqueSorted(documentIds),
    contentHashes: uniqueSorted(contentHashes),
    originalDocumentIds: uniqueSorted(originalDocumentIds),
  };
}

/**
 * Derives a deterministic, rename- and move-proof `ShotId` (`sh_<16hex>`) from a shot's files.
 * Ranks media files by role (`master` > `web` > `raw` > `other` > `sidecar`), prefers
 * metadata-invariant `imageDataHash` over RAW `headTailHash`, `xmpDocId`, and `originalDocumentId`,
 * and tie-breaks lexicographically by token (never by filename or path).
 * Returns `null` when no file carries any durable identity token.
 */
export function deriveShotId(files: readonly ShotIdentityFile[]): ShotId | null {
  let bestRank = Infinity;
  let bestToken: string | null = null;

  for (const file of files) {
    const token = fileAnchorToken(file);
    if (!token) continue;
    const rank = roleRank(file.imageRole);
    if (
      rank < bestRank ||
      (rank === bestRank && (bestToken === null || token < bestToken))
    ) {
      bestRank = rank;
      bestToken = token;
    }
  }

  return bestToken ? `sh_${shortSha256(bestToken)}` : null;
}

/**
 * Resolves a shot's durable `ShotId`: checks `Master.shotRefs` first
 * (`documentIds` > `contentHashes` > `originalDocumentIds`) so adjustments survive in-place pixel
 * retouching and adding master/web siblings, then falls back to `deriveShotId(files)`.
 */
export function resolveShotId(
  files: readonly ShotIdentityFile[],
  shotRefs?: Readonly<Record<ShotId, ShotIdentityRef>>,
): ShotId | null {
  if (shotRefs) {
    const tokens = extractShotIdentityTokens(files);
    const docSet = new Set(tokens.documentIds);
    const hashSet = new Set(tokens.contentHashes);
    const origSet = new Set(tokens.originalDocumentIds);
    const sortedRefIds = Object.keys(shotRefs).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    if (docSet.size > 0) {
      for (const shotId of sortedRefIds) {
        if (shotRefs[shotId].documentIds?.some((id) => docSet.has(id))) return shotId;
      }
    }
    if (hashSet.size > 0) {
      for (const shotId of sortedRefIds) {
        if (shotRefs[shotId].contentHashes?.some((h) => hashSet.has(h))) return shotId;
      }
    }
    if (origSet.size > 0) {
      for (const shotId of sortedRefIds) {
        if (shotRefs[shotId].originalDocumentIds?.some((id) => origSet.has(id))) return shotId;
      }
    }
  }

  return deriveShotId(files);
}

/**
 * Merges a shot's current durable identity tokens into `shotRefs[shotId]` (sorted, deduplicated,
 * never storing paths) and returns the updated `ShotIdentityRef`.
 */
export function recordShotRef(
  shotRefs: Record<ShotId, ShotIdentityRef>,
  shotId: ShotId,
  files: readonly ShotIdentityFile[],
): ShotIdentityRef {
  const existing = shotRefs[shotId] ?? {};
  const incoming = extractShotIdentityTokens(files);

  const documentIds = uniqueSorted([...(existing.documentIds ?? []), ...incoming.documentIds]);
  const contentHashes = uniqueSorted([...(existing.contentHashes ?? []), ...incoming.contentHashes]);
  const originalDocumentIds = uniqueSorted([
    ...(existing.originalDocumentIds ?? []),
    ...incoming.originalDocumentIds,
  ]);

  const merged: ShotIdentityRef = {
    ...(documentIds.length > 0 ? { documentIds } : {}),
    ...(contentHashes.length > 0 ? { contentHashes } : {}),
    ...(originalDocumentIds.length > 0 ? { originalDocumentIds } : {}),
  };
  shotRefs[shotId] = merged;
  return merged;
}
