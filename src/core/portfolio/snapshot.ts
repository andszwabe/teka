import crypto from 'node:crypto';
import type { PublicArtistInfo } from '../../shared/artist-info';
import { resolveCreators } from '../../shared/creators';
import {
  resolveIntroBio,
  resolveIntroLinks,
  type IntroLinkSelection,
} from '../../shared/portfolio-intro';
import { DEFAULT_USER_DISPLAY_NAME, type VaultProfile } from '../../shared/profile';
import { canServeAsShotCover } from '../../shared/shot-cover';
import { THUMBNAIL_VARIANT_PRECEDENCE } from '../../shared/shot-variants';
import type {
  ArtistProfile,
  ArtworkSummary,
  CanonicalShotVariant,
  DualLayerMetadata,
  EventBrief,
  EventSummary,
  FileRecord,
  ImageRole,
  ImageStack,
  RoutingDestination,
} from '../../shared/types';
import { renderEntryMedium } from '../../shared/vocabularies';
import type { ArtworkEventRow, FileArtworkRow } from '../db/database';
import { isConflictCopy, trustedFiles } from '../identity/conflict-copy';
import { formatDimensionsDisplay } from '../naming/engine';
import { isValidWorkId, resolveShotIds, type ShotIdentityCandidate } from './ids';
import {
  PORTFOLIO_SCHEMA_VERSION,
  type Orientation,
  type ProjectId,
  type ShotId,
  type ShotIdentityFile,
  type ShotIdentityRef,
  type Snapshot,
  type SnapshotArtist,
  type SnapshotProject,
  type SnapshotShot,
  type SnapshotWork,
  type WorkId,
} from './types';

export const ORIENTATION_VERTICAL_MAX = 0.9;
export const ORIENTATION_HORIZONTAL_MIN = 1.15;

const DISPLAY_IMAGE_ROLES = new Set<ImageRole>(['web', 'master', 'raw']);

const FILE_TIER_PRIORITY: Record<ImageRole, number> = {
  web: 0,
  master: 1,
  raw: 2,
  other: 3,
  sidecar: 4,
};

const METADATA_ROLE_PRIORITY: Record<ImageRole, number> = {
  master: 0,
  web: 1,
  raw: 2,
  other: 3,
  sidecar: 4,
};

const VARIANT_ORDER: Record<string, number> = {
  crop: 0,
  wall: 1,
  view: 2,
  detail: 3,
  angle: 4,
  verso: 5,
};

const CANONICAL_VARIANTS = new Set<CanonicalShotVariant>([
  'crop',
  'wall',
  'view',
  'detail',
  'angle',
  'verso',
]);

const SWAPPING_EXIF_ORIENTATIONS = new Set<number>([5, 6, 7, 8]);
const YEAR_RE = /\b(\d{4})\b/;

export interface SnapshotArtistInput {
  name?: string | null;
  bio?: string | null;
  contact?: string | null;
}

export interface SnapshotShotTextInput {
  title?: string | null;
  description?: string | null;
  caption?: string | null;
}

export interface BuildPortfolioSnapshotInput {
  artworks: readonly ArtworkSummary[];
  events?: readonly EventSummary[];
  stacks: readonly ImageStack[];
  files?: readonly FileRecord[];
  fileArtworks?: readonly FileArtworkRow[];
  artworkEvents?: readonly ArtworkEventRow[];
  artistProfile?: Partial<ArtistProfile> | null;
  vaultProfile?: Pick<VaultProfile, 'displayName' | 'artistProfile'> | null;
  artist?: SnapshotArtistInput | null;
  /** The public part of Me; the source of the short bio and the links. */
  me?: PublicArtistInfo | null;
  /** Languages the short bio may come from, the vault's main one first. */
  bioLanguages?: readonly string[];
  /** The Master's choice of links. Leave out to publish none. */
  introLinks?: IntroLinkSelection;
  profileUnreadable?: boolean;
  workDescriptions?: Readonly<Record<WorkId, string | null | undefined>>;
  projectDescriptions?: Readonly<Record<ProjectId, string | null | undefined>>;
  shotTexts?: Readonly<Record<ShotId, SnapshotShotTextInput | null | undefined>>;
  shotRefs?: Readonly<Record<ShotId, ShotIdentityRef>>;
  pdqByFileId?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  orderByFileId?: ReadonlyMap<string, number | null> | Readonly<Record<string, number | null>>;
  coverByShotKey?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  exifOrientations?: ReadonlyMap<string, number> | Readonly<Record<string, number>>;
  /**
   * Keeps only the photos carrying this mark, and only the works that have one. Defaults to
   * `'portfolio'`; pass `null` to include all works and photos, or `'website'` for the website kit.
   */
  destination?: RoutingDestination | null;
}

function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function shortSha256(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 16);
}

function cleanSingleLine(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.normalize('NFC').replace(/\r\n|\r/g, '\n').trim();
  return normalized.length > 0 ? normalized : null;
}

function cleanMultiline(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.normalize('NFC').replace(/\r\n|\r/g, '\n').trim();
  return normalized.length > 0 ? normalized : null;
}

function cleanRequiredSingleLine(value: string | null | undefined): string {
  return cleanSingleLine(value) ?? '';
}

function nonDefaultName(value: string | null | undefined): string | null {
  const cleaned = cleanSingleLine(value);
  if (!cleaned || cleaned === DEFAULT_USER_DISPLAY_NAME) return null;
  return cleaned;
}

function isPositiveOrder(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function lookupEntry<T>(
  source: ReadonlyMap<string, T> | Readonly<Record<string, T>> | undefined,
  key: string,
): { found: boolean; value: T | undefined } {
  if (!source) return { found: false, value: undefined };
  if (source instanceof Map) {
    return source.has(key) ? { found: true, value: source.get(key) } : { found: false, value: undefined };
  }
  if (Object.prototype.hasOwnProperty.call(source, key)) {
    return { found: true, value: (source as Readonly<Record<string, T>>)[key] };
  }
  return { found: false, value: undefined };
}

function parseYearNumber(
  year: string | null | undefined,
  openingDate?: string | null,
  closingDate?: string | null,
): number | null {
  for (const candidate of [year, openingDate, closingDate]) {
    const cleaned = cleanSingleLine(candidate);
    if (!cleaned) continue;
    const match = YEAR_RE.exec(cleaned);
    if (match) {
      return Number.parseInt(match[1], 10);
    }
  }
  return null;
}

function compareNullableNumberDesc(a: number | null, b: number | null): number {
  if (a !== null && b !== null) return b - a;
  if (a !== null) return -1;
  if (b !== null) return 1;
  return 0;
}

function compareNullableNumberAsc(a: number | null, b: number | null): number {
  if (a !== null && b !== null) return a - b;
  if (a !== null) return -1;
  if (b !== null) return 1;
  return 0;
}

function compareNullableStringDesc(a: string | null, b: string | null): number {
  if (a !== null && b !== null) return compareCodePoint(b, a);
  if (a !== null) return -1;
  if (b !== null) return 1;
  return 0;
}

function getPixelArea(width: number | null | undefined, height: number | null | undefined): number {
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return 0;
  }
  return width * height;
}

function normalizeVariant(raw: string | null | undefined): string | null {
  const cleaned = cleanSingleLine(raw);
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  if (CANONICAL_VARIANTS.has(lower as CanonicalShotVariant)) {
    return lower;
  }
  return cleaned;
}

function variantRank(variant: string | null): number {
  if (!variant) return 6;
  return VARIANT_ORDER[variant.toLowerCase()] ?? 6;
}

/**
 * Applies EXIF orientation tag (swapping width and height for tags 5, 6, 7, 8).
 */
export function applyExifOrientation(
  width: number,
  height: number,
  exifOrientation?: number | null,
): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 0, height: 0 };
  }
  if (exifOrientation !== undefined && exifOrientation !== null && SWAPPING_EXIF_ORIENTATIONS.has(exifOrientation)) {
    return { width: height, height: width };
  }
  return { width, height };
}

/**
 * Classifies aspect ratio `r = width / height` (after EXIF rotation):
 * vertical `< 0.9`, square `0.9–1.15`, horizontal `> 1.15`.
 */
export function classifyOrientation(width: number, height: number): Orientation {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return 'square';
  }
  const ratio = width / height;
  if (ratio < ORIENTATION_VERTICAL_MAX) return 'vertical';
  if (ratio <= ORIENTATION_HORIZONTAL_MIN) return 'square';
  return 'horizontal';
}

/**
 * Computes a deterministic, finite aspect ratio rounded to 6 decimal places.
 */
export function computeAspectRatio(width: number, height: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return 1;
  }
  return Math.round((width / height) * 1_000_000) / 1_000_000;
}

/**
 * Formats an artwork caption from year, medium, and dimensions, omitting missing parts and separators.
 */
export function formatWorkCaption(fields: {
  year?: string | null;
  medium?: string | null;
  dimensions?: string | null;
}): string | null {
  const parts = [
    cleanSingleLine(fields.year),
    cleanSingleLine(fields.medium),
    cleanSingleLine(fields.dimensions),
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(', ') : null;
}

/**
 * Derives a content-keyed, path-free web file lookup handle (`img_<16hex>`).
 * Never derives from filesystem paths, filenames, or internal DB file IDs.
 */
export function deriveImageKey(
  file: Pick<FileRecord, 'imageDataHash' | 'headTailHash' | 'xmpDocId' | 'imageRole'>,
  originalDocumentId?: string | null,
  fallbackShotId?: ShotId | null,
): string | null {
  const contentHash = cleanSingleLine(file.imageDataHash);
  if (contentHash) return `img_${shortSha256(`content:${contentHash}`)}`;
  const sampleHash = cleanSingleLine(file.headTailHash);
  if (sampleHash) return `img_${shortSha256(`sample:${sampleHash}`)}`;
  const docId = cleanSingleLine(file.xmpDocId);
  if (docId) return `img_${shortSha256(`doc:${docId}`)}`;
  const origId = cleanSingleLine(originalDocumentId);
  if (origId) return `img_${shortSha256(`orig:${origId}`)}`;
  const shotId = cleanSingleLine(fallbackShotId);
  if (shotId) return `img_${shortSha256(`shot:${shotId}:${file.imageRole}`)}`;
  return null;
}

/**
 * Deterministic JSON serializer for `Snapshot`.
 */
export function serializeSnapshot(snapshot: Snapshot): string {
  return `${JSON.stringify(snapshot, null, 2)}\n`;
}

function parseFileMetadata(file: FileRecord): Partial<DualLayerMetadata> | null {
  if (!file.metadataJson) return null;
  try {
    const parsed: unknown = JSON.parse(file.metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Partial<DualLayerMetadata>;
  } catch {
    return null;
  }
}

function fileContentToken(file: FileRecord): string {
  return (
    cleanSingleLine(file.imageDataHash) ??
    cleanSingleLine(file.headTailHash) ??
    cleanSingleLine(file.xmpDocId) ??
    ''
  );
}

function readStackMetadata(stack: ImageStack): Partial<DualLayerMetadata> | null {
  if (stack.metadata) return stack.metadata;
  const candidates = trustedFiles(stack.files);
  const sorted = [...candidates].sort((a, b) => {
    const roleDiff = METADATA_ROLE_PRIORITY[a.imageRole] - METADATA_ROLE_PRIORITY[b.imageRole];
    if (roleDiff !== 0) return roleDiff;
    return compareCodePoint(fileContentToken(a), fileContentToken(b));
  });
  for (const file of sorted) {
    const parsed = parseFileMetadata(file);
    if (parsed) return parsed;
  }
  return null;
}

function isViewStack(stack: ImageStack): boolean {
  return (
    stack.assetRole === 'exhibition_view' ||
    (isConflictCopy(stack) && readStackMetadata(stack)?.assetType === 'view')
  );
}

export function stackHasDestination(
  stack: ImageStack,
  targetDestination: RoutingDestination,
): boolean {
  const target = targetDestination.toLowerCase();
  const stackMeta = readStackMetadata(stack);
  if (stackMeta?.destinations?.some((d) => typeof d === 'string' && d.toLowerCase() === target)) {
    return true;
  }
  for (const file of stack.files) {
    const meta = parseFileMetadata(file);
    if (meta?.destinations?.some((d) => typeof d === 'string' && d.toLowerCase() === target)) {
      return true;
    }
  }
  return false;
}

function stackOriginalDocId(file: FileRecord, stackMeta: Partial<DualLayerMetadata> | null): string | null {
  const fileMeta = parseFileMetadata(file);
  return (
    cleanSingleLine(fileMeta?.derivedFrom?.originalDocumentId) ??
    cleanSingleLine(stackMeta?.derivedFrom?.originalDocumentId) ??
    null
  );
}

function resolveFilePdq(
  file: FileRecord,
  stackMeta: Partial<DualLayerMetadata> | null,
  pdqByFileId: BuildPortfolioSnapshotInput['pdqByFileId'],
): string | null {
  const fromMap = lookupEntry(pdqByFileId, file.fileId);
  if (fromMap.found && fromMap.value) return fromMap.value;
  return (
    file.pdq ??
    parseFileMetadata(file)?.provenance?.assetPdq ??
    stackMeta?.provenance?.assetPdq ??
    null
  );
}

function buildShotIdentityFiles(
  stack: ImageStack,
  stackMeta: Partial<DualLayerMetadata> | null,
  pdqByFileId?: BuildPortfolioSnapshotInput['pdqByFileId'],
): ShotIdentityFile[] {
  return stack.files.map((file) => ({
    imageRole: file.imageRole,
    imageDataHash: file.imageDataHash,
    headTailHash: file.headTailHash,
    xmpDocId: file.xmpDocId,
    originalDocumentId: stackOriginalDocId(file, stackMeta),
    pdq: resolveFilePdq(file, stackMeta, pdqByFileId),
  }));
}

function resolveShotOrder(
  stack: ImageStack,
  stackMeta: Partial<DualLayerMetadata> | null,
  orderByFileId: BuildPortfolioSnapshotInput['orderByFileId'],
): number | null {
  if (orderByFileId) {
    let sawEntry = false;
    const positiveOrders: number[] = [];
    for (const file of stack.files) {
      const entry = lookupEntry(orderByFileId, file.fileId);
      if (!entry.found) continue;
      sawEntry = true;
      if (isPositiveOrder(entry.value)) {
        positiveOrders.push(entry.value);
      }
    }
    if (sawEntry) {
      return positiveOrders.length > 0 ? Math.min(...positiveOrders) : null;
    }
  }

  if (stack.stackOrder === null) return null;
  if (isPositiveOrder(stack.stackOrder)) return stack.stackOrder;
  if (isPositiveOrder(stackMeta?.stackOrder)) return stackMeta.stackOrder;
  return null;
}

function pickCanonicalLinkVariant(variants: ReadonlyArray<CanonicalShotVariant | null>): string | null {
  const nonNull = variants
    .map((v) => normalizeVariant(v))
    .filter((v): v is string => v !== null);
  if (nonNull.length === 0) return null;
  nonNull.sort((a, b) => variantRank(a) - variantRank(b) || compareCodePoint(a, b));
  return nonNull[0];
}

function buildArtist(input: BuildPortfolioSnapshotInput): SnapshotArtist {
  const name =
    cleanSingleLine(input.artist?.name) ??
    nonDefaultName(input.artistProfile?.artistName) ??
    nonDefaultName(input.vaultProfile?.artistProfile?.artistName) ??
    nonDefaultName(input.vaultProfile?.displayName) ??
    '';

  return {
    name,
    bio: cleanMultiline(
      input.artist?.bio ??
        (input.me ? resolveIntroBio(input.me.shortBio, input.bioLanguages ?? []) : null),
    ),
    contact: cleanMultiline(input.artist?.contact),
    ...(input.me && input.introLinks
      ? { links: resolveIntroLinks(input.me, input.introLinks) }
      : {}),
    ...(input.profileUnreadable ? { profileUnreadable: true } : {}),
  };
}

interface InternalShotCandidate {
  shot: SnapshotShot;
  pixelArea: number;
  imageRoleRank: number;
  filenameSequenceOrder: number | null;
  fileIds: Set<string>;
  imageKeys: Set<string>;
}

function buildShotCandidate(params: {
  stack: ImageStack;
  resolvedShotId: ShotId | null;
  linkVariant: string | null;
  shotTexts: BuildPortfolioSnapshotInput['shotTexts'];
  orderByFileId: BuildPortfolioSnapshotInput['orderByFileId'];
  coverByShotKey: BuildPortfolioSnapshotInput['coverByShotKey'];
  exifOrientations: BuildPortfolioSnapshotInput['exifOrientations'];
}): InternalShotCandidate | null {
  const {
    stack,
    resolvedShotId,
    linkVariant,
    shotTexts,
    orderByFileId,
    coverByShotKey,
    exifOrientations,
  } = params;

  const stackMeta = readStackMetadata(stack);
  const shotId = resolvedShotId;
  if (!shotId) return null;

  const displayable = stack.files.filter(
    (file) =>
      DISPLAY_IMAGE_ROLES.has(file.imageRole) &&
      canServeAsShotCover(file) &&
      !file.isDataless,
  );
  if (displayable.length === 0) return null;

  const coverLookup = lookupEntry(coverByShotKey, stack.shotKey);
  const explicitCoverFile =
    coverLookup.found && typeof coverLookup.value === 'string'
      ? displayable.find((f) => f.fileId === coverLookup.value && f.imageRole === 'web') ?? null
      : null;

  const sortedDisplayable = [...displayable].sort((a, b) => {
    const roleDiff = FILE_TIER_PRIORITY[a.imageRole] - FILE_TIER_PRIORITY[b.imageRole];
    if (roleDiff !== 0) return roleDiff;
    const areaDiff =
      getPixelArea(b.pixelWidth, b.pixelHeight) - getPixelArea(a.pixelWidth, a.pixelHeight);
    if (areaDiff !== 0) return areaDiff;
    const sizeDiff = b.stSize - a.stSize;
    if (sizeDiff !== 0) return sizeDiff;
    const keyA = deriveImageKey(a, stackOriginalDocId(a, stackMeta), shotId) ?? '';
    const keyB = deriveImageKey(b, stackOriginalDocId(b, stackMeta), shotId) ?? '';
    return compareCodePoint(keyA, keyB);
  });

  const chosenFile = explicitCoverFile ?? sortedDisplayable[0];
  const chosenOrigDocId = stackOriginalDocId(chosenFile, stackMeta);
  const imageKey = deriveImageKey(chosenFile, chosenOrigDocId, shotId);
  if (!imageKey) return null;

  let dimSourceFile: FileRecord | null =
    getPixelArea(chosenFile.pixelWidth, chosenFile.pixelHeight) > 0 ? chosenFile : null;
  if (!dimSourceFile) {
    dimSourceFile =
      sortedDisplayable.find((f) => getPixelArea(f.pixelWidth, f.pixelHeight) > 0) ?? null;
  }

  let width = 0;
  let height = 0;
  if (dimSourceFile && dimSourceFile.pixelWidth && dimSourceFile.pixelHeight) {
    const orientLookup = lookupEntry(exifOrientations, dimSourceFile.fileId);
    const oriented = applyExifOrientation(
      dimSourceFile.pixelWidth,
      dimSourceFile.pixelHeight,
      orientLookup.found ? orientLookup.value : null,
    );
    width = oriented.width;
    height = oriented.height;
  }

  const ratio = computeAspectRatio(width, height);
  const orientation = classifyOrientation(width, height);
  const order = resolveShotOrder(stack, stackMeta, orderByFileId);
  const variant = normalizeVariant(
    linkVariant ?? stackMeta?.shotVariant ?? stack.parsed.shotVariant,
  );
  const customText = shotTexts?.[shotId] ?? null;
  const title = cleanSingleLine(customText?.title);
  // `shotNote` is private and is never read here.
  const description =
    cleanMultiline(customText?.description) ?? cleanMultiline(stackMeta?.shotDescription);
  const caption =
    cleanSingleLine(customText?.caption) ?? cleanSingleLine(stackMeta?.captionExtra);

  const fileIds = new Set<string>();
  const imageKeys = new Set<string>();
  for (const file of stack.files) {
    fileIds.add(file.fileId);
    const k = deriveImageKey(file, stackOriginalDocId(file, stackMeta), shotId);
    if (k) imageKeys.add(k);
  }

  const filenameSequenceOrder =
    typeof stack.filenameSequenceOrder === 'number' && Number.isFinite(stack.filenameSequenceOrder)
      ? stack.filenameSequenceOrder
      : null;

  const shot: SnapshotShot = {
    id: shotId,
    order,
    isCover: false,
    width,
    height,
    ratio,
    orientation,
    variant,
    title,
    description,
    caption,
    imageKey,
  };

  return {
    shot,
    pixelArea: getPixelArea(width, height),
    imageRoleRank: FILE_TIER_PRIORITY[chosenFile.imageRole],
    filenameSequenceOrder,
    fileIds,
    imageKeys,
  };
}

function compareShotMergePreference(a: InternalShotCandidate, b: InternalShotCandidate): number {
  const orderCmp = compareNullableNumberAsc(a.shot.order, b.shot.order);
  if (orderCmp !== 0) return orderCmp;
  if (a.imageRoleRank !== b.imageRoleRank) return a.imageRoleRank - b.imageRoleRank;
  return compareCodePoint(a.shot.imageKey, b.shot.imageKey);
}

function mergeShotCandidates(candidates: InternalShotCandidate[]): InternalShotCandidate[] {
  const byShotId = new Map<ShotId, InternalShotCandidate>();
  for (const candidate of candidates) {
    const existing = byShotId.get(candidate.shot.id);
    if (!existing) {
      byShotId.set(candidate.shot.id, candidate);
      continue;
    }
    const [winner, loser] =
      compareShotMergePreference(candidate, existing) < 0
        ? [candidate, existing]
        : [existing, candidate];
    for (const id of loser.fileIds) winner.fileIds.add(id);
    for (const key of loser.imageKeys) winner.imageKeys.add(key);
    if (winner.shot.order === null && loser.shot.order !== null) {
      winner.shot.order = loser.shot.order;
    }
    if (winner.shot.variant === null && loser.shot.variant !== null) {
      winner.shot.variant = loser.shot.variant;
    }
    if (winner.shot.caption === null && loser.shot.caption !== null) {
      winner.shot.caption = loser.shot.caption;
    }
    byShotId.set(winner.shot.id, winner);
  }
  return Array.from(byShotId.values());
}

function selectCoverShotId(
  candidates: readonly InternalShotCandidate[],
  artwork: ArtworkSummary,
): ShotId | null {
  if (candidates.length === 0) return null;

  // 1. Lowest explicit presentation order
  const ordered = candidates.filter((c) => c.shot.order !== null);
  if (ordered.length > 0) {
    const sorted = [...ordered].sort(
      (a, b) =>
        compareNullableNumberAsc(a.shot.order, b.shot.order) ||
        variantRank(a.shot.variant) - variantRank(b.shot.variant) ||
        compareCodePoint(a.shot.id, b.shot.id),
    );
    return sorted[0].shot.id;
  }

  // 2. Shot containing artwork.thumbnailFile (by content imageKey or fileId)
  if (artwork.thumbnailFile) {
    const thumbKey = deriveImageKey(artwork.thumbnailFile);
    const thumbFileId = artwork.thumbnailFile.fileId;
    const matched = candidates
      .filter((c) => c.fileIds.has(thumbFileId) || (thumbKey !== null && c.imageKeys.has(thumbKey)))
      .sort((a, b) => compareCodePoint(a.shot.id, b.shot.id));
    if (matched.length > 0) {
      return matched[0].shot.id;
    }
  }

  // 3. Variant precedence (crop -> wall -> view)
  for (const variant of THUMBNAIL_VARIANT_PRECEDENCE) {
    const matches = candidates.filter((c) => c.shot.variant?.toLowerCase() === variant);
    if (matches.length > 0) {
      matches.sort(
        (a, b) => b.pixelArea - a.pixelArea || compareCodePoint(a.shot.id, b.shot.id),
      );
      return matches[0].shot.id;
    }
  }

  // 4. Largest pixel-area shot with unknown variant (never detail-only)
  const unknownVariant = candidates.filter((c) => c.shot.variant === null);
  if (unknownVariant.length > 0) {
    unknownVariant.sort(
      (a, b) => b.pixelArea - a.pixelArea || compareCodePoint(a.shot.id, b.shot.id),
    );
    return unknownVariant[0].shot.id;
  }

  return null;
}

function sortAndFinalizeShots(
  candidates: InternalShotCandidate[],
  coverShotId: ShotId | null,
): SnapshotShot[] {
  for (const candidate of candidates) {
    candidate.shot.isCover = coverShotId !== null && candidate.shot.id === coverShotId;
  }

  candidates.sort((a, b) => {
    if (a.shot.isCover !== b.shot.isCover) return a.shot.isCover ? -1 : 1;
    const orderCmp = compareNullableNumberAsc(a.shot.order, b.shot.order);
    if (orderCmp !== 0) return orderCmp;
    const varDiff = variantRank(a.shot.variant) - variantRank(b.shot.variant);
    if (varDiff !== 0) return varDiff;
    const seqCmp = compareNullableNumberAsc(a.filenameSequenceOrder, b.filenameSequenceOrder);
    if (seqCmp !== 0) return seqCmp;
    return compareCodePoint(a.shot.id, b.shot.id);
  });

  return candidates.map((c) => ({
    id: c.shot.id,
    order: c.shot.order,
    isCover: c.shot.isCover,
    width: c.shot.width,
    height: c.shot.height,
    ratio: c.shot.ratio,
    orientation: c.shot.orientation,
    variant: c.shot.variant,
    title: c.shot.title,
    description: c.shot.description,
    caption: c.shot.caption,
    imageKey: c.shot.imageKey,
  }));
}

interface RawProjectRecord {
  id: ProjectId;
  title: string;
  year: string | null;
  openingDate: string | null;
  closingDate: string | null;
  venue: string | null;
  city: string | null;
  country: string | null;
}

function toRawProjectFromSummary(event: EventSummary): RawProjectRecord {
  return {
    id: event.eventId,
    title: cleanRequiredSingleLine(event.title),
    year: cleanSingleLine(event.year),
    openingDate: cleanSingleLine(event.openingDate),
    closingDate: cleanSingleLine(event.closingDate),
    venue: cleanSingleLine(event.venue),
    city: cleanSingleLine(event.city),
    country: cleanSingleLine(event.country),
  };
}

function toRawProjectFromBrief(brief: EventBrief): RawProjectRecord {
  return {
    id: brief.eventId,
    title: cleanRequiredSingleLine(brief.title),
    year: cleanSingleLine(brief.year),
    openingDate: cleanSingleLine(brief.openingDate),
    closingDate: cleanSingleLine(brief.closingDate),
    venue: cleanSingleLine(brief.venue),
    city: cleanSingleLine(brief.city),
    country: cleanSingleLine(brief.country),
  };
}

/**
 * Builds the renderer-safe, Portfolio-neutral allowlisted `Snapshot` from TEKA's catalogue.
 * Only explicitly named fields from `types.ts` are copied; no raw objects are ever spread.
 * Output is deterministic across input ordering and contains no timestamps, absolute paths,
 * GPS coordinates, or private/internal fields.
 */
export function buildPortfolioSnapshot(input: BuildPortfolioSnapshotInput): Snapshot {
  const targetDestination: RoutingDestination | null =
    input.destination === undefined ? 'portfolio' : input.destination;

  // Index files and stacks deterministically
  const fileById = new Map<string, FileRecord>();
  for (const file of input.files ?? []) {
    if (!fileById.has(file.fileId)) {
      fileById.set(file.fileId, file);
    }
  }
  for (const stack of input.stacks) {
    for (const file of stack.files) {
      if (!fileById.has(file.fileId)) {
        fileById.set(file.fileId, file);
      }
    }
  }

  const stackByKey = new Map<string, ImageStack>();
  for (const stack of input.stacks) {
    const existing = stackByKey.get(stack.shotKey);
    if (!existing) {
      stackByKey.set(stack.shotKey, stack);
      continue;
    }
    const existingConflict = isConflictCopy(existing);
    const nextConflict = isConflictCopy(stack);
    if (existingConflict && !nextConflict) {
      stackByKey.set(stack.shotKey, stack);
    } else if (existingConflict === nextConflict) {
      const existingToken = fileContentToken(existing.files[0] ?? ({} as FileRecord));
      const nextToken = fileContentToken(stack.files[0] ?? ({} as FileRecord));
      if (compareCodePoint(nextToken, existingToken) < 0) {
        stackByKey.set(stack.shotKey, stack);
      }
    }
  }

  // Deduplicate artworks deterministically by artworkInvNo
  const artworkById = new Map<WorkId, ArtworkSummary>();
  for (const artwork of input.artworks) {
    if (!isValidWorkId(artwork.artworkInvNo)) continue;
    const existing = artworkById.get(artwork.artworkInvNo);
    if (!existing) {
      artworkById.set(artwork.artworkInvNo, artwork);
      continue;
    }
    const existingScore =
      (existing.thumbnailFile ? 2 : 0) + (existing.stackCount > 0 ? 1 : 0);
    const nextScore = (artwork.thumbnailFile ? 2 : 0) + (artwork.stackCount > 0 ? 1 : 0);
    if (
      nextScore > existingScore ||
      (nextScore === existingScore &&
        compareCodePoint(cleanRequiredSingleLine(artwork.title), cleanRequiredSingleLine(existing.title)) < 0)
    ) {
      artworkById.set(artwork.artworkInvNo, artwork);
    }
  }

  // Index fileArtworks links when provided
  const fileArtworkRowsByWork = new Map<WorkId, FileArtworkRow[]>();
  if (input.fileArtworks) {
    for (const row of input.fileArtworks) {
      const list = fileArtworkRowsByWork.get(row.artwork_inv_no);
      if (list) list.push(row);
      else fileArtworkRowsByWork.set(row.artwork_inv_no, [row]);
    }
  }

  // Index stacks by artwork invNo when fileArtworks is omitted
  const stacksByWorkFromMeta = new Map<WorkId, ImageStack[]>();
  if (!input.fileArtworks) {
    for (const stack of stackByKey.values()) {
      if (stack.assetRole === 'accompanying_text' || isViewStack(stack)) continue;
      const workIds = new Set<WorkId>();
      const stackMeta = readStackMetadata(stack);
      for (const art of stackMeta?.artworks ?? []) {
        if (isValidWorkId(art.invNo)) workIds.add(art.invNo);
      }
      for (const file of stack.files) {
        const fileMeta = parseFileMetadata(file);
        for (const art of fileMeta?.artworks ?? []) {
          if (isValidWorkId(art.invNo)) workIds.add(art.invNo);
        }
      }
      for (const workId of workIds) {
        const list = stacksByWorkFromMeta.get(workId);
        if (list) list.push(stack);
        else stacksByWorkFromMeta.set(workId, [stack]);
      }
    }
  }

  // Collect raw project metadata (events preferred over brief fallback)
  const rawProjectById = new Map<ProjectId, RawProjectRecord>();
  for (const event of input.events ?? []) {
    if (!event.eventId || !event.eventId.trim()) continue;
    rawProjectById.set(event.eventId, toRawProjectFromSummary(event));
  }
  for (const artwork of artworkById.values()) {
    for (const brief of artwork.events ?? []) {
      if (!brief.eventId || !brief.eventId.trim()) continue;
      if (!rawProjectById.has(brief.eventId)) {
        rawProjectById.set(brief.eventId, toRawProjectFromBrief(brief));
      }
    }
  }

  // Determine included works and their linked stacks
  const includedWorkEntries: Array<{
    workId: WorkId;
    artwork: ArtworkSummary;
    linkedStacks: Array<{ stack: ImageStack; linkVariant: string | null }>;
  }> = [];

  for (const [workId, artwork] of artworkById.entries()) {
    let rawLinked: Array<{ stack: ImageStack; linkVariant: string | null }>;
    if (input.fileArtworks) {
      const byShotKey = new Map<
        string,
        { stack: ImageStack; variants: Array<CanonicalShotVariant | null> }
      >();
      for (const row of fileArtworkRowsByWork.get(workId) ?? []) {
        const file = fileById.get(row.file_id);
        if (!file) continue;
        const stack = stackByKey.get(file.shotKey);
        if (!stack) continue;
        if (stack.assetRole === 'accompanying_text') continue;
        if (isViewStack(stack) && !(row.is_primary === 1 && stack.assetRole !== 'exhibition_view')) {
          continue;
        }
        const existing = byShotKey.get(stack.shotKey);
        if (existing) {
          existing.variants.push(row.shot_variant);
        } else {
          byShotKey.set(stack.shotKey, { stack, variants: [row.shot_variant] });
        }
      }
      rawLinked = Array.from(byShotKey.values()).map((entry) => ({
        stack: entry.stack,
        linkVariant: pickCanonicalLinkVariant(entry.variants),
      }));
    } else {
      rawLinked = (stacksByWorkFromMeta.get(workId) ?? []).map((stack) => ({
        stack,
        linkVariant: null,
      }));
    }

    const trustedSet = new Set(trustedFiles(rawLinked.map((item) => item.stack)));
    // A mark belongs to one photo: it never publishes the other photos of the same work.
    const linkedStacks = rawLinked.filter(
      (item) =>
        trustedSet.has(item.stack) &&
        (targetDestination === null || stackHasDestination(item.stack, targetDestination)),
    );

    if (targetDestination === null || linkedStacks.length > 0) {
      includedWorkEntries.push({ workId, artwork, linkedStacks });
    }
  }

  // Sort included works newest first, ties by WorkId asc
  includedWorkEntries.sort((a, b) => {
    const yearCmp = compareNullableNumberDesc(
      parseYearNumber(a.artwork.year),
      parseYearNumber(b.artwork.year),
    );
    if (yearCmp !== 0) return yearCmp;
    return compareCodePoint(a.workId, b.workId);
  });

  const includedWorkIds = new Set(includedWorkEntries.map((e) => e.workId));
  const workOrderIndex = new Map<WorkId, number>();
  includedWorkEntries.forEach((entry, index) => {
    workOrderIndex.set(entry.workId, index);
  });

  // Collect work <-> project relationships for included works only
  const projectWorkIds = new Map<ProjectId, Set<WorkId>>();
  const workProjectIds = new Map<WorkId, Set<ProjectId>>();

  const linkWorkToProject = (workId: WorkId, projectId: ProjectId): void => {
    if (!includedWorkIds.has(workId)) return;
    if (!projectId || !projectId.trim()) return;
    let pw = projectWorkIds.get(projectId);
    if (!pw) {
      pw = new Set<WorkId>();
      projectWorkIds.set(projectId, pw);
    }
    pw.add(workId);

    let wp = workProjectIds.get(workId);
    if (!wp) {
      wp = new Set<ProjectId>();
      workProjectIds.set(workId, wp);
    }
    wp.add(projectId);
  };

  if (input.artworkEvents) {
    for (const row of input.artworkEvents) {
      linkWorkToProject(row.artwork_inv_no, row.event_id);
    }
  } else {
    for (const entry of includedWorkEntries) {
      for (const brief of entry.artwork.events ?? []) {
        linkWorkToProject(entry.workId, brief.eventId);
      }
      for (const item of entry.linkedStacks) {
        const meta = readStackMetadata(item.stack);
        if (meta?.eventId) {
          linkWorkToProject(entry.workId, meta.eventId);
        }
      }
    }
  }

  // Build allowlisted SnapshotProject[] (only projects with >= 1 included work)
  const projects: SnapshotProject[] = [];
  for (const [projectId, workIdSet] of projectWorkIds.entries()) {
    if (workIdSet.size === 0) continue;
    const raw = rawProjectById.get(projectId);
    if (!raw) continue;
    const sortedWorkIds = Array.from(workIdSet).sort(
      (a, b) => (workOrderIndex.get(a) ?? 0) - (workOrderIndex.get(b) ?? 0),
    );
    projects.push({
      id: raw.id,
      title: raw.title,
      year: raw.year,
      openingDate: raw.openingDate,
      closingDate: raw.closingDate,
      venue: raw.venue,
      city: raw.city,
      country: raw.country,
      description: cleanMultiline(input.projectDescriptions?.[projectId]),
      workIds: sortedWorkIds,
    });
  }

  // Sort projects newest first: year desc (undated last), openingDate desc, closingDate desc, id asc
  projects.sort((a, b) => {
    const yearCmp = compareNullableNumberDesc(
      parseYearNumber(a.year, a.openingDate, a.closingDate),
      parseYearNumber(b.year, b.openingDate, b.closingDate),
    );
    if (yearCmp !== 0) return yearCmp;
    const openCmp = compareNullableStringDesc(a.openingDate, b.openingDate);
    if (openCmp !== 0) return openCmp;
    const closeCmp = compareNullableStringDesc(a.closingDate, b.closingDate);
    if (closeCmp !== 0) return closeCmp;
    return compareCodePoint(a.id, b.id);
  });

  const projectOrderIndex = new Map<ProjectId, number>();
  projects.forEach((project, index) => {
    projectOrderIndex.set(project.id, index);
  });

  // Resolve ShotIds once across the whole catalogue so shared lineage (originalDocumentId)
  // is matched strictly one-to-one and never swallows a sibling export (even across works).
  const identityCandidatesByKey = new Map<string, ShotIdentityCandidate>();
  for (const stack of stackByKey.values()) {
    if (stack.assetRole === 'accompanying_text' || isConflictCopy(stack)) continue;
    const stackMeta = readStackMetadata(stack);
    identityCandidatesByKey.set(stack.shotKey, {
      key: stack.shotKey,
      files: buildShotIdentityFiles(stack, stackMeta, input.pdqByFileId),
    });
  }
  for (const entry of includedWorkEntries) {
    for (const item of entry.linkedStacks) {
      if (identityCandidatesByKey.has(item.stack.shotKey)) continue;
      const stackMeta = readStackMetadata(item.stack);
      identityCandidatesByKey.set(item.stack.shotKey, {
        key: item.stack.shotKey,
        files: buildShotIdentityFiles(item.stack, stackMeta, input.pdqByFileId),
      });
    }
  }
  const resolvedShotIdByKey = resolveShotIds(
    Array.from(identityCandidatesByKey.values()),
    input.shotRefs,
  );

  // Build allowlisted SnapshotWork[]
  const works: SnapshotWork[] = includedWorkEntries.map(({ workId, artwork, linkedStacks }) => {
    const rawCandidates: InternalShotCandidate[] = [];
    for (const item of linkedStacks) {
      const candidate = buildShotCandidate({
        stack: item.stack,
        resolvedShotId: resolvedShotIdByKey.get(item.stack.shotKey) ?? null,
        linkVariant: item.linkVariant,
        shotTexts: input.shotTexts,
        orderByFileId: input.orderByFileId,
        coverByShotKey: input.coverByShotKey,
        exifOrientations: input.exifOrientations,
      });
      if (candidate) rawCandidates.push(candidate);
    }

    const mergedCandidates = mergeShotCandidates(rawCandidates);
    const coverShotId = selectCoverShotId(mergedCandidates, artwork);
    const shots = sortAndFinalizeShots(mergedCandidates, coverShotId);

    const projectIds = Array.from(workProjectIds.get(workId) ?? [])
      .filter((pid) => projectOrderIndex.has(pid))
      .sort((a, b) => (projectOrderIndex.get(a) ?? 0) - (projectOrderIndex.get(b) ?? 0));

    const titleSecondary = cleanSingleLine(artwork.titleSecondary);
    const year = cleanSingleLine(artwork.year);
    const medium =
      cleanSingleLine(renderEntryMedium(artwork)) ?? cleanSingleLine(artwork.medium);
    const dimensions =
      cleanSingleLine(artwork.dimensionsRaw) ??
      formatDimensionsDisplay(artwork.heightCm, artwork.widthCm, artwork.depthCm);

    return {
      id: workId,
      projectIds,
      title: cleanRequiredSingleLine(artwork.title),
      ...(titleSecondary ? { titleSecondary } : {}),
      creators: resolveCreators(artwork),
      year,
      medium,
      dimensions,
      caption: formatWorkCaption({ year, medium, dimensions }),
      description: cleanMultiline(input.workDescriptions?.[workId]),
      shots,
    };
  });

  return {
    schema: PORTFOLIO_SCHEMA_VERSION,
    artist: buildArtist(input),
    projects,
    works,
  };
}
