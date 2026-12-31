import path from 'node:path';
import { normalizeAccent } from '../../shared/accent';
import { readJson, writeJsonAtomic } from '../import-session/atomic-json';
import { ensureDirInVault } from './root-guard';
import { readJsonObjectForUpdate } from './vault-id';

/**
 * `<vault>/.teka/appearance.json`: the vault's accent colour (docs/71). A file of its own because
 * older TEKA builds rewrite `profile.json` and would drop a field they do not know.
 */
export const APPEARANCE_SCHEMA_VERSION = 1;

export function appearancePath(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), '.teka', 'appearance.json');
}

/** Missing, damaged or unrecognised data gives the default black-and-white look. */
export function readVaultAccent(vaultRoot: string): string | null {
  try {
    return normalizeAccent(readJson<{ accent?: unknown }>(appearancePath(vaultRoot))?.accent);
  } catch {
    return null;
  }
}

/** Keeps unknown keys; a damaged file, or one from a newer version, is not overwritten. */
export function writeVaultAccent(vaultRoot: string, accent: string | null): void {
  const filePath = appearancePath(vaultRoot);
  const current = readJsonObjectForUpdate(filePath);
  if (
    typeof current.schemaVersion === 'number' &&
    current.schemaVersion > APPEARANCE_SCHEMA_VERSION
  ) {
    throw new Error('A newer version of TEKA saved this vault’s colour, so it was not changed.');
  }
  ensureDirInVault(vaultRoot, path.dirname(filePath));
  writeJsonAtomic(
    filePath,
    { ...current, schemaVersion: APPEARANCE_SCHEMA_VERSION, accent },
    { createDir: false },
  );
}
