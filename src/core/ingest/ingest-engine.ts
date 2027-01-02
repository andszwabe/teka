import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type {
  ArtworkObjectEntry,
  ArtworkSummary,
  CardCaptureBranch,
  DualLayerMetadata,
  EventBrief,
  EventParticipant,
  IngestCard,
  IngestCardFile,
  IngestCardFlag,
  IngestExecutionResult,
  IngestOperation,
  IngestPlan,
  IngestRequest,
  ImageRole,
  KeptEmbeddedField,
  PlanCardFailure,
} from '../../shared/types';
import { resolveCopyrightTemplate, resolveCredit } from '../../shared/credit';
import { deriveEventComposition } from '../../shared/event-participants';
import { canonicalNameKey } from '../../shared/name-key';
import { personListOrNull } from '../../shared/person-names';
import { resolveCreators } from '../../shared/creators';
import { normalizeRequiredFields } from '../../shared/required-fields';
import { isDefaultUserDisplayName, resolveCreditArtistName } from '../../shared/profile';
import { findArtworkByTitleAndYear, type TitleCandidate } from '../../shared/title-matcher';
import {
  mergeMediumParts,
  parseMediumParts,
  renderMediumParts,
} from '../../shared/medium-parts';
import {
  deduplicateMultiValues,
  normalizeArtworkTypeValue,
  parseMultiValueString,
  resolveEntryMedia,
  resolveEntryMediumParts,
  resolveEntryTypes,
} from '../../shared/vocabularies';
import { deriveEventId, isPermanentEventId, mintEventId } from '../db/entity-identity';
import { convertMasterToJpeg } from '../imaging/color-pipeline';
import { hashFileStream, hashImageData } from '../identity';
import { assertFilesLocal, cloudOnlyRefusal } from '../import-session/cloud-only';
import type { SessionProvenanceLookup } from '../import-session/provenance';
import { probeImageDimensions } from '../imaging/dimensions';
import { formatEventFrontMatter } from '../export/exporter';
import {
  PROVENANCE_XMP_SCHEMA_VERSION,
  buildDualLayerWritePlan,
  generateArtworkInvNo,
  normalizeIsoDate,
} from '../metadata/dual-layer';
import { assertWritableMetadataPath } from '../metadata/namespace';
import type { ExifToolEngine } from '../metadata/exiftool-adapter';
import {
  extractExpectedTekaFromWritePlan,
  verifyStagedMetadataFile,
} from '../metadata/write-verify';
import {
  DEFAULT_UNTITLED_WORD,
  allocateUntitledSeq,
  buildArtworkFilename,
  buildArtworkFolderName,
  buildExhibitionFilename,
  buildExhibitionFolderName,
  buildOtherFilename,
  validateDestinationPaths,
  type UntitledNaming,
} from '../naming/engine';
import {
  OTHER_FOLDER,
  extractFileExtensionSuffix,
} from '../naming/patterns';
import { tierSubfolderSuffix, type NamingTier } from '../naming/tiers';
import { normalizePathNfc, toNfc } from '../naming/unicode';
import { createDefaultPlatformAdapter, type PlatformAdapter } from '../platform';
import { formatAssetPdq, imageDataHash } from '../provenance';
import {
  isReadOnlyMasterExtension,
  metadataWriteStrategy,
  shouldIgnoreFsEntry,
} from '../scanner/classify';
import { shotNeedsWebImage } from '../scanner/stacker';
import {
  assignRoles,
  assignVerdicts,
  collectDelivery,
  computeDeliveryStats,
  deriveCardGroups,
  flagOutliers,
  openPdqCache,
  type CardGroup,
  type PdqCache,
  type StackContext,
  type StackFile,
} from './stacking';
import type { TxOpInput, WalTransactionEngine } from '../transactions/tx-engine';

/**
 * S5B-06: a card's title produces a folder another work already owns. The card is refused before
 * anything is written — never `seq`-suffixed into the existing folder, never merged (Core Rule 4).
 */
class NameKeyCollisionError extends Error {
  readonly code = 'NAME_KEY_COLLISION';
}

/**
 * Formatting-only dimension rule (never a reason to hide a value):
 * with depth `40 × 30 × 120 cm`, without depth `40 × 30 cm`.
 */
export function formatWorkDimensions(
  heightCm: number | null | undefined,
  widthCm: number | null | undefined,
  depthCm: number | null | undefined,
): string | null {
  if (heightCm == null || widthCm == null) return null;
  return depthCm != null
    ? `${heightCm} × ${widthCm} × ${depthCm} cm`
    : `${heightCm} × ${widthCm} cm`;
}

/**
 * Scans an incoming photographer delivery folder (read-only, non-materializing) across ALL
 * subfolders with the stacking pipeline: names propose cards, content verdicts gate archiving and
 * the pairing ladder resolves roles:
 * - Folder names are completely ignored when grouping (e.g. `JPEG 4000px sRGB/ABC1584.jpg`
 *   and `JPEG FULL sRGB/ABC1584.jpg` merge into ONE card with two files).
 * - Roles are assigned by the D-132/D-133 ladder (verdict, pixels, re-edit, bytes, mtime, name).
 * - Never modifies or deletes anything in the input folder.
 */
export async function scanIncomingFolder(
  inputFolderRaw: string,
  platform: PlatformAdapter,
  context: StackContext = {},
): Promise<IngestCard[]> {
  const { groups } = await deriveIncomingGroups(inputFolderRaw, platform, context);
  return cardsFromGroups(groups);
}

export interface DeriveIncomingGroupsOptions {
  cacheDir?: string;
  /** Refuse a delivery that holds cloud-only files; without it they are listed, unread and unverified. */
  refuseCloudOnly?: boolean;
  concurrency?: number;
  /** The vault's second title language; without it a file's second title is not read. */
  secondLanguage?: string | null;
}

/**
 * The headless stacking pass over one delivery: collect, name cards, gate content, resolve roles,
 * annotate outliers. The import session derives from its copied `edited/` folder through this same
 * function, so the classify screen and the plan see identical groups. A `cacheDir` opens the
 * disposable PDQ cache for the pass; without one every raster is measured directly.
 */
export async function deriveIncomingGroups(
  inputFolderRaw: string,
  platform: PlatformAdapter,
  context: StackContext = {},
  options: DeriveIncomingGroupsOptions = {},
): Promise<{ groups: CardGroup[]; files: StackFile[] }> {
  platform.disableDatalessMaterializationForThread();
  const root = path.resolve(inputFolderRaw);

  const collected = await collectDelivery(root, platform, {
    secondLanguage: options.secondLanguage,
  });
  // Text and unrelated files stay out of the delivery, as the old walk had it.
  const files = collected.filter(
    (file) => file.family === 'raw' || file.family === 'raster' || file.family === 'sidecar',
  );

  const cloudOnly = files.filter((file) => file.dataless);
  if (options.refuseCloudOnly && cloudOnly.length > 0) {
    throw cloudOnlyRefusal(cloudOnly.map((file) => file.fsPath));
  }

  const groups = deriveCardGroups(files, context);

  let cache: PdqCache | null = null;
  if (options.cacheDir) cache = openPdqCache(options.cacheDir);
  try {
    await assignVerdicts(groups, cache, options.concurrency);
    assignRoles(groups);
  } finally {
    cache?.close();
  }

  const stats = computeDeliveryStats(files, groups);
  flagOutliers(groups, files, stats);
  return { groups, files };
}

/**
 * The one card-mapping loop. `scanIncomingFolder` and the import session's derivation both use it,
 * so a card shown on the classify screen is the same object the plan will consume — same preview,
 * same roles, same flags.
 */
export function cardsFromGroups(groups: ReadonlyArray<CardGroup>): IngestCard[] {
  const previewPriority: Record<ImageRole, number> = {
    web: 0,
    master: 1,
    raw: 2,
    sidecar: 3,
    other: 4,
  };

  const cards: IngestCard[] = [];
  for (const group of groups) {
    const mapped: IngestCardFile[] = group.files.map((file) => {
      const imageRole: ImageRole =
        file.family === 'raw'
          ? 'raw'
          : file.family === 'sidecar'
            ? 'sidecar'
            : (file.role ?? 'other');
      return {
        rawFsPath: file.fsPath,
        fileNameNfc: file.name,
        extension: file.extension,
        mediaFamily: file.family,
        pixelWidth: file.width,
        pixelHeight: file.height,
        stSize: file.size,
        stMtimeMs: file.mtimeMs,
        isDataless: file.dataless,
        imageRole,
        verdict: file.verdict,
        qualityHint: file.qualityHint,
        reducedCopy: file.reducedCopy,
        variantLabel: file.variantLabel,
        flags: file.flags.map((flag) => ({ ...flag })),
        ...(file.embedded ? { embedded: file.embedded } : {}),
      };
    });

    const previewCandidates = mapped
      .filter(
        (file) => file.imageRole === 'web' || file.imageRole === 'master' || file.imageRole === 'raw',
      )
      .sort((a, b) => {
        if (a.isDataless !== b.isDataless) return a.isDataless ? 1 : -1;
        const diff = previewPriority[a.imageRole] - previewPriority[b.imageRole];
        if (diff !== 0) return diff;
        return a.fileNameNfc.localeCompare(b.fileNameNfc);
      });
    const preview = previewCandidates[0] ?? null;

    const flags: IngestCardFlag[] = mapped.flatMap((file) =>
      file.flags.map((flag) => ({ code: flag.code, reason: flag.reason, fsPath: file.rawFsPath })),
    );

    cards.push({
      cardId: group.cardId,
      baseName: group.baseName,
      seq: group.seq,
      seriesTemplate: group.seriesTemplate,
      files: mapped,
      previewFsPath: preview?.rawFsPath ?? null,
      hasJpeg: mapped.some((file) => file.extension === '.jpg' || file.extension === '.jpeg'),
      hasDerivative: mapped.some((file) => file.imageRole === 'web'),
      hasMaster: mapped.some((file) => file.imageRole === 'master'),
      hasRaw: mapped.some((file) => file.imageRole === 'raw'),
      flags,
    });
  }

  return cards;
}

function formatExhibitionTextDocument(params: {
  heading: string;
  showTitle: string;
  venue: string;
  /** Blank when not known; the document then says nothing about it. */
  year: string;
  openingDate?: string | null;
  closingDate?: string | null;
  author?: string;
  body: string;
  isMarkdown: boolean;
}): string {
  const { heading, showTitle, venue, year, openingDate, closingDate, author, body, isMarkdown } =
    params;
  if (isMarkdown) {
    const frontMatter = formatEventFrontMatter({
      title: showTitle,
      venue,
      year,
      openingDate,
      closingDate,
      author,
    });
    const lines = [
      frontMatter,
      '',
      `# ${showTitle} — ${heading}`,
      '',
      `- Venue: ${venue}`,
      ...(year ? [`- Year: ${year}`] : []),
      ...(openingDate ? [`- Opening date: ${openingDate}`] : []),
      ...(closingDate ? [`- Closing date: ${closingDate}`] : []),
      ...(author?.trim() ? [`- Author: ${author.trim()}`] : []),
      '',
      body.trim(),
      '',
    ];
    return toNfc(lines.join('\n'));
  }

  const lines = [
    `${showTitle} — ${heading}`,
    `Venue: ${venue}`,
    ...(year ? [`Year: ${year}`] : []),
    ...(openingDate ? [`Opening date: ${openingDate}`] : []),
    ...(closingDate ? [`Closing date: ${closingDate}`] : []),
    ...(author?.trim() ? [`Author: ${author.trim()}`] : []),
    '',
    body.trim(),
    '',
  ];
  return toNfc(lines.join('\n'));
}

/** The year most shots were taken in, the earlier one on a tie; null when no photo carries a date. */
function mostCommonCaptureYear(cards: readonly IngestCard[]): string | null {
  const counts = new Map<string, number>();
  for (const card of cards) {
    const iso = card.files.map((file) => file.capturedAtIso).find(Boolean);
    const year = /^(\d{4})-/.exec(iso ?? '')?.[1];
    if (year) counts.set(year, (counts.get(year) ?? 0) + 1);
  }
  const [best] = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return best?.[0] ?? null;
}

async function isSameIngestedContent(
  file: IngestCardFile,
  existingTargetPath: string,
  platform: PlatformAdapter,
): Promise<boolean> {
  if (!fs.existsSync(existingTargetPath)) return false;
  // Answering "not the same" would archive a second copy beside a file that was never compared.
  await assertFilesLocal(platform, [file.rawFsPath, existingTargetPath]);

  if (file.mediaFamily === 'raster' && file.pixelWidth && file.pixelHeight) {
    const targetDims = await probeImageDimensions(existingTargetPath, {
      isDataless: false,
      mediaFamily: 'raster',
    });
    if (
      targetDims.width !== null &&
      targetDims.height !== null &&
      (targetDims.width !== file.pixelWidth || targetDims.height !== file.pixelHeight)
    ) {
      return false;
    }
  }

  try {
    const [srcFp, dstFp] = await Promise.all([
      hashImageData(file.rawFsPath, file.mediaFamily),
      hashImageData(existingTargetPath, file.mediaFamily),
    ]);
    return srcFp === dstFp;
  } catch {
    return false;
  }
}



/**
 * Computes a collision-free, validated IngestPlan BEFORE touching any file on disk.
 * Ensures:
 * - `_web` files sit flat in the artwork folder; the `_master` file lives in `<work>_master/` and
 *   repeat the tier token in their filenames.
 * - Different-extension pairs keep extension-aware pairing (`_master_crop.tif` + `_web_crop.jpg`).
 * - Intra-stack collisions are hard errors (never overwrites).
 * - Re-running ingest on the exact same input is idempotent (no-op, zero duplicates).
 * - Camera originals are never part of the archive (D-94).
 * - Zero `.xmp` sidecars are ever created for master files or web files.
 */
export interface PlanIngestOptions {
  sessionProvenance?: SessionProvenanceLookup;
  appVersion?: string;
  /** Asked whether a file is cloud-only before the planner reads it. */
  platform?: PlatformAdapter;
  /** Plan clock, used for the date inside an untitled work's name. */
  now?: () => string;
  /**
   * Where an earlier commit of the same cards was going to put them: cardId -> source path (NFC) ->
   * target path. An untitled work is named by a counter, so only this tells its own folder from
   * another untitled work's.
   */
  plannedTargets?: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** Per-item progress: how many of the request's items the planner has visited. */
  onProgress?: (done: number, total: number) => void;
  /**
   * The target archive's events. A show already there lends its permanent id (or, having none yet,
   * its title/year/venue identity); any other show gets a new id. Without this list the planner cannot
   * tell a new show from a known one, so it writes no id and the event keeps the title/year/venue
   * identity until it is saved: a second id for the same show could not be undone by a rebuild.
   */
  existingEvents?: ReadonlyArray<
    Pick<EventBrief, 'eventId' | 'title' | 'year' | 'venue' | 'unconfirmed'>
  >;
}

export async function planIngest(
  request: IngestRequest,
  cards: IngestCard[],
  existingArtworks: readonly ArtworkSummary[] = [],
  options: PlanIngestOptions = {},
): Promise<IngestPlan> {
  const targetRoot = normalizePathNfc(path.resolve(request.targetArchiveRoot));
  const platform = options.platform ?? createDefaultPlatformAdapter();
  const cardById = new Map(cards.map((c) => [c.cardId, c]));
  const jpegLongEdge = request.settings?.jpegLongEdge ?? 2400;

  // Untitled works are named `<word>-<capture date>-NN` (D-99). The date is the day the work was photographed — the
  // earliest capture date among the shots that arrive with it — and the plan date only when nothing carries one. It is
  // decided once, when the folder is created; a later import matching the same artwork finds the existing name and keeps
  // it, which is what makes the label frozen rather than re-derived.
  const untitledWord = request.batchDefaults?.untitledWord?.trim() || DEFAULT_UNTITLED_WORD;
  const planDateIso = (options.now ?? (() => new Date().toISOString()))().slice(0, 10);
  const untitledReserved = new Set<number>();
  const namesByDir = new Map<string, readonly string[]>();
  /** A rolled-back import leaves its folders behind; with no file inside, such a folder names no work. */
  const holdsNoFile = (dir: string): boolean => {
    try {
      return fs
        .readdirSync(dir, { withFileTypes: true })
        .every((entry) => entry.isDirectory() && holdsNoFile(path.join(dir, entry.name)));
    } catch {
      return false;
    }
  };
  const namesIn = (dir: string): readonly string[] => {
    const cached = namesByDir.get(dir);
    if (cached) return cached;
    let names: readonly string[];
    try {
      names = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((entry) => !entry.isDirectory() || !holdsNoFile(path.join(dir, entry.name)))
        .map((entry) => entry.name);
    } catch {
      // A missing year folder on a first import counts as empty.
      names = [];
    }
    namesByDir.set(dir, names);
    return names;
  };

  // Build lookup candidates from archive + batch so re-ingesting an existing work links to it
  const knownCandidates: TitleCandidate[] = existingArtworks.map((a) => ({
    invNo: a.artworkInvNo,
    title: a.title,
    creator: a.creator,
    year: a.year,
    medium: a.medium,
    media: a.media,
    artworkType: a.artworkType ?? null,
    artworkTypes: a.artworkTypes,
    heightCm: a.heightCm,
    widthCm: a.widthCm,
    depthCm: a.depthCm,
    dimensionsRaw: a.dimensionsRaw,
    copyright: a.copyright,
    source: 'archive',
  }));
  const knownInvSet = new Set(knownCandidates.map((c) => c.invNo));

  const eventIdByKey = new Map<string, string | null>();
  for (const event of options.existingEvents ?? []) {
    // No photo names a guessed event yet: this import is the first to, so it brings the id.
    if (event.unconfirmed) continue;
    const key = deriveEventId(event);
    if (!eventIdByKey.get(key)) {
      eventIdByKey.set(key, isPermanentEventId(event.eventId) ? event.eventId : null);
    }
  }
  /** One id per show: every photo of this plan with the same title, year and venue shares it. */
  const eventIdFor = (title: string, year: string, venue: string | null): string | null => {
    if (!options.existingEvents) return null;
    const key = deriveEventId({ title, year, venue });
    // An event nobody dated yet has no year in the archive either.
    const keys = knownEventYear ? [key] : [key, deriveEventId({ title, venue })];
    const knownKey = keys.find((candidate) => eventIdByKey.has(candidate));
    if (knownKey !== undefined) return eventIdByKey.get(knownKey) ?? null;
    const minted = mintEventId();
    eventIdByKey.set(key, minted);
    return minted;
  };

  const sanitizeCreator = (value: string | null | undefined): string | null =>
    typeof value === 'string' && isDefaultUserDisplayName(value) ? null : (value ?? null);

  /**
   * Resolves a card's artwork identity (matching, inventory number) without registering it in the
   * session candidate list. S5B-06 needs the `invNo` before the artwork folder is reserved, so the
   * registration of a card that fails the collision gate can simply not happen.
   */
  const resolveArtworkIdentity = (
    rawArtwork: ArtworkObjectEntry,
    invNoYearHint: string,
  ): ArtworkObjectEntry => {
    const sanitizedCreators = Array.isArray(rawArtwork.creators)
      ? rawArtwork.creators.filter((v) => !isDefaultUserDisplayName(v))
      : undefined;
    const artwork: ArtworkObjectEntry = {
      ...rawArtwork,
      creator: sanitizeCreator(rawArtwork.creator),
      ...(sanitizedCreators !== undefined ? { creators: sanitizedCreators } : {}),
    };
    const explicitInv = artwork.invNo?.trim() || '';
    if (explicitInv && knownInvSet.has(explicitInv)) {
      return { ...artwork, invNo: explicitInv };
    }
    // D-104: the untitled word is a placeholder, not a title — two title-less works must never share an inventory
    // number because a matcher saw the same placeholder twice. Auto-linking stays for real titles; the fuller
    // "only an explicit artist pick links" architecture is deferred by the owner (open issue after D-104).
    const isUntitledTitle =
      !explicitInv && (artwork.title?.trim() || '').toLowerCase() === untitledWord.trim().toLowerCase();
    if (!explicitInv && artwork.title?.trim() && !isUntitledTitle) {
      const matched = findArtworkByTitleAndYear(
        artwork.title,
        artwork.year ?? null,
        knownCandidates,
      );
      if (matched && !matched.invNo.includes('::') && !matched.invNo.startsWith('DERIVED:')) {
        const mergedParts = mergeMediumParts([
          ...resolveEntryMediumParts(artwork),
          ...resolveEntryMediumParts(matched),
        ]);
        const renderedMedium = renderMediumParts(mergedParts);
        const mergedTypes =
          resolveEntryTypes(artwork).length > 0
            ? resolveEntryTypes(artwork)
            : resolveEntryTypes(matched);
        return {
          ...artwork,
          invNo: matched.invNo,
          year: artwork.year ?? matched.year ?? null,
          creator: artwork.creator ?? sanitizeCreator(matched.creator),
          medium: renderedMedium || null,
          media: renderedMedium ? [renderedMedium] : [],
          mediumParts: mergedParts,
          artworkType: mergedTypes[0] ?? null,
          artworkTypes: mergedTypes,
          heightCm: artwork.heightCm ?? matched.heightCm,
          widthCm: artwork.widthCm ?? matched.widthCm,
          depthCm: artwork.depthCm ?? matched.depthCm,
          dimensionsRaw: artwork.dimensionsRaw ?? matched.dimensionsRaw,
          copyright: artwork.copyright ?? matched.copyright,
        };
      }
    }
    const finalInv = explicitInv || generateArtworkInvNo(artwork.year || invNoYearHint);
    return {
      ...artwork,
      invNo: finalInv,
      year: artwork.year ?? null,
    };
  };

  /** Makes a successfully planned card's work available to later cards' title/year auto-link. */
  const registerArtworkCandidate = (resolved: ArtworkObjectEntry): void => {
    if (!knownInvSet.has(resolved.invNo) && resolved.title?.trim()) {
      knownInvSet.add(resolved.invNo);
      knownCandidates.push({ ...resolved, source: 'session' });
    }
  };

  const resolveOrRegisterArtwork = (
    rawArtwork: ArtworkObjectEntry,
    invNoYearHint: string,
  ): ArtworkObjectEntry => {
    const resolved = resolveArtworkIdentity(rawArtwork, invNoYearHint);
    registerArtworkCandidate(resolved);
    return resolved;
  };

  const operations: IngestOperation[] = [];
  const missingJpegTargets: string[] = [];
  const reservedLowerPaths = new Set<string>();
  const plannedCardIds: string[] = [];
  const idempotentCardIds: string[] = [];
  const failedCards: PlanCardFailure[] = [];
  let currentCardReserved: string[] | null = null;
  let excludedCount = 0;
  let skippedIdempotentCount = 0;
  const missingDimensionTitles = new Set<string>();
  const missingYearTitles = new Set<string>();
  const missingMediumTitles = new Set<string>();
  const missingTypeTitles = new Set<string>();
  const missingPhotographerCards: string[] = [];
  const missingCreditCards: string[] = [];
  const derivedTitleCards: string[] = [];
  const requiredFields = new Set(normalizeRequiredFields(request.settings?.requiredFields));

  const addReservedPath = (candidatePath: string): void => {
    const key = toNfc(candidatePath).toLowerCase();
    if (!reservedLowerPaths.has(key)) {
      reservedLowerPaths.add(key);
      currentCardReserved?.push(key);
    }
  };

  const trackSetAdd = (set: Set<string>, added: string[], value: string): void => {
    if (!set.has(value)) {
      set.add(value);
      added.push(value);
    }
  };

  const isReservedInPlan = (candidatePath: string): boolean =>
    reservedLowerPaths.has(toNfc(candidatePath).toLowerCase());

  const isOccupied = (candidatePath: string): boolean => {
    if (isReservedInPlan(candidatePath)) return true;
    return fs.existsSync(candidatePath);
  };

  /**
   * S5B-06: an artwork folder is owned by `invNo`, not by its path. Two cards may stack into one
   * folder only when they are the same work; two different works that sanitise to one folder name
   * are refused name for name, never `_01`-renamed into a shared folder.
   */
  const folderKeyOf = (dir: string): string => toNfc(path.resolve(dir)).toLowerCase();

  /** Folders claimed by cards earlier in this plan: `folder -> first card that owns it`. */
  const folderClaims = new Map<string, { invNo: string; cardId: string; title: string }>();
  let currentCardClaimKeys: string[] | null = null;

  // Committed works, by the folder their files live in (masters included). The index already knows
  // which work owns which folder; the gate reads that, it never guesses from filenames.
  const folderOwners = new Map<
    string,
    Array<{ invNo: string; title: string; year: string | null }>
  >();
  const committedByTitleKey = new Map<
    string,
    Array<{ invNo: string; title: string; year: string | null }>
  >();
  for (const work of existingArtworks) {
    const owner = { invNo: work.artworkInvNo, title: work.title, year: work.year ?? null };
    if (work.folderPathNfc) {
      const key = folderKeyOf(work.folderPathNfc);
      const owners = folderOwners.get(key) ?? [];
      owners.push(owner);
      folderOwners.set(key, owners);
    }
    const titleKey = canonicalNameKey(work.title);
    if (titleKey) {
      const works = committedByTitleKey.get(titleKey) ?? [];
      works.push(owner);
      committedByTitleKey.set(titleKey, works);
    }
  }

  const sameYear = (a: string | null, b: string | null): boolean => {
    if (!a || !b) return true; // Undated matches a dated work, exactly as the title matcher does.
    const token = (value: string): string | null => {
      const match = value.match(/\b(19|20)\d{2}\b/);
      return match ? match[0] : value.trim().toLowerCase() || null;
    };
    return token(a) === token(b);
  };

  /**
   * The committed-work half of the gate (S5B-06 §3): a title key + year that is already in the index
   * but would resolve to a different `invNo` is a duplicate name, not a second stack. It runs before
   * the folder check so the message can name the existing work's title exactly as stored.
   */
  const assertNoCommittedNameCollision = (
    title: string,
    year: string | null,
    invNo: string,
  ): void => {
    if (!title.trim()) return;
    const candidates = committedByTitleKey.get(canonicalNameKey(title)) ?? [];
    const foreign = candidates.find(
      (entry) => entry.invNo !== invNo && sameYear(entry.year, year),
    );
    if (!foreign) return;
    throw new NameKeyCollisionError(
      `"${title}" produces the same folder as the existing work "${foreign.title}" (${foreign.year ?? year ?? ''}) — rename one of them`,
    );
  };

  /**
   * The folder half of the gate: a folder claimed by another card in this plan, or on disk by a
   * committed work with a different `invNo`, refuses the card instead of incrementing `seq`.
   */
  const assertFolderBelongsToThisWork = (
    targetDir: string,
    title: string,
    year: string | null,
    invNo: string,
  ): void => {
    const key = folderKeyOf(targetDir);
    const claim = folderClaims.get(key);
    if (claim && claim.invNo !== invNo) {
      throw new NameKeyCollisionError(
        `"${title}" produces the same folder as "${claim.title}" in this import — rename one of them`,
      );
    }
    const owners = folderOwners.get(key) ?? [];
    if (owners.some((owner) => owner.invNo === invNo)) return; // Its own folder: stacking is right.
    const foreign = owners[0];
    if (foreign) {
      throw new NameKeyCollisionError(
        `"${title}" produces the same folder as the existing work "${foreign.title}" (${foreign.year ?? year ?? ''}) — rename one of them`,
      );
    }
  };

  const claimFolderForCard = (
    card: IngestCard,
    targetDir: string,
    title: string,
    invNo: string,
  ): void => {
    const key = folderKeyOf(targetDir);
    if (folderClaims.has(key)) return;
    folderClaims.set(key, { invNo, cardId: card.cardId, title });
    currentCardClaimKeys?.push(key);
  };

  const reserveStackPaths = async (
    targetDir: string,
    card: IngestCard,
    buildNameForFile: (ext: string, seq: number | null, tier: NamingTier) => string,
    alwaysNumbered: boolean,
    /** `artwork` gives master and raw their own child folder; `flat` keeps every file beside its master. */
    tierLayout: 'artwork' | 'flat' = 'flat',
  ): Promise<{
    pairs: Array<{ file: IngestCardFile; targetPath: string }>;
    alreadyIngested: boolean;
    generatedWebTarget: string | null;
  }> => {
    const artworkFolderName = path.basename(targetDir);

    /**
     * A camera original — and its sidecar — never enters the archive (docs/59, D-94). The originals stay in the import
     * session's `raw/` folder under their camera names, untouched, and the archive holds only what TEKA produces: the
     * master and the web image.
     */
    const archivable = card.files.filter(
      (f) => f.imageRole === 'master' || f.imageRole === 'web',
    );
    if (archivable.length === 0) {
      return { pairs: [], alreadyIngested: false, generatedWebTarget: null };
    }

    /** Which tier token an archivable file belongs to. */
    const tierOf = (file: IngestCardFile): NamingTier =>
      file.imageRole === 'web' ? 'web' : 'master';

    /** Web images sit flat in the artwork folder; masters get their own child folder. */
    const dirOfTier = (tier: NamingTier): string => {
      if (tierLayout !== 'artwork') return targetDir;
      const suffix = tierSubfolderSuffix(tier);
      return suffix ? path.join(targetDir, `${artworkFolderName}${suffix}`) : targetDir;
    };
    const dirOf = (file: IngestCardFile): string => dirOfTier(tierOf(file));

    const needsGeneratedWeb =
      shotNeedsWebImage(card.files, jpegLongEdge) &&
      archivable.some((f) => f.imageRole === 'master');

    let seq: number | null = alwaysNumbered ? 1 : null;
    for (let attempt = 0; attempt < 999; attempt++) {
      const candidatePairs = archivable.map((file) => {
        const tier = tierOf(file);
        const subDir = dirOf(file);
        let targetName: string;
        if (file.imageRole === 'sidecar') {
          const rawSuffix = extractFileExtensionSuffix(file.fileNameNfc);
          const stemOnly = buildNameForFile('', seq, tier);
          targetName = `${stemOnly}${rawSuffix}`;
        } else {
          targetName = buildNameForFile(file.extension, seq, tier);
        }
        return { file, targetPath: path.join(subDir, targetName) };
      });

      const generatedWebTarget = needsGeneratedWeb
        ? path.join(dirOfTier('web'), buildNameForFile('.jpg', seq, 'web'))
        : null;

      // Hard error on intra-stack collision — never overwrite a sibling file
      const intraSeen = new Set<string>();
      for (const pair of candidatePairs) {
        const lower = toNfc(pair.targetPath).toLowerCase();
        if (intraSeen.has(lower)) {
          throw new Error(
            `Two files of the shot "${card.baseName}" would get the same name, "${path.basename(pair.targetPath)}"`,
          );
        }
        intraSeen.add(lower);
      }
      if (generatedWebTarget) {
        const lowerWeb = toNfc(generatedWebTarget).toLowerCase();
        if (intraSeen.has(lowerWeb)) {
          throw new Error(
            `Two files of the shot "${card.baseName}" would get the same name, "${path.basename(generatedWebTarget)}"`,
          );
        }
        intraSeen.add(lowerWeb);
      }

      const anyReservedInBatch =
        candidatePairs.some((p) => isReservedInPlan(p.targetPath)) ||
        (generatedWebTarget !== null && isReservedInPlan(generatedWebTarget));
      if (!anyReservedInBatch) {
        const existingFlags = candidatePairs.map((p) => fs.existsSync(p.targetPath));
        const generatedWebOnDisk =
          generatedWebTarget !== null && fs.existsSync(generatedWebTarget);
        const anyOnDisk = existingFlags.some(Boolean) || generatedWebOnDisk;

        if (!anyOnDisk) {
          for (const p of candidatePairs) {
            addReservedPath(p.targetPath);
          }
          if (generatedWebTarget) {
            addReservedPath(generatedWebTarget);
          }
          return { pairs: candidatePairs, alreadyIngested: false, generatedWebTarget };
        }

        // Idempotency check: if ALL target files already exist on disk with identical image/file content,
        // treat re-running ingest on the same input as a clean no-op rather than creating duplicates.
        if (existingFlags.every(Boolean)) {
          let allSame = true;
          for (const p of candidatePairs) {
            if (!(await isSameIngestedContent(p.file, p.targetPath, platform))) {
              allSame = false;
              break;
            }
          }
          if (allSame) {
            for (const p of candidatePairs) {
              addReservedPath(p.targetPath);
            }
            if (generatedWebTarget) {
              addReservedPath(generatedWebTarget);
            }
            return { pairs: candidatePairs, alreadyIngested: true, generatedWebTarget };
          }
        }
      }

      seq = seq === null ? 1 : seq + 1;
    }
    throw new Error(`Could not resolve collision-free filename for ${card.baseName}`);
  };

  /** The card's files are already at the targets an earlier commit planned, with the same content. */
  const isAtPlannedTargets = async (card: IngestCard): Promise<boolean> => {
    const planned = options.plannedTargets?.get(card.cardId);
    const archivable = card.files.filter((f) => f.imageRole === 'master' || f.imageRole === 'web');
    if (!planned || archivable.length === 0 || archivable.length !== planned.size) return false;
    const targets: string[] = [];
    for (const file of archivable) {
      const target = planned.get(normalizePathNfc(path.resolve(file.rawFsPath)));
      if (!target || isReservedInPlan(target)) return false;
      if (!(await isSameIngestedContent(file, target, platform))) return false;
      targets.push(target);
    }
    for (const target of targets) addReservedPath(target);
    return true;
  };

  const resolveIncomingFileName = (file: IngestCardFile): string => {
    const provenanceEntry = options.sessionProvenance?.byFsPath.get(
      normalizePathNfc(path.resolve(file.rawFsPath)),
    );
    const original = provenanceEntry?.asset.originalName?.trim();
    return toNfc(original || file.fileNameNfc || path.basename(file.rawFsPath));
  };

  const planMissingDerivativeIfNeeded = (
    card: IngestCard,
    pairs: Array<{ file: IngestCardFile; targetPath: string }>,
    reservedWebTarget: string | null,
    metadata: DualLayerMetadata,
    keepEmbedded: KeptEmbeddedField[],
  ): void => {
    if (!reservedWebTarget) return;
    const masterPair = pairs.find((p) => p.file.imageRole === 'master');
    if (!masterPair) return;

    const masterTarget = masterPair.targetPath;
    const jpegTarget = reservedWebTarget;

    missingJpegTargets.push(jpegTarget);
    operations.push({
      opId: crypto.randomUUID(),
      cardId: card.cardId,
      cardBaseName: card.baseName,
      action: 'generate_jpeg',
      sourcePath: masterTarget,
      targetPath: jpegTarget,
      relativeTargetNfc: toNfc(path.relative(targetRoot, jpegTarget).replace(/\\/g, '/')),
      imageRole: 'web',
      ...(isReadOnlyMasterExtension(masterPair.file.extension)
        ? {
            keepEmbedded,
            metadata: {
              ...metadata,
              ...(resolvedSessionLabel ? { importSession: resolvedSessionLabel } : {}),
              documentId: crypto.randomUUID(),
              preservedFileName: resolveIncomingFileName(masterPair.file),
            },
          }
        : {}),
    });
  };

  const bd = request.batchDefaults;
  const exCtx = request.exhibition;
  const stCtx = request.studio;
  const knownYear = bd?.year?.trim() || exCtx?.year || stCtx?.year || '';
  const knownEventYear = exCtx?.year || knownYear;
  // Every file goes into a year folder. When the year is not known, the photos' own dates choose the
  // folder; that year is never written into the files as the year of the event.
  const fallbackYear =
    knownYear || mostCommonCaptureYear(cards) || String(new Date().getFullYear());
  const batchEventName = bd?.eventName?.trim() || exCtx?.showTitle?.trim() || '';
  const batchVenue = bd?.venue?.trim() || exCtx?.venue?.trim() || '';
  const batchCity = bd?.city?.trim() || exCtx?.city?.trim() || '';
  const batchCountry = bd?.country?.trim() || exCtx?.country?.trim() || '';
  const batchCountryCode = bd?.countryCode?.trim() || '';
  const batchCurators = personListOrNull(bd?.curator) ?? personListOrNull(exCtx?.curator);
  const batchPhotographer =
    bd?.photographer?.trim() || exCtx?.photographer?.trim() || stCtx?.photographer?.trim() || '';
  const batchCredit = bd?.credit?.trim() || exCtx?.credit?.trim() || stCtx?.credit?.trim() || '';
  const batchCreditTemplate =
    bd?.creditTemplate?.trim() || exCtx?.creditTemplate?.trim() || stCtx?.creditTemplate?.trim() || '';
  const batchEventKind = bd?.eventKind !== undefined ? bd.eventKind : (exCtx?.eventKind ?? null);
  const batchEventParticipants = bd?.eventParticipants;
  const batchShowKind =
    batchEventParticipants !== undefined
      ? deriveEventComposition(batchEventParticipants)
      : (exCtx?.showKind ?? bd?.showKind ?? null);
  const batchArtistName = resolveCreditArtistName({
    artistName: bd?.artistName,
    displayName: stCtx?.artistName,
  });
  const batchDefaultMedia = Array.isArray(bd?.defaultMedia)
    ? deduplicateMultiValues(bd.defaultMedia)
    : parseMultiValueString(bd?.defaultMedium ?? stCtx?.defaultMedium ?? '');
  const batchDefaultMediumParts = mergeMediumParts(
    Array.isArray(bd?.defaultMediumParts) && bd.defaultMediumParts.length > 0
      ? bd.defaultMediumParts
      : parseMediumParts(batchDefaultMedia.join('; ')),
  );
  const batchDefaultTypes = Array.isArray(bd?.defaultTypes)
    ? deduplicateMultiValues(bd.defaultTypes)
        .map((t) => normalizeArtworkTypeValue(t))
        .filter(Boolean)
    : [];
  const batchDefaultCopyright =
    bd?.defaultCopyright?.trim() || stCtx?.defaultCopyright?.trim() || '';
  const batchOpeningDate = normalizeIsoDate(bd?.openingDate ?? exCtx?.openingDate);
  const batchClosingDate = normalizeIsoDate(bd?.closingDate ?? exCtx?.closingDate);
  const batchExhibitionTextAuthor =
    personListOrNull(bd?.exhibitionTextAuthor) ?? personListOrNull(exCtx?.exhibitionTextAuthor);
  const batchPressReleaseAuthor =
    (bd?.pressReleaseAuthor ?? exCtx?.pressReleaseAuthor)?.trim() || null;

  const buildProvenanceForFile = (filePath: string) => {
    const entry = options.sessionProvenance?.byFsPath.get(
      normalizePathNfc(path.resolve(filePath)),
    );
    if (!entry || !entry.link) return undefined;
    const { fingerprint, link, sourceAsset, sourceFingerprint } = entry;
    const isLinked = link.status === 'linked';
    const assetPdq =
      fingerprint && fingerprint.anchorSource !== 'unsupported'
        ? formatAssetPdq(fingerprint.pdq, fingerprint.pdqQuality)
        : null;
    return {
      schemaVersion: PROVENANCE_XMP_SCHEMA_VERSION,
      linkStatus: link.status,
      matchMethod: link.method,
      matchConfidence: link.confidence,
      matchEvidence: link.evidence,
      assetPdq,
      masterImageDataSha256: fingerprint?.imageDataHash ?? null,
      sourceSha256: isLinked ? (sourceFingerprint?.fileSha256 ?? null) : null,
      sourceFileName: isLinked ? (sourceAsset?.originalName ?? null) : null,
      historyAgent: options.appVersion ? `TEKA ${options.appVersion}` : 'TEKA',
    };
  };

  const resolvedSessionLabel =
    request.importSessionLabel?.trim() ||
    options.sessionProvenance?.sessionLabel ||
    null;

  const warnings: string[] = [];

  const planFileOperations = (
    card: IngestCard,
    pairs: Array<{ file: IngestCardFile; targetPath: string }>,
    metadata: DualLayerMetadata,
    keepEmbedded: KeptEmbeddedField[],
  ): void => {
    for (const { file, targetPath } of pairs) {
      const extLower = file.extension.toLowerCase();
      const isReadOnlyMaster = isReadOnlyMasterExtension(extLower);
      if (!isReadOnlyMaster) {
        assertWritableMetadataPath(file.rawFsPath);
      }
      const strategy = metadataWriteStrategy(extLower);
      const action = strategy === 'embedded' ? 'embed_and_copy' : 'copy_readonly';
      const provenance =
        action === 'embed_and_copy' ? buildProvenanceForFile(file.rawFsPath) : undefined;
      operations.push({
        opId: crypto.randomUUID(),
        cardId: card.cardId,
        cardBaseName: card.baseName,
        action,
        sourcePath: file.rawFsPath,
        targetPath,
        relativeTargetNfc: toNfc(path.relative(targetRoot, targetPath).replace(/\\/g, '/')),
        imageRole: file.imageRole,
        ...(strategy === 'embedded'
          ? {
              keepEmbedded,
              metadata: {
                ...metadata,
                ...(resolvedSessionLabel ? { importSession: resolvedSessionLabel } : {}),
                ...(provenance ? { documentId: crypto.randomUUID(), provenance } : {}),
                preservedFileName: resolveIncomingFileName(file),
              },
            }
          : {}),
      });
    }
  };

  for (const [itemIndex, decision] of request.items.entries()) {
    options.onProgress?.(itemIndex + 1, request.items.length);
    const card = cardById.get(decision.cardId);
    if (!card) continue;
    const captureYear =
      card.files.map((f) => f.capturedAtIso).find((iso) => Boolean(iso)) ?? null;

    if (decision.classification === 'exclude' || decision.classification === 'unassigned') {
      excludedCount += 1;
      continue;
    }

    const effectiveBranch: CardCaptureBranch =
      request.branch === 'mixed'
        ? (decision.cardBranch ?? (decision.classification === 'view' ? 'exhibition' : 'studio'))
        : request.branch;

    // The form always decides these three (blank removes the value). A caller that says nothing about
    // one of them leaves what the file was delivered with; destinations are not in the form at all.
    const keepEmbedded: KeptEmbeddedField[] = [
      'destinations',
      ...(['photographer', 'credit', 'copyright'] as const).filter(
        (field) => decision[field] === undefined,
      ),
    ];
    const itemPhotographer =
      (decision.photographer !== undefined ? decision.photographer.trim() : batchPhotographer) ||
      null;
    const rawExplicitCredit =
      decision.credit !== undefined ? decision.credit.trim() : batchCredit;
    const explicitCredit = isDefaultUserDisplayName(rawExplicitCredit) ? '' : rawExplicitCredit;
    const itemEventTitle =
      (decision.eventName !== undefined
        ? decision.eventName.trim()
        : effectiveBranch === 'exhibition'
          ? batchEventName
          : '') || null;
    const itemVenue =
      (decision.venue !== undefined
        ? decision.venue.trim()
        : effectiveBranch === 'exhibition'
          ? batchVenue
          : '') || null;
    const itemCity =
      (decision.city !== undefined
        ? decision.city.trim()
        : effectiveBranch === 'exhibition'
          ? batchCity
          : '') || null;
    const itemCountry =
      (decision.country !== undefined
        ? decision.country.trim()
        : effectiveBranch === 'exhibition'
          ? batchCountry
          : '') || null;
    const itemCountryCode =
      (decision.countryCode !== undefined
        ? decision.countryCode?.trim() || ''
        : effectiveBranch === 'exhibition'
          ? batchCountryCode
          : '') || null;
    // Like the event's title, venue and dates, the people written here replace whatever the delivered
    // file names: the write plan clears its contributors, also when nobody is given. The import form
    // shows the delivered people first, so they arrive here as the shot's own decision.
    const usesBatchTexts =
      effectiveBranch === 'exhibition' || decision.classification === 'view';
    const itemTextAuthors =
      decision.exhibitionTextAuthor !== undefined
        ? personListOrNull(decision.exhibitionTextAuthor)
        : usesBatchTexts
          ? batchExhibitionTextAuthor
          : null;
    const itemPressReleaseAuthor =
      decision.pressReleaseAuthor !== undefined
        ? decision.pressReleaseAuthor.trim() || null
        : usesBatchTexts
          ? batchPressReleaseAuthor
          : null;
    const itemTextPeople = {
      ...(itemTextAuthors ? { exhibitionTextAuthor: itemTextAuthors } : {}),
      ...(itemPressReleaseAuthor ? { pressReleaseAuthor: itemPressReleaseAuthor } : {}),
    };
    const itemCurators =
      decision.curator !== undefined
        ? personListOrNull(decision.curator)
        : effectiveBranch === 'exhibition'
          ? batchCurators
          : null;
    const itemEventKind =
      decision.eventKind !== undefined
        ? decision.eventKind
        : effectiveBranch === 'exhibition'
          ? batchEventKind
          : null;
    const itemOpeningDate =
      decision.openingDate !== undefined
        ? normalizeIsoDate(decision.openingDate)
        : effectiveBranch === 'exhibition'
          ? batchOpeningDate
          : null;
    const itemClosingDate =
      decision.closingDate !== undefined
        ? normalizeIsoDate(decision.closingDate)
        : effectiveBranch === 'exhibition'
          ? batchClosingDate
          : null;
    const itemEventParticipants: EventParticipant[] | undefined =
      decision.eventParticipants !== undefined
        ? decision.eventParticipants
        : effectiveBranch === 'exhibition'
          ? batchEventParticipants
          : undefined;
    const itemShowKind =
      itemEventParticipants !== undefined
        ? deriveEventComposition(itemEventParticipants)
        : decision.showKind !== undefined
          ? decision.showKind
          : effectiveBranch === 'exhibition'
            ? batchShowKind
            : null;

    // Credit Line resolution: the shot's own value wins, also a blank one; then the batch value, the
    // artist profile template (`© {artist}`, venue-aware), `© {photographer}`, and nothing at all.
    const itemCredit =
      explicitCredit ||
      (decision.credit !== undefined
        ? ''
        : resolveCredit({
            template: batchCreditTemplate,
            artistName: batchArtistName,
            photographer: itemPhotographer,
            venue: itemVenue,
            year: knownEventYear,
          })) ||
      null;
    /** What the file says about the event's year: nothing when nobody knows it. */
    const itemEventYear = decision.eventYear?.trim() || knownEventYear || null;
    const itemCopyright = isDefaultUserDisplayName(decision.copyright)
      ? ''
      : decision.copyright?.trim();
    // `null` clears a note or variant the file was delivered with; an absent one leaves it.
    const itemNote = decision.shotNote?.trim() || null;
    const itemShotNote =
      itemNote !== null
        ? { shotNote: toNfc(itemNote) }
        : decision.shotNote === null
          ? { shotNote: null }
          : {};
    const itemVariant = decision.imageVariant?.trim() || null;
    const itemImageVariant =
      itemVariant !== null
        ? { imageVariant: toNfc(itemVariant) }
        : decision.imageVariant === null
          ? { imageVariant: null }
          : {};

    const cardReserved: string[] = [];
    currentCardReserved = cardReserved;
    currentCardClaimKeys = [];
    const opsLenBefore = operations.length;
    const missingJpegLenBefore = missingJpegTargets.length;
    const knownCandidatesLenBefore = knownCandidates.length;
    const warningsLenBefore = warnings.length;
    const missingPhotogLenBefore = missingPhotographerCards.length;
    const missingCreditLenBefore = missingCreditCards.length;
    const derivedTitleLenBefore = derivedTitleCards.length;
    const addedDimTitles: string[] = [];
    const addedYearTitles: string[] = [];
    const addedMediumTitles: string[] = [];
    const addedTypeTitles: string[] = [];
    let cardUntitledSeq: number | null = null;

    const assertValidCardDestinations = (): void => {
      const cardTargetPaths = operations.slice(opsLenBefore).map((op) => op.targetPath);
      if (cardTargetPaths.length === 0) return;
      const cardValidation = validateDestinationPaths(cardTargetPaths, { rootDir: targetRoot });
      if (!cardValidation.valid) {
        throw new Error([...new Set(cardValidation.errors)].join('; '));
      }
    };

    try {
    if (decision.classification === 'artwork') {
      // Metadata is optional at ingest time: derive what we can, warn, and let the artist finish it later
      // in Describe. Nothing here may block the commit.
      const provided = decision.artwork;
      const providedTitle = provided?.title?.trim() ?? '';
      // An empty title is the untitled state: the artist's word plus the plan date, never a
      // camera filename promoted to a title (`DSC01234` is not a work's name).
      const isUntitled = providedTitle === '';
      const hasExplicitMedia =
        provided !== undefined &&
        (provided.media !== undefined ||
          provided.medium !== undefined ||
          provided.mediumParts !== undefined);
      const hasExplicitTypes =
        provided !== undefined &&
        (provided.artworkTypes !== undefined || provided.artworkType !== undefined);
      const providedParts = resolveEntryMediumParts(provided);
      const resolvedParts = hasExplicitMedia ? providedParts : batchDefaultMediumParts;
      const renderedMedium = renderMediumParts(resolvedParts);
      const resolvedMedia = renderedMedium ? [renderedMedium] : [];
      const providedTypes = resolveEntryTypes(provided);
      const resolvedTypes = hasExplicitTypes ? providedTypes : batchDefaultTypes;
      const artworkHeight = provided?.heightCm ?? null;
      const artworkWidth = provided?.widthCm ?? null;
      const artworkDepth = provided?.depthCm ?? null;
      const providedCreator =
        typeof provided?.creator === 'string' && isDefaultUserDisplayName(provided.creator)
          ? null
          : provided?.creator;
      const secondTitle = provided?.titleSecondary?.trim();
      const secondTitleLang = provided?.titleSecondaryLang;
      // Several artists are kept when the list agrees with the single name; `creator` is its mirror.
      const team = resolveCreators(provided);
      const artwork: ArtworkObjectEntry = {
        ...(team.length > 1 && team[0] === providedCreator ? { creators: team } : {}),
        invNo: provided?.invNo?.trim() || '',
        title: providedTitle || untitledWord,
        // Blank with its language removes the second title the file was delivered with.
        ...(secondTitle || (secondTitle === '' && secondTitleLang)
          ? {
              titleSecondary: secondTitle,
              ...(secondTitleLang ? { titleSecondaryLang: secondTitleLang } : {}),
            }
          : {}),
        creator: providedCreator ?? (batchArtistName || null),
        year: provided?.year ?? null,
        medium: renderedMedium || null,
        media: resolvedMedia,
        mediumParts: resolvedParts,
        artworkType: resolvedTypes[0] ?? null,
        artworkTypes: resolvedTypes,
        heightCm: artworkHeight,
        widthCm: artworkWidth,
        // Depth is never stripped by artwork type: with depth `40 × 30 × 120 cm`, without `40 × 30 cm`.
        depthCm: artworkDepth,
        dimensionsRaw:
          provided?.dimensionsRaw ??
          formatWorkDimensions(artworkHeight, artworkWidth, artworkDepth),
        copyright: provided?.copyright ?? (batchDefaultCopyright || null),
      };
      if (requiredFields.has('title') && !provided?.title?.trim()) {
        derivedTitleCards.push(card.baseName);
      }
      if (requiredFields.has('dimensions') && (artwork.heightCm == null || artwork.widthCm == null)) {
        trackSetAdd(missingDimensionTitles, addedDimTitles, artwork.title);
      }
      if (requiredFields.has('year') && !artwork.year?.trim()) {
        trackSetAdd(missingYearTitles, addedYearTitles, artwork.title);
      }
      if (requiredFields.has('medium') && resolveEntryMedia(artwork).length === 0) {
        trackSetAdd(missingMediumTitles, addedMediumTitles, artwork.title);
      }
      if (requiredFields.has('artwork_type') && resolveEntryTypes(artwork).length === 0) {
        trackSetAdd(missingTypeTitles, addedTypeTitles, artwork.title);
      }
      if (requiredFields.has('photographer') && !itemPhotographer) {
        missingPhotographerCards.push(card.baseName);
      }
      if (requiredFields.has('credit') && !itemCredit) {
        missingCreditCards.push(card.baseName);
      }
      const workYear = artwork.year || fallbackYear;
      const parentDir =
        effectiveBranch === 'exhibition' &&
        (exCtx || itemEventTitle || itemVenue) &&
        request.settings?.folderStructurePreset === 'exhibition_grouped'
          ? path.join(
              targetRoot,
              exCtx?.year || fallbackYear || workYear,
              buildExhibitionFolderName({
                year: exCtx?.year || fallbackYear || workYear,
                venue: itemVenue || 'Venue',
                showTitle: itemEventTitle || 'Exhibition',
              }),
              'artworks',
            )
          : path.join(targetRoot, workYear);

      let untitled: UntitledNaming | undefined;
      if (isUntitled) {
        // Asked before a number is taken: the next free one would archive the same work twice.
        if (await isAtPlannedTargets(card)) {
          skippedIdempotentCount += 1;
          idempotentCardIds.push(card.cardId);
          continue;
        }
        const shotDates = card.files
          .map((f) => f.capturedAtIso ?? null)
          .filter((d): d is string => Boolean(d))
          .sort();
        const untitledDateIso = shotDates[0] ?? planDateIso;
        const seq = allocateUntitledSeq(
          namesIn(parentDir),
          untitledWord,
          untitledDateIso,
          untitledReserved,
        );
        if (!untitledReserved.has(seq)) {
          untitledReserved.add(seq);
          cardUntitledSeq = seq;
        }
        untitled = { word: untitledWord, dateIso: untitledDateIso, seq };
      }

      const folderName = buildArtworkFolderName({
        year: workYear,
        title: providedTitle,
        heightCm: artwork.heightCm,
        widthCm: artwork.widthCm,
        depthCm: artwork.depthCm,
        untitled,
      });
      const targetDir = path.join(parentDir, folderName);
      const variant = decision.shotVariant || 'wall';

      // S5B-06: resolve the work's identity first and refuse a folder another work owns. Untitled
      // works are named by date + counter, not by a shared title, so that path stays on its own
      // allocation rule (D-104) instead of the title-key gate.
      const resolvedArtwork = resolveArtworkIdentity(artwork, workYear);
      if (!isUntitled) {
        assertNoCommittedNameCollision(
          providedTitle,
          artwork.year ?? null,
          resolvedArtwork.invNo,
        );
        assertFolderBelongsToThisWork(
          targetDir,
          providedTitle,
          artwork.year ?? null,
          resolvedArtwork.invNo,
        );
      }

      const artworkPaths = await reserveStackPaths(
        targetDir,
        card,
        (ext, seq, tier) =>
          buildArtworkFilename({
            year: workYear,
            title: providedTitle,
            untitled,
            heightCm: artwork.heightCm,
            widthCm: artwork.widthCm,
            depthCm: artwork.depthCm,
            variant,
            imageVariant: itemVariant,
            sequence: seq,
            extension: ext,
            tier,
            template: request.settings?.artworkFilenameTemplate || undefined,
          }),
        false,
        'artwork',
      );
      if (artworkPaths.pairs.length === 0) {
        // Camera originals only: nothing to archive until the shot has an edited image (docs/59, D-94).
        warnings.push(`${card.baseName}: only camera originals, nothing to add to the vault`);
        continue;
      }
      const { pairs, alreadyIngested, generatedWebTarget } = artworkPaths;

      claimFolderForCard(card, targetDir, providedTitle, resolvedArtwork.invNo);

      if (alreadyIngested) {
        skippedIdempotentCount += 1;
        idempotentCardIds.push(card.cardId);
        continue;
      }

      registerArtworkCandidate(resolvedArtwork);
      const eventYearVal = decision.eventYear?.trim() || exCtx?.year || fallbackYear;
      const rawArtworkCopyright = isDefaultUserDisplayName(artwork.copyright)
        ? ''
        : (artwork.copyright ?? '');
      const rawBatchCopyright = isDefaultUserDisplayName(batchDefaultCopyright)
        ? ''
        : batchDefaultCopyright;
      const copyrightArtistName = resolveCreditArtistName({
        artistName: batchArtistName,
        displayName: artwork.creator,
      });

      const metadata: DualLayerMetadata = {
        assetType: 'artwork',
        shotVariant: variant,
        ...itemImageVariant,
        ...itemShotNote,
        artworks: [resolvedArtwork],
        eventTitle: itemEventTitle,
        eventId: itemEventTitle ? eventIdFor(itemEventTitle, eventYearVal, itemVenue) : null,
        eventYear: itemEventTitle ? itemEventYear : null,
        ...(itemEventTitle && itemOpeningDate ? { openingDate: itemOpeningDate } : {}),
        ...(itemEventTitle && itemClosingDate ? { closingDate: itemClosingDate } : {}),
        eventKind: itemEventKind,
        showKind: itemShowKind,
        ...(itemEventParticipants && itemEventParticipants.length > 0
          ? { eventParticipants: itemEventParticipants }
          : {}),
        venue: itemVenue,
        city: itemCity,
        country: itemCountry,
        countryCode: itemCountryCode,
        curator: itemCurators,
        ...itemTextPeople,
        photographer: itemPhotographer,
        credit: itemCredit,
        copyright:
          (itemCopyright ?? resolveCopyrightTemplate(rawArtworkCopyright || rawBatchCopyright, {
            artistName: copyrightArtistName,
            artworkYear: artwork.year,
            eventYear: itemOpeningDate,
            exifYear: captureYear,
          })).trim() || null,
        destinations: decision.destinations ?? [],
        autoGeneratedJpeg: false,
        captionExtra: decision.captionExtra?.trim() || null,
        documentId: null,
        instanceId: null,
      };

      planFileOperations(card, pairs, metadata, keepEmbedded);

      planMissingDerivativeIfNeeded(card, pairs, generatedWebTarget, metadata, keepEmbedded);
      assertValidCardDestinations();
      plannedCardIds.push(card.cardId);
    } else if (decision.classification === 'view') {
      const showYear = decision.eventYear?.trim() || exCtx?.year || fallbackYear;
      const showTitle =
        (decision.eventName !== undefined ? decision.eventName.trim() : batchEventName) ||
        'Exhibition';
      const venue =
        (decision.venue !== undefined ? decision.venue.trim() : batchVenue) || 'Venue';
      const folderName = buildExhibitionFolderName({
        year: showYear,
        venue,
        showTitle,
      });
      const targetDir = path.join(targetRoot, showYear, folderName);
      const viewKind = decision.viewKind || 'install';

      const viewPaths = await reserveStackPaths(
        targetDir,
        card,
        (ext, seq, tier) =>
          buildExhibitionFilename({
            year: showYear,
            showTitle,
            viewKind,
            sequence: seq ?? 1,
            tier,
            extension: ext,
            template: request.settings?.exhibitionFilenameTemplate || undefined,
          }),
        true,
      );
      if (viewPaths.pairs.length === 0) {
        warnings.push(`${card.baseName}: only camera originals, nothing to add to the vault`);
        continue;
      }
      const { pairs, alreadyIngested, generatedWebTarget } = viewPaths;

      if (alreadyIngested) {
        skippedIdempotentCount += 1;
        idempotentCardIds.push(card.cardId);
        continue;
      }

      // Dated works first, so an undated one joins the dated work with its title and not the reverse.
      const namedWorks = decision.visibleArtworks ?? [];
      const resolvedWorks = new Map<ArtworkObjectEntry, ArtworkObjectEntry>();
      for (const work of [...namedWorks].sort((a, b) => Number(!a.year) - Number(!b.year))) {
        resolvedWorks.set(work, resolveOrRegisterArtwork(work, work.year || showYear));
      }
      const visibleByInvNo = new Map<string, ArtworkObjectEntry>();
      for (const work of namedWorks) {
        const resolved = resolvedWorks.get(work);
        if (resolved && !visibleByInvNo.has(resolved.invNo)) {
          visibleByInvNo.set(resolved.invNo, resolved);
        }
      }

      const metadata: DualLayerMetadata = {
        assetType: 'view',
        shotVariant: viewKind,
        ...itemImageVariant,
        ...itemShotNote,
        artworks: [...visibleByInvNo.values()],
        eventTitle: showTitle,
        eventId: eventIdFor(showTitle, showYear, venue),
        eventYear: itemEventYear,
        ...(itemOpeningDate ? { openingDate: itemOpeningDate } : {}),
        ...(itemClosingDate ? { closingDate: itemClosingDate } : {}),
        eventKind: decision.eventKind !== undefined ? decision.eventKind : batchEventKind,
        showKind: itemShowKind,
        ...(itemEventParticipants && itemEventParticipants.length > 0
          ? { eventParticipants: itemEventParticipants }
          : {}),
        venue,
        city: (decision.city !== undefined ? decision.city.trim() : batchCity) || null,
        country: (decision.country !== undefined ? decision.country.trim() : batchCountry) || null,
        countryCode:
          (decision.countryCode !== undefined
            ? decision.countryCode?.trim() || ''
            : batchCountryCode) || null,
        curator: personListOrNull(decision.curator ?? batchCurators),
        ...itemTextPeople,
        photographer: itemPhotographer,
        credit: itemCredit,
        copyright:
          (itemCopyright ?? resolveCopyrightTemplate(
            isDefaultUserDisplayName(batchDefaultCopyright) ? '' : batchDefaultCopyright,
            {
              artistName: batchArtistName,
              artworkYear: null,
              eventYear: itemOpeningDate || itemEventYear,
              exifYear: captureYear,
            },
          )).trim() || null,
        destinations: decision.destinations ?? [],
        autoGeneratedJpeg: false,
        captionExtra: decision.captionExtra?.trim() || null,
        documentId: null,
        instanceId: null,
      };

      planFileOperations(card, pairs, metadata, keepEmbedded);

      planMissingDerivativeIfNeeded(card, pairs, generatedWebTarget, metadata, keepEmbedded);
      assertValidCardDestinations();
      plannedCardIds.push(card.cardId);
    } else if (decision.classification === 'other') {
      const inEvent = effectiveBranch === 'exhibition';
      const year = (inEvent && exCtx?.year) || fallbackYear;
      // The same folder the event's views go to, with the same stand-ins when it is not named yet.
      const showTitle = inEvent ? itemEventTitle || 'Exhibition' : null;
      const parentDir =
        showTitle === null
          ? path.join(targetRoot, year)
          : path.join(
              targetRoot,
              year,
              buildExhibitionFolderName({ year, venue: itemVenue || 'Venue', showTitle }),
            );
      const eventYearVal = decision.eventYear?.trim() || year;

      const { pairs, alreadyIngested, generatedWebTarget } = await reserveStackPaths(
        path.join(parentDir, OTHER_FOLDER),
        card,
        (ext, seq, tier) =>
          buildOtherFilename({ year, showTitle, sequence: seq ?? 1, extension: ext, tier }),
        true,
      );
      if (pairs.length === 0) {
        warnings.push(`${card.baseName}: only camera originals, nothing to add to the vault`);
        continue;
      }
      if (alreadyIngested) {
        skippedIdempotentCount += 1;
        idempotentCardIds.push(card.cardId);
        continue;
      }

      const metadata: DualLayerMetadata = {
        assetType: 'other',
        shotVariant: null,
        ...itemShotNote,
        artworks: [],
        eventTitle: itemEventTitle,
        eventId: itemEventTitle ? eventIdFor(itemEventTitle, eventYearVal, itemVenue) : null,
        eventYear: itemEventTitle ? itemEventYear : null,
        ...(itemEventTitle && itemOpeningDate ? { openingDate: itemOpeningDate } : {}),
        ...(itemEventTitle && itemClosingDate ? { closingDate: itemClosingDate } : {}),
        eventKind: itemEventKind,
        showKind: itemShowKind,
        ...(itemEventParticipants && itemEventParticipants.length > 0
          ? { eventParticipants: itemEventParticipants }
          : {}),
        venue: itemVenue,
        city: itemCity,
        country: itemCountry,
        countryCode: itemCountryCode,
        curator: itemCurators,
        ...itemTextPeople,
        photographer: itemPhotographer,
        credit: itemCredit,
        copyright:
          (itemCopyright ?? resolveCopyrightTemplate(
            isDefaultUserDisplayName(batchDefaultCopyright) ? '' : batchDefaultCopyright,
            {
              artistName: batchArtistName,
              artworkYear: null,
              eventYear: itemOpeningDate || (itemEventTitle ? knownEventYear : null),
              exifYear: captureYear,
            },
          )).trim() || null,
        destinations: decision.destinations ?? [],
        autoGeneratedJpeg: false,
        captionExtra: decision.captionExtra?.trim() || null,
        documentId: null,
        instanceId: null,
      };

      planFileOperations(card, pairs, metadata, keepEmbedded);

      planMissingDerivativeIfNeeded(card, pairs, generatedWebTarget, metadata, keepEmbedded);
      assertValidCardDestinations();
      plannedCardIds.push(card.cardId);
    }
    } catch (err) {
      for (const key of cardReserved) {
        reservedLowerPaths.delete(key);
      }
      for (const key of currentCardClaimKeys ?? []) {
        folderClaims.delete(key);
      }
      operations.length = opsLenBefore;
      missingJpegTargets.length = missingJpegLenBefore;
      for (let i = knownCandidatesLenBefore; i < knownCandidates.length; i += 1) {
        knownInvSet.delete(knownCandidates[i].invNo);
      }
      knownCandidates.length = knownCandidatesLenBefore;
      if (cardUntitledSeq !== null) {
        untitledReserved.delete(cardUntitledSeq);
      }
      warnings.length = warningsLenBefore;
      missingPhotographerCards.length = missingPhotogLenBefore;
      missingCreditCards.length = missingCreditLenBefore;
      derivedTitleCards.length = derivedTitleLenBefore;
      for (const title of addedDimTitles) missingDimensionTitles.delete(title);
      for (const title of addedYearTitles) missingYearTitles.delete(title);
      for (const title of addedMediumTitles) missingMediumTitles.delete(title);
      for (const title of addedTypeTitles) missingTypeTitles.delete(title);
      failedCards.push({
        cardId: card.cardId,
        baseName: card.baseName,
        reason: err instanceof Error ? err.message : String(err),
        ...(err instanceof NameKeyCollisionError ? { code: err.code } : {}),
      });
    } finally {
      currentCardReserved = null;
      currentCardClaimKeys = null;
    }
  }

  // Long-form texts & incoming text documents -> YYYY/YY_<venue>_<show>/texts/
  const exTextBody = bd?.exhibitionText ?? exCtx?.exhibitionText;
  const pressReleaseBody = bd?.pressRelease ?? exCtx?.pressRelease;
  const pressReleaseAuthor = bd?.pressReleaseAuthor ?? exCtx?.pressReleaseAuthor;
  const textFormat = bd?.textFormat ?? exCtx?.textFormat;
  const hasExhibitionItems =
    request.branch === 'exhibition' ||
    (request.branch === 'mixed' &&
      (Boolean(exTextBody?.trim()) ||
        Boolean(pressReleaseBody?.trim()) ||
        request.items.some((it) => it.cardBranch === 'exhibition' || it.classification === 'view')));

  const allAttemptedCardsFailed =
    failedCards.length > 0 && plannedCardIds.length === 0 && idempotentCardIds.length === 0;

  if (!allAttemptedCardsFailed && hasExhibitionItems && (exCtx || bd)) {
    const exYear = exCtx?.year || fallbackYear;
    const exShowTitle = batchEventName || 'Exhibition';
    const exVenue = batchVenue || 'Venue';
    const folderName = buildExhibitionFolderName({
      year: exYear,
      venue: exVenue,
      showTitle: exShowTitle,
    });
    const textsDir = path.join(targetRoot, exYear, folderName, 'texts');
    const ext = textFormat === 'txt' ? 'txt' : 'md';

    if (exTextBody && exTextBody.trim().length > 0) {
      const targetPath = path.join(textsDir, `exhibition-text.${ext}`);
      const textContent = formatExhibitionTextDocument({
        heading: 'Exhibition Text',
        showTitle: exShowTitle,
        venue: exVenue,
        year: knownEventYear,
        openingDate: batchOpeningDate,
        closingDate: batchClosingDate,
        author: batchExhibitionTextAuthor?.join('; '),
        body: exTextBody,
        isMarkdown: ext === 'md',
      });
      await assertFilesLocal(platform, [targetPath]);
      const alreadySameText =
        fs.existsSync(targetPath) && fs.readFileSync(targetPath, 'utf8') === textContent;
      if (!alreadySameText) {
        operations.push({
          opId: crypto.randomUUID(),
          action: 'write_text',
          sourcePath: null,
          targetPath,
          relativeTargetNfc: toNfc(path.relative(targetRoot, targetPath).replace(/\\/g, '/')),
          imageRole: 'other',
          textContent,
        });
      }
    }

    if (pressReleaseBody && pressReleaseBody.trim().length > 0) {
      const targetPath = path.join(textsDir, `press-release.${ext}`);
      const textContent = formatExhibitionTextDocument({
        heading: 'Press Release',
        showTitle: exShowTitle,
        venue: exVenue,
        year: knownEventYear,
        openingDate: batchOpeningDate,
        closingDate: batchClosingDate,
        author: pressReleaseAuthor,
        body: pressReleaseBody,
        isMarkdown: ext === 'md',
      });
      await assertFilesLocal(platform, [targetPath]);
      const alreadySameText =
        fs.existsSync(targetPath) && fs.readFileSync(targetPath, 'utf8') === textContent;
      if (!alreadySameText) {
        operations.push({
          opId: crypto.randomUUID(),
          action: 'write_text',
          sourcePath: null,
          targetPath,
          relativeTargetNfc: toNfc(path.relative(targetRoot, targetPath).replace(/\\/g, '/')),
          imageRole: 'other',
          textContent,
        });
      }
    }

    // Also route any existing accompanying text files (.txt, .md, .docx, .pdf, .rtf) from inputFolder into texts/
    const ACCOMPANYING_EXTS = new Set(['.txt', '.md', '.docx', '.pdf', '.rtf']);
    const collectIncomingTexts = (dir: string): string[] => {
      const found: string[] = [];
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return found;
      }
      for (const entry of entries) {
        if (shouldIgnoreFsEntry(entry.name) || entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          found.push(...collectIncomingTexts(full));
        } else if (entry.isFile() && ACCOMPANYING_EXTS.has(path.extname(entry.name).toLowerCase())) {
          found.push(full);
        }
      }
      return found;
    };

    for (const srcTextPath of collectIncomingTexts(path.resolve(request.inputFolder))) {
      const nfcName = toNfc(path.basename(srcTextPath));
      const extName = path.extname(nfcName).toLowerCase();
      const stem = nfcName.slice(0, nfcName.length - extName.length);
      let candidate = path.join(textsDir, `${stem}${extName}`);
      await assertFilesLocal(platform, [srcTextPath]);
      const srcHash = await hashFileStream(srcTextPath);
      let suffix = 1;
      let alreadySame = false;
      while (isOccupied(candidate)) {
        const onDisk = !isReservedInPlan(candidate) && fs.existsSync(candidate);
        if (onDisk) await assertFilesLocal(platform, [candidate]);
        if (onDisk && (await hashFileStream(candidate)) === srcHash) {
          reservedLowerPaths.add(toNfc(candidate).toLowerCase());
          alreadySame = true;
          break;
        }
        candidate = path.join(textsDir, `${stem}_${String(suffix++).padStart(2, '0')}${extName}`);
      }
      if (alreadySame) continue;
      reservedLowerPaths.add(toNfc(candidate).toLowerCase());
      operations.push({
        opId: crypto.randomUUID(),
        action: 'copy_readonly',
        sourcePath: srcTextPath,
        targetPath: candidate,
        relativeTargetNfc: toNfc(path.relative(targetRoot, candidate).replace(/\\/g, '/')),
        imageRole: 'other',
      });
    }
  }

  if (missingDimensionTitles.size > 0) {
    const sample = [...missingDimensionTitles].slice(0, 3).join(', ');
    warnings.push(
      `Artworks without dimensions, so their folder names leave them out: ${missingDimensionTitles.size} (${sample})`,
    );
  }
  if (derivedTitleCards.length > 0) {
    warnings.push(
      `Shots without an artwork title, so the title was taken from the file name: ${derivedTitleCards.length}`,
    );
  }
  if (missingYearTitles.size > 0) {
    const sample = [...missingYearTitles].slice(0, 3).join(', ');
    warnings.push(`Artworks without a year: ${missingYearTitles.size} (${sample})`);
  }
  if (missingMediumTitles.size > 0) {
    const sample = [...missingMediumTitles].slice(0, 3).join(', ');
    warnings.push(`Artworks without a medium: ${missingMediumTitles.size} (${sample})`);
  }
  if (missingTypeTitles.size > 0) {
    const sample = [...missingTypeTitles].slice(0, 3).join(', ');
    warnings.push(`Artworks without a type: ${missingTypeTitles.size} (${sample})`);
  }
  if (missingPhotographerCards.length > 0) {
    warnings.push(`Shots without a photographer: ${missingPhotographerCards.length}`);
  }
  if (missingCreditCards.length > 0) {
    warnings.push(`Shots without a photo credit: ${missingCreditCards.length}`);
  }

  const validation = validateDestinationPaths(
    operations.map((o) => o.targetPath),
    { rootDir: targetRoot },
  );

  return {
    branch: request.branch,
    inputFolder: request.inputFolder,
    targetArchiveRoot: targetRoot,
    ...(request.sessionId ? { sessionId: request.sessionId } : {}),
    operations,
    excludedCount,
    skippedIdempotentCount,
    missingJpegTargets,
    warnings,
    validation,
    jpegLongEdge,
    enableTpdfDither: request.settings?.enableTpdfDither ?? false,
    plannedCardIds,
    idempotentCardIds,
    failedCards,
  };
}

export interface ExecuteIngestContext {
  platform: PlatformAdapter;
  exiftool: ExifToolEngine;
  stagingRootDir: string;
  txEngine?: WalTransactionEngine;
  /** Per-operation progress while the plan's files are staged and verified. */
  onProgress?: (done: number, total: number) => void;
}

async function assertReadableSourceFile(
  sourcePath: string,
  verifyImageRaster: boolean,
): Promise<void> {
  const fileName = path.basename(sourcePath);
  try {
    await fs.promises.access(sourcePath, fs.constants.R_OK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const reason =
      code === 'ENOENT'
        ? 'file not found'
        : code === 'EACCES' || code === 'EPERM'
          ? 'permission denied'
          : err instanceof Error
            ? err.message
            : 'file is unreadable';
    throw new Error(`Cannot read ${fileName}: ${reason}`, { cause: err });
  }
  if (!verifyImageRaster) return;
  try {
    const meta = await sharp(sourcePath, { failOn: 'none', sequentialRead: true }).metadata();
    if (!meta.width || !meta.height) {
      throw new Error('image has no valid dimensions');
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'unreadable or corrupt image';
    throw new Error(`Cannot read ${fileName}: ${reason}`, { cause: err });
  }
}

/**
 * Executes a validated IngestPlan via isolated local staging + double validation + coordinated move.
 * NEVER modifies or deletes any file inside the source/input folder.
 */
export async function executeIngestPlan(
  plan: IngestPlan,
  ctx: ExecuteIngestContext,
): Promise<IngestExecutionResult> {
  if (!plan.validation.valid) {
    throw new Error(`Invalid ingest plan:\n${plan.validation.errors.join('\n')}`);
  }

  if (plan.operations.length === 0) {
    return {
      filesWritten: 0,
      textsWritten: 0,
      excludedCount: plan.excludedCount,
      targetArchiveRoot: plan.targetArchiveRoot,
      committedCardIds: [],
      failedCards: [],
    };
  }

  const stagingDir = path.join(ctx.stagingRootDir, `ingest-${crypto.randomUUID()}`);
  await fs.promises.mkdir(stagingDir, { recursive: true });

  const stagedOps: Array<{ op: IngestOperation; stagedPath: string }> = [];
  const stagedByTarget = new Map<string, string>();
  const preservedByTarget = new Map<string, string>();
  for (const op of plan.operations) {
    if (op.metadata?.preservedFileName) {
      preservedByTarget.set(op.targetPath, op.metadata.preservedFileName);
    }
  }
  const readOnlyMasterBaseByCardId = new Map<string, string>();
  for (const op of plan.operations) {
    if (op.cardId && op.imageRole === 'master' && isReadOnlyMasterExtension(path.extname(op.targetPath))) {
      readOnlyMasterBaseByCardId.set(op.cardId, toNfc(path.basename(op.targetPath)));
    }
  }
  const failedCards: PlanCardFailure[] = [];
  const stagedCardIds: string[] = [];

  const stageSingleOperation = async (op: IngestOperation, stagedPath: string): Promise<void> => {
    if (op.action === 'embed_and_copy') {
      if (!op.sourcePath || !op.metadata) {
        throw new Error(`Missing source or metadata for op ${op.opId}`);
      }
      await assertFilesLocal(ctx.platform, [op.sourcePath]);
      await assertReadableSourceFile(
        op.sourcePath,
        path.extname(op.sourcePath).toLowerCase() !== '.dng',
      );
      const keywordPatch =
        op.metadata.keywords && op.metadata.keywords.length > 0
          ? { add: op.metadata.keywords }
          : undefined;
      let effectiveMeta = op.metadata;
      let existingRawTags: Record<string, unknown> | undefined;
      if (effectiveMeta.provenance) {
        existingRawTags = await ctx.exiftool.readRawTags(op.sourcePath).catch(() => ({}));
        if (!effectiveMeta.provenance.masterImageDataSha256) {
          const imgHash = await imageDataHash(op.sourcePath).catch(() => null);
          effectiveMeta = {
            ...effectiveMeta,
            provenance: {
              ...effectiveMeta.provenance,
              masterImageDataSha256: imgHash,
            },
          };
        }
      }
      const writePlan = buildDualLayerWritePlan(effectiveMeta, {
        keywordPatch,
        existingRawTags,
        keepEmbedded: op.keepEmbedded,
        clearExifRights: true,
      });
      const roMasterName =
        op.imageRole === 'web' && op.cardId ? readOnlyMasterBaseByCardId.get(op.cardId) : undefined;
      const writeArgs = roMasterName
        ? [...writePlan.args, `-XMP-xmpMM:DerivedFromFilePath=${roMasterName}`]
        : writePlan.args;
      await ctx.exiftool.writeMetadataToStaging(
        op.sourcePath,
        stagedPath,
        writeArgs,
        writePlan.jsonPayload,
      );

      const verified = await verifyStagedMetadataFile({
        stagedPath,
        originalPath: op.sourcePath,
        exiftool: ctx.exiftool,
        stampIptcDigest: true,
        expectedTeka: extractExpectedTekaFromWritePlan(
          writePlan.jsonPayload,
          writePlan.args,
        ),
      });
      if (!verified.rawTags['XMP-xmpMM:InstanceID']) {
        throw new Error(`Staged XMP verification failed for ${op.relativeTargetNfc}`);
      }
    } else if (op.action === 'generate_jpeg') {
      const masterStagedPath = op.sourcePath ? stagedByTarget.get(op.sourcePath) : null;
      if (!masterStagedPath) {
        throw new Error(`Missing staged Master for JPEG generation: ${op.relativeTargetNfc}`);
      }
      const incomingPreservedName =
        op.metadata?.preservedFileName ??
        (op.sourcePath ? preservedByTarget.get(op.sourcePath) : undefined) ??
        toNfc(path.basename(op.targetPath));
      await convertMasterToJpeg({
        masterPath: masterStagedPath,
        outputJpegPath: stagedPath,
        maxLongEdge: plan.jpegLongEdge ?? 2400,
        quality: 90,
        enableTpdfDither: plan.enableTpdfDither ?? false,
        overwriteExistingJpeg: true,
        preservedFileName: incomingPreservedName,
        derivedFromFilePath: op.sourcePath ? toNfc(path.basename(op.sourcePath)) : undefined,
        exiftool: ctx.exiftool,
        stagingRootDir: ctx.stagingRootDir,
      });
      if (op.metadata && metadataWriteStrategy(path.extname(masterStagedPath)) !== 'embedded') {
        const preEmbedPath = `${stagedPath}.pre-xmp.jpg`;
        await fs.promises.rename(stagedPath, preEmbedPath);
        const writePlan = buildDualLayerWritePlan(op.metadata, {
          keepEmbedded: op.keepEmbedded,
          clearExifRights: true,
        });
        await ctx.exiftool.writeMetadataToStaging(
          preEmbedPath,
          stagedPath,
          writePlan.args,
          writePlan.jsonPayload,
        );
        await fs.promises.rm(preEmbedPath, { force: true }).catch(() => undefined);
      }
      const imgMeta = await sharp(stagedPath, { failOn: 'none' }).metadata();
      if (!imgMeta.width || !imgMeta.height) {
        throw new Error(`Staged JPEG verification failed for ${op.relativeTargetNfc}`);
      }
    } else if (op.action === 'copy_readonly') {
      if (!op.sourcePath) throw new Error(`Missing source path for file copy ${op.opId}`);
      await assertFilesLocal(ctx.platform, [op.sourcePath]);
      await assertReadableSourceFile(
        op.sourcePath,
        op.imageRole === 'master' || op.imageRole === 'web',
      );
      await fs.promises.copyFile(op.sourcePath, stagedPath);
    } else if (op.action === 'write_text') {
      await fs.promises.writeFile(stagedPath, op.textContent ?? '', 'utf8');
    }
  };

  try {
    // Phase 1: Produce each card cleanly inside isolated local staging & double-validate.
    // A failure on one card rolls back only that card's staged files and lets valid cards commit.
    const cardUnitOrder: string[] = [];
    const cardOpsById = new Map<string, IngestOperation[]>();
    const nonCardOps: IngestOperation[] = [];
    for (const op of plan.operations) {
      if (op.cardId) {
        let group = cardOpsById.get(op.cardId);
        if (!group) {
          group = [];
          cardOpsById.set(op.cardId, group);
          cardUnitOrder.push(op.cardId);
        }
        group.push(op);
      } else {
        nonCardOps.push(op);
      }
    }

    const totalOps = plan.operations.length;
    let completedOps = 0;

    for (const cardId of cardUnitOrder) {
      const cardOps = cardOpsById.get(cardId) ?? [];
      if (cardOps.length === 0) continue;

      const cardStagedOps: Array<{ op: IngestOperation; stagedPath: string }> = [];
      const cardStagedTargets: string[] = [];
      const cardStagedPaths: string[] = [];
      let activeOp: IngestOperation = cardOps[0];
      let activeStagedPath: string | null = null;
      let stagedInCard = 0;

      try {
        for (const op of cardOps) {
          activeOp = op;
          const stagedPath = path.join(stagingDir, `${op.opId}${path.extname(op.targetPath)}`);
          activeStagedPath = stagedPath;
          await stageSingleOperation(op, stagedPath);
          stagedByTarget.set(op.targetPath, stagedPath);
          cardStagedTargets.push(op.targetPath);
          cardStagedPaths.push(stagedPath);
          cardStagedOps.push({ op, stagedPath });
          stagedInCard += 1;
          completedOps += 1;
          ctx.onProgress?.(completedOps, totalOps);
        }
        stagedOps.push(...cardStagedOps);
        stagedCardIds.push(cardId);
      } catch (err) {
        for (const target of cardStagedTargets) {
          stagedByTarget.delete(target);
        }
        const toRemove = new Set(cardStagedPaths);
        if (activeStagedPath) {
          toRemove.add(activeStagedPath);
          toRemove.add(`${activeStagedPath}.pre-xmp.jpg`);
        }
        for (const p of toRemove) {
          await fs.promises.rm(p, { force: true }).catch(() => undefined);
        }
        const baseName =
          cardOps.find((o) => o.cardBaseName)?.cardBaseName ??
          path.basename(activeOp.sourcePath ?? activeOp.targetPath);
        failedCards.push({
          cardId,
          baseName,
          reason: err instanceof Error ? err.message : String(err),
        });
        const skipped = cardOps.length - stagedInCard;
        if (skipped > 0) {
          completedOps += skipped;
          ctx.onProgress?.(completedOps, totalOps);
        }
      }
    }

    const allCardsFailedStaging =
      cardUnitOrder.length > 0 &&
      stagedCardIds.length === 0 &&
      (plan.idempotentCardIds?.length ?? 0) === 0;
    if (!allCardsFailedStaging) {
      for (const op of nonCardOps) {
        const stagedPath = path.join(stagingDir, `${op.opId}${path.extname(op.targetPath)}`);
        await stageSingleOperation(op, stagedPath);
        stagedByTarget.set(op.targetPath, stagedPath);
        stagedOps.push({ op, stagedPath });
        completedOps += 1;
        ctx.onProgress?.(completedOps, totalOps);
      }
    } else if (nonCardOps.length > 0) {
      completedOps += nonCardOps.length;
      ctx.onProgress?.(completedOps, totalOps);
    }

    if (stagedOps.length === 0) {
      return {
        filesWritten: 0,
        textsWritten: 0,
        excludedCount: plan.excludedCount,
        targetArchiveRoot: plan.targetArchiveRoot,
        committedCardIds: [],
        failedCards,
      };
    }

    // Phase 2: Commit staged files into target archive via WAL transaction engine (when available)
    // or platform adapter directly (EXDEV / NSFileCoordinator safe)
    let filesWritten = 0;
    let textsWritten = 0;

    if (ctx.txEngine && stagedOps.length > 0) {
      const txOps: TxOpInput[] = stagedOps.map(({ op, stagedPath }) => ({
        opType: 'commit_staged',
        sourcePath: op.sourcePath ?? stagedPath,
        targetPath: op.targetPath,
        stagingPath: stagedPath,
      }));
      await ctx.txEngine.execute('ingest', txOps);
      for (const { op } of stagedOps) {
        if (op.action === 'write_text') textsWritten += 1;
        else filesWritten += 1;
      }
    } else {
      for (const { op, stagedPath } of stagedOps) {
        await fs.promises.mkdir(path.dirname(op.targetPath), { recursive: true });
        // R-09: the commit is create-if-absent, never an overwrite. link() is the atomic version;
        // EXDEV (staging on a different filesystem than the vault) falls back to move-after-check.
        let targetExisted = false;
        try {
          await fs.promises.link(stagedPath, op.targetPath);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === 'EEXIST') targetExisted = true;
          else if (code === 'EXDEV') {
            if (fs.existsSync(op.targetPath)) targetExisted = true;
            else await ctx.platform.coordinatedMove(stagedPath, op.targetPath);
          } else throw err;
        }
        if (targetExisted) {
          throw new Error(`Refusing to commit over an existing file: ${op.targetPath}`);
        }
        if (op.action === 'write_text') textsWritten += 1;
        else filesWritten += 1;
      }
    }

    return {
      filesWritten,
      textsWritten,
      excludedCount: plan.excludedCount,
      targetArchiveRoot: plan.targetArchiveRoot,
      committedCardIds: stagedCardIds,
      failedCards,
    };
  } finally {
    // An interrupted commit is resumed from these files; recovery removes them once it is settled.
    if (!ctx.txEngine?.isStagingInUse(stagingDir)) {
      await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/**
 * Derives a work title from a photographer's filename, e.g.
 * `2026_09_22 Repassaga ABC1595` -> `Repassaga ABC1595`. Keeps diacritics and original casing.
 */
export function deriveArtworkTitleFromBaseName(baseName: string): string {
  const withoutDate = baseName
    .replace(/^\d{4}[-_.]\d{2}[-_.]\d{2}[\s_-]+/, '')
    .replace(/[_.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return withoutDate || baseName.trim() || 'Untitled';
}
