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
  const button = (testId: string, label: string, onClick: () => void) => (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className="h-8 px-3 text-[12px] border cursor-pointer"
      style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-primary)' }}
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
        className="w-full max-w-lg border p-6 flex flex-col gap-4"
        style={{ backgroundColor: 'var(--surface-panel)', borderColor: 'var(--border-strong)' }}
      >
        <h2 id="new-vault-title" className="font-editorial text-[20px] font-normal m-0">
          This isn’t a TEKA vault yet. Start one here?
        </h2>
        <div
          className="text-[11px] font-mono break-all p-2 border"
          style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}
        >
          {folderPath}
        </div>
        <p className="text-[12px] m-0 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          Nothing has been changed. If you start a vault here, TEKA adds one hidden folder for its own
          notes; your files stay as they are. If you already have a vault, choose its folder instead.
        </p>
        <div className="flex justify-end gap-2 pt-1">
          {button('new-vault-cancel', 'Cancel', onCancel)}
          {button('new-vault-choose', 'Choose another folder', onChooseAnother)}
          {button('new-vault-create', 'Create here', onCreate)}
        </div>
      </div>
    </div>
  );
};
