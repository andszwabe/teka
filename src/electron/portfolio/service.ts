import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, shell } from 'electron';
import type { ArchiveService } from '../../core/archive-service';
import { resolveArchiveCachePaths } from '../../core/db/paths';
import {
  discoverCustomLayouts,
  loadBuiltInLayouts,
  resolveBuiltInLayoutsDir,
} from '../../core/layouts/loader';
import type { CustomLayoutEntry, LoadedLayout, RenderMode } from '../../core/layouts/types';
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
  loadPortfolio,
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
import type { ImageStack } from '../../shared/types';
import { measureOverflowConservative, runFitCheck } from './fit-check';
import {
  PortfolioImageRegistry,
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

  private async readAccompanyingDescription(textStacks: readonly ImageStack[]): Promise<string | null> {
    const sorted = [...textStacks].sort((a, b) => a.baseName.localeCompare(b.baseName));
    for (const stack of sorted) {
      const firstFile = stack.files.find((f) => !f.isDataless);
      if (!firstFile) continue;
      const snippet = await this.archiveService.readTextSnippet(firstFile.fileId, 16_000);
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

    const projectDescriptions: Record<ProjectId, string | null> = {};
    for (const ev of events) {
      const detail = this.archiveService.listEventDetail(ev.eventId);
      if (detail && detail.texts.length > 0) {
        const desc = await this.readAccompanyingDescription(detail.texts);
        if (desc) projectDescriptions[ev.eventId] = desc;
      }
    }

    const workDescriptions: Record<WorkId, string | null> = {};
    for (const art of artworks) {
      const folder = art.thumbnailFile?.parentDirNfc;
      if (!folder) continue;
      const textStacks = stacks.filter(
        (s) => s.assetRole === 'accompanying_text' && s.logicalParentDirNfc === folder,
      );
      if (textStacks.length > 0) {
        const desc = await this.readAccompanyingDescription(textStacks);
        if (desc) workDescriptions[art.artworkInvNo] = desc;
      }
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
      return saveMaster(vaultRoot, master, options);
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
      return saveVersion(vaultRoot, version, options);
    });
  }

  async createVersion(input: Parameters<typeof createVersion>[1]): Promise<PortfolioReply<LoadedRecord<Version>>> {
    return this.runSafe(async () => {
      const vaultRoot = this.requireVaultRoot();
      await this.archiveService.assertVaultWritable();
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
      const master = input.masterOverride ?? state.master.data;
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
      const master = input.masterOverride ?? state.master.data;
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
