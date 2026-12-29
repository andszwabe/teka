import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { normalizePathNfc } from '../naming/unicode';
import { ensureDirInVault } from '../vault/root-guard';
import {
  DEFAULT_MAIN_LANGUAGE, DEFAULT_USER_DISPLAY_NAME, VAULT_PROFILE_SCHEMA_VERSION, isValidProfileRole, normalizeBirthDate,
  normalizeProfileRole, normalizeRepresentedGalleries, normalizeUserProfile, normalizeVaultLanguages, normalizeVaultNameParts,
  type CreateVaultRefusalCode, type SaveVaultNameRefusalCode, type VaultIdentityStatus, type VaultProfile,
} from '../../shared/profile';
import { requireLanguageTag } from '../../shared/title-languages';
import type { ArtistProfile, UserProfile } from '../../shared/types';

export class CreateVaultError extends Error {
  readonly code: CreateVaultRefusalCode;
  /** For `VAULT_FOLDER_EXISTS`: the folder already there, as spelled on disk. */
  readonly existingPath?: string;

  constructor(
    code: CreateVaultRefusalCode,
    message: string,
    details: { existingPath?: string; cause?: unknown } = {},
  ) {
    super(message, { cause: details.cause });
    this.name = 'CreateVaultError';
    this.code = code;
    this.existingPath = details.existingPath;
  }
}

export class SaveVaultNameError extends Error {
  readonly code: SaveVaultNameRefusalCode;
  /** For `RENAME_NOT_CONFIRMED`: the name the folder would get. */
  readonly folderName?: string;

  constructor(
    code: SaveVaultNameRefusalCode,
    message: string,
    details: { folderName?: string; cause?: unknown } = {},
  ) {
    super(message, { cause: details.cause });
    this.name = 'SaveVaultNameError';
    this.code = code;
    this.folderName = details.folderName;
  }
}

const IGNORED_EMPTY_ENTRIES = new Set(['.teka', '.ds_store', 'thumbs.db', 'desktop.ini']);
const ARTIST_KEYS: readonly (keyof ArtistProfile)[] = [
  'artistName', 'defaultMedium', 'defaultMedia', 'defaultMediumParts', 'defaultTypes',
  'defaultPhotographer', 'defaultCreditLine', 'defaultCreditTemplate',
  'defaultCopyright', 'defaultCity', 'defaultCountry', 'representedGalleries',
];

function pickArtistProfileFields(raw: Partial<ArtistProfile> | undefined, fallback: ArtistProfile): ArtistProfile {
  const src = raw ?? {};
  const out: Record<string, unknown> = { ...fallback };
  for (const key of ARTIST_KEYS) {
    if (src[key] !== undefined) {
      const val = src[key];
      if (key === 'representedGalleries') {
        out[key] = normalizeRepresentedGalleries(val);
      } else {
        out[key] = Array.isArray(val) ? val.map((v) => (typeof v === 'object' && v ? { ...v } : v)) : val;
      }
    }
  }
  out.representedGalleries = normalizeRepresentedGalleries(out.representedGalleries);
  return out as unknown as ArtistProfile;
}

export function vaultProfilePath(vaultRoot: string): string {
  // As spelled on disk: normalized to NFC, a vault with an NFD name would get a second folder on Linux.
  return path.join(path.resolve(vaultRoot), '.teka', 'profile.json');
}

export function isVaultDirectoryEmpty(vaultRoot: string): boolean {
  try {
    return fs.readdirSync(vaultRoot).every((e) => IGNORED_EMPTY_ENTRIES.has(e.toLowerCase()));
  } catch {
    return false;
  }
}

export function readVaultProfile(vaultRoot: string, fallbackArtist: ArtistProfile): VaultProfile | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(vaultProfilePath(vaultRoot), 'utf8')) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const birthDate = normalizeBirthDate(parsed.birthDate);
    return {
      schemaVersion: typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : VAULT_PROFILE_SCHEMA_VERSION,
      displayName: typeof parsed.displayName === 'string' ? parsed.displayName.trim() : '',
      role: normalizeProfileRole(parsed.role),
      ...normalizeVaultLanguages(parsed),
      artistProfile: pickArtistProfileFields(parsed.artistProfile as Partial<ArtistProfile> | undefined, fallbackArtist),
      ...(parsed.nameParts ? { nameParts: normalizeVaultNameParts(parsed.nameParts) } : {}),
      ...(birthDate ? { birthDate } : {}),
      ...(typeof parsed.initializedAt === 'string' ? { initializedAt: parsed.initializedAt } : {}),
    };
  } catch {
    return null;
  }
}

/** The vault's second title language; null when it has none, or no readable profile. */
export function readVaultSecondLanguage(vaultRoot: string): string | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(vaultProfilePath(vaultRoot), 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizeVaultLanguages(parsed as Record<string, unknown>).secondLanguage;
  } catch {
    return null;
  }
}

export function writeVaultProfile(vaultRoot: string, profile: VaultProfile, fallbackArtist: ArtistProfile): VaultProfile {
  const target = vaultProfilePath(vaultRoot);
  ensureDirInVault(path.dirname(path.dirname(target)), path.dirname(target));
  // D-143: an invalid language is refused, not silently stored or replaced by the default.
  const mainLanguage = requireLanguageTag(profile.mainLanguage, 'mainLanguage');
  const secondLanguage =
    profile.secondLanguage === null || profile.secondLanguage === undefined
      ? null
      : requireLanguageTag(profile.secondLanguage, 'secondLanguage');
  const birthDate = normalizeBirthDate(profile.birthDate);
  const payload: VaultProfile = {
    schemaVersion: VAULT_PROFILE_SCHEMA_VERSION,
    displayName: typeof profile.displayName === 'string' ? profile.displayName.trim() : '',
    role: normalizeProfileRole(profile.role),
    mainLanguage,
    secondLanguage,
    artistProfile: pickArtistProfileFields(profile.artistProfile, fallbackArtist),
    ...(profile.nameParts ? { nameParts: normalizeVaultNameParts(profile.nameParts) } : {}),
    ...(birthDate ? { birthDate } : {}),
    initializedAt: profile.initializedAt ?? new Date().toISOString(),
  };
  const tmp = path.join(path.dirname(target), `.profile-tmp-${process.pid}-${crypto.randomUUID()}`);
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, target);
  return payload;
}

export function migrateLegacyProfileToVaultOnce(
  vaultRoot: string,
  legacy: { userProfile?: Partial<UserProfile>; artistProfile?: Partial<ArtistProfile> },
  fallbackArtist: ArtistProfile,
): { profile: VaultProfile | null; migrated: boolean } {
  const existing = readVaultProfile(vaultRoot, fallbackArtist);
  if (existing) return { profile: existing, migrated: false };
  const hasUser = Boolean(
    legacy.userProfile &&
      ((typeof legacy.userProfile.displayName === 'string' && legacy.userProfile.displayName.trim().length > 0) ||
        isValidProfileRole(legacy.userProfile.role)),
  );
  const hasArtist = Boolean(legacy.artistProfile && Object.keys(legacy.artistProfile).length > 0);
  if (!hasUser && !hasArtist) return { profile: null, migrated: false };
  const user = normalizeUserProfile(legacy.userProfile);
  const written = writeVaultProfile(
    vaultRoot,
    {
      schemaVersion: VAULT_PROFILE_SCHEMA_VERSION,
      displayName: user.displayName,
      role: user.role,
      mainLanguage: 'en',
      secondLanguage: null,
      artistProfile: pickArtistProfileFields(legacy.artistProfile, fallbackArtist),
    },
    fallbackArtist,
  );
  return { profile: written, migrated: true };
}

export function computeVaultIdentityStatus(
  vaultRoot: string | null,
  fallbackProfile: UserProfile,
  fallbackArtist: ArtistProfile,
): VaultIdentityStatus {
  if (!vaultRoot) {
    return {
      vaultRoot: null,
      hasVaultProfile: false,
      isEmptyVault: false,
      needsFirstRunIdentity: false,
      profile: normalizeUserProfile(fallbackProfile),
      mainLanguage: DEFAULT_MAIN_LANGUAGE,
      secondLanguage: null,
    };
  }
  const existing = readVaultProfile(vaultRoot, fallbackArtist);
  const isEmptyVault = isVaultDirectoryEmpty(vaultRoot);
  const fallbackUser = normalizeUserProfile(fallbackProfile);
  return {
    vaultRoot: normalizePathNfc(path.resolve(vaultRoot)),
    hasVaultProfile: existing !== null,
    isEmptyVault,
    needsFirstRunIdentity: existing === null && isEmptyVault,
    profile: existing
      ? { displayName: existing.displayName, role: existing.role }
      : {
          displayName: fallbackUser.displayName || DEFAULT_USER_DISPLAY_NAME,
          role: fallbackUser.role,
        },
    mainLanguage: existing?.mainLanguage ?? DEFAULT_MAIN_LANGUAGE,
    secondLanguage: existing?.secondLanguage ?? null,
    ...(existing?.nameParts ? { nameParts: existing.nameParts } : {}),
    ...(existing?.birthDate ? { birthDate: existing.birthDate } : {}),
  };
}
