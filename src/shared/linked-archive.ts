/** An artist's vault that a curator's or gallerist's vault links to and shows read-only. */
export interface LinkedArchive {
  archiveId: string;
  name: string;
  /** The linked vault's own id; it never changes. */
  vaultId: string;
  /** Where the linked vault was when it was linked. */
  path: string;
}

export interface LinkArtistVaultInput {
  path: string;
  name?: string;
}

export const READ_ONLY_MESSAGE =
  'This is an artist archive you can only look at, so nothing was changed. To make changes, switch back to your own vault.';
