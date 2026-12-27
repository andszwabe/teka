/**
 * S5B-08 §3 — `XMP-teka:LockedFields` enforcement.
 *
 * The bag itself is stored by the S1 plumbing (namespace/config/reader/write-plan). This module owns
 * the closed key set, the tag mapping a lock protects, the differential `lockPatch`, and the pure
 * "hold the on-disk value" transform applied before the write plan derives anything from metadata.
 *
 * A lock is a value lock, not a write skip: `applyFieldLocks` copies the on-disk value back into the
 * incoming metadata, so the plan re-emits the same value and the write still happens. `LockedFields`
 * is deliberately outside `LOCK_KEYS` — the bag can never lock itself.
 */

import type { ArtworkObjectEntry, DualLayerMetadata } from '../../shared/types';
import { toNfc } from '../naming/unicode';

/** The closed set of lockable fields. Unknown keys are ignored on read and refused on write. */
export const LOCK_KEYS = [
  'eventTitle',
  'eventYear',
  'openingDate',
  'closingDate',
  'venue',
  'city',
  'country',
  'curator',
  'photographer',
  'credit',
  'copyright',
  'artwork.title',
  'artwork.year',
  'artwork.medium',
  'artwork.dimensions',
] as const;

export type LockKey = (typeof LOCK_KEYS)[number];

const LOCK_KEY_SET: ReadonlySet<string> = new Set(LOCK_KEYS);

export interface LockTagPath {
  /** ExifTool tag name as returned by `readRawTags`. */
  tag: string;
  /** Struct field path; absent for a whole-tag value. */
  path?: readonly string[];
}

/**
 * The projected tag paths each lock protects. A struct tag such as `LocationShown` or
 * `ArtworkOrObject` carries several fields; snapshotting the whole struct would make one lock react
 * to unrelated edits, and snapshotting nothing (the S2 coercion) would miss a real change.
 *
 * `eventTitle` maps to its own `XMP-iptcExt:Event` only. The title family is listed under
 * `artwork.title`; on a view those tags are derived from `eventTitle`, so the snapshot includes
 * them only when the file actually carries an `ArtworkOrObject` entry.
 */
export const LOCK_TAG_PATHS: Readonly<Record<LockKey, readonly LockTagPath[]>> = Object.freeze({
  eventTitle: [{ tag: 'XMP-iptcExt:Event' }],
  eventYear: [{ tag: 'XMP-teka:EventYear' }],
  openingDate: [{ tag: 'XMP-teka:EventOpen' }],
  closingDate: [{ tag: 'XMP-teka:EventClose' }],
  venue: [
    { tag: 'XMP-iptcExt:LocationShown', path: ['Sublocation'] },
    { tag: 'IPTC:Sub-location' },
  ],
  city: [
    { tag: 'XMP-iptcExt:LocationShown', path: ['City'] },
    { tag: 'IPTC:City' },
  ],
  country: [
    { tag: 'XMP-iptcExt:LocationShown', path: ['CountryName'] },
    { tag: 'IPTC:Country-PrimaryLocationName' },
  ],
  curator: [{ tag: 'XMP-iptcExt:Contributor' }],
  photographer: [
    { tag: 'XMP-dc:Creator' },
    { tag: 'IPTC:By-line' },
  ],
  credit: [
    { tag: 'XMP-photoshop:Credit' },
    { tag: 'IPTC:Credit' },
  ],
  copyright: [
    { tag: 'XMP-dc:Rights' },
    { tag: 'IPTC:CopyrightNotice' },
  ],
  'artwork.title': [
    { tag: 'XMP-iptcExt:ArtworkOrObject', path: ['AOTitle'] },
    { tag: 'XMP-dc:Title' },
    { tag: 'IPTC:ObjectName' },
    { tag: 'XMP-photoshop:Headline' },
    { tag: 'IPTC:Headline' },
  ],
  'artwork.year': [
    { tag: 'XMP-iptcExt:ArtworkOrObject', path: ['AODateCreated'] },
    { tag: 'XMP-iptcExt:ArtworkOrObject', path: ['AOCircaDateCreated'] },
  ],
  'artwork.medium': [
    { tag: 'XMP-iptcExt:ArtworkOrObject', path: ['AOPhysicalDescription'] },
    { tag: 'XMP-teka:MediumParts' },
  ],
  'artwork.dimensions': [
    { tag: 'XMP-iptcExt:ArtworkOrObject', path: ['AOPhysicalDescription'] },
  ],
});

/**
 * Every tag name `buildDualLayerWritePlan` emits for a field — including its IPTC mirror and the
 * primary title family, because a half lock is a bug. Kept for compatibility; derived from
 * `LOCK_TAG_PATHS`.
 */
export const LOCK_FIELD_TAGS: Readonly<Record<LockKey, readonly string[]>> = Object.freeze(
  Object.fromEntries(
    LOCK_KEYS.map((key) => [
      key,
      Array.from(new Set(LOCK_TAG_PATHS[key].map((entry) => entry.tag))),
    ]),
  ) as unknown as Record<LockKey, readonly string[]>,
);

/** Stable snapshot key for one projected tag path. */
export function lockTagPathKey(entry: LockTagPath): string {
  return entry.path && entry.path.length > 0 ? `${entry.tag}#${entry.path.join('.')}` : entry.tag;
}

export interface LockPatch {
  lock?: readonly LockKey[];
  unlock?: readonly LockKey[];
}

export class UnknownLockKeyError extends Error {
  readonly keys: string[];

  constructor(keys: readonly string[]) {
    const unique = Array.from(new Set(keys)).sort();
    super(`Unknown field lock key(s): ${unique.join(', ')}`);
    this.name = 'UnknownLockKeyError';
    this.keys = unique;
  }
}

export class LockPatchConflictError extends Error {
  readonly keys: string[];

  constructor(keys: readonly string[]) {
    const unique = Array.from(new Set(keys)).sort();
    super(`Lock patch names the same key in both lock and unlock: ${unique.join(', ')}`);
    this.name = 'LockPatchConflictError';
    this.keys = unique;
  }
}

export class LockedFieldViolationError extends Error {
  readonly keys: string[];
  readonly tags: string[];
  readonly filePath?: string;

  constructor(keys: readonly string[], tags: readonly string[] = [], filePath?: string) {
    const uniqueKeys = Array.from(new Set(keys)).sort();
    const uniqueTags = Array.from(new Set(tags)).sort();
    super(
      `Locked field violation${filePath ? ` for ${filePath}` : ''}: ${uniqueKeys.join(', ') || 'unknown key'}` +
        (uniqueTags.length > 0 ? ` (differing tags: ${uniqueTags.join(', ')})` : ''),
    );
    this.name = 'LockedFieldViolationError';
    this.keys = uniqueKeys;
    this.tags = uniqueTags;
    if (filePath !== undefined) this.filePath = filePath;
  }
}

function rawLockItems(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' || typeof value === 'number') return [value];
  return [];
}

/**
 * Reads `XMP-teka:LockedFields` from raw ExifTool tags. Accepts a bag represented as a string or an
 * array; trims, drops empties, dedupes in on-disk order, and silently ignores foreign keys (reading
 * never throws).
 */
export function parseLockedFields(raw: Record<string, unknown>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of rawLockItems(raw['XMP-teka:LockedFields'])) {
    if (typeof item !== 'string') continue;
    const key = item.trim();
    if (!key || seen.has(key) || !LOCK_KEY_SET.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

function knownKeysInOrder(values: readonly string[] | undefined): LockKey[] {
  const out: LockKey[] = [];
  const seen = new Set<string>();
  for (const raw of values ?? []) {
    const key = raw.trim();
    if (!LOCK_KEY_SET.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(key as LockKey);
  }
  return out;
}

function assertMetaLockKeys(values: readonly string[] | undefined): void {
  if (!values) return;
  const unknown = values
    .map((value) => String(value).trim())
    .filter((value) => !LOCK_KEY_SET.has(value));
  if (unknown.length > 0) throw new UnknownLockKeyError(unknown);
}

function assertPatchKeys(lockPatch: LockPatch | undefined): { lock: LockKey[]; unlock: LockKey[] } {
  const lockRaw = Array.from(lockPatch?.lock ?? []).map((value) => String(value).trim());
  const unlockRaw = Array.from(lockPatch?.unlock ?? []).map((value) => String(value).trim());
  const unknown = [...lockRaw, ...unlockRaw].filter((value) => !LOCK_KEY_SET.has(value));
  if (unknown.length > 0) throw new UnknownLockKeyError(unknown);

  const lock = knownKeysInOrder(lockRaw);
  const unlock = knownKeysInOrder(unlockRaw);
  const unlockSet = new Set(unlock);
  const conflicts = lock.filter((key) => unlockSet.has(key));
  if (conflicts.length > 0) throw new LockPatchConflictError(conflicts);
  return { lock, unlock };
}

function canonicalizeValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return toNfc(value);
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  const normalized = normalizeCanonical(value);
  const json = JSON.stringify(normalized);
  return json === undefined ? '' : json;
}

function normalizeCanonical(value: unknown): unknown {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return toNfc(value);
  if (Array.isArray(value)) return value.map((item) => normalizeCanonical(item));
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const normalizedEntries = Object.keys(record)
      .map((key) => [toNfc(key), record[key]] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const out: Record<string, unknown> = {};
    for (const [key, child] of normalizedEntries) out[key] = normalizeCanonical(child);
    return out;
  }
  return value;
}

function projectPathValue(value: unknown, path: readonly string[] | undefined): unknown {
  if (!path || path.length === 0) return value;
  return walkPathSegments(value, path, 0);
}

function walkPathSegments(value: unknown, path: readonly string[], index: number): unknown {
  if (value === undefined || value === null) return '';
  if (index >= path.length) return value;
  if (Array.isArray(value)) {
    return value.map((item) => walkPathSegments(item, path, index));
  }
  if (typeof value !== 'object') return '';
  const next = (value as Record<string, unknown>)[path[index]];
  if (next === undefined || next === null) return '';
  return walkPathSegments(next, path, index + 1);
}

function hasArtworkOrObjectEntry(raw: Record<string, unknown>): boolean {
  const value = raw['XMP-iptcExt:ArtworkOrObject'];
  if (Array.isArray(value)) return value.length > 0;
  return value !== undefined && value !== null && typeof value === 'object';
}

const ARTWORK_TITLE_FAMILY_TAGS: ReadonlySet<string> = new Set([
  'XMP-dc:Title',
  'IPTC:ObjectName',
  'XMP-photoshop:Headline',
  'IPTC:Headline',
]);

function lookupProjectedTagValue(
  raw: Record<string, unknown>,
  entry: LockTagPath,
): string {
  const matched = Object.keys(raw)
    .filter((key) => key === entry.tag || key.startsWith(`${entry.tag}-`))
    .map((key) => ({ key, canonicalKey: toNfc(key) }))
    .sort((a, b) =>
      a.canonicalKey < b.canonicalKey ? -1 : a.canonicalKey > b.canonicalKey ? 1 : 0,
    );
  if (matched.length === 0) return '';

  const project = (value: unknown): unknown => projectPathValue(value, entry.path);
  if (matched.length === 1 && matched[0].key === entry.tag) {
    return canonicalizeValue(project(raw[entry.tag]));
  }

  const combined: Record<string, unknown> = {};
  for (const item of matched) {
    const projected = project(raw[item.key]);
    combined[item.canonicalKey] =
      projected === undefined || projected === null ? '' : projected;
  }
  return canonicalizeValue(combined);
}

/**
 * The value-level snapshot the invariant compares. Values only — never `InstanceID`, `DocumentID`
 * or digests, which change on every write. Struct tags are projected through `LOCK_TAG_PATHS` and
 * Lang Alt variants (`Tag-xx`) are folded in, so a locked field reacts to its own value only.
 */
export function snapshotLockedValues(
  raw: Record<string, unknown>,
  keys: readonly string[],
): Record<string, string> {
  const entries = new Map<string, string>();
  const hasArtworkOrObject = hasArtworkOrObjectEntry(raw);

  for (const rawKey of keys) {
    const key = String(rawKey).trim();
    if (!LOCK_KEY_SET.has(key)) continue;
    for (const entry of LOCK_TAG_PATHS[key as LockKey]) {
      if (
        key === 'artwork.title' &&
        entry.path === undefined &&
        ARTWORK_TITLE_FAMILY_TAGS.has(entry.tag) &&
        !hasArtworkOrObject
      ) {
        continue;
      }
      const snapshotKey = lockTagPathKey(entry);
      if (entries.has(snapshotKey)) continue;
      entries.set(snapshotKey, lookupProjectedTagValue(raw, entry));
    }
  }

  const snapshot: Record<string, string> = {};
  for (const key of Array.from(entries.keys()).sort()) {
    snapshot[key] = entries.get(key) ?? '';
  }
  return snapshot;
}

type EventLockKey = Exclude<LockKey, `artwork.${string}`>;
type ArtworkLockKey = Extract<LockKey, `artwork.${string}`>;

function isArtworkLockKey(key: LockKey): key is ArtworkLockKey {
  return key.startsWith('artwork.');
}

function holdEventField(
  next: DualLayerMetadata,
  onDisk: DualLayerMetadata,
  key: EventLockKey,
): void {
  switch (key) {
    case 'eventTitle':
      next.eventTitle = onDisk.eventTitle;
      break;
    case 'eventYear':
      next.eventYear = onDisk.eventYear;
      break;
    case 'openingDate':
      next.openingDate = onDisk.openingDate;
      break;
    case 'closingDate':
      next.closingDate = onDisk.closingDate;
      break;
    case 'venue':
      next.venue = onDisk.venue;
      break;
    case 'city':
      next.city = onDisk.city;
      break;
    case 'country':
      next.country = onDisk.country;
      break;
    case 'curator':
      next.curator = onDisk.curator ? [...onDisk.curator] : null;
      break;
    case 'photographer':
      next.photographer = onDisk.photographer;
      break;
    case 'credit':
      next.credit = onDisk.credit;
      break;
    case 'copyright':
      next.copyright = onDisk.copyright;
      break;
  }
}

function holdArtworkField(
  entry: ArtworkObjectEntry,
  source: ArtworkObjectEntry,
  key: ArtworkLockKey,
): ArtworkObjectEntry {
  switch (key) {
    case 'artwork.title':
      return { ...entry, title: source.title };
    case 'artwork.year':
      return { ...entry, year: source.year };
    case 'artwork.medium': {
      const rest = { ...entry };
      delete rest.mediumParts;
      delete rest.media;
      return {
        ...rest,
        medium: source.medium,
        ...(Array.isArray(source.media) && source.media.length > 0
          ? { media: [...source.media] }
          : {}),
        ...(Array.isArray(source.mediumParts) && source.mediumParts.length > 0
          ? { mediumParts: source.mediumParts.map((part) => ({ ...part })) }
          : {}),
      };
    }
    case 'artwork.dimensions':
      return {
        ...entry,
        heightCm: source.heightCm,
        widthCm: source.widthCm,
        depthCm: source.depthCm,
        dimensionsRaw: source.dimensionsRaw,
      };
  }
}

function normalizeInvNo(value: string | undefined | null): string {
  return typeof value === 'string' ? toNfc(value.trim()) : '';
}

function cloneArtworkEntry(entry: ArtworkObjectEntry): ArtworkObjectEntry {
  return {
    ...entry,
    ...(Array.isArray(entry.creators) ? { creators: [...entry.creators] } : {}),
    ...(Array.isArray(entry.media) ? { media: [...entry.media] } : {}),
    ...(Array.isArray(entry.mediumParts)
      ? { mediumParts: entry.mediumParts.map((part) => ({ ...part })) }
      : {}),
    ...(Array.isArray(entry.artworkTypes) ? { artworkTypes: [...entry.artworkTypes] } : {}),
  };
}

/**
 * Pure guard transform. Resolves the effective on-disk lock set, copies every held field's on-disk
 * value into the returned metadata, and returns that metadata with the resolved bag.
 *
 * - `lockPatch` is differential: on-disk locks minus `unlock`, plus `lock`.
 * - Only locks that were already on disk can hold a value; locks added by this write take effect
 *   from the next write. Unlocking and editing therefore work in one write.
 * - With no on-disk locks and no patch, the incoming metadata is returned untouched.
 * - Unknown keys in `meta.lockedFields` or in the patch throw; unknown keys read from disk are
 *   ignored by `parseLockedFields`.
 */
export function applyFieldLocks(
  meta: DualLayerMetadata,
  onDisk: DualLayerMetadata,
  lockPatch?: LockPatch,
): DualLayerMetadata {
  assertMetaLockKeys(meta.lockedFields);
  const patch = lockPatch ? assertPatchKeys(lockPatch) : null;

  const onDiskLocks = knownKeysInOrder(onDisk.lockedFields);
  if (!patch && onDiskLocks.length === 0) {
    if (!meta.lockedFields) return meta;
    const trimmed = meta.lockedFields.map((value) => String(value).trim());
    const unchanged =
      trimmed.length === meta.lockedFields.length &&
      trimmed.every((value, index) => value === meta.lockedFields![index]);
    return unchanged ? meta : { ...meta, lockedFields: trimmed };
  }

  const unlockSet = new Set(patch?.unlock ?? []);
  const heldKeys = onDiskLocks.filter((key) => !unlockSet.has(key));

  const effective: LockKey[] = [...heldKeys];
  for (const key of patch?.lock ?? []) {
    if (!effective.includes(key)) effective.push(key);
  }

  const next: DualLayerMetadata = { ...meta, lockedFields: effective };

  const heldEventKeys = heldKeys.filter((key): key is EventLockKey => !isArtworkLockKey(key));
  for (const key of heldEventKeys) holdEventField(next, onDisk, key);

  const heldArtworkKeys = heldKeys.filter(isArtworkLockKey);
  if (heldArtworkKeys.length > 0) {
    const heldMapped = meta.artworks.map((entry) => {
      const invNo = normalizeInvNo(entry.invNo);
      if (!invNo) return entry;
      const source = onDisk.artworks.find(
        (candidate) => normalizeInvNo(candidate.invNo) === invNo,
      );
      if (!source) return entry;
      let held = entry;
      for (const key of heldArtworkKeys) held = holdArtworkField(held, source, key);
      return held;
    });

    const presentInvNos = new Set(
      meta.artworks.map((entry) => normalizeInvNo(entry.invNo)).filter(Boolean),
    );
    const hasEmptyInvNo = meta.artworks.some((entry) => normalizeInvNo(entry.invNo) === '');
    const reinserted: ArtworkObjectEntry[] = [];
    for (const onDiskEntry of onDisk.artworks) {
      const invNo = normalizeInvNo(onDiskEntry.invNo);
      if (invNo && presentInvNos.has(invNo)) continue;
      if (!invNo && hasEmptyInvNo) continue;
      reinserted.push(cloneArtworkEntry(onDiskEntry));
      if (invNo) presentInvNos.add(invNo);
    }
    next.artworks = [...heldMapped, ...reinserted];
  }

  return next;
}
