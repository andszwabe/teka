/**
 * The gallerist's own link to the gallery they work for, in `<vault>/.teka/gallerist.json`. It holds ids
 * only, never a folder path, and is never exported.
 */

export const GALLERIST_SCHEMA_VERSION = 1;

/** Which vault holds a represented artist's works. */
export interface ArtistVaultLink {
  /** `per_<uuid>` of the person record. */
  personId: string;
  /** The vault's own id. */
  vaultId: string;
}

export interface GalleristInfo {
  /** `ven_<uuid>` of the workplace gallery's venue record; null until one is chosen. */
  galleryId: string | null;
  position: string;
  artistVaults: ArtistVaultLink[];
}

/** A vault that can be said to belong to an artist. */
export interface ArtistVaultChoice {
  vaultId: string;
  name: string;
  /** One of the gallerist's own vaults can be changed; a linked archive is only looked at. */
  kind: 'own' | 'linked';
}

export interface GalleristDocument {
  info: GalleristInfo;
  /** Changes whenever the stored file changes; `''` while there is no file. Send it back when saving. */
  revision: string;
  vaultChoices: ArtistVaultChoice[];
}
