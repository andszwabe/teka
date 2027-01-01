import path from 'node:path';
import type Database from 'better-sqlite3';
import { isJointEffort, resolveCreators } from '../../shared/creators';
import type {
  LinkStatus,
  MatchConfidence,
  MatchMethod,
} from '../provenance/matcher';
import type {
  ArtworkDetail,
  ArtworkFilter,
  ArtworkStackSummary,
  ArtworkSummary,
  CanonicalShotVariant,
  EventBrief,
  EventComposition,
  EventDetail,
  EventDetailArtwork,
  EventFilter,
  EventKind,
  EventParticipant,
  EventSummary,
  FileRecord,
  ImageRole,
  PersonFilter,
  PersonRole,
  PersonSummary,
  ImageStack,
  VenueFilter,
  VenueSummary,
} from '../../shared/types';
import { parseMediumPartsJson } from '../../shared/medium-parts';
import { THUMBNAIL_VARIANT_PRECEDENCE } from '../../shared/shot-variants';
import { normalizeTitleQuery } from '../../shared/title-matcher';
import {
  formatArtworkTypeLabel,
  normalizeArtworkTypeValue,
  parseMultiValueString,
  resolveEntryMedia,
  resolveEntryMediumParts,
  resolveEntryTypes,
} from '../../shared/vocabularies';
import { isConflictCopy, trustedFiles } from '../identity/conflict-copy';
import { extractFilenameSequenceOrder } from '../naming/patterns';
import { toNfc } from '../naming/unicode';
import type {
  ArtworkEventRow,
  ArtworkRow,
  EventParticipantRow,
  EventRow,
  FileArtworkRow,
  FileEventRow,
} from './database';

export interface LinkedArtworkFile {
  file: FileRecord;
  shotVariant: CanonicalShotVariant | null;
  isPrimary: boolean;
}

export interface ResolvedArtworkThumbnail {
  thumbnailFile: FileRecord | null;
  thumbnailVariant: CanonicalShotVariant | null;
  missingDisplayShot: boolean;
}

const THUMB_IMAGE_ROLES = new Set<ImageRole>(['web', 'master', 'raw']);

const TIER_PRIORITY: Record<ImageRole, number> = {
  web: 0,
  master: 1,
  raw: 2,
  other: 3,
  sidecar: 4,
};

const VARIANT_ORDER: Record<CanonicalShotVariant | 'other', number> = {
  crop: 0,
  wall: 1,
  view: 2,
  detail: 3,
  angle: 4,
  verso: 5,
  other: 6,
};

function getExplicitFileStackOrder(file: FileRecord): number | null {
  if (typeof file.stackOrder === 'number' && Number.isInteger(file.stackOrder) && file.stackOrder >= 1) {
    return file.stackOrder;
  }
  if (file.stackOrder === null) return null;
  if (file.metadataJson) {
    try {
      const parsed = JSON.parse(file.metadataJson) as { stackOrder?: unknown };
      if (
        typeof parsed.stackOrder === 'number' &&
        Number.isInteger(parsed.stackOrder) &&
        parsed.stackOrder >= 1
      ) {
        return parsed.stackOrder;
      }
    } catch {
      // ignore malformed JSON
    }
  }
  return null;
}

function getExplicitStackOrder(stack: ImageStack): number | null {
  // `null` means "no order", even when the photo still carries a legacy tag.
  const candidate = stack.stackOrder === undefined ? stack.metadata?.stackOrder : stack.stackOrder;
  return typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 1
    ? candidate
    : null;
}

function getStackFilenameOrder(stack: ImageStack): number | null {
  if (stack.filenameSequenceOrder !== undefined) {
    return stack.filenameSequenceOrder;
  }
  return extractFilenameSequenceOrder(stack.baseName);
}

function compareNullableAsc(a: number | null, b: number | null): number {
  if (a !== null && b !== null) return a - b;
  if (a !== null) return -1;
  if (b !== null) return 1;
  return 0;
}

function compareByStackOrderThenFilename(a: ImageStack, b: ImageStack): number {
  const orderCmp = compareNullableAsc(getExplicitStackOrder(a), getExplicitStackOrder(b));
  if (orderCmp !== 0) return orderCmp;
  const seqCmp = compareNullableAsc(getStackFilenameOrder(a), getStackFilenameOrder(b));
  if (seqCmp !== 0) return seqCmp;
  return a.baseName.localeCompare(b.baseName);
}

function getPixelArea(file: FileRecord): number {
  if (!file.pixelWidth || !file.pixelHeight || file.pixelWidth <= 0 || file.pixelHeight <= 0) {
    return 0;
  }
  return file.pixelWidth * file.pixelHeight;
}

function pickBestMediaFile(
  items: ReadonlyArray<{ file: FileRecord; shotVariant: CanonicalShotVariant | null }>,
  preferLargestRaster = false,
): FileRecord | null {
  if (items.length === 0) return null;
  const sorted = [...items].sort((a, b) => {
    if (a.file.isDataless !== b.file.isDataless) return a.file.isDataless ? 1 : -1;
    if (preferLargestRaster) {
      const areaDiff = getPixelArea(b.file) - getPixelArea(a.file);
      if (areaDiff !== 0) return areaDiff;
      const sizeDiff = b.file.stSize - a.file.stSize;
      if (sizeDiff !== 0) return sizeDiff;
      const tierDiff = TIER_PRIORITY[a.file.imageRole] - TIER_PRIORITY[b.file.imageRole];
      if (tierDiff !== 0) return tierDiff;
      return a.file.fileNameNfc.localeCompare(b.file.fileNameNfc);
    }
    const tierDiff = TIER_PRIORITY[a.file.imageRole] - TIER_PRIORITY[b.file.imageRole];
    if (tierDiff !== 0) return tierDiff;
    const areaDiff = getPixelArea(b.file) - getPixelArea(a.file);
    if (areaDiff !== 0) return areaDiff;
    return a.file.fileNameNfc.localeCompare(b.file.fileNameNfc);
  });
  return sorted[0]?.file ?? null;
}

/** An installation view, or a conflict copy of one: shown with the views, under its own label. */
export function isViewStack(stack: ImageStack): boolean {
  return (
    stack.assetRole === 'exhibition_view' ||
    (isConflictCopy(stack) && stack.metadata?.assetType === 'view')
  );
}

/**
 * Resolves the display thumbnail for an artwork using strict shot-variant precedence:
 *   Crop → Wall → View
 * Detail is NEVER chosen as a thumbnail.
 * If none of Crop/Wall/View exist, falls back to the largest non-detail raster with
 * unknown shot variant (`shotVariant === null`), marking `missingDisplayShot = true`.
 * A conflict copy is considered only when the artwork has no other image.
 * If only Detail shots (or no image files) exist, returns `thumbnailFile: null` and
 * `missingDisplayShot: true`.
 */
export function resolveArtworkThumbnail(
  linkedFiles: ReadonlyArray<{
    file: FileRecord;
    shotVariant: CanonicalShotVariant | null;
    isPrimary?: boolean;
  }>,
): ResolvedArtworkThumbnail {
  const allMedia = linkedFiles.filter((item) => THUMB_IMAGE_ROLES.has(item.file.imageRole));
  const originals = allMedia.filter((item) => !isConflictCopy(item.file));
  const media = originals.length > 0 ? originals : allMedia;
  if (media.length === 0) {
    return { thumbnailFile: null, thumbnailVariant: null, missingDisplayShot: true };
  }

  const primaryMedia = media.filter(
    (item) => item.file.assetRole !== 'exhibition_view' && item.isPrimary !== false,
  );
  const orderCandidatePool = primaryMedia.length > 0 ? primaryMedia : media;
  const orderedMedia = orderCandidatePool
    .map((item) => ({ item, order: getExplicitFileStackOrder(item.file) }))
    .filter(
      (entry): entry is { item: (typeof media)[number]; order: number } => entry.order !== null,
    );
  if (orderedMedia.length > 0) {
    const minOrder = Math.min(...orderedMedia.map((e) => e.order));
    const winners = orderedMedia.filter((e) => e.order === minOrder).map((e) => e.item);
    const chosen = pickBestMediaFile(winners, false);
    const chosenEntry = winners.find((w) => w.file === chosen) ?? winners[0];
    return {
      thumbnailFile: chosen,
      thumbnailVariant: chosenEntry?.shotVariant ?? null,
      missingDisplayShot: false,
    };
  }

  for (const variant of THUMBNAIL_VARIANT_PRECEDENCE) {
    const matches = media.filter((item) => item.shotVariant === variant);
    if (matches.length > 0) {
      return {
        thumbnailFile: pickBestMediaFile(matches, false),
        thumbnailVariant: variant,
        missingDisplayShot: false,
      };
    }
  }

  // Fallback: largest raster among unknown-variant files ONLY (never 'detail')
  const unknownVariantRasters = media.filter(
    (item) =>
      item.shotVariant === null &&
      (item.file.imageRole === 'web' || item.file.imageRole === 'master'),
  );
  if (unknownVariantRasters.length > 0) {
    return {
      thumbnailFile: pickBestMediaFile(unknownVariantRasters, true),
      thumbnailVariant: null,
      missingDisplayShot: true,
    };
  }

  // Detail-only (or non-raster unknown) -> no display thumbnail
  return { thumbnailFile: null, thumbnailVariant: null, missingDisplayShot: true };
}

function eventRowToBrief(row: EventRow): EventBrief {
  const textAuthors = parseJsonArray(row.text_authors_json);
  return {
    eventId: row.event_id,
    title: row.title,
    kind: (row.kind as EventKind | null) ?? null,
    composition: (row.composition as EventComposition | null) ?? null,
    year: row.year,
    openingDate: row.opening_date ?? null,
    closingDate: row.closing_date ?? null,
    venue: row.venue,
    city: row.city,
    country: row.country,
    ...(textAuthors.length > 0 ? { textAuthors } : {}),
    ...(row.confirmed === 0 ? { unconfirmed: true } : {}),
  };
}

function compareEvents(a: EventBrief, b: EventBrief): number {
  const yearCmp = (b.year ?? '').localeCompare(a.year ?? '');
  if (yearCmp !== 0) return yearCmp;
  return a.title.localeCompare(b.title);
}

function resolveVariantForStack(
  variants: ReadonlyArray<CanonicalShotVariant | null>,
): CanonicalShotVariant | 'other' {
  for (const v of ['crop', 'wall', 'view', 'detail', 'angle', 'verso'] as const) {
    if (variants.includes(v)) return v;
  }
  return 'other';
}

function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  } catch {
    return [];
  }
}

export interface ReachabilityPartition {
  artworkFileIds: Set<string>;
  eventFileIds: Set<string>;
  otherFileIds: Set<string>;
  otherStacks: ImageStack[];
}

/**
 * Partitions all indexed files by reachability:
 * - reachable via artworks: any stack linked in `file_artworks` to an existing artwork row
 * - reachable via events: any view stack linked in `file_events` to an existing event row,
 *   plus any `accompanying_text` stack under an event's `default_folder_path`
 * - remainder (Other files): every indexed stack/file reachable via neither artworks nor events.
 *
 * Never filters by file extension.
 */
export function partitionIndexedFilesByReachability(params: {
  artworkRows: readonly ArtworkRow[];
  eventRows: readonly EventRow[];
  files: readonly FileRecord[];
  stacks: readonly ImageStack[];
  fileArtworks: readonly FileArtworkRow[];
  fileEvents: readonly FileEventRow[];
}): ReachabilityPartition {
  const artworkIds = new Set(params.artworkRows.map((a) => a.artwork_inv_no));
  const eventIds = new Set(params.eventRows.map((e) => e.event_id));
  const fileById = new Map(params.files.map((f) => [f.fileId, f]));
  const stackByKey = new Map(params.stacks.map((s) => [s.shotKey, s]));

  const artworkShotKeys = new Set<string>();
  const artworkFileIds = new Set<string>();
  for (const fa of params.fileArtworks) {
    if (!artworkIds.has(fa.artwork_inv_no)) continue;
    const file = fileById.get(fa.file_id);
    if (!file) continue;
    artworkFileIds.add(file.fileId);
    const stack = stackByKey.get(file.shotKey);
    if (!stack) continue;
    artworkShotKeys.add(stack.shotKey);
    for (const member of stack.files) {
      artworkFileIds.add(member.fileId);
    }
  }

  const eventShotKeys = new Set<string>();
  const eventFileIds = new Set<string>();
  for (const fe of params.fileEvents) {
    if (!eventIds.has(fe.event_id)) continue;
    const file = fileById.get(fe.file_id);
    if (!file) continue;
    const stack = stackByKey.get(file.shotKey);
    if (!stack || !isViewStack(stack)) continue;
    eventShotKeys.add(stack.shotKey);
    for (const member of stack.files) {
      eventFileIds.add(member.fileId);
    }
  }

  for (const ev of params.eventRows) {
    if (!ev.default_folder_path) continue;
    for (const stack of params.stacks) {
      if (
        stack.assetRole === 'accompanying_text' &&
        isUnderDir(stack.logicalParentDirNfc, ev.default_folder_path)
      ) {
        eventShotKeys.add(stack.shotKey);
        for (const member of stack.files) {
          eventFileIds.add(member.fileId);
        }
      }
    }
  }

  const otherFileIds = new Set<string>();
  const otherStacks: ImageStack[] = [];
  for (const stack of params.stacks) {
    if (artworkShotKeys.has(stack.shotKey) || eventShotKeys.has(stack.shotKey)) continue;
    otherStacks.push(stack);
    for (const member of stack.files) {
      otherFileIds.add(member.fileId);
    }
  }

  // Defensive pass: any indexed file row not present in `stacks` and not reachable via artworks/events.
  for (const file of params.files) {
    if (!artworkFileIds.has(file.fileId) && !eventFileIds.has(file.fileId)) {
      otherFileIds.add(file.fileId);
    }
  }

  return {
    artworkFileIds,
    eventFileIds,
    otherFileIds,
    otherStacks,
  };
}

export function buildArtworkSummaries(params: {
  artworkRows: readonly ArtworkRow[];
  files: readonly FileRecord[];
  stacks: readonly ImageStack[];
  fileArtworks: readonly FileArtworkRow[];
  artworkEvents: readonly ArtworkEventRow[];
  eventRows: readonly EventRow[];
}): ArtworkSummary[] {
  const fileById = new Map(params.files.map((f) => [f.fileId, f]));
  const eventBriefById = new Map(params.eventRows.map((e) => [e.event_id, eventRowToBrief(e)]));

  const linksByArtwork = new Map<string, FileArtworkRow[]>();
  for (const link of params.fileArtworks) {
    const arr = linksByArtwork.get(link.artwork_inv_no);
    if (arr) arr.push(link);
    else linksByArtwork.set(link.artwork_inv_no, [link]);
  }

  const eventsByArtwork = new Map<string, EventBrief[]>();
  for (const ae of params.artworkEvents) {
    const brief = eventBriefById.get(ae.event_id);
    if (!brief) continue;
    const arr = eventsByArtwork.get(ae.artwork_inv_no);
    if (arr) arr.push(brief);
    else eventsByArtwork.set(ae.artwork_inv_no, [brief]);
  }

  const summaries: ArtworkSummary[] = [];

  for (const art of params.artworkRows) {
    const links = linksByArtwork.get(art.artwork_inv_no) ?? [];
    const linkedFiles: LinkedArtworkFile[] = [];
    const stackVariantsMap = new Map<string, Array<CanonicalShotVariant | null>>();
    let primaryFolder: string | null = null;
    let copyFolder: string | null = null;

    for (const link of links) {
      const file = fileById.get(link.file_id);
      if (!file) continue;
      const isPrimary = link.is_primary === 1;
      linkedFiles.push({ file, shotVariant: link.shot_variant, isPrimary });
      const folder = file.logicalParentDirNfc;
      if (isPrimary && isConflictCopy(file)) {
        if (!copyFolder || folder < copyFolder) copyFolder = folder;
      } else if (isPrimary && (!primaryFolder || folder < primaryFolder)) {
        primaryFolder = folder;
      }
      const arr = stackVariantsMap.get(file.shotKey);
      if (arr) arr.push(link.shot_variant);
      else stackVariantsMap.set(file.shotKey, [link.shot_variant]);
    }

    let cropCount = 0;
    let wallCount = 0;
    let viewCount = 0;
    let detailCount = 0;
    let angleCount = 0;
    let versoCount = 0;
    let otherCount = 0;

    for (const variants of stackVariantsMap.values()) {
      const v = resolveVariantForStack(variants);
      if (v === 'crop') cropCount += 1;
      else if (v === 'wall') wallCount += 1;
      else if (v === 'view') viewCount += 1;
      else if (v === 'detail') detailCount += 1;
      else if (v === 'angle') angleCount += 1;
      else if (v === 'verso') versoCount += 1;
      else otherCount += 1;
    }

    const stackSummary: ArtworkStackSummary = {
      totalFiles: linkedFiles.length,
      totalStacks: stackVariantsMap.size,
      cropCount,
      wallCount,
      viewCount,
      detailCount,
      angleCount,
      versoCount,
      otherCount,
    };

    const resolvedThumb = resolveArtworkThumbnail(linkedFiles);
    const events = [...(eventsByArtwork.get(art.artwork_inv_no) ?? [])].sort(compareEvents);

    const jsonMedia = parseJsonArray(art.media_json);
    const mediaList = jsonMedia.length > 0 ? jsonMedia : parseMultiValueString(art.medium);
    const creatorsList = parseJsonArray(art.creators_json ?? null);
    const storedParts = parseMediumPartsJson(art.medium_parts_json);
    const mediumParts =
      storedParts.length > 0
        ? storedParts
        : resolveEntryMediumParts({ medium: art.medium, media: mediaList });
    const jsonTypes = parseJsonArray(art.types_json);
    const typesList =
      jsonTypes.length > 0
        ? jsonTypes.map((t) => normalizeArtworkTypeValue(t))
        : parseMultiValueString(art.artwork_type).map((t) => normalizeArtworkTypeValue(t));

    summaries.push({
      artworkInvNo: art.artwork_inv_no,
      title: art.title,
      ...(art.title_secondary
        ? {
            titleSecondary: art.title_secondary,
            titleSecondaryLang: art.title_secondary_lang,
          }
        : {}),
      ...(creatorsList.length > 0 ? { creators: creatorsList } : {}),
      creator: creatorsList[0] ?? art.creator,
      year: art.year,
      dimensionsRaw: art.dimensions_raw,
      heightCm: art.height_cm,
      widthCm: art.width_cm,
      depthCm: art.depth_cm,
      medium: mediaList[0] ?? art.medium,
      media: mediaList,
      mediumParts,
      artworkType: typesList[0] ?? art.artwork_type,
      artworkTypes: typesList,
      copyright: art.copyright,
      stackCount: stackVariantsMap.size,
      folderPathNfc: primaryFolder ?? copyFolder,
      stackSummary,
      thumbnailFile: resolvedThumb.thumbnailFile,
      thumbnailVariant: resolvedThumb.thumbnailVariant,
      missingDisplayShot: resolvedThumb.missingDisplayShot,
      events,
    });
  }

  return summaries.sort((a, b) => a.title.localeCompare(b.title));
}

export function filterArtworks(
  artworks: readonly ArtworkSummary[],
  filter: ArtworkFilter = {},
): ArtworkSummary[] {
  let items = [...artworks];

  if (filter.year) {
    const targetYear = filter.year.trim();
    items = items.filter((a) => a.year?.trim() === targetYear);
  }

  if (filter.medium) {
    const target = toNfc(filter.medium).trim().toLowerCase();
    items = items.filter((a) =>
      resolveEntryMedia(a).some((m) => toNfc(m).trim().toLowerCase() === target),
    );
  }

  if (filter.artworkType) {
    const targetNorm = normalizeArtworkTypeValue(filter.artworkType).toLowerCase();
    items = items.filter((a) =>
      resolveEntryTypes(a).some((t) => normalizeArtworkTypeValue(t).toLowerCase() === targetNorm),
    );
  }

  if (filter.minHeightCm != null) {
    items = items.filter((a) => a.heightCm != null && a.heightCm >= filter.minHeightCm!);
  }
  if (filter.maxHeightCm != null) {
    items = items.filter((a) => a.heightCm != null && a.heightCm <= filter.maxHeightCm!);
  }
  if (filter.minWidthCm != null) {
    items = items.filter((a) => a.widthCm != null && a.widthCm >= filter.minWidthCm!);
  }
  if (filter.maxWidthCm != null) {
    items = items.filter((a) => a.widthCm != null && a.widthCm <= filter.maxWidthCm!);
  }

  if (filter.eventId) {
    items = items.filter((a) => a.events?.some((e) => e.eventId === filter.eventId));
  }

  if (filter.jointEffortOnly) {
    items = items.filter((a) => isJointEffort(a));
  }

  if (filter.withoutEventsOnly) {
    items = items.filter((a) => (a.events?.length ?? 0) === 0);
  }

  if (filter.search && filter.search.trim().length > 0) {
    const q = normalizeTitleQuery(filter.search);
    if (q) {
      items = items.filter((a) => {
        const haystacks = [
          a.title,
          a.creator,
          ...(a.creators ?? []),
          ...resolveEntryMedia(a),
          ...resolveEntryTypes(a).flatMap((t) => [t, formatArtworkTypeLabel(t)]),
          a.dimensionsRaw,
          a.year,
          ...(a.events?.flatMap((e) => [e.title, e.venue, e.city]) ?? []),
        ];
        return haystacks.some((h) => h && normalizeTitleQuery(h).includes(q));
      });
    }
  }

  return items;
}

function isUnderDir(dirNfc: string, rootNfc: string): boolean {
  const prefix = rootNfc.endsWith(path.sep) ? rootNfc : `${rootNfc}${path.sep}`;
  return dirNfc === rootNfc || dirNfc.startsWith(prefix);
}

function resolveEventThumbnail(
  viewStacks: readonly ImageStack[],
  artworkCountByStack: ReadonlyMap<string, number>,
): FileRecord | null {
  const showable = viewStacks.filter((s) => s.previewFile && !s.previewFile.isDataless);
  const candidates = trustedFiles(showable)
    .map((s) => ({
      stack: s,
      explicitOrder: getExplicitStackOrder(s),
      filenameOrder: getStackFilenameOrder(s),
      visibleCount: Math.max(
        s.metadata?.artworks?.length ?? 0,
        artworkCountByStack.get(s.shotKey) ?? 0,
      ),
    }));

  if (candidates.length === 0) return null;

  const hasAnyExplicitOrder = candidates.some((c) => c.explicitOrder !== null);

  candidates.sort((a, b) => {
    if (hasAnyExplicitOrder) {
      const orderCmp = compareNullableAsc(a.explicitOrder, b.explicitOrder);
      if (orderCmp !== 0) return orderCmp;
    }
    if (b.visibleCount !== a.visibleCount) return b.visibleCount - a.visibleCount;
    if (b.stack.latestMtimeMs !== a.stack.latestMtimeMs) {
      return b.stack.latestMtimeMs - a.stack.latestMtimeMs;
    }
    const seqCmp = compareNullableAsc(a.filenameOrder, b.filenameOrder);
    if (seqCmp !== 0) return seqCmp;
    return a.stack.previewFile!.fileNameNfc.localeCompare(b.stack.previewFile!.fileNameNfc);
  });

  return candidates[0].stack.previewFile ?? null;
}

export function buildEventSummaries(params: {
  eventRows: readonly EventRow[];
  files: readonly FileRecord[];
  stacks: readonly ImageStack[];
  fileEvents: readonly FileEventRow[];
  fileArtworks?: readonly FileArtworkRow[];
  artworkEvents: readonly ArtworkEventRow[];
  artworkSummaries: readonly ArtworkSummary[];
  eventParticipants?: readonly EventParticipantRow[];
}): EventSummary[] {
  const fileById = new Map(params.files.map((f) => [f.fileId, f]));
  const stackByKey = new Map(params.stacks.map((s) => [s.shotKey, s]));
  const artworkByInv = new Map(params.artworkSummaries.map((a) => [a.artworkInvNo, a]));

  const artworkInvSetByStack = new Map<string, Set<string>>();
  for (const fa of params.fileArtworks ?? []) {
    const file = fileById.get(fa.file_id);
    if (!file) continue;
    let set = artworkInvSetByStack.get(file.shotKey);
    if (!set) {
      set = new Set();
      artworkInvSetByStack.set(file.shotKey, set);
    }
    set.add(fa.artwork_inv_no);
  }
  const artworkCountByStack = new Map<string, number>();
  for (const [shotKey, set] of artworkInvSetByStack.entries()) {
    artworkCountByStack.set(shotKey, set.size);
  }

  const participantsByEvent = new Map<string, EventParticipant[]>();
  for (const row of params.eventParticipants ?? []) {
    const arr = participantsByEvent.get(row.event_id);
    const entry: EventParticipant = { name: row.person_name, isSelf: row.is_self === 1 };
    if (arr) arr.push(entry);
    else participantsByEvent.set(row.event_id, [entry]);
  }

  const artworksByEvent = new Map<string, Set<string>>();
  for (const ae of params.artworkEvents) {
    let set = artworksByEvent.get(ae.event_id);
    if (!set) {
      set = new Set();
      artworksByEvent.set(ae.event_id, set);
    }
    set.add(ae.artwork_inv_no);
  }

  const filesByEvent = new Map<string, Set<string>>();
  for (const fe of params.fileEvents) {
    let set = filesByEvent.get(fe.event_id);
    if (!set) {
      set = new Set();
      filesByEvent.set(fe.event_id, set);
    }
    set.add(fe.file_id);
  }

  const summaries: EventSummary[] = [];

  for (const row of params.eventRows) {
    const eventFileIds = new Set(filesByEvent.get(row.event_id) ?? []);

    // Include accompanying texts stored in the event's default folder (or texts/ child)
    if (row.default_folder_path) {
      for (const s of params.stacks) {
        if (
          s.assetRole === 'accompanying_text' &&
          isUnderDir(s.logicalParentDirNfc, row.default_folder_path)
        ) {
          for (const f of s.files) {
            eventFileIds.add(f.fileId);
          }
        }
      }
    }

    const viewShotKeys = new Set<string>();
    const viewStacks: ImageStack[] = [];
    const allShotKeys = new Set<string>();

    for (const fid of eventFileIds) {
      const file = fileById.get(fid);
      if (!file) continue;
      allShotKeys.add(file.shotKey);
      const stack = stackByKey.get(file.shotKey);
      if (stack && isViewStack(stack) && !viewShotKeys.has(stack.shotKey)) {
        viewShotKeys.add(stack.shotKey);
        viewStacks.push(stack);
      }
    }

    let previewFile = resolveEventThumbnail(viewStacks, artworkCountByStack);
    const artworkIds = artworksByEvent.get(row.event_id) ?? new Set<string>();
    if (!previewFile) {
      for (const invNo of artworkIds) {
        const art = artworkByInv.get(invNo);
        if (art?.thumbnailFile && !art.thumbnailFile.isDataless) {
          previewFile = art.thumbnailFile;
          break;
        }
      }
    }

    const participants = participantsByEvent.get(row.event_id);
    const textAuthors = parseJsonArray(row.text_authors_json);

    summaries.push({
      eventId: row.event_id,
      title: row.title,
      kind: (row.kind as EventKind | null) ?? null,
      composition: (row.composition as EventComposition | null) ?? null,
      ...(participants && participants.length > 0 ? { participants } : {}),
      ...(textAuthors.length > 0 ? { textAuthors } : {}),
      year: row.year,
      openingDate: row.opening_date ?? null,
      closingDate: row.closing_date ?? null,
      venue: row.venue,
      city: row.city,
      country: row.country,
      curators: parseJsonArray(row.curators_json),
      ...(row.confirmed === 0 ? { unconfirmed: true } : {}),
      defaultFolderPath: row.default_folder_path,
      artworkCount: artworkIds.size,
      viewCount: viewShotKeys.size,
      fileCount: eventFileIds.size,
      stackCount: allShotKeys.size,
      previewFile,
      thumbnailFileId: previewFile?.fileId ?? null,
    });
  }

  return summaries.sort(compareEvents);
}

export function filterEvents(
  events: readonly EventSummary[],
  filter: EventFilter = {},
): EventSummary[] {
  let items = [...events];

  if (filter.kind) {
    items = items.filter((e) => e.kind === filter.kind);
  }

  if (filter.year) {
    const target = filter.year.trim();
    items = items.filter((e) => e.year?.trim() === target);
  }

  if (filter.composition) {
    items = items.filter((e) => e.composition === filter.composition);
  }

  if (filter.venue) {
    const target = toNfc(filter.venue).trim().toLowerCase();
    items = items.filter((e) => e.venue && toNfc(e.venue).trim().toLowerCase() === target);
  }

  if (filter.city) {
    const target = toNfc(filter.city).trim().toLowerCase();
    items = items.filter((e) => e.city && toNfc(e.city).trim().toLowerCase() === target);
  }

  if (filter.country) {
    const target = toNfc(filter.country).trim().toLowerCase();
    items = items.filter((e) => e.country && toNfc(e.country).trim().toLowerCase() === target);
  }

  if (filter.search && filter.search.trim().length > 0) {
    const q = normalizeTitleQuery(filter.search);
    if (q) {
      items = items.filter((e) =>
        [e.title, e.venue, e.city, e.country, ...e.curators, e.year].some(
          (field) => field && normalizeTitleQuery(field).includes(q),
        ),
      );
    }
  }

  return items;
}

export function buildEventDetail(
  eventId: string,
  params: {
    eventSummaries: readonly EventSummary[];
    artworkSummaries: readonly ArtworkSummary[];
    files: readonly FileRecord[];
    stacks: readonly ImageStack[];
    fileEvents: readonly FileEventRow[];
    fileArtworks: readonly FileArtworkRow[];
    artworkEvents: readonly ArtworkEventRow[];
  },
): EventDetail | null {
  const event = params.eventSummaries.find((e) => e.eventId === eventId);
  if (!event) return null;

  const fileById = new Map(params.files.map((f) => [f.fileId, f]));
  const stackByKey = new Map(params.stacks.map((s) => [s.shotKey, s]));
  const artworkByInv = new Map(params.artworkSummaries.map((a) => [a.artworkInvNo, a]));

  const eventFileIds = new Set(
    params.fileEvents.filter((fe) => fe.event_id === eventId).map((fe) => fe.file_id),
  );

  // 1. Installation views belonging to this event
  const viewStackMap = new Map<string, ImageStack>();
  for (const fid of eventFileIds) {
    const file = fileById.get(fid);
    if (!file) continue;
    const stack = stackByKey.get(file.shotKey);
    if (stack && isViewStack(stack)) {
      viewStackMap.set(stack.shotKey, stack);
    }
  }
  const views = Array.from(viewStackMap.values()).sort(compareByStackOrderThenFilename);

  // 2. Artworks in this event, each expanding to its wall/crop/detail/view shots
  const eventArtworkIds = Array.from(
    new Set(
      params.artworkEvents.filter((ae) => ae.event_id === eventId).map((ae) => ae.artwork_inv_no),
    ),
  );

  const linksByArtwork = new Map<string, FileArtworkRow[]>();
  for (const fa of params.fileArtworks) {
    const arr = linksByArtwork.get(fa.artwork_inv_no);
    if (arr) arr.push(fa);
    else linksByArtwork.set(fa.artwork_inv_no, [fa]);
  }

  const artworks: EventDetailArtwork[] = [];
  for (const invNo of eventArtworkIds) {
    const artwork = artworkByInv.get(invNo);
    if (!artwork) continue;

    const stackVariantPairs = new Map<
      string,
      { stack: ImageStack; variants: Array<CanonicalShotVariant | null> }
    >();
    for (const link of linksByArtwork.get(invNo) ?? []) {
      const file = fileById.get(link.file_id);
      if (!file) continue;
      const stack = stackByKey.get(file.shotKey);
      if (!stack) continue;
      // For view stacks, include views belonging to this event (or all views if none scoped)
      if (isViewStack(stack) && !viewStackMap.has(stack.shotKey)) {
        continue;
      }
      const existing = stackVariantPairs.get(stack.shotKey);
      if (existing) {
        existing.variants.push(link.shot_variant);
      } else {
        stackVariantPairs.set(stack.shotKey, { stack, variants: [link.shot_variant] });
      }
    }

    const shots = Array.from(stackVariantPairs.values())
      .map((entry) => ({
        stack: entry.stack,
        isExhibitionView: isViewStack(entry.stack) ? 1 : 0,
        explicitOrder: getExplicitStackOrder(entry.stack),
        order: VARIANT_ORDER[resolveVariantForStack(entry.variants)],
        filenameOrder: getStackFilenameOrder(entry.stack),
      }))
      .sort(
        (a, b) =>
          a.isExhibitionView - b.isExhibitionView ||
          compareNullableAsc(a.explicitOrder, b.explicitOrder) ||
          a.order - b.order ||
          compareNullableAsc(a.filenameOrder, b.filenameOrder) ||
          a.stack.baseName.localeCompare(b.stack.baseName),
      )
      .map((entry) => entry.stack);

    artworks.push({ artwork, shots });
  }

  artworks.sort((a, b) => a.artwork.title.localeCompare(b.artwork.title));

  // 3. Accompanying texts inside the event folder
  const texts: ImageStack[] = event.defaultFolderPath
    ? params.stacks
        .filter(
          (s) =>
            s.assetRole === 'accompanying_text' &&
            isUnderDir(s.logicalParentDirNfc, event.defaultFolderPath!),
        )
        .sort((a, b) => a.baseName.localeCompare(b.baseName))
    : [];

  return {
    event,
    views,
    artworks,
    texts,
  };
}

export function buildArtworkDetail(
  artworkInvNo: string,
  params: {
    artworkSummaries: readonly ArtworkSummary[];
    eventSummaries: readonly EventSummary[];
    files: readonly FileRecord[];
    stacks: readonly ImageStack[];
    fileArtworks: readonly FileArtworkRow[];
    artworkEvents: readonly ArtworkEventRow[];
  },
): ArtworkDetail | null {
  const artwork = params.artworkSummaries.find((a) => a.artworkInvNo === artworkInvNo);
  if (!artwork) return null;

  const fileById = new Map(params.files.map((f) => [f.fileId, f]));
  const stackByKey = new Map(params.stacks.map((s) => [s.shotKey, s]));
  const eventById = new Map(params.eventSummaries.map((e) => [e.eventId, e]));

  const stackVariants = new Map<
    string,
    { stack: ImageStack; variants: Array<CanonicalShotVariant | null> }
  >();
  for (const fa of params.fileArtworks) {
    if (fa.artwork_inv_no !== artworkInvNo) continue;
    const file = fileById.get(fa.file_id);
    if (!file) continue;
    const stack = stackByKey.get(file.shotKey);
    if (!stack) continue;
    const existing = stackVariants.get(stack.shotKey);
    if (existing) existing.variants.push(fa.shot_variant);
    else stackVariants.set(stack.shotKey, { stack, variants: [fa.shot_variant] });
  }

  const shotsByVariant: ArtworkDetail['shotsByVariant'] = {
    crop: [],
    wall: [],
    view: [],
    detail: [],
    angle: [],
    verso: [],
    other: [],
  };

  const ARTWORK_SHOT_RANK: Record<keyof ArtworkDetail['shotsByVariant'], number> = {
    crop: 0,
    wall: 1,
    detail: 2,
    angle: 3,
    verso: 4,
    view: 5,
    other: 6,
  };

  const orderedStacks = Array.from(stackVariants.values()).sort((a, b) =>
    compareByStackOrderThenFilename(a.stack, b.stack),
  );
  const artworkShotEntries: Array<{
    stack: ImageStack;
    bucket: keyof ArtworkDetail['shotsByVariant'];
  }> = [];
  const eventImages: ImageStack[] = [];

  for (const entry of orderedStacks) {
    const bucket = resolveVariantForStack(entry.variants);
    shotsByVariant[bucket].push(entry.stack);
    if (isViewStack(entry.stack)) {
      eventImages.push(entry.stack);
    } else {
      artworkShotEntries.push({ stack: entry.stack, bucket });
    }
  }

  artworkShotEntries.sort((a, b) => {
    const orderCmp = compareNullableAsc(
      getExplicitStackOrder(a.stack),
      getExplicitStackOrder(b.stack),
    );
    if (orderCmp !== 0) return orderCmp;
    const rankDiff = ARTWORK_SHOT_RANK[a.bucket] - ARTWORK_SHOT_RANK[b.bucket];
    if (rankDiff !== 0) return rankDiff;
    const seqCmp = compareNullableAsc(
      getStackFilenameOrder(a.stack),
      getStackFilenameOrder(b.stack),
    );
    if (seqCmp !== 0) return seqCmp;
    return a.stack.baseName.localeCompare(b.stack.baseName);
  });
  const artworkShots = artworkShotEntries.map((e) => e.stack);

  eventImages.sort((a, b) => {
    const ay = a.year?.trim() ?? '';
    const by = b.year?.trim() ?? '';
    if (ay !== by) {
      if (!ay) return 1;
      if (!by) return -1;
      return by.localeCompare(ay);
    }
    return a.baseName.localeCompare(b.baseName);
  });

  const events = params.artworkEvents
    .filter((ae) => ae.artwork_inv_no === artworkInvNo)
    .map((ae) => eventById.get(ae.event_id))
    .filter((e): e is EventSummary => Boolean(e))
    .sort(compareEvents);

  return {
    artwork,
    shotsByVariant,
    artworkShots,
    eventImages,
    events,
    hasNoEvents: events.length === 0,
  };
}

const PERSON_ROLE_ORDER: readonly PersonRole[] = ['artist', 'curator', 'text_author'];

export function buildPeopleSummaries(params: {
  artworkSummaries: readonly ArtworkSummary[];
  eventSummaries: readonly EventSummary[];
  eventParticipants: readonly EventParticipantRow[];
  /** The archive's own artist (D-142). Always emitted first, marked `isSelf`. */
  selfName?: string | null;
  /** A curator's or gallerist's vault: `is_self` flags carried over on copied artists' event rows are ignored. */
  keeperVault?: boolean;
  /** A gallerist's vault: the owner is listed as an artist only when works name them. */
  galleristVault?: boolean;
}): PersonSummary[] {
  const map = new Map<
    string,
    {
      personKey: string;
      name: string;
      roles: Set<PersonRole>;
      isSelf: boolean;
      artworkInvNos: Set<string>;
      eventIds: Set<string>;
    }
  >();

  const cleanSelfName = params.selfName
    ? toNfc(params.selfName).replace(/\s+/g, ' ').trim()
    : '';
  const selfKey = cleanSelfName ? normalizeTitleQuery(cleanSelfName) : '';

  const ensurePerson = (rawName: string | null | undefined) => {
    if (!rawName) return null;
    const clean = toNfc(rawName).replace(/\s+/g, ' ').trim();
    if (!clean) return null;
    const key = normalizeTitleQuery(clean);
    if (!key) return null;
    let entry = map.get(key);
    if (!entry) {
      entry = {
        personKey: key,
        name: clean,
        roles: new Set<PersonRole>(),
        isSelf: false,
        artworkInvNos: new Set<string>(),
        eventIds: new Set<string>(),
      };
      map.set(key, entry);
    }
    return entry;
  };

  for (const art of params.artworkSummaries) {
    // D-106 / R-02: every creator of a work is an artist in the people index.
    const creators = resolveCreators(art);
    for (const name of creators) {
      const entry = ensurePerson(name);
      if (!entry) continue;
      entry.roles.add('artist');
      entry.artworkInvNos.add(art.artworkInvNo);
      // D-142: the archive's own artist is self on their works alone, no participant row needed.
      if (selfKey && normalizeTitleQuery(name) === selfKey) entry.isSelf = true;
      for (const ev of art.events ?? []) {
        entry.eventIds.add(ev.eventId);
      }
    }
  }

  for (const row of params.eventParticipants) {
    const entry = ensurePerson(row.person_name);
    if (!entry) continue;
    entry.roles.add('artist');
    if (row.is_self === 1 && (!params.keeperVault || (selfKey && normalizeTitleQuery(row.person_name) === selfKey))) {
      entry.isSelf = true;
    }
    entry.eventIds.add(row.event_id);
  }

  for (const ev of params.eventSummaries) {
    for (const curator of ev.curators) {
      const curatorEntry = ensurePerson(curator);
      if (curatorEntry) {
        curatorEntry.roles.add('curator');
        curatorEntry.eventIds.add(ev.eventId);
      }
    }
    for (const author of ev.textAuthors ?? []) {
      const authorEntry = ensurePerson(author);
      if (authorEntry) {
        authorEntry.roles.add('text_author');
        authorEntry.eventIds.add(ev.eventId);
      }
    }
  }

  // D-142: the vault artist is always the first person, even before a single artwork exists.
  if (selfKey) {
    let selfEntry = map.get(selfKey);
    if (!selfEntry) {
      selfEntry = {
        personKey: selfKey,
        name: cleanSelfName,
        roles: new Set<PersonRole>(),
        isSelf: true,
        artworkInvNos: new Set<string>(),
        eventIds: new Set<string>(),
      };
      map.set(selfKey, selfEntry);
    }
    selfEntry.name = cleanSelfName;
    if (!params.galleristVault) selfEntry.roles.add('artist');
    selfEntry.isSelf = true;
  }

  const summaries: PersonSummary[] = [];
  for (const entry of map.values()) {
    const roles = PERSON_ROLE_ORDER.filter((r) => entry.roles.has(r));
    const artworkInvNos = Array.from(entry.artworkInvNos);
    const eventIds = Array.from(entry.eventIds);
    summaries.push({
      personKey: entry.personKey,
      name: entry.name,
      roles,
      isSelf: entry.isSelf,
      artworkCount: artworkInvNos.length,
      eventCount: eventIds.length,
      artworkInvNos,
      eventIds,
    });
  }

  return summaries.sort((a, b) => {
    // The vault's own artist is first even when an older name of theirs is also marked self.
    if ((a.personKey === selfKey) !== (b.personKey === selfKey)) return a.personKey === selfKey ? -1 : 1;
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function filterPeople(
  people: readonly PersonSummary[],
  filter: PersonFilter = {},
): PersonSummary[] {
  let items = [...people];
  if (filter.role) {
    items = items.filter((p) => p.roles.includes(filter.role!));
  }
  if (filter.search && filter.search.trim().length > 0) {
    const q = normalizeTitleQuery(filter.search);
    if (q) {
      items = items.filter((p) => normalizeTitleQuery(p.name).includes(q));
    }
  }
  return items;
}

export function buildVenueSummaries(
  events: readonly EventSummary[],
  artworkEvents?: readonly ArtworkEventRow[],
): VenueSummary[] {
  const artworkInvsByEvent = new Map<string, Set<string>>();
  for (const ae of artworkEvents ?? []) {
    let set = artworkInvsByEvent.get(ae.event_id);
    if (!set) {
      set = new Set();
      artworkInvsByEvent.set(ae.event_id, set);
    }
    set.add(ae.artwork_inv_no);
  }

  const map = new Map<
    string,
    {
      venueKey: string;
      name: string;
      city: string | null;
      country: string | null;
      years: Set<string>;
      events: EventSummary[];
      artworkInvNos: Set<string>;
      fallbackArtworkSum: number;
    }
  >();

  for (const ev of events) {
    const cleanVenue = ev.venue ? toNfc(ev.venue).replace(/\s+/g, ' ').trim() : '';
    if (!cleanVenue) continue;
    const key = normalizeTitleQuery(cleanVenue);
    if (!key) continue;

    let entry = map.get(key);
    if (!entry) {
      entry = {
        venueKey: key,
        name: cleanVenue,
        city: ev.city?.trim() || null,
        country: ev.country?.trim() || null,
        years: new Set<string>(),
        events: [],
        artworkInvNos: new Set<string>(),
        fallbackArtworkSum: 0,
      };
      map.set(key, entry);
    } else {
      if (!entry.city && ev.city?.trim()) entry.city = ev.city.trim();
      if (!entry.country && ev.country?.trim()) entry.country = ev.country.trim();
    }

    entry.events.push(ev);
    if (ev.year?.trim()) entry.years.add(ev.year.trim());
    entry.fallbackArtworkSum += ev.artworkCount;
    const linked = artworkInvsByEvent.get(ev.eventId);
    if (linked) {
      for (const inv of linked) entry.artworkInvNos.add(inv);
    }
  }

  const summaries: VenueSummary[] = [];
  for (const entry of map.values()) {
    const sortedEvents = [...entry.events].sort(compareEvents);
    const years = Array.from(entry.years).sort((a, b) => b.localeCompare(a));
    summaries.push({
      venueKey: entry.venueKey,
      name: entry.name,
      city: entry.city,
      country: entry.country,
      eventCount: sortedEvents.length,
      artworkCount: artworkEvents ? entry.artworkInvNos.size : entry.fallbackArtworkSum,
      years,
      events: sortedEvents,
    });
  }

  return summaries.sort((a, b) => a.name.localeCompare(b.name));
}

export function filterVenues(
  venues: readonly VenueSummary[],
  filter: VenueFilter = {},
): VenueSummary[] {
  let items = [...venues];
  if (filter.city) {
    const c = normalizeTitleQuery(filter.city);
    items = items.filter((v) => v.city && normalizeTitleQuery(v.city) === c);
  }
  if (filter.country) {
    const c = normalizeTitleQuery(filter.country);
    items = items.filter((v) => v.country && normalizeTitleQuery(v.country) === c);
  }
  if (filter.search && filter.search.trim().length > 0) {
    const q = normalizeTitleQuery(filter.search);
    if (q) {
      items = items.filter((v) => {
        const haystacks = [
          v.name,
          v.city,
          v.country,
          ...v.events.map((e) => e.title),
        ];
        return haystacks.some((h) => h && normalizeTitleQuery(h).includes(q));
      });
    }
  }
  return items;
}

export interface ProvenanceFingerprintRow {
  assetId: string;
  pdq: Uint8Array;
  pdqQuality: number;
  fileSha256: string | null;
  imageDataHash: string | null;
  anchorSource: string;
  anchorWidth: number | null;
  anchorHeight: number | null;
  computedAt: string;
}

export interface ProvenanceLinkRow {
  assetId: string;
  sourceAssetId: string | null;
  status: LinkStatus;
  method: MatchMethod;
  confidence: MatchConfidence;
  evidence: Record<string, number | string | boolean>;
  reason: string | null;
  updatedAt: string;
}

interface RawProvenanceFingerprintRow {
  asset_id: string;
  pdq: Buffer;
  pdq_quality: number;
  file_sha256: string | null;
  image_data_hash: string | null;
  anchor_source: string;
  anchor_width: number | null;
  anchor_height: number | null;
  computed_at: string;
}

interface RawProvenanceLinkRow {
  asset_id: string;
  source_asset_id: string | null;
  status: string;
  method: string;
  confidence: string;
  evidence: string;
  reason: string | null;
  updated_at: string;
}

function mapFingerprintRow(row: RawProvenanceFingerprintRow): ProvenanceFingerprintRow {
  return {
    assetId: row.asset_id,
    pdq: new Uint8Array(row.pdq.buffer, row.pdq.byteOffset, row.pdq.byteLength).slice(),
    pdqQuality: row.pdq_quality,
    fileSha256: row.file_sha256,
    imageDataHash: row.image_data_hash,
    anchorSource: row.anchor_source,
    anchorWidth: row.anchor_width,
    anchorHeight: row.anchor_height,
    computedAt: row.computed_at,
  };
}

function parseLinkEvidence(raw: string): Record<string, number | string | boolean> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const clean: Record<string, number | string | boolean> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function mapLinkRow(row: RawProvenanceLinkRow): ProvenanceLinkRow {
  return {
    assetId: row.asset_id,
    sourceAssetId: row.source_asset_id,
    status: row.status as LinkStatus,
    method: row.method as MatchMethod,
    confidence: row.confidence as MatchConfidence,
    evidence: parseLinkEvidence(row.evidence),
    reason: row.reason,
    updatedAt: row.updated_at,
  };
}

export function upsertFingerprint(
  db: Database.Database,
  row: ProvenanceFingerprintRow,
): void {
  if (row.pdq.byteLength !== 32) {
    throw new RangeError(`Expected 32-byte PDQ hash, got ${row.pdq.byteLength} bytes.`);
  }
  const pdqBuf = Buffer.from(row.pdq.buffer, row.pdq.byteOffset, row.pdq.byteLength);
  // P-2: the file row's perceptual hash is filled lazily, here — the fingerprint pass is the only
  // producer. The content key (image_data_hash) is the scanner's; the pdq column mirrors the
  // fingerprint so the index alone can answer "which files look alike" without the provenance tables.
  // Guarded: some provenance-only databases (archive-side exports) carry no files table.
  const hasFilesTable = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'files'`)
    .get();
  if (hasFilesTable) {
    db.prepare(`UPDATE files SET pdq = ? WHERE file_id = ?`).run(pdqBuf, row.assetId);
  }
  db.prepare(
    `INSERT INTO provenance_fingerprint (
      asset_id, pdq, pdq_quality, file_sha256, image_data_hash,
      anchor_source, anchor_width, anchor_height, computed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(asset_id) DO UPDATE SET
      pdq = excluded.pdq,
      pdq_quality = excluded.pdq_quality,
      file_sha256 = excluded.file_sha256,
      image_data_hash = excluded.image_data_hash,
      anchor_source = excluded.anchor_source,
      anchor_width = excluded.anchor_width,
      anchor_height = excluded.anchor_height,
      computed_at = excluded.computed_at`,
  ).run(
    row.assetId,
    pdqBuf,
    row.pdqQuality,
    row.fileSha256,
    row.imageDataHash,
    row.anchorSource,
    row.anchorWidth,
    row.anchorHeight,
    row.computedAt,
  );
}

export function getFingerprint(
  db: Database.Database,
  assetId: string,
): ProvenanceFingerprintRow | null {
  const row = db
    .prepare('SELECT * FROM provenance_fingerprint WHERE asset_id = ?')
    .get(assetId) as RawProvenanceFingerprintRow | undefined;
  return row ? mapFingerprintRow(row) : null;
}

export function listFingerprints(db: Database.Database): ProvenanceFingerprintRow[] {
  const rows = db
    .prepare('SELECT * FROM provenance_fingerprint ORDER BY asset_id ASC')
    .all() as RawProvenanceFingerprintRow[];
  return rows.map(mapFingerprintRow);
}

export function upsertLink(db: Database.Database, row: ProvenanceLinkRow): void {
  db.prepare(
    `INSERT INTO provenance_link (
      asset_id, source_asset_id, status, method, confidence, evidence, reason, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(asset_id) DO UPDATE SET
      source_asset_id = excluded.source_asset_id,
      status = excluded.status,
      method = excluded.method,
      confidence = excluded.confidence,
      evidence = excluded.evidence,
      reason = excluded.reason,
      updated_at = excluded.updated_at`,
  ).run(
    row.assetId,
    row.sourceAssetId,
    row.status,
    row.method,
    row.confidence,
    JSON.stringify(row.evidence ?? {}),
    row.reason,
    row.updatedAt,
  );
}

export function getLink(db: Database.Database, assetId: string): ProvenanceLinkRow | null {
  const row = db
    .prepare('SELECT * FROM provenance_link WHERE asset_id = ?')
    .get(assetId) as RawProvenanceLinkRow | undefined;
  return row ? mapLinkRow(row) : null;
}

export function listLinks(db: Database.Database): ProvenanceLinkRow[] {
  const rows = db
    .prepare('SELECT * FROM provenance_link ORDER BY asset_id ASC')
    .all() as RawProvenanceLinkRow[];
  return rows.map(mapLinkRow);
}

export function listUnresolvedLinks(
  db: Database.Database,
  options: { includeAmbiguous?: boolean } = {},
): ProvenanceLinkRow[] {
  const includeAmbiguous = options.includeAmbiguous ?? true;
  const sql = includeAmbiguous
    ? "SELECT * FROM provenance_link WHERE status IN ('unresolved', 'ambiguous') ORDER BY updated_at DESC, asset_id ASC"
    : "SELECT * FROM provenance_link WHERE status = 'unresolved' ORDER BY updated_at DESC, asset_id ASC";
  const rows = db.prepare(sql).all() as RawProvenanceLinkRow[];
  return rows.map(mapLinkRow);
}
