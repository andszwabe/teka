/**
 * Gathers the open vault's catalogue for `buildPortfolioSnapshot`. Shared by Portfolio and the
 * website kit; imports nothing from `electron`, so it can run headlessly.
 */
import type { ArchiveService } from '../../core/archive-service';
import { isConflictCopy } from '../../core/identity/conflict-copy';
import type { BuildPortfolioSnapshotInput } from '../../core/portfolio/snapshot';
import type { ProjectId, WorkId } from '../../core/portfolio/types';
import { loadShotPresentation } from '../../core/vault/presentation';
import type { FileRecord, ImageStack } from '../../shared/types';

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
  const userProfile = archiveService.getUserProfile();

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
    vaultProfile: { displayName: userProfile.displayName, artistProfile },
    artist: { name: artistProfile.artistName || userProfile.displayName || '', contact: null },
    workDescriptions,
    projectDescriptions,
    orderByFileId: presentation.orderByFileId,
    coverByShotKey: presentation.coverByShotKey,
  };
}
