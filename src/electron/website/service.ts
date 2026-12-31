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
import { buildPortfolioSnapshot } from '../../core/portfolio/snapshot';
import type { Snapshot } from '../../core/portfolio/types';
import { readVaultId } from '../../core/vault/vault-id';
import { planWebsiteKit, renderWebsiteKit, type WebsiteImageSize } from '../../core/website/kit';
import { WebsiteExportError, websiteKitPath, writeWebsiteKit } from '../../core/website/write';
import type { ImageStack } from '../../shared/types';
import { collectCatalogueInput } from '../portfolio/catalogue-input';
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

const FAILED =
  'TEKA could not create the website files. Your previous export is unchanged. Check that the vault folder is available, then try again.';

/** A photo that exists only in the cloud would silently drop out of the kit. */
function assertPhotosDownloaded(snapshot: Snapshot, stacks: readonly ImageStack[]): void {
  const included = new Set(snapshot.works.map((w) => w.id));
  for (const stack of stacks) {
    if (stack.assetRole !== 'work_stack' || isConflictCopy(stack)) continue;
    if (!stack.metadata?.artworks?.some((a) => included.has(a.invNo?.trim() ?? ''))) continue;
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
  export(): Promise<WebsiteExportResult> {
    const run = this.queue.then(() => this.exportNow());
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

  private async exportNow(): Promise<WebsiteExportResult> {
    const vaultRoot = this.archiveService.getOpenVaultRoot();
    if (!vaultRoot) {
      throw new WebsiteExportError('Open a vault first, then export the website files.');
    }
    try {
      await this.archiveService.assertVaultWritable();
      return await this.build(vaultRoot);
    } catch (err) {
      if (err instanceof WebsiteExportError) throw err;
      console.warn('[TEKA] Website export failed:', err);
      throw new WebsiteExportError(FAILED);
    }
  }

  private async build(vaultRoot: string): Promise<WebsiteExportResult> {
    const input = await collectCatalogueInput(this.archiveService, vaultRoot);
    const snapshot = buildPortfolioSnapshot({ ...input, destination: 'website' });
    assertPhotosDownloaded(snapshot, input.stacks);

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
      if (prepared?.status !== 'ready') {
        const name = entry ? `“${entry.file.fileNameNfc}”` : 'One photo';
        throw new WebsiteExportError(
          `${name} could not be read, so the website files were not created and your previous export is unchanged. Check that the photo is in your vault and opens, then export again.`,
        );
      }
      const { width, height } = await sharp(prepared.path).metadata();
      images.set(planned.file, prepared.path);
      sizes.set(planned.shotId, { width: width ?? 0, height: height ?? 0 });
    }

    const kitPath = await writeWebsiteKit(vaultRoot, {
      texts: renderWebsiteKit(snapshot, plan, sizes),
      images,
    });
    return { path: kitPath, workCount: snapshot.works.length, imageCount: images.size };
  }
}
