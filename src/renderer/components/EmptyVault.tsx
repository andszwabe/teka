import React from 'react';

interface EmptyVaultProps {
  /** Nothing is in the vault yet; otherwise it holds photos, but none of what this view lists. */
  vaultEmpty: boolean;
  /** What this view lists, in the plural: "artworks", "events". */
  what: string;
  /** Filters are on, so there may be more than what is shown. */
  filtered?: boolean;
  onImport?: () => void;
}

/** What a list says when it has nothing to show, and the way on from there. */
export const EmptyVault: React.FC<EmptyVaultProps> = ({
  vaultEmpty,
  what,
  filtered = false,
  onImport,
}) => {
  if (!vaultEmpty) {
    return (
      <div
        data-testid="empty-list"
        className="py-16 text-center text-[13px]"
        style={{ color: 'var(--text-muted)' }}
      >
        {filtered ? `No ${what} match the current filters.` : `There are no ${what} in this vault yet.`}
      </div>
    );
  }
  return (
    <div data-testid="empty-vault" className="py-16 flex flex-col items-center gap-4 text-center">
      <div className="font-editorial text-[20px]">Your vault is empty</div>
      <div className="text-[13px]" style={{ color: 'var(--text-secondary)' }}>
        Import photographs of your works to begin.
      </div>
      {onImport && (
        <button
          type="button"
          data-testid="empty-vault-import"
          onClick={onImport}
          className="h-9 px-4 text-[13px] font-medium border-0 rounded-[5px] cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]"
          style={{
            backgroundColor: 'var(--accent-bg)',
            color: 'var(--accent-fg)',
          }}
        >
          Import
        </button>
      )}
    </div>
  );
};
