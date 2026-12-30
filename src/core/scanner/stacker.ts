import path from 'node:path';
import type {
  AssetRole,
  DualLayerMetadata,
  EventParticipant,
  FileRecord,
  MediaFamily,
  ImageRole,
  ImageStack,
} from '../../shared/types';
import { dedupeKeywords } from '../../shared/keywords';
import { personListOrNull, personNames } from '../../shared/person-names';
import { canServeAsShotCover } from '../../shared/shot-cover';
import { normalizeTitleQuery } from '../../shared/title-matcher';
import {
  canonicalGroupStem,
  extractBaseStemNfc,
  extractFilenameSequenceOrder,
  extractYearFromRelativePath,
  isDriveConflictStem,
  parseWorkInfoFromPath,
} from '../naming/patterns';
import { isMasterTierFolder } from '../naming/tiers';
import { toNfc } from '../naming/unicode';
import { classifyMediaFamily, isJpegExtension, isReadOnlyMasterExtension } from './classify';

export const DEFAULT_DERIVATIVE_LONG_EDGE = 2400;

export interface StackRoleCandidate {
  fileNameNfc: string;
  extension: string;
  imageRole: ImageRole;
  mediaFamily?: MediaFamily;
  pixelWidth?: number | null;
  pixelHeight?: number | null;
  stSize: number;
  isDataless: boolean;
  metadataJson?: string | null;
}

export interface MeasuredStackAssignment<T extends StackRoleCandidate> {
  files: T[];
  ambiguous: boolean;
  ambiguousReason: string | null;
  hasMaster: boolean;
  hasDerivative: boolean;
  hasJpeg: boolean;
  hasRaw: boolean;
}

function getPixelArea(file: Pick<StackRoleCandidate, 'pixelWidth' | 'pixelHeight'>): number {
  if (!file.pixelWidth || !file.pixelHeight || file.pixelWidth <= 0 || file.pixelHeight <= 0) {
    return 0;
  }
  return file.pixelWidth * file.pixelHeight;
}

function getLongEdge(file: Pick<StackRoleCandidate, 'pixelWidth' | 'pixelHeight'>): number | null {
  if (!file.pixelWidth || !file.pixelHeight || file.pixelWidth <= 0 || file.pixelHeight <= 0) {
    return null;
  }
  return Math.max(file.pixelWidth, file.pixelHeight);
}

/**
 * Checks whether two images have near-identical dimensions (within 2% on both long and short edge).
 */
export function areDimensionsNearIdentical(
  a: Pick<StackRoleCandidate, 'pixelWidth' | 'pixelHeight'>,
  b: Pick<StackRoleCandidate, 'pixelWidth' | 'pixelHeight'>,
  tolerance = 0.02,
): boolean {
  if (!a.pixelWidth || !a.pixelHeight || !b.pixelWidth || !b.pixelHeight) return false;
  const longA = Math.max(a.pixelWidth, a.pixelHeight);
  const shortA = Math.min(a.pixelWidth, a.pixelHeight);
  const longB = Math.max(b.pixelWidth, b.pixelHeight);
  const shortB = Math.min(b.pixelWidth, b.pixelHeight);
  const longDiff = Math.abs(longA - longB) / Math.max(longA, longB);
  const shortDiff = Math.abs(shortA - shortB) / Math.max(shortA, shortB);
  return longDiff <= tolerance && shortDiff <= tolerance;
}

/**
 * Format-agnostic missing-web-file check:
 * - A stack with 2+ rasters already has a master and a web copy -> false.
 * - A stack with 0 rasters has no raster master to derive from -> false.
 * - A stack with 1 raster (the master) needs a web file if the master is not already a
 *   sharing-sized JPEG (i.e. non-JPEG raster, OR oversized JPEG whose long edge > targetLongEdge).
 */
export function shotNeedsWebImage(
  files: ReadonlyArray<StackRoleCandidate>,
  targetLongEdge = DEFAULT_DERIVATIVE_LONG_EDGE,
): boolean {
  const rasters = files.filter(
    (f) => (f.mediaFamily ?? classifyMediaFamily(f.extension, f.imageRole === 'sidecar')) === 'raster',
  );
  if (rasters.length !== 1) return false;
  const master = rasters[0];
  if (!isJpegExtension(master.extension)) {
    return true;
  }
  const longEdge = getLongEdge(master);
  return longEdge !== null && longEdge > targetLongEdge;
}

/**
 * Format-agnostic, measurement-based role assignment inside a single stack:
 * - Rasters are ranked by measured pixel area descending, with byte size as tie-break.
 * - The largest raster is assigned `imageRole = 'master'`; every other raster is assigned
 *   `imageRole = 'web'`.
 * - RAW stays `'raw'`, sidecars stay `'sidecar'`, text/other stay `'other'`.
 * - If two files of the same family have near-identical dimensions (within 2%), the stack is
 *   still grouped and deterministically ordered, but flagged `ambiguous: true` so the UI can warn.
 */
export function assignMeasuredStackRoles<T extends StackRoleCandidate>(
  group: readonly T[],
  targetLongEdge = DEFAULT_DERIVATIVE_LONG_EDGE,
): MeasuredStackAssignment<T> {
  const rasters: T[] = [];
  const raws: T[] = [];
  const sidecars: T[] = [];
  const others: T[] = [];

  for (const file of group) {
    const family =
      file.mediaFamily ?? classifyMediaFamily(file.extension, file.imageRole === 'sidecar');
    const normalized = { ...file, mediaFamily: family };
    if (family === 'raster') rasters.push(normalized);
    else if (family === 'raw') raws.push(normalized);
    else if (family === 'sidecar') sidecars.push(normalized);
    else others.push(normalized);
  }

  const explicitDerivedMasters = new Set<string>();
  const explicitDerivatives = new Map<string, string>();
  const rasterNamesLower = new Set(rasters.map((r) => toNfc(r.fileNameNfc).toLowerCase()));
  for (const r of rasters) {
    if (!r.metadataJson) continue;
    try {
      const parsed = JSON.parse(r.metadataJson) as Partial<DualLayerMetadata>;
      const fp = parsed.derivedFrom?.filePath?.trim();
      if (!fp) continue;
      const refBase = toNfc(path.posix.basename(fp.replace(/\\/g, '/'))).toLowerCase();
      const rName = toNfc(r.fileNameNfc).toLowerCase();
      if (refBase && rasterNamesLower.has(refBase) && refBase !== rName) {
        explicitDerivedMasters.add(refBase);
        explicitDerivatives.set(rName, refBase);
      }
    } catch {
      // Ignore invalid metadata JSON during role sorting.
    }
  }

  // Rank rasters by explicit derivedFrom provenance first, then measured pixel area descending, then byte size descending
  rasters.sort((a, b) => {
    const aName = toNfc(a.fileNameNfc).toLowerCase();
    const bName = toNfc(b.fileNameNfc).toLowerCase();
    const aIsMaster = explicitDerivedMasters.has(aName);
    const bIsMaster = explicitDerivedMasters.has(bName);
    if (aIsMaster !== bIsMaster) return aIsMaster ? -1 : 1;
    const aIsDeriv = explicitDerivatives.has(aName);
    const bIsDeriv = explicitDerivatives.has(bName);
    if (aIsDeriv !== bIsDeriv) return aIsDeriv ? 1 : -1;
    const areaDiff = getPixelArea(b) - getPixelArea(a);
    if (areaDiff !== 0) return areaDiff;
    const sizeDiff = b.stSize - a.stSize;
    if (sizeDiff !== 0) return sizeDiff;
    return a.fileNameNfc.localeCompare(b.fileNameNfc);
  });

  raws.sort((a, b) => b.stSize - a.stSize || a.fileNameNfc.localeCompare(b.fileNameNfc));
  sidecars.sort((a, b) => a.fileNameNfc.localeCompare(b.fileNameNfc));
  others.sort((a, b) => a.fileNameNfc.localeCompare(b.fileNameNfc));

  const assignedRasters = rasters.map((file, idx) => ({
    ...file,
    imageRole: (idx === 0 ? 'master' : 'web') as ImageRole,
  }));
  const assignedRaws = raws.map((file) => ({ ...file, imageRole: 'raw' as ImageRole }));
  const assignedSidecars = sidecars.map((file) => ({
    ...file,
    imageRole: 'sidecar' as ImageRole,
  }));
  const assignedOthers = others.map((file) => ({ ...file, imageRole: 'other' as ImageRole }));

  // Ambiguity detection: two files of the same family with near-identical dimensions (within 2%)
  let ambiguous = false;
  let ambiguousReason: string | null = null;

  for (let i = 0; i < assignedRasters.length && !ambiguous; i++) {
    for (let j = i + 1; j < assignedRasters.length; j++) {
      const aName = toNfc(assignedRasters[i].fileNameNfc).toLowerCase();
      const bName = toNfc(assignedRasters[j].fileNameNfc).toLowerCase();
      if (
        explicitDerivatives.get(bName) === aName ||
        explicitDerivatives.get(aName) === bName
      ) {
        continue;
      }
      if (areDimensionsNearIdentical(assignedRasters[i], assignedRasters[j])) {
        ambiguous = true;
        ambiguousReason =
          'Multiple raster files share near-identical dimensions (within 2%); largest by file size was selected as the master.';
        break;
      }
    }
  }

  if (!ambiguous && assignedRaws.length > 1) {
    for (let i = 0; i < assignedRaws.length && !ambiguous; i++) {
      for (let j = i + 1; j < assignedRaws.length; j++) {
        if (
          areDimensionsNearIdentical(assignedRaws[i], assignedRaws[j]) ||
          assignedRaws[i].extension === assignedRaws[j].extension
        ) {
          ambiguous = true;
          ambiguousReason =
            'Multiple camera originals matched the same stem; verify which file belongs to this shot.';
          break;
        }
      }
    }
  }

  const assigned = [...assignedRasters, ...assignedRaws, ...assignedSidecars, ...assignedOthers];
  const hasMaster = assignedRasters.length > 0;
  const hasDerivative = assignedRasters.length >= 2;
  const hasRaw = assignedRaws.length > 0;
  const hasJpeg = hasMaster ? !shotNeedsWebImage(assigned, targetLongEdge) : false;

  return {
    files: assigned,
    ambiguous,
    ambiguousReason,
    hasMaster,
    hasDerivative,
    hasJpeg,
    hasRaw,
  };
}

/**
 * Compute the logical parent folder for stacking.
 * A file in `<work>_master/` stacks directly with the raster files in the immediate parent artwork folder.
 */
export function resolveLogicalParentDir(
  parentDirNfc: string,
  archiveRootNfc: string,
): string {
  const baseName = path.posix.basename(parentDirNfc.replace(/\\/g, '/'));
  // `<work>_master/` holds the masters of the work in the parent folder.
  if (isMasterTierFolder(baseName) && parentDirNfc !== archiveRootNfc) {
    return path.dirname(parentDirNfc);
  }
  return parentDirNfc;
}

/**
 * Deterministic archive stack key scoped strictly to its folder:
 *   `<logicalParentRelativeNfc>::<canonicalGroupStem>`.
 */
export function buildShotKey(
  logicalRelativeDirNfc: string,
  baseStemNfc: string,
  options: { preserveParenConflict?: boolean } = {},
): string {
  const dirKey = toNfc(logicalRelativeDirNfc).replace(/\\/g, '/');
  const stemKey = canonicalGroupStem(baseStemNfc, options);
  return `${dirKey}::${stemKey}`;
}

const PREVIEW_TIER_PRIORITY: Record<ImageRole, number> = {
  web: 0,
  master: 1,
  raw: 2,
  other: 3,
  sidecar: 4,
};

function selectPreviewFile(files: FileRecord[]): FileRecord | null {
  const mediaFiles = files.filter(
    (f) => f.imageRole === 'web' || f.imageRole === 'master' || f.imageRole === 'raw',
  );
  if (mediaFiles.length === 0) return null;

  const sorted = [...mediaFiles].sort((a, b) => {
    if (a.isDataless !== b.isDataless) return a.isDataless ? 1 : -1;
    const diff = PREVIEW_TIER_PRIORITY[a.imageRole] - PREVIEW_TIER_PRIORITY[b.imageRole];
    if (diff !== 0) return diff;
    return a.fileNameNfc.localeCompare(b.fileNameNfc);
  });

  return sorted[0] ?? null;
}

/**
 * D-147: the owner's cover wins over the automatic pick, but only while that file is still in the
 * shot. A preference whose file was deleted (cascade) or moved to another shot is ignored here,
 * so a stale cover can never break a card.
 */
export function resolveShotCoverFile(
  files: readonly FileRecord[],
  coverFileId: string | null | undefined,
): FileRecord | null {
  if (!coverFileId) return null;
  const file = files.find((candidate) => candidate.fileId === coverFileId);
  return file && canServeAsShotCover(file) ? file : null;
}

function normalizePositiveOrder(val: number | null | undefined): number | null {
  return typeof val === 'number' && Number.isInteger(val) && val >= 1 ? val : null;
}

function pickLowestOrder(a: number | null | undefined, b: number | null | undefined): number | null {
  const na = normalizePositiveOrder(a);
  const nb = normalizePositiveOrder(b);
  if (na !== null && nb !== null) return Math.min(na, nb);
  return na ?? nb;
}

function hasAnyMetadata(parsed: DualLayerMetadata): boolean {
  return (
    parsed.artworks.length > 0 ||
    parsed.assetType !== 'artwork' ||
    Boolean(parsed.shotVariant) ||
    Boolean(parsed.imageVariant) ||
    Boolean(parsed.shotNote) ||
    Boolean(parsed.shotDescription) ||
    Boolean(parsed.eventTitle) ||
    Boolean(parsed.openingDate) ||
    Boolean(parsed.closingDate) ||
    Boolean(parsed.eventKind) ||
    Boolean(parsed.showKind) ||
    Boolean(parsed.eventParticipants && parsed.eventParticipants.length > 0) ||
    Boolean(parsed.venue) ||
    Boolean(parsed.city) ||
    Boolean(parsed.country) ||
    personNames(parsed.curator).length > 0 ||
    personNames(parsed.exhibitionTextAuthor).length > 0 ||
    Boolean(parsed.pressReleaseAuthor) ||
    Boolean(parsed.photographer) ||
    Boolean(parsed.credit) ||
    Boolean(parsed.copyright) ||
    Boolean(parsed.captionExtra) ||
    Boolean(parsed.preservedFileName) ||
    parsed.destinations.length > 0 ||
    parsed.autoGeneratedJpeg ||
    normalizePositiveOrder(parsed.stackOrder) !== null ||
    Boolean(parsed.keywords && parsed.keywords.length > 0) ||
    Boolean(parsed.importSession) ||
    Boolean(parsed.sourceRawHash) ||
    Boolean(parsed.sourceRawName)
  );
}

function extractStackMetadata(files: FileRecord[]): DualLayerMetadata | null {
  let merged: DualLayerMetadata | null = null;

  for (const file of files) {
    if (!file.metadataJson) continue;
    let parsed: DualLayerMetadata;
    try {
      parsed = JSON.parse(file.metadataJson) as DualLayerMetadata;
    } catch {
      continue;
    }
    if (!hasAnyMetadata(parsed)) continue;

    if (!merged) {
      merged = {
        ...parsed,
        artworks: [...parsed.artworks],
        destinations: Array.from(new Set(parsed.destinations)),
        ...(parsed.keywords && parsed.keywords.length > 0
          ? { keywords: dedupeKeywords(parsed.keywords) }
          : {}),
      };
      continue;
    }

    const destinations: Set<DualLayerMetadata['destinations'][number]> = new Set(
      merged.destinations,
    );
    for (const d of parsed.destinations) destinations.add(d);

    const participantMap = new Map<string, EventParticipant>();
    for (const p of [...(merged.eventParticipants ?? []), ...(parsed.eventParticipants ?? [])]) {
      const cleanName = p.name.trim();
      const key = normalizeTitleQuery(cleanName);
      if (!key) continue;
      const existing = participantMap.get(key);
      if (existing) {
        existing.isSelf = existing.isSelf || Boolean(p.isSelf);
      } else {
        participantMap.set(key, { name: cleanName, isSelf: Boolean(p.isSelf) });
      }
    }
    const mergedParticipants = Array.from(participantMap.values());
    const mergedKeywords = dedupeKeywords([
      ...(merged.keywords ?? []),
      ...(parsed.keywords ?? []),
    ]);
    const mergedLegacyTokens: string[] = Array.from(
      new Set([...(merged.legacyTokens ?? []), ...(parsed.legacyTokens ?? [])]),
    );
    // A save writes the merged metadata to every file of the shot, so nobody named in one of them
    // may be missing here.
    const mergedCurators = personListOrNull([
      ...personNames(merged.curator),
      ...personNames(parsed.curator),
    ]);
    const mergedTextAuthors = personListOrNull([
      ...personNames(merged.exhibitionTextAuthor),
      ...personNames(parsed.exhibitionTextAuthor),
    ]);
    const mergedStackOrder = pickLowestOrder(merged.stackOrder, parsed.stackOrder);
    const mergedImportSession: string | null = merged.importSession ?? parsed.importSession ?? null;
    const mergedSourceRawHash: string | null = merged.sourceRawHash ?? parsed.sourceRawHash ?? null;
    const mergedSourceRawName: string | null = merged.sourceRawName ?? parsed.sourceRawName ?? null;
    const mergedDerivedFrom: DualLayerMetadata['derivedFrom'] =
      merged.derivedFrom ?? parsed.derivedFrom ?? null;

    const mergedImageVariant: string | null =
      (merged.imageVariant && merged.imageVariant.trim() ? merged.imageVariant : null) ??
      (parsed.imageVariant && parsed.imageVariant.trim() ? parsed.imageVariant : null);
    const mergedShotNote: string | null =
      (merged.shotNote && merged.shotNote.trim() ? merged.shotNote : null) ??
      (parsed.shotNote && parsed.shotNote.trim() ? parsed.shotNote : null);
    const mergedShotDescription: string | null =
      (merged.shotDescription?.trim() ? merged.shotDescription : null) ??
      (parsed.shotDescription?.trim() ? parsed.shotDescription : null);

    merged = {
      assetType:
        merged.assetType === 'artwork' && merged.artworks.length === 0
          ? parsed.assetType
          : merged.assetType,
      shotVariant: merged.shotVariant ?? parsed.shotVariant,
      ...(mergedImageVariant ? { imageVariant: mergedImageVariant } : {}),
      ...(mergedShotNote ? { shotNote: mergedShotNote } : {}),
      ...(mergedShotDescription ? { shotDescription: mergedShotDescription } : {}),
      artworks: merged.artworks.length > 0 ? merged.artworks : [...parsed.artworks],
      eventTitle: merged.eventTitle ?? parsed.eventTitle,
      ...(merged.eventId || parsed.eventId ? { eventId: merged.eventId ?? parsed.eventId } : {}),
      eventYear: merged.eventYear ?? parsed.eventYear ?? null,
      ...(merged.openingDate || parsed.openingDate
        ? { openingDate: merged.openingDate ?? parsed.openingDate ?? null }
        : {}),
      ...(merged.closingDate || parsed.closingDate
        ? { closingDate: merged.closingDate ?? parsed.closingDate ?? null }
        : {}),
      eventKind: merged.eventKind ?? parsed.eventKind ?? null,
      showKind: merged.showKind ?? parsed.showKind ?? null,
      ...(mergedParticipants.length > 0 ? { eventParticipants: mergedParticipants } : {}),
      venue: merged.venue ?? parsed.venue,
      city: merged.city ?? parsed.city,
      country: merged.country ?? parsed.country,
      countryCode: merged.countryCode ?? parsed.countryCode ?? null,
      curator: mergedCurators,
      ...(mergedTextAuthors ? { exhibitionTextAuthor: mergedTextAuthors } : {}),
      ...(merged.pressReleaseAuthor || parsed.pressReleaseAuthor
        ? { pressReleaseAuthor: merged.pressReleaseAuthor ?? parsed.pressReleaseAuthor }
        : {}),
      photographer: merged.photographer ?? parsed.photographer,
      credit: merged.credit ?? parsed.credit,
      copyright: merged.copyright ?? parsed.copyright,
      destinations: Array.from(destinations),
      autoGeneratedJpeg: merged.autoGeneratedJpeg || parsed.autoGeneratedJpeg,
      captionExtra: merged.captionExtra ?? parsed.captionExtra,
      documentId: merged.documentId ?? parsed.documentId,
      instanceId: merged.instanceId ?? parsed.instanceId,
      ...(merged.preservedFileName || parsed.preservedFileName
        ? { preservedFileName: merged.preservedFileName ?? parsed.preservedFileName ?? null }
        : {}),
      ...(mergedKeywords.length > 0 ? { keywords: mergedKeywords } : {}),
      ...(mergedLegacyTokens.length > 0 ? { legacyTokens: mergedLegacyTokens } : {}),
      ...(mergedStackOrder !== null ? { stackOrder: mergedStackOrder } : {}),
      ...(mergedImportSession ? { importSession: mergedImportSession } : {}),
      ...(mergedSourceRawHash ? { sourceRawHash: mergedSourceRawHash } : {}),
      ...(mergedSourceRawName ? { sourceRawName: mergedSourceRawName } : {}),
      ...(mergedDerivedFrom ? { derivedFrom: mergedDerivedFrom } : {}),
    };
  }

  return merged;
}

function resolveStackAssetRole(
  files: FileRecord[],
  metadata: DualLayerMetadata | null,
): AssetRole {
  if (files.some((f) => f.assetRole === 'sync_conflict')) return 'sync_conflict';
  if (metadata) {
    if (metadata.assetType === 'view') return 'exhibition_view';
    if (metadata.assetType === 'other') return 'other';
    if (metadata.artworks.length > 0) return 'work_stack';
  }
  if (files.some((f) => f.assetRole === 'work_stack')) return 'work_stack';
  if (files.some((f) => f.assetRole === 'exhibition_view')) return 'exhibition_view';
  if (files.some((f) => f.assetRole === 'other')) return 'other';
  if (files.every((f) => f.assetRole === 'accompanying_text')) return 'accompanying_text';
  return 'unclassified_media';
}

export function buildImageStacks(
  files: FileRecord[],
  archiveRootNfc: string,
  targetLongEdge = DEFAULT_DERIVATIVE_LONG_EDGE,
  shotCovers: ReadonlyMap<string, string> = new Map(),
): ImageStack[] {
  const grouped = new Map<string, FileRecord[]>();
  for (const file of files) {
    const list = grouped.get(file.shotKey);
    if (list) {
      list.push(file);
    } else {
      grouped.set(file.shotKey, [file]);
    }
  }

  const cards: ImageStack[] = [];
  for (const [shotKey, group] of grouped.entries()) {
    const assignment = assignMeasuredStackRoles(group, targetLongEdge);
    const sortedFiles = assignment.files;

    const primary = sortedFiles[0];
    const labelSource = isReadOnlyMasterExtension(primary.extension)
      ? (sortedFiles.find((f) => !isReadOnlyMasterExtension(f.extension) && f.imageRole === 'web') ??
        primary)
      : primary;
    const { baseStemNfc } = extractBaseStemNfc(labelSource.fileNameNfc);
    const logicalParentDirNfc = primary.logicalParentDirNfc;
    const relativeFolderNfc = toNfc(
      path.relative(archiveRootNfc, logicalParentDirNfc).replace(/\\/g, '/'),
    );

    const parsed = parseWorkInfoFromPath(baseStemNfc, relativeFolderNfc);
    const embedded = extractStackMetadata(sortedFiles);
    const assetRole = resolveStackAssetRole(sortedFiles, embedded);
    // Metadata without a type tag reads as an artwork. Where the path says Other, the shot says so too,
    // or its next save would write it back as an artwork.
    const metadata: DualLayerMetadata | null =
      embedded && assetRole === 'other' ? { ...embedded, assetType: 'other' } : embedded;
    // Indexed files carry the order of `.teka/presentation.json` (null = none), which already
    // accounts for a legacy tag; only records that never went through the index fall back to it.
    const orderedFiles = sortedFiles.filter((f) => f.stackOrder !== undefined);
    const explicitStackOrder =
      orderedFiles.length > 0
        ? orderedFiles.reduce<number | null>((min, f) => pickLowestOrder(min, f.stackOrder), null)
        : normalizePositiveOrder(metadata?.stackOrder);
    const filenameSequenceOrder = extractFilenameSequenceOrder(baseStemNfc);
    const coverFile = resolveShotCoverFile(sortedFiles, shotCovers.get(shotKey));
    const previewFile = coverFile ?? selectPreviewFile(sortedFiles);

    const metaYear = metadata?.artworks[0]?.year ?? null;
    const year = metaYear ?? parsed.year ?? extractYearFromRelativePath(relativeFolderNfc);

    let displayTitle: string;
    if (isDriveConflictStem(baseStemNfc)) {
      displayTitle = baseStemNfc;
    } else if (metadata?.assetType === 'artwork' && metadata.artworks[0]?.title) {
      displayTitle = metadata.artworks[0].title;
    } else if (metadata && metadata.assetType !== 'artwork' && metadata.eventTitle) {
      displayTitle = metadata.eventTitle;
    } else {
      displayTitle = parsed.title ?? baseStemNfc;
    }

    const enrichedParsed = {
      year,
      title: displayTitle,
      dimensionsRaw: metadata?.artworks[0]?.dimensionsRaw ?? parsed.dimensionsRaw,
      shotVariant: metadata?.shotVariant ?? parsed.shotVariant,
      venue: metadata?.venue ?? parsed.venue,
    };

    cards.push({
      shotKey,
      baseName: baseStemNfc,
      displayTitle,
      logicalParentDirNfc,
      relativeFolderNfc,
      year,
      assetRole,
      files: sortedFiles,
      previewFile,
      hasJpeg: assignment.hasJpeg,
      hasDerivative: assignment.hasDerivative,
      hasMaster: assignment.hasMaster,
      hasRaw: assignment.hasRaw,
      hasCloudOnlyFiles: sortedFiles.some((f) => f.isDataless),
      ambiguous: assignment.ambiguous,
      ambiguousReason: assignment.ambiguousReason,
      totalSizeBytes: sortedFiles.reduce((acc, f) => acc + f.stSize, 0),
      latestMtimeMs: sortedFiles.reduce((acc, f) => Math.max(acc, f.stMtimeMs), 0),
      parsed: enrichedParsed,
      metadata,
      stackOrder: explicitStackOrder,
      filenameSequenceOrder,
    });
  }

  const compareNullableAsc = (a: number | null | undefined, b: number | null | undefined): number => {
    const na = a ?? null;
    const nb = b ?? null;
    if (na !== null && nb !== null) return na - nb;
    if (na !== null) return -1;
    if (nb !== null) return 1;
    return 0;
  };

  cards.sort((a, b) => {
    const folderCmp = a.relativeFolderNfc.localeCompare(b.relativeFolderNfc);
    if (folderCmp !== 0) return folderCmp;
    const orderCmp = compareNullableAsc(a.stackOrder, b.stackOrder);
    if (orderCmp !== 0) return orderCmp;
    const seqCmp = compareNullableAsc(a.filenameSequenceOrder, b.filenameSequenceOrder);
    if (seqCmp !== 0) return seqCmp;
    return a.baseName.localeCompare(b.baseName);
  });

  return cards;
}
