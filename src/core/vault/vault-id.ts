import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The vault's own identity, stored in the vault per D-113 / RESEARCH-5 §6(1): `<vault>/.teka/vault.json`
 * carries `vaultId` (a UUID minted once). The index in app data is keyed by this id, not by a hash of the
 * vault path — so moving or renaming a vault keeps its index and its pending transaction record, and a
 * rename looks like what it is, not like "TEKA forgot my archive".
 *
 * This is a cheap, independent read (not the full VaultVocabularyService load): resolving cache paths must
 * not depend on the vocabulary subsystem being open. A vaultId minted here lands in vault.json and the
 * vocabulary service round-trips it inside `extras`, so the two never disagree.
 */

const VAULT_STATE_DIR = '.teka';
const VAULT_STATE_FILE = 'vault.json';

export function vaultStatePath(vaultRoot: string): string {
  return path.join(path.resolve(vaultRoot), VAULT_STATE_DIR, VAULT_STATE_FILE);
}

/** False for the path-derived ids (`v_…`) of lists written before D-164; opening the vault replaces them. */
export function isVaultId(id: string): boolean {
  return /^[0-9a-f-]{36}$/i.test(id);
}

/** Reads the vault id without creating anything; null when the vault has no state file yet. */
export function readVaultId(vaultRoot: string): string | null {
  const statePath = vaultStatePath(vaultRoot);
  try {
    const raw = fs.readFileSync(statePath, 'utf8');
    const parsed = JSON.parse(raw) as { vaultId?: unknown };
    return typeof parsed.vaultId === 'string' && isVaultId(parsed.vaultId)
      ? parsed.vaultId
      : null;
  } catch {
    return null;
  }
}

/** The file was read and is not a JSON object. A file that could not be read is never called damaged. */
export class DamagedJsonError extends Error {}

/**
 * Reads a JSON object that is about to be merged into and written back. A missing file is `{}`; a
 * damaged or unreadable one throws, because merging into nothing would erase everything it held.
 *
 * The damaged bytes are copied to `<file>.corrupt-<hash>` and the file itself stays where it is:
 * moving it away would make the next attempt look like a first run and start from empty after all.
 * It also lets a half-synced file heal by itself. The hash keeps repeated attempts to one copy.
 */
export function readJsonObjectForUpdate(filePath: string): Record<string, unknown> {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error(`Cannot read ${filePath}; nothing was changed.`, { cause: err });
  }

  let parsed: unknown;
  let cause: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    cause = err;
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }

  const digest = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 12);
  const copyPath = `${filePath}.corrupt-${digest}`;
  if (!fs.existsSync(copyPath)) fs.writeFileSync(copyPath, bytes);
  throw new DamagedJsonError(
    `${filePath} is damaged and was not overwritten; a copy was kept at ${copyPath}. ` +
      'Restore the file from a backup, or delete it to start with a new one.',
    { cause },
  );
}

/**
 * Reads the vault id, minting one only when there is no vault.json or it is valid JSON without an id.
 * Anything else throws: a new id would orphan the index and any pending recovery record. So does a vault
 * folder that is not there: only `.teka` is ever created.
 */
export function readOrCreateVaultId(vaultRoot: string): string {
  const statePath = vaultStatePath(vaultRoot);
  const parsed = readJsonObjectForUpdate(statePath);
  const existing = parsed.vaultId;
  if (typeof existing === 'string' && isVaultId(existing)) {
    return existing;
  }
  if (existing !== undefined && existing !== null) {
    throw new Error(`${statePath} holds an invalid vaultId; it was not overwritten.`);
  }

  createStateDir(vaultRoot);
  return writeVaultId(statePath, parsed, crypto.randomUUID());
}

/** Gives a copied vault its own identity; everything else in its vault.json stays. */
export function replaceVaultId(vaultRoot: string): string {
  const statePath = vaultStatePath(vaultRoot);
  return writeVaultId(statePath, readJsonObjectForUpdate(statePath), crypto.randomUUID());
}

/**
 * Writes the id of the open vault back into its folder after `.teka` or `vault.json` was lost. The bytes of
 * a damaged file are kept beside it; a folder that says it is another vault is refused.
 */
export function restoreVaultId(vaultRoot: string, vaultId: string): void {
  const statePath = vaultStatePath(vaultRoot);
  let parsed: Record<string, unknown> = {};
  try {
    parsed = readJsonObjectForUpdate(statePath);
  } catch (err) {
    if (!(err instanceof DamagedJsonError)) throw err;
  }
  const existing = parsed.vaultId;
  if (typeof existing === 'string' && isVaultId(existing) && existing !== vaultId) {
    throw new Error(`Another vault is at ${path.resolve(vaultRoot)}. Nothing was changed.`);
  }
  createStateDir(vaultRoot);
  writeVaultId(statePath, parsed, vaultId);
}

/** Not recursive: a vault folder that was moved away must not come back empty. */
function createStateDir(vaultRoot: string): void {
  try {
    fs.mkdirSync(path.dirname(vaultStatePath(vaultRoot)));
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === 'EEXIST') return;
    if (code !== 'ENOENT') throw err;
    throw new Error(`The vault folder is not there: ${path.resolve(vaultRoot)}. Nothing was changed.`, {
      cause: err,
    });
  }
}

function writeVaultId(
  statePath: string,
  parsed: Record<string, unknown>,
  vaultId: string,
): string {
  const next = { ...parsed, vaultId };
  const tmpPath = path.join(
    path.dirname(statePath),
    `.vault-id-tmp-${process.pid}-${crypto.randomUUID()}`,
  );
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, statePath);
  return vaultId;
}
