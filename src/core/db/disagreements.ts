import { resolveCreators } from '../../shared/creators';
import { buildIsoDate, parseIsoDateParts } from '../../shared/date-format';
import { personNames } from '../../shared/person-names';
import type {
  ArtworkDisagreementField,
  ArtworkObjectEntry,
  DisagreementField,
  DisagreementFilter,
  DualLayerMetadata,
  EventDisagreementField,
  FileRecord,
  RecordDisagreement,
} from '../../shared/types';
import { renderEntryMedium } from '../../shared/vocabularies';
import { isConflictCopy, trustedFiles } from '../identity/conflict-copy';
import { formatDimensionsDisplay } from '../naming/engine';
import { toNfc } from '../naming/unicode';
import {
  buildFallbackArtworkDiscriminators,
  createNumberedArtworkLookup,
  deriveFileEventKey,
  isPermanentEventId,
  parseDimensionsFromRaw,
  resolveArtworkInvNo,
} from './entity-identity';

const ARTWORK_FIELD_ORDER: readonly ArtworkDisagreementField[] = [
  'title',
  'creators',
  'year',
  'medium',
  'dimensions',
];

const EVENT_FIELD_ORDER: readonly EventDisagreementField[] = [
  'curator',
  'openingDate',
  'closingDate',
  'venue',
];

const ALL_FIELD_ORDER: ReadonlyMap<DisagreementField, number> = new Map(
  [...ARTWORK_FIELD_ORDER, ...EVENT_FIELD_ORDER].map((field, index) => [field, index]),
);

interface NormalizedOpinion {
  key: string;
  value: string;
}

function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parseMetaSafe(raw: string | null): DualLayerMetadata | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as DualLayerMetadata;
  } catch {
    return null;
  }
}

function normalizeTextDisplay(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = toNfc(raw).replace(/\s+/g, ' ').trim();
  return cleaned.length > 0 ? cleaned : null;
}

function normalizeTextKey(display: string): string {
  return display.toLocaleLowerCase();
}

function textOpinion(raw: string | null | undefined): NormalizedOpinion | null {
  const display = normalizeTextDisplay(raw);
  if (!display) return null;
  return { key: normalizeTextKey(display), value: display };
}

/** The whole list is one opinion: a missing, extra or reordered name is a different one. */
function namesOpinion(list: readonly string[]): NormalizedOpinion | null {
  if (list.length === 0) return null;
  const display = list.join(', ');
  const key = list.map((name) => name.replace(/\s+/g, ' ').toLocaleLowerCase()).join('\0');
  return { key, value: display };
}

function mediumOpinion(entry: ArtworkObjectEntry): NormalizedOpinion | null {
  const rendered = normalizeTextDisplay(renderEntryMedium(entry));
  if (!rendered) return null;
  return { key: normalizeTextKey(rendered), value: rendered };
}

function dimensionsOpinion(entry: ArtworkObjectEntry): NormalizedOpinion | null {
  const parsed =
    entry.heightCm == null || entry.widthCm == null
      ? parseDimensionsFromRaw(entry.dimensionsRaw)
      : { heightCm: entry.heightCm, widthCm: entry.widthCm, depthCm: entry.depthCm ?? null };
  const heightCm = entry.heightCm ?? parsed.heightCm;
  const widthCm = entry.widthCm ?? parsed.widthCm;
  const depthCm = entry.depthCm ?? parsed.depthCm;

  if (heightCm != null && widthCm != null && heightCm > 0 && widthCm > 0) {
    const formatted = formatDimensionsDisplay(heightCm, widthCm, depthCm);
    if (formatted) {
      return { key: formatted, value: formatted };
    }
  }
  return textOpinion(entry.dimensionsRaw);
}

function dateOpinion(raw: string | null | undefined): NormalizedOpinion | null {
  const display = normalizeTextDisplay(raw);
  if (!display) return null;
  const parts = parseIsoDateParts(display);
  if (parts) {
    const iso = buildIsoDate(parts.year, parts.month, parts.day);
    if (iso) {
      return { key: iso, value: iso };
    }
  }
  return { key: normalizeTextKey(display), value: display };
}

function artworkFieldOpinion(
  entry: ArtworkObjectEntry,
  field: ArtworkDisagreementField,
): NormalizedOpinion | null {
  switch (field) {
    case 'title':
      return textOpinion(entry.title);
    case 'creators':
      return namesOpinion(resolveCreators(entry));
    case 'year':
      return textOpinion(entry.year);
    case 'medium':
      return mediumOpinion(entry);
    case 'dimensions':
      return dimensionsOpinion(entry);
  }
}

function eventFieldOpinion(
  meta: DualLayerMetadata,
  field: EventDisagreementField,
): NormalizedOpinion | null {
  switch (field) {
    case 'curator':
      return namesOpinion(personNames(meta.curator).map((name) => name.replace(/\s+/g, ' ')));
    case 'openingDate':
      return dateOpinion(meta.openingDate);
    case 'closingDate':
      return dateOpinion(meta.closingDate);
    case 'venue':
      return textOpinion(meta.venue);
  }
}

function collectDisagreement(
  entityType: 'artwork' | 'event',
  entityId: string,
  field: DisagreementField,
  observations: ReadonlyArray<{ fileName: string; opinion: NormalizedOpinion | null }>,
): RecordDisagreement | null {
  const byKey = new Map<string, { value: string; files: Set<string> }>();
  for (const { fileName, opinion } of observations) {
    if (!opinion) continue;
    const existing = byKey.get(opinion.key);
    if (existing) {
      existing.files.add(fileName);
    } else {
      byKey.set(opinion.key, { value: opinion.value, files: new Set([fileName]) });
    }
  }
  if (byKey.size < 2) return null;

  const values = Array.from(byKey.values())
    .map((entry) => ({
      value: entry.value,
      files: Array.from(entry.files).sort(compareCodePoint),
    }))
    .sort(
      (a, b) =>
        compareCodePoint(a.value, b.value) || compareCodePoint(a.files[0] ?? '', b.files[0] ?? ''),
    );

  return { entityType, entityId, field, values };
}

function filterTrustedVoices<T extends { file: FileRecord }>(items: readonly T[]): T[] {
  const allowed = new Set(
    trustedFiles(items.map((item) => item.file)).filter((file) => !isConflictCopy(file)),
  );
  return items
    .filter((item) => allowed.has(item.file))
    .sort((a, b) => compareCodePoint(a.file.canonicalNfcPath, b.file.canonicalNfcPath));
}

export function filterRecordDisagreements(
  disagreements: readonly RecordDisagreement[],
  filter?: DisagreementFilter,
): RecordDisagreement[] {
  if (!filter) return [...disagreements];
  const entityId = filter.entityId?.trim();
  return disagreements.filter((item) => {
    if (filter.entityType && item.entityType !== filter.entityType) return false;
    if (entityId && item.entityId !== entityId) return false;
    return true;
  });
}

/**
 * Read-only computation reporting disagreements between the trusted photos of each artwork or
 * event. Conflict copies (`sync_conflict`) never count as disagreeing voices. Empty/absent values
 * are not opinions, and values are normalised with the project's existing helpers before comparing.
 *
 * Dimensions compare stored numeric cm via `formatDimensionsDisplay` (falling back to the raw
 * string when numeric values are absent). Event `venue` is compared only when the event carries a
 * permanent `ev_<uuid>` id; legacy tuple-keyed events omit `title`, `year`, and `venue` because
 * those fields form their identity.
 */
export function detectRecordDisagreements(
  files: readonly FileRecord[],
  filter?: DisagreementFilter,
): RecordDisagreement[] {
  const parsedByFileId = new Map<string, DualLayerMetadata>();
  for (const file of files) {
    const meta = parseMetaSafe(file.metadataJson);
    if (meta) parsedByFileId.set(file.fileId, meta);
  }

  const fallbackDiscriminators = buildFallbackArtworkDiscriminators(files);
  const numberedArtworksBeside = createNumberedArtworkLookup(files);

  const artworkGroups = new Map<string, Array<{ file: FileRecord; entry: ArtworkObjectEntry }>>();
  for (const file of files) {
    const meta = parsedByFileId.get(file.fileId);
    if (!meta?.artworks?.length) continue;
    const candidates = numberedArtworksBeside(file.fileId);
    const discriminator = fallbackDiscriminators.get(file.fileId);
    for (const entry of meta.artworks) {
      if (!entry.invNo?.trim() && !entry.title?.trim()) continue;
      const invNo = resolveArtworkInvNo(entry, candidates, discriminator);
      const group = artworkGroups.get(invNo);
      if (group) group.push({ file, entry });
      else artworkGroups.set(invNo, [{ file, entry }]);
    }
  }

  const permanentIdsByKey = new Map<string, Set<string>>();
  for (const file of files) {
    if (isConflictCopy(file)) continue;
    const meta = parsedByFileId.get(file.fileId);
    if (!meta) continue;
    const eventKey = deriveFileEventKey(meta, file.relativeNfcPath);
    if (eventKey === null || !isPermanentEventId(meta.eventId)) continue;
    const known = permanentIdsByKey.get(eventKey);
    if (known) known.add(meta.eventId);
    else permanentIdsByKey.set(eventKey, new Set([meta.eventId]));
  }

  const eventGroups = new Map<string, Array<{ file: FileRecord; meta: DualLayerMetadata }>>();
  for (const file of files) {
    const meta = parsedByFileId.get(file.fileId);
    if (!meta) continue;
    const eventKey = deriveFileEventKey(meta, file.relativeNfcPath);
    if (eventKey === null) continue;
    const knownIds = permanentIdsByKey.get(eventKey);
    const solePermanentId = knownIds && knownIds.size === 1 ? Array.from(knownIds)[0] : null;
    const entityId = isPermanentEventId(meta.eventId)
      ? meta.eventId
      : (solePermanentId ?? eventKey);
    const group = eventGroups.get(entityId);
    if (group) group.push({ file, meta });
    else eventGroups.set(entityId, [{ file, meta }]);
  }

  const disagreements: RecordDisagreement[] = [];

  for (const [entityId, rawItems] of artworkGroups.entries()) {
    const items = filterTrustedVoices(rawItems);
    if (items.length < 2) continue;
    for (const field of ARTWORK_FIELD_ORDER) {
      const found = collectDisagreement(
        'artwork',
        entityId,
        field,
        items.map((item) => ({
          fileName: item.file.fileNameNfc,
          opinion: artworkFieldOpinion(item.entry, field),
        })),
      );
      if (found) disagreements.push(found);
    }
  }

  for (const [entityId, rawItems] of eventGroups.entries()) {
    const items = filterTrustedVoices(rawItems);
    if (items.length < 2) continue;
    const hasPermanentId = isPermanentEventId(entityId);
    for (const field of EVENT_FIELD_ORDER) {
      if (field === 'venue' && !hasPermanentId) continue;
      const found = collectDisagreement(
        'event',
        entityId,
        field,
        items.map((item) => ({
          fileName: item.file.fileNameNfc,
          opinion: eventFieldOpinion(item.meta, field),
        })),
      );
      if (found) disagreements.push(found);
    }
  }

  disagreements.sort((a, b) => {
    if (a.entityType !== b.entityType) {
      return a.entityType === 'artwork' ? -1 : 1;
    }
    const idCmp = compareCodePoint(a.entityId, b.entityId);
    if (idCmp !== 0) return idCmp;
    return (ALL_FIELD_ORDER.get(a.field) ?? 0) - (ALL_FIELD_ORDER.get(b.field) ?? 0);
  });

  return filterRecordDisagreements(disagreements, filter);
}
