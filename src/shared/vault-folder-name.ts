import { normalizeBirthDate, type VaultNameParts } from './profile';

export const LATIN_NAME_MESSAGE = 'Use Latin letters only.';

/**
 * Whether a name part can go into the folder name as typed: A–Z, a–z, digits, spaces, `-` and `'`.
 * Nothing is transliterated or dropped; anything else is refused and the person rewrites it.
 */
export function isLatinNamePart(value: string): boolean {
  return /^[A-Za-z0-9 '-]*$/.test(value.normalize('NFC').replace(/\s+/g, ' '));
}

/** Spaces, apostrophes and hyphens separate words: `O'Neil` → `O-Neil`. */
function folderSlug(part: string): string {
  return part.split(/[ '-]+/).filter(Boolean).join('-');
}

const VAULT_FOLDER_SUFFIX = '_teka';

/**
 * `First-Second-Surname_YYMMDD_teka`, or `Pseudonym_YYMMDD_teka` when there is a pseudonym. Without a
 * date of birth there is no date segment. Null when a part cannot be written as typed: the caller
 * refuses.
 *
 * Shared, so the path a window previews is the path the engine creates.
 */
export function buildVaultFolderName(name: VaultNameParts, birthDate?: string): string | null {
  const parts = name.pseudonym
    ? [name.pseudonym]
    : [name.firstName, name.secondName, name.surname].filter((part) => part !== '');
  const slugs = parts.map((part) => (isLatinNamePart(part) ? folderSlug(part) : ''));
  if (slugs.length === 0 || slugs.includes('')) return null;
  const iso = normalizeBirthDate(birthDate);
  const date = iso ? `_${iso.slice(2).replace(/-/g, '')}` : '';
  return `${slugs.join('-')}${date}${VAULT_FOLDER_SUFFIX}`;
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
    return { code: 'NAME_NOT_USABLE', message: LATIN_NAME_MESSAGE };
  }
  return null;
}

/** Whether the folder still carries the name TEKA gave it; false once somebody renamed it by hand. */
export function isVaultFolderNamedAfter(
  folderPath: string,
  name: VaultNameParts,
  birthDate?: string,
): boolean {
  const base = folderPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
  return base.normalize('NFC') === buildVaultFolderName(name, birthDate);
}
