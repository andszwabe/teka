import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, shell } from 'electron';
import type { ArchiveService } from '../../core/archive-service';
import { resolveArchiveCachePaths } from '../../core/db/paths';
import { FontStore } from '../../core/fonts/font-store';
import { listComputerFonts, type ComputerFont } from '../../core/fonts/system-fonts';
import type { AddFontsResult } from '../../shared/portfolio-themes';
import { isConflictCopy } from '../../core/identity/conflict-copy';
import { runWithRasterFallback } from '../../core/imaging/decode';
import {
  discoverCustomLayouts,
  loadBuiltInLayouts,
  resolveBuiltInLayoutsDir,
} from '../../core/layouts/loader';
import type { CustomLayoutEntry, LoadedLayout, RenderMode } from '../../core/layouts/types';
import {
  collectReferencedShotIdsFromMaster,
  collectReferencedShotIdsFromVersion,
  extractShotIdentityTokens,
  normalizePdqHex,
  recordShotRefsForIds,
  resolveShotIds,
} from '../../core/portfolio/ids';
import { computePdq, formatAssetPdq } from '../../core/provenance/pdq';
import {
  PortfolioConflictError,
  PortfolioCorruptFileError,
  PortfolioNewerSchemaError,
  PortfolioSchemaError,
} from '../../core/portfolio/schema';
import { buildPortfolioSnapshot } from '../../core/portfolio/snapshot';
import {
  createVersion,
  deleteVersion,
  duplicateVersion,
  listVersionIds,
  loadMaster,
  loadPortfolio,
  loadVersion,
  saveMaster,
  saveVersion,
  type CorruptFileEntry,
  type LoadedRecord,
  type PortfolioState,
} from '../../core/portfolio/store';
import type {
  Deck,
  DeckWarning,
  FitCheckHint,
  LayoutRole,
  Master,
  PageFormat,
  ShotId,
  ShotIdentityFile,
  ShotIdentityRef,
  Snapshot,
  Version,
  VersionId,
} from '../../core/portfolio/types';
import { classifyMediaFamily } from '../../core/scanner/classify';
import { ReadOnlyVaultError, VaultLinkError } from '../../core/vault/root-guard';
import { readVaultId } from '../../core/vault/vault-id';
import type {
  PortfolioCustomizeLayoutInput,
  PortfolioCustomizeLayoutResult,
  PortfolioLayoutSummary,
} from '../../shared/ipc';
import type { ImageStack } from '../../shared/types';
import { collectCatalogueInput, resolveVaultShotIds } from './catalogue-input';
import { measureOverflowConservative, runFitCheck } from './fit-check';
import {
  PortfolioImageRegistry,
  buildStackIdentityFiles,
  isPathStrictlyInside,
  type PortfolioMissingImageWarning,
} from './images';
import {
  PortfolioLayoutPathError,
  PortfolioLayoutValidationError,
  customizeVaultLayout,
  enrichLayoutFallbackWarnings,
  resolveCustomLayoutFolder,
  summarizePortfolioLayouts,
} from './layouts';
import {
  createElectronPortfolioRenderer,
  exportPortfolioDeckToPdf,
  type PortfolioElectronRenderer,
} from './pdf-export';

export type PortfolioErrorCode =
  | 'NO_VAULT'
  | 'VAULT_NOT_AVAILABLE'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'CORRUPT_FILE'
  | 'NEWER_SCHEMA'
  | 'VALIDATION_ERROR'
  | 'INVALID_PATH'
  | 'EXPORT_FAILED'
  | 'IO_ERROR';

export type PortfolioReply<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly code: PortfolioErrorCode;
      readonly message: string;
      readonly filePath?: string;
      readonly backupPath?: string | null;
      readonly foundSchema?: number;
      readonly supportedSchema?: number;
      readonly previousExportPreserved?: boolean;
      readonly detail?: string;
    };

export type { PortfolioLayoutSummary } from '../../shared/ipc';

export interface PortfolioLoadResult {
  master: LoadedRecord<Master>;
  versions: LoadedRecord<Version>[];
  corruptVersions: CorruptFileEntry[];
  layouts: PortfolioLayoutSummary[];
  snapshot: Snapshot;
  /** Every photo in the vault, including cloud-only ones the snapshot cannot show. */
  knownShotIds: ShotId[];
  /** A cloud-only photo cannot be identified for certain, so no saved choice may be cleared. */
  knownShotsIncomplete: boolean;
}

type PortfolioCatalogue = Pick<
  PortfolioLoadResult,
  'snapshot' | 'knownShotIds' | 'knownShotsIncomplete'
>;

function isMissingContentHash(file: ImageStack['files'][number]): boolean {
  const family = classifyMediaFamily(file.extension, file.imageRole === 'sidecar');
  if (family === 'sidecar') return false;
  if (family === 'raster') return !file.imageDataHash;
  return !file.imageDataHash && !file.headTailHash;
}

export interface PortfolioPreviewInput {
  versionId?: VersionId;
  masterOverride?: Master;
  versionOverride?: Version;
  mode?: RenderMode;
  fitHints?: FitCheckHint[];
  runFitCheck?: boolean;
  useBrowserFitCheck?: boolean;
}

export interface PortfolioPreviewResult {
  html: string;
  deck: Deck;
  warnings: DeckWarning[];
  missingImages: PortfolioMissingImageWarning[];
  fitHints: FitCheckHint[];
  fontSizeSteps: Record<string, number>;
  passes: number;
  format: PageFormat;
  slideCount: number;
}

export interface PortfolioExportPdfInput {
  versionId: VersionId;
}

export interface PortfolioExportPdfResult {
  outputPath: string;
  pageCount: number;
  format: PageFormat;
  warnings: DeckWarning[];
  missingImages: PortfolioMissingImageWarning[];
  fitHints: FitCheckHint[];
  passes: number;
  blockedRequests: string[];
}

export interface PortfolioServiceOptions {
  imageRegistry?: PortfolioImageRegistry;
  builtInLayoutsDir?: string;
  rendererFactory?: () => PortfolioElectronRenderer;
  showItemInFolder?: (filePath: string) => void;
  /** Optional hook for tests to supply pre-built snapshots instead of reading ArchiveService. */
  snapshotOverride?: (vaultRoot: string, master: Master) => Promise<Snapshot> | Snapshot;
  /** Lets tests stand in for this computer's installed fonts. */
  computerFonts?: () => Promise<ComputerFont[]>;
}

/**
 * Resolves the built-in portfolio Layouts directory (including `_fonts/`) in both dev and
 * packaged builds (`app.isPackaged` -> `process.resourcesPath/layouts`), with safe fallback.
 */
export function resolvePortfolioLayoutsDir(
  overrideDir?: string,
  runtime?: { isPackaged?: boolean; resourcesPath?: string; appPath?: string },
): string {
  if (overrideDir) return path.resolve(overrideDir);

  const envLayouts = process.env.TEKA_LAYOUTS_PATH?.trim();
  if (envLayouts && fs.existsSync(envLayouts)) {
    return path.resolve(envLayouts);
  }
  const envResources = process.env.TEKA_RESOURCES_PATH?.trim();
  if (envResources) {
    const candidate = path.join(envResources, 'layouts');
    if (fs.existsSync(candidate)) return path.resolve(candidate);
  }

  const isPackaged =
    runtime?.isPackaged ??
    (typeof app?.isPackaged === 'boolean' ? app.isPackaged : false);
  const resourcesPath =
    runtime?.resourcesPath ??
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const appPath =
    runtime?.appPath ??
    (typeof app?.getAppPath === 'function' ? app.getAppPath() : undefined);

  const candidates: string[] = [];
  if (isPackaged && typeof resourcesPath === 'string' && resourcesPath.length > 0) {
    candidates.push(path.join(resourcesPath, 'layouts'));
  }
  if (typeof appPath === 'string' && appPath.length > 0) {
    candidates.push(path.join(appPath, 'resources', 'layouts'));
  }
  if (typeof resourcesPath === 'string' && resourcesPath.length > 0) {
    candidates.push(path.join(resourcesPath, 'layouts'));
  }
  candidates.push(path.resolve(process.cwd(), 'resources', 'layouts'));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return path.resolve(candidate);
    }
  }
  return resolveBuiltInLayoutsDir(overrideDir);
}

function mapPortfolioError(err: unknown): Extract<PortfolioReply<never>, { ok: false }> {
  if (err instanceof VaultLinkError || err instanceof ReadOnlyVaultError) {
    return {
      ok: false,
      code: 'VAULT_NOT_AVAILABLE',
      message: err.message,
    };
  }
  if (err instanceof PortfolioConflictError) {
    return {
      ok: false,
      code: 'CONFLICT',
      message: err.message,
      filePath: err.filePath,
    };
  }
  if (err instanceof PortfolioCorruptFileError) {
    return {
      ok: false,
      code: 'CORRUPT_FILE',
      message: err.message,
      filePath: err.filePath,
      backupPath: err.backupPath,
    };
  }
  if (err instanceof PortfolioNewerSchemaError) {
    return {
      ok: false,
      code: 'NEWER_SCHEMA',
      message: err.message,
      filePath: err.filePath,
      foundSchema: err.foundSchema,
      supportedSchema: err.supportedSchema,
    };
  }
  if (err instanceof PortfolioSchemaError) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: err.message,
    };
  }
  return {
    ok: false,
    code: 'IO_ERROR',
    message: err instanceof Error ? err.message : String(err),
  };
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

async function computePortfolioPdqForFile(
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

/** Union of two anchor maps. Anchors are only ever added, so nothing recorded earlier is lost. */
function mergeShotRefs(
  base: Readonly<Record<ShotId, ShotIdentityRef>> | undefined,
  extra: Readonly<Record<ShotId, ShotIdentityRef>> | undefined,
): Record<ShotId, ShotIdentityRef> | undefined {
  if (!base && !extra) return undefined;
  const out: Record<ShotId, ShotIdentityRef> = structuredClone(base ?? {});
  for (const [shotId, ref] of Object.entries(extra ?? {})) {
    const merged: ShotIdentityRef = { ...out[shotId], ...ref };
    for (const key of ['documentIds', 'contentHashes', 'originalDocumentIds', 'pdqHashes'] as const) {
      const values = new Set([...(out[shotId]?.[key] ?? []), ...(ref[key] ?? [])]);
      if (values.size > 0) merged[key] = [...values].sort();
    }
    out[shotId] = merged;
  }
  return out;
}

function cacheKeyForFit(
  snapshot: Snapshot,
  master: Master,
  version: Version,
  customLayoutIds: readonly string[],
  mode: RenderMode,
): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ snapshot, master, version, customLayoutIds, mode }))
    .digest('hex');
}

/**
 * Electron-side Portfolio service wrapping P1–P5 core modules, metadata-free web image caching,
 * hidden Chromium fit-checking, and atomic PDF export to `_exports/portfolio/<slug>/<slug>.pdf`.
 */
export class PortfolioService {
  private readonly archiveService: ArchiveService;
  private readonly imageRegistry: PortfolioImageRegistry;
  private readonly builtInLayoutsDirOverride?: string;
  private readonly rendererFactory?: () => PortfolioElectronRenderer;
  private readonly showItemInFolderImpl: (filePath: string) => void;
  private readonly snapshotOverride?: (vaultRoot: string, master: Master) => Promise<Snapshot> | Snapshot;
  private readonly computerFonts: () => Promise<ComputerFont[]>;
  private readonly fitHintCache = new Map<string, FitCheckHint[]>();
  private readonly pdqMemo = new Map<string, string | null>();
  /**
   * Master revisions this service replaced only to add photo anchors. The window does not see
   * those writes, so a save that still names the earlier revision is not a conflict.
   */
  private readonly anchorOnlyRevisions = new Map<string, string>();

  constructor(archiveService: ArchiveService, options: PortfolioServiceOptions = {}) {
    this.archiveService = archiveService;
    this.imageRegistry = options.imageRegistry ?? new PortfolioImageRegistry();
    this.builtInLayoutsDirOverride = options.builtInLayoutsDir;
    this.rendererFactory = options.rendererFactory;
    this.showItemInFolderImpl =
      options.showItemInFolder ?? ((filePath: string) => shell.showItemInFolder(filePath));
    this.snapshotOverride = options.snapshotOverride;
    this.computerFonts = options.computerFonts ?? (() => listComputerFonts());
  }

  /** The open vault's accent colour, for portfolios that follow it. */
  private tekaAccent(): string | null {
    return this.archiveService.getVaultAccent?.() ?? null;
  }

  /** Fonts added on this computer. No vault is needed for any of these. */
  private fontStore(): FontStore {
    return new FontStore(this.archiveService.getPlatform().getDataBaseDir());
  }

  async listComputerFonts(): Promise<PortfolioReply<string[]>> {
    return this.runSafe(async () => (await this.computerFonts()).map((font) => font.family));
  }

  /** Copies every file of an installed font, found again here so the window never names a path. */
  async addComputerFont(family: string): Promise<PortfolioReply<AddFontsResult>> {
    return this.runSafe(async () => {
      const font = (await this.computerFonts()).find((f) => f.family === family);
      if (!font) {
        return {
          added: [],
          already: [],
          problems: ['TEKA could not find that font on this computer any more. Choose it from a file instead.'],
        };
      }
      this.fitHintCache.clear();
      return this.fontStore().addFiles(font.files, 'computer');
    });
  }

  async addFontFiles(filePaths: readonly string[]): Promise<PortfolioReply<AddFontsResult>> {
    return this.runSafe(() => {
      this.fitHintCache.clear();
      return this.fontStore().addFiles(filePaths, 'file');
    });
  }

  async removeFont(id: string): Promise<PortfolioReply<{ removed: boolean }>> {
    return this.runSafe(() => {
      this.fitHintCache.clear();
      return { removed: this.fontStore().remove(id) };
    });
  }

  getImageRegistry(): PortfolioImageRegistry {
    return this.imageRegistry;
  }

  private requireVaultRoot(): string {
    // Loading a portfolio may create files, so a linked archive has none to show.
    if (this.archiveService.isReadOnly?.()) throw new ReadOnlyVaultError();
    const root = this.archiveService.getOpenVaultRoot();
    if (!root) {
      throw new NoVaultOpenError();
    }
    return root;
  }

  private resolveImageCacheDir(vaultRoot: string): string {
    const platform = this.archiveService.getPlatform();
    const vaultId = readVaultId(vaultRoot);
    const paths = resolveArchiveCachePaths(platform.getCacheBaseDir(), vaultRoot, {
      dataBaseDir: platform.getDataBaseDir(),
      vaultId,
    });
    return path.join(paths.archiveCacheDir, 'portfolio-images');
  }

  private loadLayouts(vaultRoot: string): {
    builtInDir: string;
    builtIns: Record<LayoutRole, LoadedLayout>;
    customEntries: CustomLayoutEntry[];
    customLoaded: LoadedLayout[];
    summaries: PortfolioLayoutSummary[];
  } {
    const builtInDir = resolvePortfolioLayoutsDir(this.builtInLayoutsDirOverride);
    const builtIns = loadBuiltInLayouts(builtInDir);
    const customEntries = discoverCustomLayouts(vaultRoot);
    const customLoaded = customEntries.flatMap((e) => (e.layout ? [e.layout] : []));
    const summaries = summarizePortfolioLayouts(builtIns, customEntries);
    return { builtInDir, builtIns, customEntries, customLoaded, summaries };
  }

  private hasPdqAnchors(
    shotRefs: Readonly<Record<ShotId, ShotIdentityRef>> | undefined,
  ): boolean {
    if (!shotRefs) return false;
    return Object.values(shotRefs).some((ref) => (ref.pdqHashes?.length ?? 0) > 0);
  }

  private stacksNeedingPdqMatch(
    stacks: readonly ImageStack[],
    shotRefs: Readonly<Record<ShotId, ShotIdentityRef>> | undefined,
  ): ImageStack[] {
    if (!shotRefs || !this.hasPdqAnchors(shotRefs)) return [];
    const knownDocIds = new Set<string>();
    const knownHashes = new Set<string>();
    for (const ref of Object.values(shotRefs)) {
      for (const d of ref.documentIds ?? []) knownDocIds.add(d);
      for (const h of ref.contentHashes ?? []) knownHashes.add(h);
    }
    return stacks.filter((stack) => {
      if (stack.assetRole === 'accompanying_text' || isConflictCopy(stack)) return false;
      const tokens = extractShotIdentityTokens(buildStackIdentityFiles(stack));
      if (tokens.documentIds.some((d) => knownDocIds.has(d))) return false;
      if (tokens.contentHashes.some((h) => knownHashes.has(h))) return false;
      return true;
    });
  }

  private async computePdqsForStacks(
    stacks: readonly ImageStack[],
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const stack of stacks) {
      if (stack.assetRole === 'accompanying_text' || isConflictCopy(stack)) continue;
      for (const file of stack.files) {
        if (file.imageRole !== 'web' && file.imageRole !== 'master') continue;
        if (file.isDataless) continue;
        if (!PDQ_RASTER_EXTENSIONS.has(file.extension.toLowerCase())) continue;
        if (normalizePdqHex(file.pdq)) continue;
        const memoKey = `${file.rawFsPath}\0${file.stSize}\0${file.stMtimeMs}`;
        if (this.pdqMemo.has(memoKey)) {
          const cached = this.pdqMemo.get(memoKey);
          if (cached) out.set(file.fileId, cached);
          continue;
        }
        if (!fs.existsSync(file.rawFsPath)) continue;
        const measured = await computePortfolioPdqForFile(file.rawFsPath);
        const normalized =
          measured && measured.quality >= PDQ_MIN_ANCHOR_QUALITY
            ? normalizePdqHex(formatAssetPdq(measured.pdq, measured.quality))
            : null;
        this.pdqMemo.set(memoKey, normalized);
        if (normalized) out.set(file.fileId, normalized);
      }
    }
    return out;
  }

  private async buildSnapshotForVault(vaultRoot: string, master: Master): Promise<Snapshot> {
    return (await this.buildCatalogueForVault(vaultRoot, master)).snapshot;
  }

  private async buildCatalogueForVault(
    vaultRoot: string,
    master: Master,
  ): Promise<PortfolioCatalogue> {
    if (this.snapshotOverride) {
      const snapshot = await this.snapshotOverride(vaultRoot, master);
      return {
        snapshot,
        knownShotIds: snapshot.works.flatMap((w) => w.shots.map((s) => s.id)),
        knownShotsIncomplete: false,
      };
    }

    const input = await collectCatalogueInput(this.archiveService, vaultRoot);
    const { stacks } = input;
    const pdqByFileId = this.hasPdqAnchors(master.shotRefs)
      ? await this.computePdqsForStacks(this.stacksNeedingPdqMatch(stacks, master.shotRefs))
      : undefined;

    const cacheDir = this.resolveImageCacheDir(vaultRoot);
    this.imageRegistry.registerVaultImages({
      stacks,
      cacheDir,
      exiftool: this.archiveService.getExifTool(),
      shotRefs: master.shotRefs,
      pdqByFileId,
    });

    // Every work is included. Works left out in Master stay here too, so they can be put back;
    // `composeDeck` drops them.
    const snapshot = buildPortfolioSnapshot({
      ...input,
      shotRefs: master.shotRefs,
      pdqByFileId,
      destination: null,
      introLinks: master.intro.links ?? { mode: 'auto' },
    });
    const idByShotKey = resolveVaultShotIds(stacks, master.shotRefs, pdqByFileId);
    const knownShotsIncomplete = stacks.some(
      (stack) =>
        stack.assetRole !== 'accompanying_text' &&
        !isConflictCopy(stack) &&
        stack.files.some((file) => file.isDataless) &&
        (!idByShotKey.has(stack.shotKey) || stack.files.some(isMissingContentHash)),
    );
    return { snapshot, knownShotIds: [...new Set(idByShotKey.values())], knownShotsIncomplete };
  }

  /** Identity files of every photo in the vault, keyed by the `ShotId` it currently resolves to. */
  private async collectShotFiles(
    shotRefs: Readonly<Record<ShotId, ShotIdentityRef>> | undefined,
    targetIds: readonly ShotId[],
  ): Promise<Map<ShotId, ShotIdentityFile[]>> {
    const eligibleStacks = this.archiveService
      .listStacks({})
      .filter((s) => s.assetRole !== 'accompanying_text' && !isConflictCopy(s));
    const initialCandidates = eligibleStacks.map((s) => ({
      key: s.shotKey,
      files: buildStackIdentityFiles(s),
    }));
    const initialIds = resolveShotIds(initialCandidates, shotRefs);
    const targetSet = new Set(targetIds);

    const neededByKey = new Map<string, ImageStack>();
    for (const stack of eligibleStacks) {
      const id = initialIds.get(stack.shotKey);
      if (id && targetSet.has(id)) {
        neededByKey.set(stack.shotKey, stack);
      }
    }
    for (const stack of this.stacksNeedingPdqMatch(eligibleStacks, shotRefs)) {
      neededByKey.set(stack.shotKey, stack);
    }

    const pdqByFileId =
      neededByKey.size > 0
        ? await this.computePdqsForStacks(Array.from(neededByKey.values()))
        : undefined;

    const candidates = eligibleStacks.map((s) => ({
      key: s.shotKey,
      files: buildStackIdentityFiles(s, pdqByFileId),
    }));
    const ids = resolveShotIds(candidates, shotRefs);
    const byId = new Map<ShotId, ShotIdentityFile[]>();
    for (const candidate of candidates) {
      const shotId = ids.get(candidate.key);
      if (!shotId) continue;
      byId.set(shotId, [...(byId.get(shotId) ?? []), ...candidate.files]);
    }
    return byId;
  }

  /** Photos chosen in any readable saved version. */
  private savedVersionShotIds(vaultRoot: string): ShotId[] {
    return listVersionIds(vaultRoot).flatMap((id) => {
      try {
        const loaded = loadVersion(vaultRoot, id);
        return loaded ? collectReferencedShotIdsFromVersion(loaded.data) : [];
      } catch (err) {
        // A damaged version is reported on load; it must not stop saving the others.
        if (err instanceof PortfolioCorruptFileError) return [];
        throw err;
      }
    });
  }

  /**
   * Adds anchors to `master.shotRefs` for its own choices, every saved version's and `extraIds`.
   * A choice whose photo is gone is kept as it is and never blocks the save.
   */
  private async anchorChoices(
    vaultRoot: string,
    master: Master,
    extraIds: readonly ShotId[],
  ): Promise<boolean> {
    const ids = [
      ...collectReferencedShotIdsFromMaster(master),
      ...this.savedVersionShotIds(vaultRoot),
      ...extraIds,
    ];
    if (ids.length === 0) return false;
    const refs = structuredClone(master.shotRefs ?? {});
    const filesById = await this.collectShotFiles(refs, ids);
    const changed = recordShotRefsForIds(refs, ids, filesById);
    if (changed) master.shotRefs = refs;
    return changed;
  }

  /** Writes missing anchors to the saved Master ahead of a version change. */
  private async anchorSavedMaster(
    vaultRoot: string,
    extraIds: readonly ShotId[] = [],
  ): Promise<void> {
    const current = loadMaster(vaultRoot, { createIfMissing: true });
    if (!current || current.readOnly) return;
    const master = structuredClone(current.data);
    if (!(await this.anchorChoices(vaultRoot, master, extraIds))) return;
    const saved = saveMaster(vaultRoot, master, { expectedRevision: current.revision });
    this.anchorOnlyRevisions.set(current.revision, saved.revision);
  }

  private latestRevision(revision: string): string {
    let latest = revision;
    const seen = new Set<string>();
    while (!seen.has(latest)) {
      seen.add(latest);
      const next = this.anchorOnlyRevisions.get(latest);
      if (next === undefined) break;
      latest = next;
    }
    return latest;
  }

  /** A Master sent by the window may predate anchors saved since it was loaded. */
  private withSavedShotRefs(saved: Master, master: Master): Master {
    const shotRefs = mergeShotRefs(saved.shotRefs, master.shotRefs);
    return shotRefs ? { ...master, shotRefs } : master;
  }

  private async runSafe<T>(fn: () => Promise<T> | T): Promise<PortfolioReply<T>> {
    try {
      return { ok: true, data: await fn() };
    } catch (err) {
      if (err instanceof NoVaultOpenError) {
        return {
          ok: false,
          code: 'NO_VAULT',
          message: 'Open a vault first to use Portfolio.',
        };
      }
      if (err instanceof PortfolioNotFoundError) {
        return {
          ok: false,
          code: 'NOT_FOUND',
          message: err.message,
        };
      }
      if (err instanceof InvalidExportPathError || err instanceof PortfolioLayoutPathError) {
        return {
          ok: false,
          code: 'INVALID_PATH',
          message: err.message,
        };
      }
      if (err instanceof PortfolioLayoutValidationError) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          message: err.message,
        };
      }
      return mapPortfolioError(err);
    }
  }

  private loadStateSync(vaultRoot: string): PortfolioState {
    return loadPortfolio(vaultRoot, { createIfMissing: true });
  }

  async load(): Promise<PortfolioReply<PortfolioLoadResult>> {
    return this.runSafe(async () => {
      const vaultRoot = this.requireVaultRoot();
      const state = this.loadStateSync(vaultRoot);
      const { summaries } = this.loadLayouts(vaultRoot);
      const catalogue = await this.buildCatalogueForVault(vaultRoot, state.master.data);
      return {
        master: state.master,
        versions: state.versions,
        corruptVersions: state.corruptVersions,
        layouts: summaries,
        addedFonts: this.fontStore().list(),
        ...catalogue,
      };
    });
  }

  async saveMaster(
    master: Master,
    options: { expectedRevision?: string } = {},
  ): Promise<PortfolioReply<LoadedRecord<Master>>> {
    return this.runSafe(async () => {
      const vaultRoot = this.requireVaultRoot();
      await this.archiveService.assertVaultWritable();
      this.fitHintCache.clear();
      const current = loadMaster(vaultRoot);
      const next = structuredClone(
        current ? this.withSavedShotRefs(current.data, master) : master,
      );
      await this.anchorChoices(vaultRoot, next, []);
      const { expectedRevision } = options;
      return saveMaster(vaultRoot, next, {
        ...options,
        ...(expectedRevision !== undefined
          ? { expectedRevision: this.latestRevision(expectedRevision) }
          : {}),
      });
    });
  }

  async saveVersion(
    version: Version,
    options: { expectedRevision?: string } = {},
  ): Promise<PortfolioReply<LoadedRecord<Version>>> {
    return this.runSafe(async () => {
      const vaultRoot = this.requireVaultRoot();
      await this.archiveService.assertVaultWritable();
      this.fitHintCache.clear();
      await this.anchorSavedMaster(vaultRoot, collectReferencedShotIdsFromVersion(version));
      return saveVersion(vaultRoot, version, options);
    });
  }

  async createVersion(input: Parameters<typeof createVersion>[1]): Promise<PortfolioReply<LoadedRecord<Version>>> {
    return this.runSafe(async () => {
      const vaultRoot = this.requireVaultRoot();
      await this.archiveService.assertVaultWritable();
      await this.anchorSavedMaster(
        vaultRoot,
        collectReferencedShotIdsFromVersion({
          hiddenShots: input.hiddenShots ?? [],
          intro: input.intro,
          slides: input.slides ?? {},
          shots: input.shots ?? {},
        }),
      );
      return createVersion(vaultRoot, input);
    });
  }

  async duplicateVersion(
    sourceVersionId: VersionId,
    newName: string,
    newId?: VersionId,
  ): Promise<PortfolioReply<LoadedRecord<Version>>> {
    return this.runSafe(async () => {
      const vaultRoot = this.requireVaultRoot();
      await this.archiveService.assertVaultWritable();
      // The source is already saved, so its choices are anchored with all the others.
      await this.anchorSavedMaster(vaultRoot);
      return duplicateVersion(vaultRoot, sourceVersionId, newName, newId);
    });
  }

  async deleteVersion(versionId: VersionId): Promise<PortfolioReply<{ deleted: boolean }>> {
    return this.runSafe(async () => {
      const vaultRoot = this.requireVaultRoot();
      await this.archiveService.assertVaultWritable();
      this.fitHintCache.clear();
      return { deleted: deleteVersion(vaultRoot, versionId) };
    });
  }

  async preview(input: PortfolioPreviewInput = {}): Promise<PortfolioReply<PortfolioPreviewResult>> {
    return this.runSafe(async () => {
      const vaultRoot = this.requireVaultRoot();
      const state = this.loadStateSync(vaultRoot);
      const master = input.masterOverride
        ? this.withSavedShotRefs(state.master.data, input.masterOverride)
        : state.master.data;
      const version =
        input.versionOverride ??
        (input.versionId
          ? state.versions.find((v) => v.data.id === input.versionId)?.data
          : state.versions[0]?.data);

      if (!version) {
        throw new PortfolioNotFoundError(
          input.versionId
            ? `Portfolio version "${input.versionId}" could not be found.`
            : 'No portfolio version is available to preview.',
        );
      }

      const mode: RenderMode = input.mode ?? 'export';
      const { builtInDir, builtIns, customEntries, customLoaded } = this.loadLayouts(vaultRoot);
      const snapshot = await this.buildSnapshotForVault(vaultRoot, master);
      const addedFonts = this.fontStore().usable();

      const cacheKey = cacheKeyForFit(
        snapshot,
        master,
        version,
        [
          ...customLoaded.map((l) => l.id),
          ...addedFonts.flatMap((font) => font.faces.map((face) => face.sha256)),
        ],
        mode,
      );
      const initialHints =
        input.fitHints ??
        (input.runFitCheck === false ? this.fitHintCache.get(cacheKey) : undefined);

      let renderer: PortfolioElectronRenderer | null = null;
      const useBrowser = Boolean(input.useBrowserFitCheck && this.rendererFactory);
      try {
        const shouldRunFitCheck = input.runFitCheck !== false;
        if (useBrowser) {
          renderer = this.rendererFactory!();
        }
        const fitResult = await runFitCheck({
          snapshot,
          master,
          version,
          builtInLayouts: builtIns,
          customLayouts: customLoaded,
          builtInDir,
          addedFonts,
          tekaAccent: this.tekaAccent(),
          mode,
          fontMode: 'inline',
          initialFitHints: initialHints,
          resolveImages: (deck) => this.imageRegistry.resolveDeckImageSources(deck, 'preview'),
          measureOverflow: async (html, deck) => {
            if (!shouldRunFitCheck) return [];
            if (renderer) {
              return renderer.measureOverflow(html, deck.format);
            }
            return measureOverflowConservative(deck);
          },
          ...(shouldRunFitCheck && renderer?.measureFit
            ? { measureFit: (html: string, deck: Deck) => renderer!.measureFit!(html, deck.format) }
            : {}),
        });

        if (shouldRunFitCheck && fitResult.fitHints.length > 0) {
          this.fitHintCache.set(cacheKey, fitResult.fitHints);
        }

        const warnings = enrichLayoutFallbackWarnings(
          fitResult.rendered.warnings,
          customEntries,
          builtIns,
          fitResult.deck,
        );

        return {
          html: fitResult.rendered.html,
          deck: fitResult.deck,
          warnings,
          missingImages: fitResult.missingImages,
          fitHints: fitResult.fitHints,
          fontSizeSteps: fitResult.fontSizeSteps,
          passes: fitResult.passes,
          format: fitResult.deck.format,
          slideCount: fitResult.deck.slides.length,
        };
      } finally {
        if (renderer) {
          await renderer.dispose();
        }
      }
    });
  }

  async exportPdf(input: PortfolioExportPdfInput): Promise<PortfolioReply<PortfolioExportPdfResult>> {
    try {
      const vaultRoot = this.requireVaultRoot();
      await this.archiveService.assertVaultWritable();
      const state = this.loadStateSync(vaultRoot);
      const master = state.master.data;
      const version = state.versions.find((v) => v.data.id === input.versionId)?.data;

      if (!version) {
        return {
          ok: false,
          code: 'NOT_FOUND',
          message: `Portfolio version "${input.versionId}" could not be found.`,
        };
      }

      const { builtInDir, builtIns, customEntries, customLoaded } = this.loadLayouts(vaultRoot);
      const snapshot = await this.buildSnapshotForVault(vaultRoot, master);

      const exported = await exportPortfolioDeckToPdf({
        vaultRoot,
        snapshot,
        master,
        version,
        builtInLayouts: builtIns,
        customLayouts: customLoaded,
        builtInDir,
        addedFonts: this.fontStore().usable(),
        tekaAccent: this.tekaAccent(),
        imageRegistry: this.imageRegistry,
        rendererFactory:
          this.rendererFactory ?? (() => createElectronPortfolioRenderer(this.imageRegistry)),
        assertVaultWritable: () => this.archiveService.assertVaultWritable(),
      });

      if (!exported.ok) {
        return {
          ok: false,
          code: exported.code,
          message: exported.message,
          detail: exported.detail,
          previousExportPreserved: exported.previousExportPreserved,
        };
      }

      const warnings = enrichLayoutFallbackWarnings(
        exported.warnings,
        customEntries,
        builtIns,
      );

      return {
        ok: true,
        data: {
          outputPath: exported.outputPath,
          pageCount: exported.pageCount,
          format: exported.format,
          warnings,
          missingImages: exported.missingImages,
          fitHints: exported.fitHints,
          passes: exported.passes,
          blockedRequests: exported.blockedRequests,
        },
      };
    } catch (err) {
      if (err instanceof NoVaultOpenError) {
        return {
          ok: false,
          code: 'NO_VAULT',
          message: 'Open a vault first to export a portfolio PDF.',
        };
      }
      return mapPortfolioError(err);
    }
  }

  async showExportedPdf(filePath: string): Promise<PortfolioReply<{ shown: boolean }>> {
    return this.runSafe(() => {
      const vaultRoot = this.requireVaultRoot();
      if (typeof filePath !== 'string' || filePath.trim().length === 0 || filePath.includes('\0')) {
        throw new InvalidExportPathError('The exported PDF path is not valid.');
      }
      const portfolioExportsRoot = path.join(path.resolve(vaultRoot), '_exports', 'portfolio');
      const resolved = path.resolve(filePath);
      if (!isPathStrictlyInside(portfolioExportsRoot, resolved)) {
        throw new InvalidExportPathError(
          'Only PDFs inside the vault portfolio exports folder can be shown from here.',
        );
      }
      if (!fs.existsSync(resolved)) {
        throw new InvalidExportPathError('That exported PDF could not be found.');
      }
      this.showItemInFolderImpl(resolved);
      return { shown: true };
    });
  }

  async listLayouts(): Promise<PortfolioReply<PortfolioLayoutSummary[]>> {
    return this.runSafe(() => {
      const vaultRoot = this.requireVaultRoot();
      this.fitHintCache.clear();
      return this.loadLayouts(vaultRoot).summaries;
    });
  }

  async customizeLayout(
    input: PortfolioCustomizeLayoutInput,
  ): Promise<PortfolioReply<PortfolioCustomizeLayoutResult>> {
    return this.runSafe(async () => {
      const vaultRoot = this.requireVaultRoot();
      await this.archiveService.assertVaultWritable();
      const builtInDir = resolvePortfolioLayoutsDir(this.builtInLayoutsDirOverride);
      this.fitHintCache.clear();
      return customizeVaultLayout({
        vaultRoot,
        builtInDir,
        sourceRole: input.sourceRole,
        sourceLayoutId: input.sourceLayoutId,
        newId: input.newId,
        newName: input.newName,
      });
    });
  }

  async showLayoutFolder(layoutId: string): Promise<PortfolioReply<{ shown: boolean }>> {
    return this.runSafe(() => {
      const vaultRoot = this.requireVaultRoot();
      const resolved = resolveCustomLayoutFolder(vaultRoot, layoutId);
      this.showItemInFolderImpl(resolved);
      return { shown: true };
    });
  }
}

class NoVaultOpenError extends Error {
  constructor() {
    super('No vault is open.');
    this.name = 'NoVaultOpenError';
  }
}

class PortfolioNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PortfolioNotFoundError';
  }
}

class InvalidExportPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidExportPathError';
  }
}
