import { canonicalNameKey } from './name-key';
import type { VaultNameParts } from './profile';

/**
 * A vault-name ASCII stem: `canonicalNameKey` first, then hyphens for the spaces and everything non-ASCII dropped.
 * Vault-folder only — the filename slugger stays in `src/core/naming/engine.ts` (free-text guard).
 */
function vaultStem(input: string): string {
  return canonicalNameKey(input)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * The same ASCII fold as `vaultStem`, keeping the capitals as typed: `Łukasz Żak` → `Lukasz-Zak`.
 * Only the vault folder uses it, because that name is a person's name.
 */
function sanitizeNameAscii(input: string): string {
  let out = '';
  for (const ch of input.normalize('NFC')) {
    const slug = vaultStem(ch);
    if (!slug) out += /\p{M}/u.test(ch) ? '' : '-';
    else out += ch === ch.toLowerCase() ? slug : slug.charAt(0).toUpperCase() + slug.slice(1);
  }
  return out.replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
}

const VAULT_FOLDER_SUFFIX = '_teka';

/**
 * `First-Second-Surname_teka`, or `Pseudonym_teka` when there is a pseudonym. Null when a part has no
 * letters a folder name can carry: the caller refuses, because dropping the part would misname the person.
 *
 * Shared, so the path a window previews is the path the engine creates.
 */
export function buildVaultFolderName(name: VaultNameParts): string | null {
  const parts = name.pseudonym
    ? [name.pseudonym]
    : [name.firstName, name.secondName, name.surname].filter((part) => part !== '');
  const slugs = parts.map(sanitizeNameAscii);
  if (slugs.length === 0 || slugs.includes('')) return null;
  return `${slugs.join('-')}${VAULT_FOLDER_SUFFIX}`;
}

export interface VaultNameProblem {
  code: 'FIRST_NAME_REQUIRED' | 'SURNAME_REQUIRED' | 'NAME_NOT_USABLE';
  message: string;
}

/** Why a (normalized) name cannot name a vault, or null when it can. */
export function vaultNameProblem(name: VaultNameParts): VaultNameProblem | null {
  if (!name.pseudonym && !name.firstName) {
    return { code: 'FIRST_NAME_REQUIRED', message: 'Enter a first name.' };
  }
  if (!name.pseudonym && !name.surname) {
    return { code: 'SURNAME_REQUIRED', message: 'Enter a surname or a pseudonym.' };
  }
  if (!buildVaultFolderName(name)) {
    return {
      code: 'NAME_NOT_USABLE',
      message:
        'The vault folder is named in Latin letters. Write each part of the name in Latin letters.',
    };
  }
  return null;
}

/** Whether the folder still carries the name TEKA gave it; false once somebody renamed it by hand. */
export function isVaultFolderNamedAfter(folderPath: string, name: VaultNameParts): boolean {
  const base = folderPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
  return base.normalize('NFC') === buildVaultFolderName(name);
}
