import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { PortfolioVersion } from '../../../shared/ipc';
import type { DraftStore } from '../../lib/draft-store';
import { useModalEscape } from '../../lib/modal-escape';
import { useCancelOnBlurCall } from '../../lib/use-cancel-on-blur';
import { trapDialogTabKey, useDialogFocus } from '../focusTrap';
import { settleVersionName, type VersionNameDraft } from './name-draft';

const link = 'text-[12px] underline-offset-2 hover:underline disabled:opacity-45';
const dialogButton = 'h-8 px-3 text-[12px] rounded-[5px] hover:bg-[var(--state-hover)]';

interface Props {
  version: PortfolioVersion;
  readOnly: boolean;
  busy: boolean;
  /** Keeps a typed name that is not saved yet, also while this field is not shown. */
  drafts: DraftStore<VersionNameDraft>;
  draftKey: string;
  onRename: (name: string) => Promise<boolean>;
  onDuplicate: () => void;
  onDelete: () => void;
}

/** Name of the version, with Duplicate and Delete. */
export const VersionActions: React.FC<Props> = ({
  version,
  readOnly,
  busy,
  drafts,
  draftKey,
  onRename,
  onDuplicate,
  onDelete,
}) => {
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.get(draftKey));
  const [confirming, setConfirming] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  useModalEscape(confirming, () => setConfirming(false));
  useDialogFocus(confirming, dialogRef, cancelBtnRef);
  const nameRef = useRef<HTMLInputElement | null>(null);
  // Escape reaches the field as a call to its `blur()`.
  useCancelOnBlurCall(nameRef, () => drafts.delete(draftKey));

  const [refusals, setRefusals] = useState(0);
  // The name may have been changed elsewhere since it was typed over, also during a refused save.
  useEffect(() => {
    const kept = drafts.get(draftKey);
    if (!kept || kept.sending > 0 || kept.saved === version.name) return;
    if (kept.text.trim() === version.name) drafts.delete(draftKey);
    else drafts.set(draftKey, { ...kept, saved: version.name });
  }, [drafts, draftKey, version.name, refusals]);

  const type = (text: string) => {
    const kept = drafts.get(draftKey);
    const saved = kept?.saved ?? version.name;
    const sending = kept?.sending ?? 0;
    if (text === saved && sending === 0) drafts.delete(draftKey);
    else drafts.set(draftKey, { text, saved, sending });
  };

  const commit = async () => {
    const kept = drafts.get(draftKey);
    if (!kept) return;
    const name = kept.text.trim();
    // The old name is still sent while a save is running, so that it wins.
    if (!name || (name === kept.saved && kept.sending === 0)) {
      drafts.delete(draftKey);
      return;
    }
    drafts.set(draftKey, { ...kept, sending: kept.sending + 1 });
    const ok = await onRename(name);
    settleVersionName(drafts, draftKey, name, ok);
    if (!ok) setRefusals((n) => n + 1);
  };

  return (
    <div className="flex flex-col gap-1">
      <label className="flex flex-col gap-0.5 text-[11px]">
        <span style={{ color: 'var(--text-secondary)' }}>Name</span>
        <input
          ref={nameRef}
          type="text"
          data-testid="portfolio-version-name"
          className="w-full bg-transparent text-[13px] py-1 border-b border-[var(--border-hairline)] outline-none focus:border-[var(--border-strong)]"
          readOnly={readOnly}
          value={draft?.text ?? version.name}
          onChange={(e) => type(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void commit();
            if (e.key === 'Escape') drafts.delete(draftKey);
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
