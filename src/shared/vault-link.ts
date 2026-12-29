/**
 * Whether the folder TEKA has open is still the vault it opened. Everything but `ok` means: show what was
 * last read, write nothing.
 *
 * - `paused`: the folder does not answer (drive asleep, sync client busy, file only in the cloud).
 * - `identity-missing`: the same folder, but `.teka/vault.json` no longer says which vault it is.
 * - `two-folders`: the folder was replaced by a copy, and another folder beside it is this vault too.
 * - `unlinked`: the folder is gone, or something else is in its place.
 */
export type VaultLinkState = 'ok' | 'paused' | 'identity-missing' | 'two-folders' | 'unlinked';

export interface VaultLinkStatus {
  state: VaultLinkState;
  /** Where the vault was open; null when none is. */
  path: string | null;
  /** Folders that say they are this vault. Only ever suggested; TEKA never switches by itself. */
  found: string[];
  /** The folder answers, but could not be read completely; the view is the last complete one. */
  scanProblem: string | null;
}

export const LINKED_VAULT_STATUS: VaultLinkStatus = {
  state: 'ok',
  path: null,
  found: [],
  scanProblem: null,
};

const MESSAGES: Record<Exclude<VaultLinkState, 'ok'>, string> = {
  paused:
    'The vault folder cannot be read right now. TEKA keeps trying and continues when it is back. Nothing was changed.',
  'identity-missing':
    'The vault folder no longer says which vault it is: its “.teka” folder is missing or damaged. Nothing was changed.',
  'two-folders':
    'The vault folder was replaced, and another folder beside it is the same vault. Choose the one to use. Nothing was changed.',
  unlinked: 'The vault folder was moved or renamed. Nothing was changed.',
};

/** What the user is told; null while there is nothing to tell. */
export function vaultLinkMessage(
  status: Pick<VaultLinkStatus, 'state' | 'scanProblem'>,
): string | null {
  return status.state === 'ok' ? status.scanProblem : MESSAGES[status.state];
}
