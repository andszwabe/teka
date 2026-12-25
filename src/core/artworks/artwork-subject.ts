import path from 'node:path';

/**
 * The typed rename subject (P-1 / R-01 / D-107): a rename is addressed to an artwork identified by its
 * inventory number, resolved from the index — never to a folder path the UI happened to hold. The old
 * signature took `folderPath` alone, so "rename artwork" fired on an exhibition view renamed the show
 * folder and retitled every work in it. The subject is resolved FROM THE INDEX, and the service refuses
 * when the folder and the inventory number disagree.
 */

export interface ArtworkSubject {
  artworkInvNo: string;
  /** The folder that owns the work's primary files (NFC, absolute). */
  folderPath: string;
  /** The artwork row's current title — a slug-stable title change still rewrites embedded labels. */
  currentTitle: string | null;
  year: string | null;
  heightCm: number | null;
  widthCm: number | null;
  depthCm: number | null;
  /** File ids of the work's primary files inside the folder. */
  fileIds: string[];
  /** Absolute NFC paths of every indexed file under the folder (the rename's file scope). */
  filePaths: string[];
}

export type ArtworkSubjectResolution =
  | { kind: 'resolved'; subject: ArtworkSubject }
  | { kind: 'error'; error: string };

interface SubjectDb {
  getFilesUnderFolder(folderPath: string): Array<{
    fileId: string;
    rawFsPath: string;
    isDataless: boolean;
  }>;
  getPrimaryArtworkRefsForFiles(
    fileIds: readonly string[],
  ): Array<{ artworkInvNo: string; fileId: string }>;
  getReferencingFilesForArtwork(
    artworkInvNo: string,
  ): Array<{ file: { fileId: string; rawFsPath: string }; refRole: string }>;
  getArtworkRenameFacts(
    artworkInvNo: string,
  ): {
    title: string | null;
    year: string | null;
    heightCm: number | null;
    widthCm: number | null;
    depthCm: number | null;
  } | null;
}

/**
 * Resolves the subject for `folderPath` from the index. Refuses when the folder holds no indexed files,
 * when its files reference no artwork (it is not an artwork folder — a show folder, an event folder),
 * when it owns more than one inventory number (an artwork folder must hold exactly one work), or when
 * the work's primary files are not all inside the folder (the folder does not own the invNo).
 */
export function resolveArtworkSubject(db: SubjectDb, folderPath: string): ArtworkSubjectResolution {
  const folder = path.resolve(folderPath);
  const files = db.getFilesUnderFolder(folder);
  if (files.length === 0) {
    return { kind: 'error', error: `No indexed files under ${path.basename(folder)}.` };
  }

  const primaryRefs = db.getPrimaryArtworkRefsForFiles(files.map((f) => f.fileId));
  // `DERIVED:…` inventory numbers are scanner-minted pseudo-works for untagged files (entity-identity:
  // `DERIVED:<title-slug>:<year>`). Two tolerate-and-exclude rules keep the subject honest:
  // 1. When real works anchor here, pseudo-works from stray files (a hand-dropped camera original, D-94)
  //    are not second artworks.
  // 2. When everything is pseudo (untagged folder), D-110 still decides: the folder IS the artwork's box
  //    and is named after it, so the folder's artwork is the pseudo-work whose title slug the folder name
  //    carries. A pseudo-work whose slug matches nothing in the folder name is a tolerated stray, not a
  //    second artwork. If several slugs match — genuinely ambiguous — refuse.
  const allInvNos = Array.from(new Set(primaryRefs.map((r) => r.artworkInvNo)));
  const realInvNos = allInvNos.filter((inv) => !inv.startsWith('DERIVED:'));
  const folderBase = path.basename(folder).toLowerCase();
  const invNos =
    realInvNos.length > 0
      ? realInvNos
      : allInvNos.length > 1
        ? allInvNos.filter((inv) => {
            const slug = inv.split(':')[1]?.toLowerCase() ?? '';
            return slug.length > 0 && folderBase.includes(slug);
          })
        : allInvNos;
  if (invNos.length === 0) {
    return {
      kind: 'error',
      error: `${path.basename(folder)} is not an artwork folder — no work's inventory number is anchored here. Rename it as what it is (a show or event folder), not as an artwork.`,
    };
  }
  if (invNos.length > 1) {
    return {
      kind: 'error',
      error: `${path.basename(folder)} holds more than one inventory number (${invNos.join(', ')}) — refusing: renaming it would retitle works it does not own.`,
    };
  }
  const artworkInvNo = invNos[0];

  // The folder must own every primary reference of this invNo — otherwise it is a view folder that
  // happens to reference the work, not the work's folder.
  const primaryFiles = db
    .getReferencingFilesForArtwork(artworkInvNo)
    .filter((r) => r.refRole === 'primary');
  const outside = primaryFiles.filter(
    (r) => !path.resolve(r.file.rawFsPath).startsWith(`${folder}${path.sep}`),
  );
  if (outside.length > 0) {
    return {
      kind: 'error',
      error: `${path.basename(folder)} is not the folder that owns inventory number ${artworkInvNo} — the work's primary files live elsewhere.`,
    };
  }

  const row = db.getArtworkRenameFacts(artworkInvNo);
  return {
    kind: 'resolved',
    subject: {
      artworkInvNo,
      folderPath: folder,
      currentTitle: row?.title ?? null,
      year: row?.year ?? path.basename(path.dirname(folder)) ?? null,
      heightCm: row?.heightCm ?? null,
      widthCm: row?.widthCm ?? null,
      depthCm: row?.depthCm ?? null,
      fileIds: Array.from(new Set(primaryRefs.map((r) => r.fileId))),
      filePaths: files.map((f) => path.resolve(f.rawFsPath)),
    },
  };
}
