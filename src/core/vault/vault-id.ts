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

/** Reads the vault id without creating anything; null when the vault has no state file yet. */
export function readVaultId(vaultRoot: string): string | null {
  const statePath = vaultStatePath(vaultRoot);
  try {
    const raw = fs.readFileSync(statePath, 'utf8');
    const parsed = JSON.parse(raw) as { vaultId?: unknown };
    return typeof parsed.vaultId === 'string' && /^[0-9a-f-]{36}$/i.test(parsed.vaultId)
      ? parsed.vaultId
      : null;
  } catch {
    return null;
  }
}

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
  throw new Error(
    `${filePath} is damaged and was not overwritten; a copy was kept at ${copyPath}. ` +
      'Restore the file from a backup, or delete it to start with a new one.',
    { cause },
  );
}

/**
 * Reads the vault id, minting one only when there is no vault.json or it is valid JSON without an id.
 * Anything else throws: a new id would orphan the index and any pending recovery record.
 */
export function readOrCreateVaultId(vaultRoot: string): string {
  const statePath = vaultStatePath(vaultRoot);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });

  const parsed = readJsonObjectForUpdate(statePath);
  const existing = parsed.vaultId;
  if (typeof existing === 'string' && /^[0-9a-f-]{36}$/i.test(existing)) {
    return existing;
  }
  if (existing !== undefined && existing !== null) {
    throw new Error(`${statePath} holds an invalid vaultId; it was not overwritten.`);
  }

  return writeNewVaultId(statePath, parsed);
}

/** Gives a copied vault its own identity; everything else in its vault.json stays. */
export function replaceVaultId(vaultRoot: string): string {
  const statePath = vaultStatePath(vaultRoot);
  return writeNewVaultId(statePath, readJsonObjectForUpdate(statePath));
}

function writeNewVaultId(statePath: string, parsed: Record<string, unknown>): string {
  const vaultId = crypto.randomUUID();
  const next = { ...parsed, vaultId };
  const tmpPath = path.join(
    path.dirname(statePath),
    `.vault-id-tmp-${process.pid}-${crypto.randomUUID()}`,
  );
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, statePath);
  return vaultId;
}
