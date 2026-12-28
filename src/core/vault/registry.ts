import fs from 'node:fs';
import path from 'node:path';
import type { VaultEntry, VaultFolderCheck } from '../../shared/types';
import { normalizePathNfc } from '../naming/unicode';
import { readVaultId, vaultStatePath } from './vault-id';

/**
 * Finding vaults again (D-164). A vault is its id in `<vault>/.teka/vault.json`; the paths TEKA remembers
 * are only where it was last seen. Everything here reads; nothing is written into a folder that was only
 * looked at.
 */

/** An entry as `preferences.json` keeps it. */
export interface StoredVault extends VaultEntry {
  /** Where the vault was before, newest first: a hint where to look, never proof. */
  previousPaths?: string[];
}

export class VaultFolderError extends Error {
  readonly code: 'VAULT_COPY' | 'NOT_A_VAULT' | 'VAULT_MISSING';

  constructor(code: VaultFolderError['code'], message: string) {
    super(message);
    this.name = 'VaultFolderError';
    this.code = code;
  }
}

const MAX_PREVIOUS_PATHS = 5;
/** A folder with more entries than this is not a place vaults are kept side by side. */
const MAX_SIBLINGS = 1000;

/** False for the path-derived ids (`v_…`) of lists written before D-164; opening the vault replaces them. */
export function isVaultId(id: string): boolean {
  return /^[0-9a-f-]{36}$/i.test(id);
}

export function isSamePath(a: string, b: string): boolean {
  return normalizePathNfc(path.resolve(a)) === normalizePathNfc(path.resolve(b));
}

/** The same folder on disk, also through a link. */
function isSameFolder(a: string, b: string): boolean {
  if (isSamePath(a, b)) return true;
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
}

/**
 * True when the remembered folder does not answer as this vault: it is gone, its drive is not connected
 * (an empty mount point included), or another vault sits there now. A `vault.json` that is there but cannot
 * be read does not count as missing: opening it reports the damage.
 */
export function isVaultMissing(vault: VaultEntry): boolean {
  try {
    if (!fs.statSync(vault.path).isDirectory()) return true;
  } catch {
    return true;
  }
  if (!isVaultId(vault.id)) return false;
  if (!fs.existsSync(vaultStatePath(vault.path))) return true;
  const found = readVaultId(vault.path);
  return found !== null && found !== vault.id;
}

/**
 * What a folder is to the list. `recordedRoot` tells where the vault with an id was last open; it is asked
 * only to recognise a moved vault whose entry still has a path-derived id.
 */
export function checkVaultFolder(
  vaults: readonly StoredVault[],
  folder: string,
  recordedRoot: (vaultId: string) => string | null,
): VaultFolderCheck<StoredVault> {
  const id = readVaultId(folder);
  if (id === null) {
    const here = vaults.find((v) => isSamePath(v.path, folder) && !isVaultMissing(v));
    if (here) return { status: 'listed', vault: here };
    // A damaged vault.json is still a vault: opening it says what is wrong.
    return { status: fs.existsSync(vaultStatePath(folder)) ? 'new' : 'not-a-vault' };
  }
  let vault = vaults.find((v) => (isVaultId(v.id) ? v.id : readVaultId(v.path)) === id);
  if (!vault) {
    const lost = vaults.filter((v) => !isVaultId(v.id) && isVaultMissing(v));
    const root = lost.length > 0 ? recordedRoot(id) : null;
    vault = root === null ? undefined : lost.find((v) => isSamePath(v.path, root));
  }
  if (!vault) return { status: 'new' };
  if (isSamePath(vault.path, folder)) return { status: 'listed', vault };
  if (isVaultMissing(vault)) return { status: 'moved', vault };
  return { status: isSameFolder(vault.path, folder) ? 'listed' : 'copy', vault };
}

/** The places a vault was before, after it moved from `vault.path` to `to`. */
export function previousPathsAfterMove(vault: StoredVault, to: string): string[] {
  const older = [vault.path, ...(vault.previousPaths ?? [])].filter((p) => !isSamePath(p, to));
  return older
    .filter((p, index) => older.findIndex((other) => isSamePath(other, p)) === index)
    .slice(0, MAX_PREVIOUS_PATHS);
}

/**
 * Where a missing vault may be now: the places it was before, and the folders beside them, which finds a
 * folder that was only renamed. One level, no search of the disk; the user confirms the result.
 */
export function findVaultFolders(vault: StoredVault): string[] {
  if (!isVaultId(vault.id)) return [];
  const places = [vault.path, ...(vault.previousPaths ?? [])];
  const candidates = [...places];
  for (const parent of new Set(places.map((place) => path.dirname(place)))) {
    try {
      const names = fs.readdirSync(parent);
      if (names.length > MAX_SIBLINGS) continue;
      candidates.push(...names.map((name) => path.join(parent, name)));
    } catch {
      // Not there now, or not readable: nothing to offer from here.
    }
  }
  const found: string[] = [];
  for (const candidate of candidates) {
    if (readVaultId(candidate) !== vault.id) continue;
    if (!found.some((other) => isSameFolder(other, candidate))) found.push(candidate);
  }
  return found;
}
