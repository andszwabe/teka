import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, shell } from 'electron';
import type { ArchiveService } from '../../core/archive-service';
import { resolveArchiveCachePaths } from '../../core/db/paths';
import { isConflictCopy } from '../../core/identity/conflict-copy';
import {
  discoverCustomLayouts,
  loadBuiltInLayouts,
  resolveBuiltInLayoutsDir,
} from '../../core/layouts/loader';
import type { CustomLayoutEntry, LoadedLayout, RenderMode } from '../../core/layouts/types';
import {
  collectReferencedShotIdsFromMaster,
  collectReferencedShotIdsFromVersion,
  recordShotRefsForIds,
  resolveShotIds,
} from '../../core/portfolio/ids';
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
  ProjectId,
  ShotId,
  ShotIdentityFile,
  ShotIdentityRef,
  Snapshot,
  Version,
  VersionId,
  WorkId,
} from '../../core/portfolio/types';
import { loadShotPresentation } from '../../core/vault/presentation';
import { VaultLinkError } from '../../core/vault/root-guard';
import { readVaultId } from '../../core/vault/vault-id';
import type {
  PortfolioCustomizeLayoutInput,
  PortfolioCustomizeLayoutResult,
  PortfolioLayoutSummary,
} from '../../shared/ipc';
import type { FileRecord, ImageStack } from '../../shared/types';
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
  exportName?: string;
  outputPath?: string;
  masterOverride?: Master;
  versionOverride?: Version;
  fitHints?: FitCheckHint[];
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
}

const FRONT_MATTER_RE = /^---\r?\n[\s\S]*?\r?\n---\r?\n*/;

function stripMarkdownFrontMatter(text: string): string {
  return text.replace(FRONT_MATTER_RE, '').trim();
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
  if (err instanceof VaultLinkError) {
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

function isMasterDestination(stacks: readonly ImageStack[]): Set<WorkId> {
  const flagged = new Set<WorkId>();
  for (const stack of stacks) {
    const dests = stack.metadata?.destinations;
    if (!dests?.some((d) => typeof d === 'string' && d.toLowerCase() === 'portfolio')) continue;
    for (const art of stack.metadata?.artworks ?? []) {
      if (art.invNo?.trim()) flagged.add(art.invNo.trim());
    }
  }
  return flagged;
}

/** The only file names whose text may appear in a portfolio. Everything else stays private. */
const DESCRIPTION_FILE_RE = /^(opis|description)\.(txt|md)$/i;

/** Folder -> ids of the works or projects that live there. */
function addOwner(owners: Map<string, Set<string>>, folder: string, id: string): void {
  const ids = owners.get(folder);
  if (ids) ids.add(id);
  else owners.set(folder, new Set([id]));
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
    for (const key of ['documentIds', 'contentHashes', 'originalDocumentIds'] as const) {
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
  private readonly fitHintCache = new Map<string, FitCheckHint[]>();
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
  }

  getImageRegistry(): PortfolioImageRegistry {
    return this.imageRegistry;
  }

  private requireVaultRoot(): string {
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

  /** Text of `opis`/`description` directly inside `folder`; subfolders are never read. */
  private async readFolderDescription(
    files: readonly FileRecord[],
    folder: string,
  ): Promise<string | null> {
    const candidates = files
      .filter(
        (f) =>
          f.parentDirNfc === folder && !f.isDataless && DESCRIPTION_FILE_RE.test(f.fileNameNfc),
      )
      .sort((a, b) => a.fileNameNfc.localeCompare(b.fileNameNfc));
    for (const file of candidates) {
      const snippet = await this.archiveService.readTextSnippet(file.fileId, 16_000);
      if (!snippet?.content) continue;
      const cleaned = stripMarkdownFrontMatter(snippet.content);
      if (cleaned.length > 0) return cleaned;
    }
    return null;
  }

  private async buildSnapshotForVault(vaultRoot: string, master: Master): Promise<Snapshot> {
    if (this.snapshotOverride) {
      return this.snapshotOverride(vaultRoot, master);
    }

    const artworks = this.archiveService.listArtworks();
    const events = this.archiveService.listEvents();
    const stacks = this.archiveService.listStacks({});
    const artistProfile = this.archiveService.getArtistProfile();
    const userProfile = this.archiveService.getUserProfile();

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
      const desc = await this.readFolderDescription(allFiles, folder);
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
      const desc = await this.readFolderDescription(allFiles, folder);
      if (desc) workDescriptions[art.artworkInvNo] = desc;
    }

    const cacheDir = this.resolveImageCacheDir(vaultRoot);
    this.imageRegistry.registerVaultImages({
      stacks,
      cacheDir,
      exiftool: this.archiveService.getExifTool(),
      shotRefs: master.shotRefs,
    });

    const flaggedWorkIds = isMasterDestination(stacks);

    return buildPortfolioSnapshot({
      artworks,
      events,
      stacks,
      files: allFiles,
      artistProfile,
      vaultProfile: {
        displayName: userProfile.displayName,
        artistProfile,
      },
      artist: {
        name: artistProfile.artistName || userProfile.displayName || '',
        contact: null,
      },
      workDescriptions,
      projectDescriptions,
      shotRefs: master.shotRefs,
      orderByFileId: presentation.orderByFileId,
      coverByShotKey: presentation.coverByShotKey,
      flaggedWorkIds,
      destination: 'portfolio',
    });
  }

  /** Identity files of every photo in the vault, keyed by the `ShotId` it currently resolves to. */
  private collectShotFiles(
    shotRefs: Readonly<Record<ShotId, ShotIdentityRef>> | undefined,
  ): Map<ShotId, ShotIdentityFile[]> {
    const candidates = this.archiveService
      .listStacks({})
      .filter((s) => s.assetRole !== 'accompanying_text' && !isConflictCopy(s))
      .map((s) => ({ key: s.shotKey, files: buildStackIdentityFiles(s) }));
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
  private anchorChoices(vaultRoot: string, master: Master, extraIds: readonly ShotId[]): boolean {
    const ids = [
      ...collectReferencedShotIdsFromMaster(master),
      ...this.savedVersionShotIds(vaultRoot),
      ...extraIds,
    ];
    if (ids.length === 0) return false;
    const refs = structuredClone(master.shotRefs ?? {});
    const changed = recordShotRefsForIds(refs, ids, this.collectShotFiles(refs));
    if (changed) master.shotRefs = refs;
    return changed;
  }

  /** Writes missing anchors to the saved Master ahead of a version change. */
  private anchorSavedMaster(vaultRoot: string, extraIds: readonly ShotId[] = []): void {
    const current = loadMaster(vaultRoot, { createIfMissing: true });
    if (!current || current.readOnly) return;
    const master = structuredClone(current.data);
    if (!this.anchorChoices(vaultRoot, master, extraIds)) return;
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
      const snapshot = await this.buildSnapshotForVault(vaultRoot, state.master.data);
      return {
        master: state.master,
        versions: state.versions,
        corruptVersions: state.corruptVersions,
        layouts: summaries,
        snapshot,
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
      this.anchorChoices(vaultRoot, next, []);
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
      this.anchorSavedMaster(vaultRoot, collectReferencedShotIdsFromVersion(version));
      return saveVersion(vaultRoot, version, options);
    });
  }

  async createVersion(input: Parameters<typeof createVersion>[1]): Promise<PortfolioReply<LoadedRecord<Version>>> {
    return this.runSafe(async () => {
      const vaultRoot = this.requireVaultRoot();
      await this.archiveService.assertVaultWritable();
      this.anchorSavedMaster(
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
      this.anchorSavedMaster(vaultRoot);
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

      const cacheKey = cacheKeyForFit(
        snapshot,
        master,
        version,
        customLoaded.map((l) => l.id),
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
      const state = this.loadStateSync(vaultRoot);
      const master = input.masterOverride
        ? this.withSavedShotRefs(state.master.data, input.masterOverride)
        : state.master.data;
      const version =
        input.versionOverride ??
        state.versions.find((v) => v.data.id === input.versionId)?.data;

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
        imageRegistry: this.imageRegistry,
        rendererFactory:
          this.rendererFactory ?? (() => createElectronPortfolioRenderer(this.imageRegistry)),
        exportName: input.exportName,
        outputPath: input.outputPath,
        initialFitHints: input.fitHints,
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
