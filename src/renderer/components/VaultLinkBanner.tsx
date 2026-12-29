import React from 'react';
import { vaultLinkMessage, type VaultLinkStatus } from '../../shared/vault-link';

export interface VaultLinkBannerProps {
  status: VaultLinkStatus;
  /** The user chose a folder that was found; it is never opened without being asked. */
  onUseFound: (folderPath: string) => void;
  onLocate: () => void;
  onRestoreIdentity: () => void;
  onKeepFolder: () => void;
  busy?: boolean;
}

function folderName(folderPath: string): string {
  return folderPath.split('/').filter(Boolean).pop() ?? folderPath;
}

/** Above the last view, which stays readable, for as long as the vault folder cannot be written. */
export const VaultLinkBanner: React.FC<VaultLinkBannerProps> = ({
  status,
  onUseFound,
  onLocate,
  onRestoreIdentity,
  onKeepFolder,
  busy = false,
}) => {
  const message = vaultLinkMessage(status);
  if (!message) return null;

  const button = (testId: string, label: string, onClick: () => void, title?: string) => (
    <button
      key={title ?? testId}
      type="button"
      data-testid={testId}
      disabled={busy}
      title={title}
      onClick={onClick}
      className="text-[11px] px-2 py-0.5 border cursor-pointer disabled:opacity-40"
      style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
    >
      {label}
    </button>
  );

  // Two folders of the same name in different places are told apart by their full path.
  const names = [...status.found, status.path ?? ''].map(folderName);
  const label = (folderPath: string): string => {
    const name = folderName(folderPath);
    return names.filter((other) => other === name).length > 1 ? folderPath : name;
  };

  return (
    <div
      data-testid="vault-link-banner"
      role="status"
      className="px-4 py-2 text-[12px] border-b flex flex-wrap items-center justify-between gap-3 shrink-0"
      style={{
        color: 'var(--text-primary)',
        borderColor: 'var(--border-strong)',
        backgroundColor: 'var(--surface-panel)',
      }}
    >
      <span>{message}</span>
      <span className="flex flex-wrap items-center gap-2">
        {status.found.map((folderPath) =>
          button(
            'vault-link-use-found',
            `Use “${label(folderPath)}”`,
            () => onUseFound(folderPath),
            folderPath,
          ),
        )}
        {status.state === 'two-folders' &&
          status.path !== null &&
          button('vault-link-keep', `Keep “${label(status.path)}”`, onKeepFolder, status.path)}
        {status.state === 'identity-missing' &&
          button('vault-link-restore', 'Restore vault identity', onRestoreIdentity)}
        {(status.state === 'unlinked' || status.state === 'identity-missing') &&
          button('vault-link-locate', 'Locate the folder…', onLocate)}
      </span>
    </div>
  );
};
