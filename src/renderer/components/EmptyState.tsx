import React from 'react';

interface EmptyStateProps {
  onOpenArchive: () => void;
}

export const EmptyState: React.FC<EmptyStateProps> = ({ onOpenArchive }) => {
  return (
    <main className="flex-1 flex items-center justify-center p-8">
      <div
        className="max-w-md w-full border p-10 flex flex-col items-start gap-5"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="font-editorial text-[34px] leading-none tracking-[0.04em]">TEKA</div>
        <p className="text-[13px] m-0 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          Folder-first media browser and archival tool for visual artists and small contemporary art
          galleries. Your files remain ordinary files in ordinary folders.
        </p>
        <button
          type="button"
          onClick={onOpenArchive}
          className="h-9 px-4 text-[13px] font-medium border cursor-pointer"
          style={{
            backgroundColor: 'var(--accent-bg)',
            color: 'var(--accent-fg)',
            borderColor: 'var(--accent-bg)',
          }}
        >
          Open Vault
        </button>
      </div>
    </main>
  );
};
