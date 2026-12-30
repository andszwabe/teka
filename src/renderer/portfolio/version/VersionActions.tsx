import React, { useRef, useState } from 'react';
import type { PortfolioVersion } from '../../../shared/ipc';
import { useModalEscape } from '../../lib/modal-escape';
import { trapDialogTabKey, useDialogFocus } from '../focusTrap';

const link = 'text-[12px] underline-offset-2 hover:underline disabled:opacity-45';
const dialogButton = 'h-8 px-3 text-[12px] rounded-[5px] hover:bg-[var(--state-hover)]';

interface Props {
  version: PortfolioVersion;
  readOnly: boolean;
  busy: boolean;
  onRename: (name: string) => Promise<boolean>;
  onDuplicate: () => void;
  onDelete: () => void;
}

/** Name of the version, with Duplicate and Delete. */
export const VersionActions: React.FC<Props> = ({
  version,
  readOnly,
  busy,
  onRename,
  onDuplicate,
  onDelete,
}) => {
  /** Typed name not yet saved. */
  const [draft, setDraft] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  useModalEscape(confirming, () => setConfirming(false));
  useDialogFocus(confirming, dialogRef, cancelBtnRef);

  const commit = async () => {
    if (draft === null) return;
    const name = draft.trim();
    if (!name || name === version.name || (await onRename(name))) {
      setDraft((current) => (current === draft ? null : current));
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <label className="flex flex-col gap-0.5 text-[11px]">
        <span style={{ color: 'var(--text-secondary)' }}>Name</span>
        <input
          type="text"
          data-testid="portfolio-version-name"
          className="w-full bg-transparent text-[13px] py-1 border-b border-[var(--border-hairline)] outline-none focus:border-[var(--border-strong)]"
          readOnly={readOnly}
          value={draft ?? version.name}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void commit();
            if (e.key === 'Escape') setDraft(null);
          }}
        />
      </label>
      <div className="flex gap-4">
        <button
          type="button"
          data-testid="portfolio-version-duplicate"
          className={link}
          disabled={readOnly || busy}
          onClick={onDuplicate}
        >
          Duplicate
        </button>
        <button
          type="button"
          data-testid="portfolio-version-delete"
          className={link}
          disabled={readOnly || busy}
          onClick={() => setConfirming(true)}
        >
          Delete
        </button>
      </div>
      {confirming && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ backgroundColor: 'rgba(20, 20, 20, 0.5)' }}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setConfirming(false);
          }}
        >
          <div
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="portfolio-delete-title"
            data-testid="portfolio-delete-dialog"
            onKeyDown={(e) => trapDialogTabKey(e, dialogRef.current)}
            className="w-full max-w-md border rounded-[8px] p-6 flex flex-col gap-3 text-[13px]"
            style={{ backgroundColor: 'var(--surface-panel)', borderColor: 'var(--border-strong)' }}
          >
            <h2 id="portfolio-delete-title" className="text-[15px] font-medium">
              Delete “{version.name}”?
            </h2>
            <p style={{ color: 'var(--text-secondary)' }}>
              Its settings and order are removed. Your works, photos, Master and other versions stay
              as they are. This cannot be undone. TEKA always keeps one version, so deleting the
              last one starts a new “Full portfolio”.
            </p>
            <div className="flex justify-end gap-2">
              <button
                ref={cancelBtnRef}
                type="button"
                data-testid="portfolio-delete-cancel"
                className={dialogButton}
                onClick={() => setConfirming(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="portfolio-delete-confirm"
                className={`${dialogButton} font-medium`}
                onClick={() => {
                  setConfirming(false);
                  onDelete();
                }}
              >
                Delete version
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
