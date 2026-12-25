import path from 'node:path';
import { buildArtworkFolderName, type ArtworkFolderParams } from '../naming/engine';
import { classifyImageRole } from '../scanner/classify';

/**
 * Renaming an artwork is one operation (D-81, sweep batch B4). This module is the plan half: given the folder that exists
 * and the title the artist typed, work out every rename that has to happen and refuse the whole thing if any of them would
 * collide. Execution belongs to the caller, in one journaled transaction, so a crash leaves either the old name or the new
 * one everywhere — never a folder renamed and files left behind.
 *
 * Three things never change during a rename: the inventory number, `xmpMM:OriginalDocumentID`, and the content. A rename is
 * a label change, and identity is content (D-100).
 */

export interface ArtworkRenameInput {
  /** Current artwork folder, absolute. */
  folderPath: string;
  /** Every file inside that folder, absolute, including files in `_master/`. */
  filePaths: readonly string[];
  newTitle: string;
  /** Folder names already taken in the year directory — a duplicate is refused, never merged. */
  siblingFolderNames?: readonly string[];
  untitledWord?: string;
  year: string;
  heightCm: number | null;
  widthCm: number | null;
  depthCm?: number | null;
  /**
   * Absolute year directory the work now belongs to. When given, the folder target lives under it instead of
   * beside the current folder; absent keeps the existing behaviour (rename in place).
   */
  targetYearDir?: string;
}

export interface FileRename {
  from: string;
  to: string;
}

export interface ArtworkRenamePlan {
  folderRename: FileRename;
  /** Child folders that carry the artwork base, e.g. `<work>_master`. */
  subfolderRenames: FileRename[];
  /** Never holds a camera original or a sidecar: those keep their names (D-82). */
  fileRenames: FileRename[];
  /** Reasons the rename must not happen. Empty means safe to execute. */
  conflicts: string[];
}

function isInside(folder: string, candidate: string): boolean {
  const rel = path.relative(folder, candidate);
  return rel.length > 0 && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** True when `name` is the base itself, or the base followed by `_` or `.` — `Work` never claims `Work2_master.tif`. */
function carriesBase(name: string, base: string): boolean {
  return name.startsWith(base) && (name.length === base.length || /[_.]/.test(name[base.length]));
}

function isRawOrSidecar(filePath: string): boolean {
  const role = classifyImageRole(path.extname(filePath), false);
  return role === 'raw' || role === 'sidecar';
}

function untitledParts(folderName: string): { dateIso: string; seq: number } | null {
  const match = folderName.match(/untitled-\((\d{4}-\d{2}-\d{2})\)-(\d{2,})/);
  if (!match) return null;
  return { dateIso: match[1], seq: Number(match[2]) };
}

/**
 * Builds the plan. The title and the dimensions both shape the folder's base, so changing either renames the folder and
 * every file named after it; a year change moves the folder into its new year directory. Every file keeps its own tier,
 * variant, sequence and extension, so only the base moves.
 */
export function planArtworkRename(input: ArtworkRenameInput): ArtworkRenamePlan {
  const folderPath = path.resolve(input.folderPath);
  const parentDir = path.dirname(folderPath);
  const targetDir = input.targetYearDir ? path.resolve(input.targetYearDir) : parentDir;
  const currentFolderName = path.basename(folderPath);
  const conflicts: string[] = [];

  const items = input.filePaths
    .map((p) => path.resolve(p))
    .filter((p) => isInside(folderPath, p))
    .sort();

  if (items.length === 0) {
    conflicts.push(`Nothing to rename: ${currentFolderName} holds no files.`);
  }

  const title = input.newTitle.trim();
  const dimensions: Pick<ArtworkFolderParams, 'year' | 'heightCm' | 'widthCm' | 'depthCm'> = {
    year: input.year,
    heightCm: input.heightCm ?? 0,
    widthCm: input.widthCm ?? 0,
    depthCm: input.depthCm ?? null,
  };

  let folderParams: ArtworkFolderParams;
  if (title) {
    folderParams = { ...dimensions, title };
  } else {
    const kept = untitledParts(currentFolderName) ?? {
      dateIso: new Date().toISOString().slice(0, 10),
      seq: 1,
    };
    folderParams = {
      ...dimensions,
      title: '',
      untitled: {
        word: input.untitledWord?.trim() || 'untitled',
        dateIso: kept.dateIso,
        seq: kept.seq,
      },
    };
  }

  const newFolderName = buildArtworkFolderName(folderParams);

  // Nothing changes when the base is the same AND the folder stays in the same year directory. A same-named folder in
  // ANOTHER year directory is a move, not a no-op — and it still has to clear the sibling check below.
  if (newFolderName === currentFolderName && targetDir === parentDir) {
    return {
      folderRename: { from: folderPath, to: folderPath },
      subfolderRenames: [],
      fileRenames: [],
      conflicts,
    };
  }

  if ((input.siblingFolderNames ?? []).includes(newFolderName)) {
    conflicts.push(
      `An artwork folder named "${newFolderName}" already exists — renaming would merge two works.`,
    );
  }

  // Child folders of the artwork carry its base too (`<work>_master`); a file inside one keeps its directory, so the
  // directory has to move with it.
  const childDirs = Array.from(
    new Set(
      items
        .map((p) => path.relative(folderPath, path.dirname(p)).split(path.sep)[0])
        .filter((dir) => dir && dir !== '.' && carriesBase(dir, currentFolderName)),
    ),
  ).sort();
  const subfolderRenames: FileRename[] = childDirs.map((dir) => ({
    from: path.join(folderPath, dir),
    to: path.join(folderPath, `${newFolderName}${dir.slice(currentFolderName.length)}`),
  }));
  const renamable = items.filter((filePath) => !isRawOrSidecar(filePath));
  const fileRenames: FileRename[] = renamable.map((filePath) => {
    const dir = path.dirname(filePath);
    const fileName = path.basename(filePath);
    // A file named after the artwork carries its base: swap the base and keep tier, variant, sequence and extension.
    // A file that does not is left alone.
    const nextName = carriesBase(fileName, currentFolderName)
      ? `${newFolderName}${fileName.slice(currentFolderName.length)}`
      : fileName;
    // The file keeps its directory: the child folder is moved as a whole afterwards, so a file never lands in a
    // directory that does not exist yet.
    return { from: filePath, to: path.join(dir, nextName) };
  });

  const targets = new Set<string>();
  for (const rename of fileRenames) {
    if (targets.has(rename.to)) {
      conflicts.push(`Two files would be renamed to the same name: ${path.basename(rename.to)}`);
    }
    targets.add(rename.to);
  }

  return {
    folderRename: { from: folderPath, to: path.join(targetDir, newFolderName) },
    subfolderRenames,
    fileRenames,
    conflicts,
  };
}
