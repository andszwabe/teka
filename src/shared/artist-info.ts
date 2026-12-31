/**
 * The artist's own profile: identity, bios, galleries and links. It is the one source for Portfolio,
 * CV and Website, so nothing here is shaped for one of them. Stored in `<vault>/.teka/artist.json`.
 */

export const ARTIST_INFO_SCHEMA_VERSION = 1;
export const ARTIST_PORTRAIT_RELATIVE_PATH = '.teka/artist-portrait.jpg';

/** Text per language tag (`en`, `pl`, …). An empty language is left out. */
export type LocalizedText = Record<string, string>;

export interface ArtistGallery {
  /** Stable for the life of the entry; renaming a gallery keeps it. */
  id: string;
  name: string;
  website: string;
  instagram: string;
  email: string;
}

export const ARTIST_LINK_KINDS = ['website', 'instagram', 'profile', 'email', 'other'] as const;
export type ArtistLinkKind = (typeof ARTIST_LINK_KINDS)[number];

export const ARTIST_LINK_KIND_LABELS: Readonly<Record<ArtistLinkKind, string>> = {
  website: 'Website',
  instagram: 'Instagram',
  profile: 'Public profile',
  email: 'Email',
  other: 'Other',
};

export interface ArtistLink {
  id: string;
  /** A kind this version does not know is kept as it is, and never treated as public. */
  kind: ArtistLinkKind | (string & {});
  label: string;
  value: string;
}

/** A photo in the vault. The hash says which picture it is; the path says where it was last. */
export interface ArtistPortrait {
  relativePath: string;
  imageDataHash: string | null;
}

export interface ArtistInfo {
  name: string;
  city: string;
  shortBio: LocalizedText;
  longBio: LocalizedText;
  statement: LocalizedText;
  portrait: ArtistPortrait | null;
  galleries: ArtistGallery[];
  /** The gallery the artist chose to be represented by; null when none is chosen. */
  primaryGalleryId: string | null;
  /** In the order the artist arranged them. */
  links: ArtistLink[];
  /** Never published or exported unless somebody explicitly selects it. */
  private: { birthDate: string; phone: string };
}

export interface ArtistInfoDocument {
  info: ArtistInfo;
  /** Changes whenever the stored file changes; `''` while there is no file. Send it back when saving. */
  revision: string;
  /** The languages to offer for bios: the vault's main language first. */
  languages: string[];
  /** Set when the birth date is part of the vault folder name; it is then not edited here. */
  vaultBirthDate: string | null;
  /** True when the portrait file referenced by `info.portrait` is present and readable on disk. */
  portraitAvailable?: boolean;
}

export type ArtistPortraitActionReason =
  | 'VAULT_CLOSED'
  | 'SOURCE_NOT_FOUND'
  | 'UNREADABLE_IMAGE'
  | 'CLOUD_ONLY'
  | 'CHANGED_ELSEWHERE'
  | 'UNREADABLE_PROFILE';

export type ArtistPortraitActionResult =
  | { ok: true; doc: ArtistInfoDocument }
  | {
      ok: false;
      canceled?: boolean;
      reason?: ArtistPortraitActionReason;
      message?: string;
    };

/** What may leave the vault. Built field by field, so anything new stays private until added here. */
export type PublicArtistInfo = Omit<ArtistInfo, 'private'>;

export function emptyArtistInfo(): ArtistInfo {
  return {
    name: '',
    city: '',
    shortBio: {},
    longBio: {},
    statement: {},
    portrait: null,
    galleries: [],
    primaryGalleryId: null,
    links: [],
    private: { birthDate: '', phone: '' },
  };
}

/** Galleries with the chosen one first: the order to use wherever one gallery has to stand for all. */
export function orderedGalleries(info: Pick<ArtistInfo, 'galleries' | 'primaryGalleryId'>): ArtistGallery[] {
  const chosen = info.galleries.filter((g) => g.id === info.primaryGalleryId);
  return [...chosen, ...info.galleries.filter((g) => g.id !== info.primaryGalleryId)];
}

export function toPublicArtistInfo(info: ArtistInfo): PublicArtistInfo {
  return {
    name: info.name,
    city: info.city,
    shortBio: { ...info.shortBio },
    longBio: { ...info.longBio },
    statement: { ...info.statement },
    portrait: info.portrait
      ? { relativePath: info.portrait.relativePath, imageDataHash: info.portrait.imageDataHash }
      : null,
    galleries: info.galleries.map(({ id, name, website, instagram, email }) => ({
      id, name, website, instagram, email,
    })),
    primaryGalleryId: info.primaryGalleryId,
    links: info.links
      .filter((l) => (ARTIST_LINK_KINDS as readonly string[]).includes(l.kind))
      .map(({ id, kind, label, value }) => ({ id, kind, label, value })),
  };
}
