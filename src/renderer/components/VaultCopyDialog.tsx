import React from 'react';
import type { AddVaultInput, VaultEntry } from '../../shared/types';
import { useModalEscape } from '../lib/modal-escape';

export interface VaultCopyDialogProps {
  /** The vault on the list, still at its folder. */
  original: VaultEntry;
  /** The other folder that holds the same vault. */
  copyPath: string;
  onChoose: (copy: NonNullable<AddVaultInput['copy']>) => void;
  onCancel: () => void;
}

/** Two folders hold one vault. Only the user knows which is the real one, so TEKA asks. */
export const VaultCopyDialog: React.FC<VaultCopyDialogProps> = ({
  original,
  copyPath,
  onChoose,
  onCancel,
}) => {
  useModalEscape(true, onCancel);
  const button = (testId: string, label: string, onClick: () => void, autoFocus = false) => (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      autoFocus={autoFocus}
      className="h-8 px-3 text-[12px] border cursor-pointer"
      style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-primary)' }}
    >
      {label}
    </button>
  );
  const folder = (path: string) => (
    <div
      className="text-[11px] font-mono break-all p-2 border"
      style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}
    >
      {path}
    </div>
  );

  return (
    <div
      data-testid="vault-copy-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ backgroundColor: 'rgba(20, 20, 20, 0.5)' }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="vault-copy-title"
        className="w-full max-w-lg border p-6 flex flex-col gap-4"
        style={{ backgroundColor: 'var(--surface-panel)', borderColor: 'var(--border-strong)' }}
      >
        <h2 id="vault-copy-title" className="font-editorial text-[20px] font-normal m-0">
          {`This folder is a copy of “${original.label}”`}
        </h2>
        {folder(copyPath)}
        <p className="text-[12px] m-0 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          The vault itself is still here:
        </p>
        {folder(original.path)}
        <p className="text-[12px] m-0 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          Use the copy instead, and TEKA stops tracking the other folder. Or keep both: the copy then becomes
          a vault of its own, with its own undo history. No photographs are changed either way.
        </p>
        <div className="flex justify-end gap-2 pt-1">
          {button('vault-copy-cancel', 'Cancel', onCancel, true)}
          {button('vault-copy-separate', 'Keep both', () => onChoose('separate'))}
          {button('vault-copy-use', 'Use this folder instead', () => onChoose('use-this'))}
        </div>
      </div>
    </div>
  );
};
