/**
 * Gathers the open vault's catalogue for `buildPortfolioSnapshot`. Shared by Portfolio and the
 * website kit; imports nothing from `electron`, so it can run headlessly.
 */
import fs from 'node:fs';
import type { ArchiveService } from '../../core/archive-service';
import { isConflictCopy } from '../../core/identity/conflict-copy';
import { runWithRasterFallback } from '../../core/imaging/decode';
import {
  extractShotIdentityTokens,
  normalizePdqHex,
  resolveShotIds,
} from '../../core/portfolio/ids';
import type { BuildPortfolioSnapshotInput } from '../../core/portfolio/snapshot';
import { listVersionIds, loadMaster, loadVersion } from '../../core/portfolio/store';
import type {
  ProjectId,
  ShotId,
  ShotIdentityRef,
  VersionId,
  WorkId,
} from '../../core/portfolio/types';
import { readArtistInfo } from '../../core/profile/artist-info';
import { computePdq, formatAssetPdq } from '../../core/provenance/pdq';
import { loadShotPresentation } from '../../core/vault/presentation';
import { toPublicArtistInfo, type PublicArtistInfo } from '../../shared/artist-info';
import type { FileRecord, ImageStack } from '../../shared/types';
import { buildStackIdentityFiles } from './images';

/** The only file names whose text may be published. Everything else stays private. */
const DESCRIPTION_FILE_RE = /^(opis|description)\.(txt|md)$/i;
const FRONT_MATTER_RE = /^---\r?\n[\s\S]*?\r?\n---\r?\n*/;

/** Folder -> ids of the works or projects that live there. */
function addOwner(owners: Map<string, Set<string>>, folder: string, id: string): void {
  const ids = owners.get(folder);
  if (ids) ids.add(id);
  else owners.set(folder, new Set([id]));
}

/** Text of `opis`/`description` directly inside `folder`; subfolders are never read. */
async function readFolderDescription(
  archiveService: ArchiveService,
  files: readonly FileRecord[],
  folder: string,
): Promise<string | null> {
  const candidates = files
    .filter(
      (f) => f.parentDirNfc === folder && !f.isDataless && DESCRIPTION_FILE_RE.test(f.fileNameNfc),
    )
    .sort((a, b) => a.fileNameNfc.localeCompare(b.fileNameNfc));
  for (const file of candidates) {
    const snippet = await archiveService.readTextSnippet(file.fileId, 16_000);
    if (!snippet?.content) continue;
    const cleaned = snippet.content.replace(FRONT_MATTER_RE, '').trim();
    if (cleaned.length > 0) return cleaned;
  }
  return null;
}

export type CatalogueInput = BuildPortfolioSnapshotInput & { stacks: ImageStack[] };

/** Everything the snapshot needs except the destination, its flagged works and photo anchors. */
export async function collectCatalogueInput(
  archiveService: ArchiveService,
  vaultRoot: string,
): Promise<CatalogueInput> {
  const artworks = archiveService.listArtworks();
  const events = archiveService.listEvents();
  const stacks = archiveService.listStacks({});
  const artistProfile = archiveService.getArtistProfile();
  let me: PublicArtistInfo | null = null;
  let bioLanguages: string[] = [];
  let profileUnreadable = false;
  try {
    const stored = readArtistInfo(vaultRoot);
    if (stored) {
      me = toPublicArtistInfo(stored.info);
      const { mainLanguage, secondLanguage } = archiveService.getVaultLanguages();
      bioLanguages = [mainLanguage, ...(secondLanguage ? [secondLanguage] : [])];
    }
  } catch {
    profileUnreadable = true;
  }

  const allFiles = stacks.flatMap((s) => s.files);
  const presentation = loadShotPresentation(vaultRoot, allFiles, allFiles);

  // A folder shared by several projects or works has no single owner, so its text is not used.
  const eventFolders = new Map<string, Set<string>>();
  for (const ev of events) {
    if (ev.defaultFolderPath) addOwner(eventFolders, ev.defaultFolderPath, ev.eventId);
  }
  const projectDescriptions: Record<ProjectId, string | null> = {};
  for (const [folder, ids] of eventFolders) {
    if (ids.size !== 1) continue;
    const desc = await readFolderDescription(archiveService, allFiles, folder);
    if (desc) projectDescriptions[[...ids][0]] = desc;
  }

  const workFolders = new Map<string, Set<string>>();
  for (const art of artworks) {
    if (art.folderPathNfc) addOwner(workFolders, art.folderPathNfc, art.artworkInvNo);
  }
  for (const stack of stacks) {
    // An exhibition view shows other works without being their folder.
    if (stack.assetRole !== 'work_stack' || isConflictCopy(stack)) continue;
    for (const art of stack.metadata?.artworks ?? []) {
      const invNo = art.invNo?.trim();
      if (invNo) addOwner(workFolders, stack.logicalParentDirNfc, invNo);
    }
  }
  const workDescriptions: Record<WorkId, string | null> = {};
  for (const art of artworks) {
    const folder = art.folderPathNfc;
    if (!folder || workFolders.get(folder)?.size !== 1) continue;
    const desc = await readFolderDescription(archiveService, allFiles, folder);
    if (desc) workDescriptions[art.artworkInvNo] = desc;
  }

  return {
    artworks,
    events,
    stacks,
    files: allFiles,
    artistProfile,
    // Already the signed-in artist's name where that applies; nobody else's name stands in for it.
    artist: { name: artistProfile.artistName || '', contact: null },
    me,
    bioLanguages,
    profileUnreadable,
    workDescriptions,
    projectDescriptions,
    orderByFileId: presentation.orderByFileId,
    coverByShotKey: presentation.coverByShotKey,
  };
}

export class PortfolioVersionNotFoundError extends Error {
  constructor(public readonly versionId: VersionId) {
    super(`Portfolio version "${versionId}" does not exist.`);
    this.name = 'PortfolioVersionNotFoundError';
  }
}

export interface CollectPortfolioVisibilityOptions {
  /**
   * When set, reads `hiddenShots` only from this saved version (in addition to
   * `master.excludedShots`). When omitted, unions `hiddenShots` across all saved versions so no
   * photo hidden in Portfolio leaks into the website kit.
   */
  versionId?: VersionId;
}

export interface PortfolioVisibilityRules {
  excludedShots: ShotId[];
  hiddenShots: ShotId[];
  excludedWorks: WorkId[];
  shotRefs?: Record<ShotId, ShotIdentityRef>;
}

/**
 * Reads Portfolio visibility rules (`master.excludedShots`, `master.excludedWorks`,
 * `version.hiddenShots`, and `master.shotRefs`) without creating or modifying any files under `.teka/portfolios/`.
 * Corrupt Portfolio files propagate so callers can fail closed.
 */
export function collectPortfolioVisibilityRules(
  vaultRoot: string,
  options: CollectPortfolioVisibilityOptions = {},
): PortfolioVisibilityRules {
  const masterRecord = loadMaster(vaultRoot, { createIfMissing: false });
  const excludedShots = masterRecord ? [...masterRecord.data.excludedShots] : [];
  const excludedWorks = [...(masterRecord?.data.excludedWorks ?? [])];
  const shotRefs = masterRecord?.data.shotRefs;

  let hiddenShots: ShotId[];
  if (options.versionId !== undefined) {
    const versionRecord = loadVersion(vaultRoot, options.versionId);
    if (!versionRecord) {
      throw new PortfolioVersionNotFoundError(options.versionId);
    }
    hiddenShots = [...versionRecord.data.hiddenShots];
  } else {
    const hiddenSet = new Set<ShotId>();
    for (const id of listVersionIds(vaultRoot)) {
      const versionRecord = loadVersion(vaultRoot, id);
      if (!versionRecord) continue;
      for (const shotId of versionRecord.data.hiddenShots) {
        hiddenSet.add(shotId);
      }
    }
    hiddenShots = Array.from(hiddenSet);
  }

  return {
    excludedShots,
    hiddenShots,
    excludedWorks,
    ...(shotRefs ? { shotRefs } : {}),
  };
}

/** Resolves durable `ShotId`s for eligible vault stacks using the same inputs as Portfolio. */
export function resolveVaultShotIds(
  stacks: readonly ImageStack[],
  shotRefs?: Readonly<Record<ShotId, ShotIdentityRef>>,
  pdqByFileId?: ReadonlyMap<string, string>,
): Map<string, ShotId> {
  const eligible = stacks.filter(
    (stack) => stack.assetRole !== 'accompanying_text' && !isConflictCopy(stack),
  );
  const resolved = resolveShotIds(
    eligible.map((stack) => ({
      key: stack.shotKey,
      files: buildStackIdentityFiles(stack, pdqByFileId),
    })),
    shotRefs,
  );
  const out = new Map<string, ShotId>();
  for (const [key, shotId] of resolved) {
    if (shotId !== null) out.set(key, shotId);
  }
  return out;
}

const PDQ_RASTER_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.tif',
  '.tiff',
  '.webp',
  '.avif',
]);
const PDQ_MIN_ANCHOR_QUALITY = 30;
const PDQ_DECODE_MAX_EDGE = 512;

async function computePdqForFile(
  fsPath: string,
): Promise<{ pdq: Uint8Array; quality: number } | null> {
  try {
    const { data, info } = await runWithRasterFallback(fsPath, {}, (input) =>
      input
        .rotate()
        .resize(PDQ_DECODE_MAX_EDGE, PDQ_DECODE_MAX_EDGE, {
          fit: 'inside',
          withoutEnlargement: true,
        })
        .removeAlpha()
        .toColorspace('srgb')
        .raw()
        .toBuffer({ resolveWithObject: true }),
    );
    if (info.width <= 0 || info.height <= 0) return null;
    const { bits, quality } = computePdq(data, info.width, info.height);
    return { pdq: bits, quality };
  } catch {
    return null;
  }
}

/**
 * Computes PDQ hashes for local raster files that may match `shotRefs[*].pdqHashes`.
 * Matches `PortfolioService`'s anchor-matching logic; returns `undefined` with zero disk I/O
 * when no PDQ anchors exist.
 */
export async function computePdqByFileIdForShotRefs(
  stacks: readonly ImageStack[],
  shotRefs?: Readonly<Record<ShotId, ShotIdentityRef>>,
): Promise<Map<string, string> | undefined> {
  if (!shotRefs || !Object.values(shotRefs).some((ref) => (ref.pdqHashes?.length ?? 0) > 0)) {
    return undefined;
  }

  const knownDocIds = new Set<string>();
  const knownHashes = new Set<string>();
  for (const ref of Object.values(shotRefs)) {
    for (const d of ref.documentIds ?? []) knownDocIds.add(d);
    for (const h of ref.contentHashes ?? []) knownHashes.add(h);
  }

  const out = new Map<string, string>();
  for (const stack of stacks) {
    if (stack.assetRole === 'accompanying_text' || isConflictCopy(stack)) continue;
    const tokens = extractShotIdentityTokens(buildStackIdentityFiles(stack));
    if (tokens.documentIds.some((d) => knownDocIds.has(d))) continue;
    if (tokens.contentHashes.some((h) => knownHashes.has(h))) continue;

    for (const file of stack.files) {
      if (file.imageRole !== 'web' && file.imageRole !== 'master') continue;
      if (file.isDataless) continue;
      if (!PDQ_RASTER_EXTENSIONS.has(file.extension.toLowerCase())) continue;
      if (normalizePdqHex(file.pdq)) continue;
      if (!fs.existsSync(file.rawFsPath)) continue;
      const measured = await computePdqForFile(file.rawFsPath);
      const normalized =
        measured && measured.quality >= PDQ_MIN_ANCHOR_QUALITY
          ? normalizePdqHex(formatAssetPdq(measured.pdq, measured.quality))
          : null;
      if (normalized) out.set(file.fileId, normalized);
    }
  }
  return out.size > 0 ? out : undefined;
}
