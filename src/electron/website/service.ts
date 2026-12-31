/**
 * Exports the website kit from the open vault. Imports nothing from `electron`, so agents and
 * scripts can call it without the window. Nothing is uploaded.
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { ArchiveService } from '../../core/archive-service';
import { resolveArchiveCachePaths } from '../../core/db/paths';
import { isConflictCopy } from '../../core/identity/conflict-copy';
import {
  filterSnapshotExcludedWorks,
  filterSnapshotVisibleShots,
} from '../../core/portfolio/resolve';
import { PortfolioCorruptFileError, PortfolioSchemaError } from '../../core/portfolio/schema';
import { buildPortfolioSnapshot, stackHasDestination } from '../../core/portfolio/snapshot';
import type { ShotId, VersionId, WorkId } from '../../core/portfolio/types';
import { readVaultId } from '../../core/vault/vault-id';
import { planWebsiteKit, renderWebsiteKit, type WebsiteImageSize } from '../../core/website/kit';
import { WebsiteExportError, websiteKitPath, writeWebsiteKit } from '../../core/website/write';
import type { ImageStack } from '../../shared/types';
import {
  PortfolioVersionNotFoundError,
  collectCatalogueInput,
  collectPortfolioVisibilityRules,
  computePdqByFileIdForShotRefs,
  resolveVaultShotIds,
} from '../portfolio/catalogue-input';
import {
  PORTFOLIO_EXPORT_MAX_EDGE,
  PortfolioImageRegistry,
  prepareMetadataFreeWebImage,
} from '../portfolio/images';

export interface WebsiteExportResult {
  path: string;
  workCount: number;
  imageCount: number;
}

export interface WebsiteExportOptions {
  /** When set, applies `hiddenShots` from this saved version (in addition to Master exclusions). */
  versionId?: VersionId;
}

const FAILED =
  'TEKA could not create the website files. Your previous export is unchanged. Check that the vault folder is available, then try again.';

const VAULT_CHANGED =
  'The open vault changed while TEKA was creating the website files, so nothing was written. Open the vault you want to export, then try again.';

interface ActiveVaultTarget {
  vaultRoot: string;
  resolvedRoot: string;
  diskVaultId: string | null;
  openVaultId: string | null | undefined;
}

/**
 * A photo that exists only in the cloud would silently drop out of the kit. Only photos that would
 * be published matter: marked for Website, not hidden, and belonging to a work that is not left out.
 */
function assertPhotosDownloaded(
  publishableWorkIds: ReadonlySet<WorkId>,
  stacks: readonly ImageStack[],
  hiddenShotIds: ReadonlySet<ShotId>,
  resolvedShotIdByKey: ReadonlyMap<string, ShotId>,
): void {
  for (const stack of stacks) {
    if (stack.assetRole !== 'work_stack' || isConflictCopy(stack)) continue;
    if (!stackHasDestination(stack, 'website')) continue;
    if (!stack.metadata?.artworks?.some((a) => publishableWorkIds.has(a.invNo?.trim() ?? ''))) {
      continue;
    }
    const shotId = resolvedShotIdByKey.get(stack.shotKey);
    if (shotId && hiddenShotIds.has(shotId)) continue;
    const photos = stack.files.filter((f) => ['web', 'master', 'raw'].includes(f.imageRole));
    if (photos.length > 0 && photos.every((f) => f.isDataless)) {
      throw new WebsiteExportError(
        `“${photos[0].fileNameNfc}” is stored in the cloud and not downloaded yet, so the website files were not created. Download it, then export again.`,
      );
    }
  }
}

export class WebsiteService {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly archiveService: ArchiveService) {}

  /** Builds `<vault>/_exports/website/`. One export runs at a time. */
  export(options?: WebsiteExportOptions): Promise<WebsiteExportResult> {
    const run = this.queue.then(() => this.exportNow(options));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Returns `<vault>/_exports/website/` only when both folders exist and are ordinary directories. */
  resolveExistingKitFolder(): string {
    const vaultRoot = this.archiveService.getOpenVaultRoot();
    if (!vaultRoot) {
      throw new WebsiteExportError('Open a vault first, then try again.');
    }
    const kitDir = websiteKitPath(vaultRoot);
    const exportsDir = path.dirname(kitDir);
    const exportsStat = fs.lstatSync(exportsDir, { throwIfNoEntry: false });
    const kitStat = fs.lstatSync(kitDir, { throwIfNoEntry: false });
    if (!exportsStat || !kitStat) {
      throw new WebsiteExportError(
        'TEKA could not find the website kit folder. Export the website kit again.',
      );
    }
    if (!exportsStat.isDirectory() || !kitStat.isDirectory()) {
      throw new WebsiteExportError(
        '“_exports/website” in your vault is not an ordinary folder, so TEKA could not open it.',
      );
    }
    return kitDir;
  }

  private readOpenVaultId(): string | null | undefined {
    const maybeGetter = this.archiveService as { getOpenVaultId?: () => string | null };
    return typeof maybeGetter.getOpenVaultId === 'function'
      ? maybeGetter.getOpenVaultId()
      : undefined;
  }

  private captureActiveVault(): ActiveVaultTarget {
    const vaultRoot = this.archiveService.getOpenVaultRoot();
    if (!vaultRoot) {
      throw new WebsiteExportError('Open a vault first, then export the website files.');
    }
    const resolvedRoot = path.resolve(vaultRoot);
    return {
      vaultRoot,
      resolvedRoot,
      diskVaultId: readVaultId(resolvedRoot),
      openVaultId: this.readOpenVaultId(),
    };
  }

  private assertSameActiveVault(expected: ActiveVaultTarget): void {
    const currentRoot = this.archiveService.getOpenVaultRoot();
    if (
      !currentRoot ||
      path.resolve(currentRoot) !== expected.resolvedRoot ||
      readVaultId(expected.resolvedRoot) !== expected.diskVaultId ||
      this.readOpenVaultId() !== expected.openVaultId
    ) {
      throw new WebsiteExportError(VAULT_CHANGED);
    }
  }

  private async exportNow(options?: WebsiteExportOptions): Promise<WebsiteExportResult> {
    const target = this.captureActiveVault();
    try {
      await this.archiveService.assertVaultWritable();
      this.assertSameActiveVault(target);
      return await this.build(target, options);
    } catch (err) {
      if (err instanceof WebsiteExportError) throw err;
      console.warn('[TEKA] Website export failed:', err);
      throw new WebsiteExportError(FAILED);
    }
  }

  private async build(
    target: ActiveVaultTarget,
    options?: WebsiteExportOptions,
  ): Promise<WebsiteExportResult> {
    const { vaultRoot } = target;
    const input = await collectCatalogueInput(this.archiveService, vaultRoot);
    this.assertSameActiveVault(target);

    let visibility;
    try {
      visibility = collectPortfolioVisibilityRules(vaultRoot, options);
    } catch (err) {
      if (err instanceof PortfolioCorruptFileError) {
        throw new WebsiteExportError(
          'TEKA could not read your Portfolio settings because one of its files is damaged, so the website files were not created and your previous export is unchanged. Restore the damaged Portfolio file from a backup, then try again.',
        );
      }
      if (err instanceof PortfolioVersionNotFoundError || err instanceof PortfolioSchemaError) {
        throw new WebsiteExportError(
          'The chosen portfolio version could not be found, so the website files were not created and your previous export is unchanged.',
        );
      }
      throw err;
    }

    const pdqByFileId = await computePdqByFileIdForShotRefs(input.stacks, visibility.shotRefs);
    this.assertSameActiveVault(target);

    const rawSnapshot = buildPortfolioSnapshot({
      ...input,
      shotRefs: visibility.shotRefs,
      pdqByFileId,
      destination: 'website',
    });
    const visible = filterSnapshotVisibleShots(
      rawSnapshot,
      visibility.excludedShots,
      visibility.hiddenShots,
    );
    // Works left out in Master, and works with no photo left to show, stay out entirely.
    const snapshot = filterSnapshotExcludedWorks(visible, [
      ...visibility.excludedWorks,
      ...visible.works.filter((work) => work.shots.length === 0).map((work) => work.id),
    ]);
    const hiddenShotIds = new Set<ShotId>([
      ...visibility.excludedShots,
      ...visibility.hiddenShots,
    ]);
    const resolvedShotIdByKey = resolveVaultShotIds(
      input.stacks,
      visibility.shotRefs,
      pdqByFileId,
    );
    const publishableWorkIds = new Set(input.artworks.map((a) => a.artworkInvNo));
    for (const id of visibility.excludedWorks) publishableWorkIds.delete(id);
    assertPhotosDownloaded(publishableWorkIds, input.stacks, hiddenShotIds, resolvedShotIdByKey);

    const platform = this.archiveService.getPlatform();
    const { archiveCacheDir } = resolveArchiveCachePaths(platform.getCacheBaseDir(), vaultRoot, {
      dataBaseDir: platform.getDataBaseDir(),
      vaultId: readVaultId(vaultRoot),
    });
    const cacheDir = path.join(archiveCacheDir, 'website-images');
    const registry = new PortfolioImageRegistry();
    registry.registerVaultImages({
      stacks: input.stacks,
      cacheDir,
      exiftool: this.archiveService.getExifTool(),
      shotRefs: visibility.shotRefs,
      pdqByFileId,
    });

    const plan = planWebsiteKit(snapshot);
    const images = new Map<string, string>();
    const sizes = new Map<string, WebsiteImageSize>();
    for (const planned of plan.images) {
      const entry = registry.getEntry(planned.imageKey);
      // The cache may still hold a photo that has since been moved or deleted.
      const prepared =
        entry && fs.existsSync(entry.file.rawFsPath)
          ? await prepareMetadataFreeWebImage({
              ...entry,
              imageKey: planned.imageKey,
              maxEdge: PORTFOLIO_EXPORT_MAX_EDGE,
            })
          : null;
      this.assertSameActiveVault(target);
      if (prepared?.status !== 'ready') {
        const name = entry ? `“${entry.file.fileNameNfc}”` : 'One photo';
        throw new WebsiteExportError(
          `${name} could not be read, so the website files were not created and your previous export is unchanged. Check that the photo is in your vault and opens, then export again.`,
        );
      }
      const { width, height } = await sharp(prepared.path).metadata();
      this.assertSameActiveVault(target);
      images.set(planned.file, prepared.path);
      sizes.set(planned.shotId, { width: width ?? 0, height: height ?? 0 });
    }

    this.assertSameActiveVault(target);
    const kitPath = await writeWebsiteKit(
      vaultRoot,
      {
        texts: renderWebsiteKit(snapshot, plan, sizes),
        images,
      },
      { beforeWrite: () => this.assertSameActiveVault(target) },
    );
    return { path: kitPath, workCount: snapshot.works.length, imageCount: images.size };
  }
}
