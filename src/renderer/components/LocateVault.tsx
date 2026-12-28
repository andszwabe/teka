import React from 'react';
import type { VaultEntry } from '../../shared/types';

export interface LocateVaultProps {
  /** The vault that was open last and is not at its folder now. */
  vault: VaultEntry;
  /** Folders that hold this vault now; offered, never opened without being asked. */
  found: readonly string[];
  /** Other vaults on the list that are there. */
  others: readonly VaultEntry[];
  onOpenFound: (folderPath: string) => void;
  onLocate: () => void;
  onOpenAnother: () => void;
  onOpenListed: (vaultId: string) => void;
  onCreate: () => void;
  busy?: boolean;
  error?: string | null;
}

/** Shown instead of the app when the last vault is missing. Nothing changes until the user answers. */
export const LocateVault: React.FC<LocateVaultProps> = ({
  vault,
  found,
  others,
  onOpenFound,
  onLocate,
  onOpenAnother,
  onOpenListed,
  onCreate,
  busy = false,
  error = null,
}) => {
  const choice = (testId: string, label: string, onClick: () => void, key = testId) => (
    <button
      key={key}
      type="button"
      data-testid={testId}
      className="onboarding__choice"
      disabled={busy}
      onClick={onClick}
    >
      {label}
    </button>
  );

  return (
    <main data-testid="locate-vault" className="onboarding">
      <div className="onboarding__page">
        <h1 className="onboarding__question font-editorial">
          {`The vault “${vault.label}” is not where it was.`}
        </h1>
        <div className="onboarding__answer">
          <p data-testid="locate-vault-path" className="onboarding__path">
            {vault.path}
          </p>
          <p className="onboarding__note font-editorial">
            Its folder may have been renamed or moved, or its drive is not connected. Nothing has been
            changed.
          </p>
          {found.map((folder) =>
            choice('locate-vault-found', `Open it at ${folder}`, () => onOpenFound(folder), folder),
          )}
          {choice('locate-vault-locate', 'Locate the folder…', onLocate)}
          {others.map((other) =>
            choice(
              'locate-vault-listed',
              `Open “${other.label}”`,
              () => onOpenListed(other.id),
              other.id,
            ),
          )}
          {choice('locate-vault-open-another', 'Open another folder…', onOpenAnother)}
          {choice('locate-vault-create', 'Create a new vault', onCreate)}
          {error && (
            <p role="alert" data-testid="locate-vault-error" className="onboarding__error">
              {error}
            </p>
          )}
        </div>
      </div>
    </main>
  );
};
