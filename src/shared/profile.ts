import {
  DEFAULT_MAIN_LANGUAGE,
  normalizeMainLanguage,
  normalizeSecondLanguage,
  type VaultLanguages,
} from './title-languages';
import type { ArtistProfile, UserProfile, UserRole } from './types';

export const VAULT_PROFILE_SCHEMA_VERSION = 2;
/** D-141: the top-bar label starts as the app name and is editable at any time. */
export const DEFAULT_USER_DISPLAY_NAME = 'TEKA';
export const ALLOWED_PROFILE_ROLES: readonly UserRole[] = ['artist', 'curator', 'gallerist'] as const;
/** A curator or gallerist keeps other artists' works: copies stay credited and are not their own. */
export function isKeeperRole(role: UserRole | null | undefined): boolean {
  return role === 'curator' || role === 'gallerist';
}
export const ROLE_REQUIRED_MESSAGE= 'Choose Artist, Curator or Gallerist.';
export const PROFILE_ROLE_LABELS: Readonly<Record<UserRole, string>> = {
  artist: 'Artist',
  curator: 'Curator',
  gallerist: 'Gallerist',
};

/** The person a vault belongs to, as typed (NFC, trimmed). An absent part is `''`. */
export interface VaultNameParts {
  firstName: string;
  secondName: string;
  surname: string;
  /** Takes the surname's place; the vault is then known by the pseudonym alone. */
  pseudonym: string;
}

export function normalizeVaultNameParts(input: unknown): VaultNameParts {
  const src = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const clean = (value: unknown): string =>
    typeof value === 'string' ? value.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
  return {
    firstName: clean(src.firstName),
    secondName: clean(src.secondName),
    surname: clean(src.surname),
    pseudonym: clean(src.pseudonym),
  };
}

/** The name as people write it: the pseudonym, or first, second and surname. */
export function vaultNameDisplay(name: VaultNameParts): string {
  if (name.pseudonym) return name.pseudonym;
  return [name.firstName, name.secondName, name.surname].filter(Boolean).join(' ');
}

/**
 * A real calendar date as `YYYY-MM-DD`, from 1900 up to today (local time). Null for anything else, so
 * 31 February is refused and never rolled over into March.
 */
export function normalizeBirthDate(input: unknown, now: Date = new Date()): string | null {
  if (typeof input !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.trim());
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day);
  if (year < 1900 || date.getMonth() !== month - 1 || date.getDate() !== day || date > now) {
    return null;
  }
  return match[0];
}

export type CreateVaultRefusalCode =
  | 'FIRST_NAME_REQUIRED'
  | 'SURNAME_REQUIRED'
  /** A part has no form that is safe in a folder name, or the folder name or path is too long. */
  | 'NAME_NOT_USABLE'
  | 'ROLE_REQUIRED'
  | 'BIRTH_DATE_INVALID'
  | 'LANGUAGE_INVALID'
  | 'PARENT_NOT_FOUND'
  /** The folder is already there; `existingPath` is what the UI offers to open. */
  | 'VAULT_FOLDER_EXISTS'
  /** Creation failed part-way and was undone. */
  | 'CREATE_FAILED';

export type SaveVaultNameRefusalCode =
  | 'FIRST_NAME_REQUIRED'
  | 'SURNAME_REQUIRED'
  | 'NAME_NOT_USABLE'
  /** No vault is open, or TEKA did not name this one. */
  | 'VAULT_NOT_NAMED'
  /** The folder would be renamed and the caller did not agree to that; `folderName` is the new name. */
  | 'RENAME_NOT_CONFIRMED'
  /** Something is still writing to the vault, or waits for recovery. */
  | 'VAULT_BUSY'
  | 'VAULT_FOLDER_EXISTS'
  /** The folder could not be renamed; TEKA put it back. */
  | 'RENAME_FAILED';

/** `kept-hand-named`: somebody renamed the folder outside TEKA, so TEKA leaves its name alone. */
export type VaultFolderOutcome = 'renamed' | 'unchanged' | 'kept-hand-named';

export interface VaultProfile {
  schemaVersion: number;
  displayName: string;
  role: UserRole;
  /**
   * D-143: the language of the primary title. It drives titles and filenames; `secondLanguage`
   * is display-only and never reaches a name.
   */
  mainLanguage: string;
  secondLanguage: string | null;
  artistProfile: ArtistProfile;
  /** Set when TEKA created the vault folder; absent for a vault opened from an existing folder. */
  nameParts?: VaultNameParts;
  /** ISO `YYYY-MM-DD`. Kept in the vault profile and folder name; never written into an image file. */
  birthDate?: string;
  initializedAt?: string;
}

export function normalizeVaultLanguages(input?: {
  mainLanguage?: unknown;
  secondLanguage?: unknown;
}): VaultLanguages {
  return {
    mainLanguage: normalizeMainLanguage(input?.mainLanguage),
    secondLanguage: normalizeSecondLanguage(input?.secondLanguage),
  };
}

export { DEFAULT_MAIN_LANGUAGE };

export interface VaultIdentityStatus {
  vaultRoot: string | null;
  hasVaultProfile: boolean;
  isEmptyVault: boolean;
  needsFirstRunIdentity: boolean;
  profile: UserProfile;
  /** D-143: the vault's title languages, carried alongside the identity for first-run and Settings. */
  mainLanguage?: string;
  secondLanguage?: string | null;
  /** The name the vault folder was made from; absent for a vault opened from an existing folder. */
  nameParts?: VaultNameParts;
  /** Part of that folder name. */
  birthDate?: string;
}

export function isValidProfileRole(value: unknown): value is UserRole {
  return (ALLOWED_PROFILE_ROLES as readonly unknown[]).includes(value);
}

export function normalizeProfileRole(value: unknown): UserRole {
  return isValidProfileRole(value) ? value : 'artist';
}

export function normalizeUserProfile(input?: Partial<UserProfile> | null): UserProfile {
  return {
    displayName: typeof input?.displayName === 'string' ? input.displayName.trim() : '',
    role: normalizeProfileRole(input?.role),
  };
}

export interface FirstRunArchiveDefaults {
  artistName?: string;
  defaultTypes?: string[];
  defaultMedia?: string[];
  defaultMedium?: string;
  defaultCity?: string;
  defaultCountry?: string;
  defaultCopyright?: string;
  defaultCreditLine?: string;
  defaultPhotographer?: string;
  /** Vault-profile only (`.teka/profile.json`); never written to image XMP/IPTC. */
  representedGalleries?: string[];
}

export interface FirstRunIdentityInput {
  displayName?: unknown;
  role?: unknown;
  artistName?: unknown;
  defaultTypes?: unknown;
  defaultMedia?: unknown;
  defaultMedium?: unknown;
  defaultCity?: unknown;
  defaultCountry?: unknown;
  defaultCopyright?: unknown;
  defaultCreditLine?: unknown;
  defaultPhotographer?: unknown;
  representedGalleries?: unknown;
}

const FIRST_RUN_STRING_DEFAULT_KEYS = [
  'artistName',
  'defaultMedium',
  'defaultCity',
  'defaultCountry',
  'defaultCopyright',
  'defaultCreditLine',
  'defaultPhotographer',
] as const;

const FIRST_RUN_ARRAY_DEFAULT_KEYS = [
  'defaultTypes',
  'defaultMedia',
  'representedGalleries',
] as const;

export function normalizeRepresentedGalleries(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const clean = item.normalize('NFC').replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function normalizeFirstRunArchiveDefaults(
  input: Record<string, unknown> | null | undefined,
): FirstRunArchiveDefaults | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const out: FirstRunArchiveDefaults = {};
  for (const key of FIRST_RUN_STRING_DEFAULT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    const value = input[key];
    if (typeof value === 'string') {
      out[key] = value.normalize('NFC').trim();
    }
  }
  for (const key of FIRST_RUN_ARRAY_DEFAULT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    const value = input[key];
    if (Array.isArray(value)) {
      out[key] = normalizeRepresentedGalleries(value);
    }
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

export function validateFirstRunIdentity(
  input: FirstRunIdentityInput,
):
  | { ok: true; profile: UserProfile; archiveDefaults?: FirstRunArchiveDefaults }
  | { ok: false; error: string } {
  const displayName =
    typeof input.displayName === 'string' && input.displayName.trim()
      ? input.displayName.trim()
      : DEFAULT_USER_DISPLAY_NAME;
  if (!isValidProfileRole(input.role)) return { ok: false, error: ROLE_REQUIRED_MESSAGE };
  const archiveDefaults = normalizeFirstRunArchiveDefaults(input as Record<string, unknown>);
  return {
    ok: true,
    profile: { displayName, role: input.role },
    ...(archiveDefaults ? { archiveDefaults } : {}),
  };
}

export function isDefaultUserDisplayName(value: unknown): boolean {
  return typeof value === 'string' && value.trim() === DEFAULT_USER_DISPLAY_NAME;
}

/**
 * Resolves the artist name used when deriving credit or copyright lines.
 * Prefers the explicit vault `artistName`, falls back to a customised `displayName`,
 * and finally to an optional item-level fallback (such as the shot's first saved creator),
 * excluding the cosmetic `DEFAULT_USER_DISPLAY_NAME` placeholder (`'TEKA'`) wherever it
 * appears (including when `getArtistProfile()` synthesises it on a fresh artist vault).
 */
export function resolveCreditArtistName(input: {
  artistName?: string | null;
  displayName?: string | null;
  fallback?: string | null;
}): string {
  const artist = typeof input.artistName === 'string' ? input.artistName.trim() : '';
  if (artist && !isDefaultUserDisplayName(artist)) return artist;
  const display = typeof input.displayName === 'string' ? input.displayName.trim() : '';
  if (display && !isDefaultUserDisplayName(display)) return display;
  const fallback = typeof input.fallback === 'string' ? input.fallback.trim() : '';
  return fallback;
}
