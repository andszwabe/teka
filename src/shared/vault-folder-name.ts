import { foldToLatin } from './name-key';
import { normalizeBirthDate, type VaultNameParts } from './profile';

/** Characters a folder name cannot hold on every supported system and in every sync client. */
const NOT_IN_FOLDER_NAMES = '/\\:*?"<>|';

/** Unicode counts these as letters; to a reader they are apostrophes, as in `Kaʻiulani`. */
const LETTER_APOSTROPHE_RE = /[\u02BB\u02BC]/g;

/** The safe form of one name part, derived and never stored: `Łukasz` → `Lukasz`, `O'Connor` → `O-Connor`. */
function folderSlug(part: string): string {
  return foldToLatin(part)
    .replace(/\p{Cf}/gu, '') // invisible characters that come along when a name is pasted
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .join('-');
}

/**
 * Why a name part is refused while it is typed, or null. Everything TEKA can turn into a folder name
 * itself is accepted and kept as typed, so the message names the character that is left (D-168).
 */
export function nameCharacterProblem(value: string): string | null {
  for (const ch of value.normalize('NFC')) {
    if (NOT_IN_FOLDER_NAMES.includes(ch)) {
      return `The character ${ch} cannot be used, because a folder name cannot contain it.`;
    }
    const latin = foldToLatin(ch).replace(LETTER_APOSTROPHE_RE, "'");
    if (/[\p{L}\p{N}]/u.test(latin.replace(/[A-Za-z0-9]/g, ''))) {
      return `TEKA names your folder after you and has no Latin spelling for ${ch}. Write the name in Latin letters; accents such as Ł or ë are fine.`;
    }
  }
  return null;
}

const VAULT_FOLDER_SUFFIX = '_teka';

/** The parts the folder is named after: the pseudonym alone, or first, second and surname. */
function usedNameParts(name: VaultNameParts): string[] {
  return name.pseudonym
    ? [name.pseudonym]
    : [name.firstName, name.secondName, name.surname].filter((part) => part !== '');
}

/**
 * `First-Second-Surname_YYMMDD_teka`, or `Pseudonym_YYMMDD_teka` when there is a pseudonym. Without a
 * date of birth there is no date segment. Null when a part has no safe form: the caller refuses.
 *
 * Shared, so the path a window previews is the path the engine creates.
 */
export function buildVaultFolderName(name: VaultNameParts, birthDate?: string): string | null {
  const slugs = usedNameParts(name).map((part) =>
    nameCharacterProblem(part) ? '' : folderSlug(part),
  );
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
    const message =
      usedNameParts(name).map(nameCharacterProblem).find(Boolean) ??
      'Each name needs at least one letter or number.';
    return { code: 'NAME_NOT_USABLE', message };
  }
  return null;
}

/**
 * Whether the folder still carries the name TEKA gave it; false once somebody renamed it by hand. Two
 * spellings with one safe form (`Łukasz`, `Lukasz`) are the same folder.
 */
export function isVaultFolderNamedAfter(
  folderPath: string,
  name: VaultNameParts,
  birthDate?: string,
): boolean {
  const base = folderPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
  return base.normalize('NFC') === buildVaultFolderName(name, birthDate);
}
