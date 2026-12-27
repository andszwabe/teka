import crypto from 'node:crypto';
import path from 'node:path';
import { personNames } from '../../shared/person-names';
import type { AssetRole, CanonicalShotVariant, DualLayerMetadata } from '../../shared/types';
import {
  findArtworkByTitleAndYear,
  normalizeTitleQuery,
  type TitleCandidate,
} from '../../shared/title-matcher';
import { DEFAULT_UNTITLED_WORD } from '../../shared/vocabularies';
import { trustedFiles } from '../identity/conflict-copy';
import { sanitizeSlugAscii } from '../naming/engine';
import {
  extractBaseStemNfc,
  extractYearFromRelativePath,
  parseWorkInfoFromPath,
} from '../naming/patterns';

/**
 * Extracts a 4-digit year (19xx or 20xx) from a string if present.
 */
export function extractFourDigitYear(input: string | null | undefined): string | null {
  if (!input) return null;
  const match = input.match(/\b(19|20)\d{2}\b/);
  return match ? match[0] : null;
}

const PERMANENT_EVENT_ID_RE = /^ev_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** True for a generated event id (`ev_<uuid>`), false for a title/year/venue key. */
export function isPermanentEventId(value: string | null | undefined): value is string {
  return typeof value === 'string' && PERMANENT_EVENT_ID_RE.test(value);
}

/**
 * A new permanent event id: `ev_` + a random UUID (v4). Random on purpose: an id computed from the
 * title would be handed out again to the next event that takes a corrected event's old title.
 */
export function mintEventId(): string {
  return `ev_${crypto.randomUUID()}`;
}

/**
 * The title + year + venue key of an event: the identity of an event whose photos carry no
 * `XMP-teka:EventID` yet, and the way to recognise the same show before its id is known. It changes
 * when any of the three is corrected, so it is never written into a photo.
 */
export function deriveEventId(input: {
  title: string;
  year?: string | null;
  venue?: string | null;
}): string {
  const cleanTitle = input.title.normalize('NFC').trim();
  const titleSlug = sanitizeSlugAscii(cleanTitle) || normalizeTitleQuery(cleanTitle).replace(/\s+/g, '-');
  const yearPart = extractFourDigitYear(input.year) ?? '';
  const venueSlug = input.venue?.trim() ? sanitizeSlugAscii(input.venue.trim()) : '';
  return [titleSlug, yearPart, venueSlug].filter(Boolean).join('--') || 'event';
}

/** The year of the event a photo documents: its own event year, else its year folder, else the work's year. */
export function resolveEventYear(meta: DualLayerMetadata, relativeNfcPath: string): string | null {
  return (
    extractFourDigitYear(meta.eventYear) ??
    extractYearFromRelativePath(relativeNfcPath) ??
    extractFourDigitYear(meta.artworks[0]?.year)
  );
}

/** `deriveEventId` for the event named in a photo's metadata; null when it names none. */
export function deriveFileEventKey(
  meta: DualLayerMetadata | null,
  relativeNfcPath: string,
): string | null {
  if (!meta?.eventTitle?.trim()) return null;
  return deriveEventId({
    title: meta.eventTitle,
    year: resolveEventYear(meta, relativeNfcPath),
    venue: meta.venue,
  });
}

export interface GuessedEvent {
  key: string;
  title: string;
  year: string | null;
  venue: string | null;
}

/**
 * The event an installation view seems to document, read from its folder and file name only. A guess
 * is unconfirmed: it gets no permanent id until the artist saves the event.
 */
export function guessEventFromPath(file: {
  assetRole: AssetRole;
  fileNameNfc: string;
  relativeNfcPath: string;
}): GuessedEvent | null {
  if (file.assetRole !== 'exhibition_view') return null;
  const folder = path.posix.dirname(file.relativeNfcPath.replace(/\\/g, '/'));
  const parsed = parseWorkInfoFromPath(
    extractBaseStemNfc(file.fileNameNfc).baseStemNfc,
    folder === '.' ? '' : folder,
  );
  const title = parsed.title ?? parsed.venue;
  if (!title) return null;
  const { venue } = parsed;
  const year = parsed.year ?? extractYearFromRelativePath(file.relativeNfcPath);
  return { key: deriveEventId({ title, year, venue }), title, year, venue };
}

/** Everything a photo says about its event except the id; `''` when it names none. */
export function eventFieldsFingerprint(m: DualLayerMetadata | null): string {
  if (!m?.eventTitle?.trim()) return '';
  return [
    m.eventTitle.trim(),
    m.eventYear ?? '',
    m.venue ?? '',
    m.eventKind ?? '',
    m.showKind ?? '',
    m.openingDate ?? '',
    m.closingDate ?? '',
    m.city ?? '',
    m.country ?? '',
    // Names may contain commas, so a list is never told apart by a plain join.
    JSON.stringify(personNames(m.curator)),
    JSON.stringify(personNames(m.exhibitionTextAuthor)),
    m.pressReleaseAuthor ?? '',
    (m.eventParticipants ?? [])
      .map((p) => `${p.name?.trim() ?? ''}:${p.isSelf ? 1 : 0}`)
      .sort()
      .join(','),
  ].join('|');
}

/**
 * Deterministic fallback artwork identity when an image carries no `AOSourceInvNo`
 * and does not match a numbered artwork held in the same artwork folder.
 *
 * When a content discriminator is provided, appends a short SHA-256 digest so two untitled
 * works in separate folders never collapse into one artwork row while staying stable across
 * folder and file renames (AGENTS.md §4.1).
 */
export function deriveFallbackArtworkId(
  title: string,
  year?: string | null,
  discriminator?: string | null,
): string {
  const cleanTitle = title.normalize('NFC').trim();
  const titleSlug = sanitizeSlugAscii(cleanTitle) || normalizeTitleQuery(cleanTitle).replace(/\s+/g, '-');
  const yearPart = extractFourDigitYear(year) ?? 'undated';
  const cleanDisc = discriminator?.trim();
  if (!cleanDisc) {
    return `DERIVED:${titleSlug}:${yearPart}`;
  }
  const discHash = crypto.createHash('sha256').update(cleanDisc, 'utf8').digest('hex').slice(0, 12);
  return `DERIVED:${titleSlug}:${yearPart}:${discHash}`;
}

export interface FallbackArtworkFileKeySource {
  fileId: string;
  assetRole?: AssetRole;
  relativeNfcPath: string;
  logicalParentDirNfc: string;
  shotKey: string;
  imageDataHash?: string | null;
  headTailHash?: string | null;
  metadataJson?: string | null;
}

export function fileContentDiscriminator(file: FallbackArtworkFileKeySource): string {
  return file.imageDataHash || file.headTailHash || file.fileId;
}

const BARE_YEAR_RE = /^(19|20)\d{2}$/;

/**
 * The place whose files document one work together: the artwork folder, or the single shot for files
 * sitting directly in the archive root or a bare 4-digit year directory.
 */
function artworkBucketKey(file: FallbackArtworkFileKeySource): string {
  const relDir = path.posix.dirname(file.relativeNfcPath.replace(/\\/g, '/'));
  const logicalBase = path.posix.basename(file.logicalParentDirNfc.replace(/\\/g, '/'));
  const isDirectRootOrYear =
    relDir === '.' ||
    relDir === '' ||
    BARE_YEAR_RE.test(relDir) ||
    BARE_YEAR_RE.test(logicalBase);
  return isDirectRootOrYear ? `shot:${file.shotKey}` : `dir:${file.logicalParentDirNfc}`;
}

/**
 * Computes a content-derived fallback artwork discriminator for each file.
 * Files sharing an artwork folder collapse to the folder's smallest content key (keeping
 * master/web/RAW and multi-shot files inside one artwork folder unified), while files sitting
 * directly in the archive root or a bare 4-digit year directory are grouped by `shotKey`.
 * Because the key comes from file content (`imageDataHash || headTailHash || fileId`),
 * renaming a folder or file leaves its fallback artwork id unchanged. A conflict copy supplies the key
 * only where nothing but copies is left.
 *
 * Limit: the id is stable across renames, not across content changes. Adding, removing or
 * retouching a file can change the folder's smallest key and with it the `DERIVED:` id. Keeping the
 * old id would make it depend on index history, so a rebuilt index would disagree with a live one.
 * Never store a `DERIVED:` id outside the index; a lasting identity needs an `AOSourceInvNo`.
 */
export function buildFallbackArtworkDiscriminators(
  files: readonly FallbackArtworkFileKeySource[],
): Map<string, string> {
  const filesByBucket = new Map<string, FallbackArtworkFileKeySource[]>();
  for (const file of files) {
    const bucket = artworkBucketKey(file);
    const group = filesByBucket.get(bucket);
    if (group) group.push(file);
    else filesByBucket.set(bucket, [file]);
  }

  const result = new Map<string, string>();
  for (const group of filesByBucket.values()) {
    const smallest = trustedFiles(group)
      .map(fileContentDiscriminator)
      .reduce((min, disc) => (disc < min ? disc : min));
    for (const file of group) result.set(file.fileId, smallest);
  }
  return result;
}

/**
 * Returns a lookup of the numbered works embedded in the files beside a given file (same artwork folder,
 * or same shot in the root / a year directory). Only these may adopt an unnumbered entry: a title and
 * year shared with a work elsewhere in the archive is no evidence that it is the same work. Conflict
 * copies are asked only where nothing else is left.
 *
 * Read from the files' own metadata, never from the `artworks` table, so the answer depends neither on
 * rebuild order nor on whether the rebuild is scoped. Metadata is parsed only for the places asked about.
 */
export function createNumberedArtworkLookup(
  files: readonly FallbackArtworkFileKeySource[],
): (fileId: string) => readonly TitleCandidate[] {
  const bucketByFileId = new Map<string, string>();
  const filesByBucket = new Map<string, FallbackArtworkFileKeySource[]>();
  for (const file of files) {
    const bucket = artworkBucketKey(file);
    bucketByFileId.set(file.fileId, bucket);
    const group = filesByBucket.get(bucket);
    if (group) group.push(file);
    else filesByBucket.set(bucket, [file]);
  }

  const resolved = new Map<string, TitleCandidate[]>();
  return (fileId) => {
    const bucket = bucketByFileId.get(fileId);
    if (bucket === undefined) return [];
    const known = resolved.get(bucket);
    if (known) return known;
    const found: TitleCandidate[] = [];
    for (const file of trustedFiles(filesByBucket.get(bucket) ?? [])) {
      if (!file.metadataJson) continue;
      let meta: DualLayerMetadata;
      try {
        meta = JSON.parse(file.metadataJson) as DualLayerMetadata;
      } catch {
        continue; // unreadable metadata names no work
      }
      for (const art of meta.artworks ?? []) {
        const invNo = art.invNo?.trim();
        if (invNo) found.push({ ...art, invNo, source: 'archive' });
      }
    }
    found.sort((a, b) => (a.invNo < b.invNo ? -1 : a.invNo > b.invNo ? 1 : 0));
    resolved.set(bucket, found);
    return found;
  };
}

/**
 * Resolves an artwork's inventory number:
 * 1. Explicit `invNo` wins as-is.
 * 2. Non-untitled titles match by title and year against the numbered works in `candidates`; at index
 *    time those are only the works beside the file (`createNumberedArtworkLookup`).
 * 3. Otherwise derives a content-discriminated `DERIVED:` fallback id.
 */
export function resolveArtworkInvNo(
  entry: { invNo?: string | null; title: string; year?: string | null },
  candidates: readonly TitleCandidate[],
  contentDiscriminator?: string | null,
): string {
  const explicit = entry.invNo?.trim();
  if (explicit) return explicit;

  const cleanTitle = normalizeTitleQuery(entry.title);
  const untitledKey = normalizeTitleQuery(DEFAULT_UNTITLED_WORD);
  const isUntitledPlaceholder = cleanTitle === '' || cleanTitle === untitledKey;

  if (!isUntitledPlaceholder) {
    const committedCandidates = candidates.filter((c) => !c.invNo.startsWith('DERIVED:'));
    const matched = findArtworkByTitleAndYear(entry.title, entry.year, committedCandidates);
    if (matched) return matched.invNo;
  }

  return deriveFallbackArtworkId(entry.title, entry.year, contentDiscriminator);
}

/**
 * Parses numeric height/width/depth (cm) from a raw display or filename string (e.g., "100 × 120 cm").
 */
export function parseDimensionsFromRaw(raw: string | null | undefined): {
  heightCm: number | null;
  widthCm: number | null;
  depthCm: number | null;
} {
  if (!raw) return { heightCm: null, widthCm: null, depthCm: null };
  const match = raw.match(
    /(\d+(?:[.,]\d+)?)\s*[×x]\s*(\d+(?:[.,]\d+)?)(?:\s*[×x]\s*(\d+(?:[.,]\d+)?))?/i,
  );
  if (!match) return { heightCm: null, widthCm: null, depthCm: null };
  const heightCm = Number(match[1].replace(',', '.'));
  const widthCm = Number(match[2].replace(',', '.'));
  const depthCm = match[3] ? Number(match[3].replace(',', '.')) : null;
  return {
    heightCm: Number.isFinite(heightCm) && heightCm > 0 ? heightCm : null,
    widthCm: Number.isFinite(widthCm) && widthCm > 0 ? widthCm : null,
    depthCm: depthCm !== null && Number.isFinite(depthCm) && depthCm > 0 ? depthCm : null,
  };
}

/**
 * Maps TEKA's assetType + raw shot/view variant to one of the six canonical
 * `file_artworks.shot_variant` values (`crop | wall | view | detail | angle | verso`)
 * or `null` when unknown.
 */
export function normalizeShotVariant(
  assetType: 'artwork' | 'view',
  metaShotVariant: string | null | undefined,
  parsedShotVariant: string | null | undefined,
): CanonicalShotVariant | null {
  if (assetType === 'view') return 'view';
  const raw = (metaShotVariant || parsedShotVariant || '').trim().toLowerCase();
  if (!raw) return null;
  if (raw === 'crop') return 'crop';
  if (raw === 'wall') return 'wall';
  if (
    raw === 'view' ||
    raw === 'install' ||
    raw === 'gallery' ||
    raw === 'space' ||
    raw === 'opening' ||
    raw === 'exterior'
  ) {
    return 'view';
  }
  if (raw === 'detail') return 'detail';
  if (raw === 'angle') return 'angle';
  if (raw === 'verso') return 'verso';
  return null;
}
