import React from 'react';

export interface NewVaultDialogProps {
  /** The folder the user pointed at; it is not a vault. */
  folderPath: string;
  onCreate: () => void;
  onChooseAnother: () => void;
  onCancel: () => void;
}

/** The user meant to open a vault and pointed at an ordinary folder. TEKA asks before making it one. */
export const NewVaultDialog: React.FC<NewVaultDialogProps> = ({
  folderPath,
  onCreate,
  onChooseAnother,
  onCancel,
}) => {
  const button = (testId: string, label: string, onClick: () => void, primary = false) => (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className={
        primary
          ? 'h-8 px-3 text-[12px] font-medium border-0 rounded-[5px] cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]'
          : 'h-8 px-3 text-[12px] border-0 rounded-[5px] bg-transparent cursor-pointer transition-colors hover:bg-[var(--state-hover)] hover:text-[var(--text-primary)] active:bg-[var(--state-selected)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)]'
      }
      style={
        primary
          ? { backgroundColor: 'var(--accent-bg)', color: 'var(--accent-fg)' }
          : { color: 'var(--text-secondary)' }
      }
    >
      {label}
    </button>
  );

  return (
    <div
      data-testid="new-vault-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ backgroundColor: 'rgba(20, 20, 20, 0.5)' }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-vault-title"
        className="w-full max-w-lg max-h-[86vh] overflow-y-auto border rounded-[8px] shadow-lg p-6 flex flex-col gap-4"
        style={{ backgroundColor: 'var(--surface-panel)', borderColor: 'var(--border-strong)' }}
      >
        <h2 id="new-vault-title" className="font-editorial text-[20px] font-normal m-0">
          This isn’t a TEKA vault yet. Start one here?
        </h2>
        <div
          className="text-[11px] font-mono break-all"
          style={{ color: 'var(--text-muted)' }}
        >
          {folderPath}
        </div>
        <p className="text-[12px] m-0 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          Nothing has been changed. If you start a vault here, TEKA adds one hidden folder for its own
          notes; your files stay as they are. If you already have a vault, choose its folder instead.
        </p>
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          {button('new-vault-cancel', 'Cancel', onCancel)}
          {button('new-vault-choose', 'Choose another folder', onChooseAnother)}
          {button('new-vault-create', 'Create here', onCreate, true)}
        </div>
      </div>
    </div>
  );
};
