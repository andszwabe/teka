import fs from 'node:fs';
import path from 'node:path';

import { toNfc } from '../naming/unicode';

/**
 * Containment for paths that come out of stored or synced data (`session.json`, the metadata journal).
 * Such a path is a claim, not a fact: it is resolved against the open vault and refused when it leaves it.
 */

const segmentsOf = (value: string): string[] =>
  path.resolve(value).split(path.sep).filter(Boolean);

/** The part of `target` below `root`, keeping its on-disk spelling; null for `root` itself and anything outside. */
function segmentsBelow(root: string, target: string): string[] | null {
  const rootSegments = segmentsOf(root);
  const segments = segmentsOf(target);
  if (segments.length <= rootSegments.length) return null;
  // The same folder can be spelled NFC or NFD (the index stores NFC, macOS may hand back NFD).
  if (!rootSegments.every((segment, index) => toNfc(segment) === toNfc(segments[index]))) return null;
  return segments.slice(rootSegments.length);
}

/** The form a vault path is stored in: relative to the vault, `/`-separated. Throws for a path outside it. */
export function toVaultRelativePath(vaultRoot: string, target: string): string {
  const below = segmentsBelow(vaultRoot, target);
  if (below === null) throw new Error(`This is outside the open vault, so TEKA did not use it: ${target}`);
  return below.join('/');
}

/**
 * How `ops.sqlite` stores a path (D-165): relative when it is in the vault, so it stays true when the vault
 * moves, and unchanged when it is not (an import's source, staging in the app's cache).
 */
export function toStoredPath(vaultRoot: string, target: string): string {
  return segmentsBelow(vaultRoot, target)?.join('/') ?? target;
}

/**
 * The absolute path a stored one names in this vault, or null when it escapes. Older records hold absolute
 * paths; they are held to the same rule.
 */
export function resolveVaultPath(vaultRoot: string, stored: string): string | null {
  const below = segmentsBelow(
    vaultRoot,
    path.isAbsolute(stored) ? stored : path.join(vaultRoot, stored),
  );
  return below === null ? null : path.join(path.resolve(vaultRoot), ...below);
}

/**
 * True when the folder holding `target` really is inside `root` once symlinks are followed. The entry itself is
 * not followed: moving or replacing a link acts on the link. Folders that do not exist yet are created below the
 * nearest one that does, so that one decides.
 */
export function isReallyInside(root: string, target: string): boolean {
  if (segmentsBelow(root, target) === null) return false;
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    return false;
  }
  let dir = path.dirname(path.resolve(target));
  while (fs.lstatSync(dir, { throwIfNoEntry: false }) === undefined) {
    const parent = path.dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
  try {
    const realDir = fs.realpathSync(dir);
    return realDir === realRoot || segmentsBelow(realRoot, realDir) !== null;
  } catch {
    return false; // A dangling link leads nowhere that can be proven to be inside.
  }
}

export type OpenableVaultFolderResult =
  | { ok: true; fsPath: string }
  | { ok: false; message: string };

function isSameOrBelow(root: string, target: string): boolean {
  const rootSegments = segmentsOf(root);
  const targetSegments = segmentsOf(target);
  if (targetSegments.length < rootSegments.length) return false;
  return rootSegments.every((segment, index) => toNfc(segment) === toNfc(targetSegments[index]));
}

/**
 * Validates that `targetFolder` is an existing directory inside `vaultRoot` (or `vaultRoot` itself)
 * and does not escape via `..` or symlinks before opening it in the OS file manager.
 */
export function resolveOpenableVaultFolder(
  vaultRoot: string,
  targetFolder: string,
): OpenableVaultFolderResult {
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(vaultRoot);
  } catch {
    return {
      ok: false,
      message: 'The open vault folder could not be found on disk.',
    };
  }

  const candidate = path.isAbsolute(targetFolder)
    ? path.resolve(targetFolder)
    : path.resolve(vaultRoot, targetFolder);
  if (!isSameOrBelow(vaultRoot, candidate)) {
    return {
      ok: false,
      message: 'This folder is outside the open vault, so TEKA did not open it.',
    };
  }

  let stats: fs.Stats;
  try {
    stats = fs.statSync(candidate);
  } catch {
    return {
      ok: false,
      message: 'This folder could not be found on disk.',
    };
  }
  if (!stats.isDirectory()) {
    return {
      ok: false,
      message: 'This folder could not be found on disk.',
    };
  }

  let realTarget: string;
  try {
    realTarget = fs.realpathSync(candidate);
  } catch {
    return {
      ok: false,
      message: 'This folder could not be found on disk.',
    };
  }
  if (!isSameOrBelow(realRoot, realTarget)) {
    return {
      ok: false,
      message: 'This folder points outside the open vault, so TEKA did not open it.',
    };
  }

  return { ok: true, fsPath: realTarget };
}
