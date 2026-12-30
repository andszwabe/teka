import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  PortfolioCustomizeLayoutInput,
  PortfolioLayoutRole,
  PortfolioLayoutSummary,
} from '../../../shared/ipc';
import { useModalEscape } from '../../lib/modal-escape';
import { trapDialogTabKey, useDialogFocus } from '../focusTrap';
import {
  builtInNameForRole,
  describeLayoutExpectations,
  LAYOUT_ROLES,
  ROLE_META,
  roleAssignmentStatus,
  slugifyLayoutId,
  validateNewLayoutId,
} from './model';

const link = 'text-[12px] underline-offset-2 hover:underline disabled:opacity-40';
const button = 'h-7 px-2.5 text-[12px] rounded-[5px] hover:bg-[var(--state-hover)] disabled:opacity-40';
const select = 'min-w-0 max-w-full bg-transparent text-[13px] rounded-[5px] hover:bg-[var(--state-hover)] py-0.5';
const inputClass =
  'w-full bg-transparent text-[13px] py-1 border-b border-[var(--border-hairline)] outline-none focus:border-[var(--border-strong)]';

interface Props {
  open: boolean;
  layouts: PortfolioLayoutSummary[];
  targetLabel: string;
  assignedLayouts: Partial<Record<PortfolioLayoutRole, string>>;
  inheritedLayouts?: Partial<Record<PortfolioLayoutRole, string>>;
  readOnly: boolean;
  onAssignRole: (role: PortfolioLayoutRole, layoutId: string | undefined) => void;
  onReload: () => Promise<string | null>;
  onCustomize: (
    input: PortfolioCustomizeLayoutInput,
  ) => Promise<{ ok: true; id: string } | { ok: false; message: string }>;
  onShowFolder: (layoutId: string) => Promise<string | null>;
  onClose: () => void;
}

export const LayoutsModal: React.FC<Props> = ({
  open,
  layouts,
  targetLabel,
  assignedLayouts,
  inheritedLayouts,
  readOnly,
  onAssignRole,
  onReload,
  onCustomize,
  onShowFolder,
  onClose,
}) => {
  useModalEscape(open, onClose);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  useDialogFocus(open, dialogRef, closeBtnRef);

  const validLayouts = useMemo(() => layouts.filter((l) => l.valid), [layouts]);
  const [sourceId, setSourceId] = useState<string>('opener');
  const [newName, setNewName] = useState('');
  const [newId, setNewId] = useState('');
  const [idTouched, setIdTouched] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'status' | 'error'; message: string } | null>(null);
  const [created, setCreated] = useState<{ id: string; name: string; role: PortfolioLayoutRole } | null>(
    null,
  );

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setFeedback(null);
    if (!validLayouts.some((l) => l.id === sourceId)) {
      setSourceId(validLayouts[0]?.id ?? 'opener');
    }
  }, [open, sourceId, validLayouts]);

  if (!open) return null;

  const selectedSource = validLayouts.find((l) => l.id === sourceId) ?? validLayouts[0];
  const existingIds = layouts.map((l) => l.id);

  const handleNameChange = (value: string) => {
    setNewName(value);
    if (!idTouched) {
      setNewId(slugifyLayoutId(value));
    }
    setFormError(null);
  };

  const handleIdChange = (value: string) => {
    setIdTouched(true);
    setNewId(value);
    setFormError(null);
  };

  const pickCopySource = (layout: PortfolioLayoutSummary) => {
    setSourceId(layout.id);
    const suggestedName = `${layout.name} custom`;
    setNewName(suggestedName);
    setIdTouched(false);
    setNewId(slugifyLayoutId(suggestedName));
    setFormError(null);
    setCreated(null);
  };

  const handleReload = async () => {
    setReloading(true);
    setFeedback(null);
    try {
      const err = await onReload();
      if (err) {
        setFeedback({ kind: 'error', message: err });
      } else {
        setFeedback({ kind: 'status', message: 'Layouts reloaded.' });
      }
    } finally {
      setReloading(false);
    }
  };

  const handleShowFolder = async (layoutId: string) => {
    const err = await onShowFolder(layoutId);
    if (err) {
      setFeedback({ kind: 'error', message: err });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly || busy || !selectedSource) return;
    const trimmedId = newId.trim();
    const idError = validateNewLayoutId(trimmedId, existingIds);
    if (idError) {
      setFormError(idError);
      return;
    }
    setBusy(true);
    setFormError(null);
    setFeedback(null);
    setCreated(null);
    try {
      const input: PortfolioCustomizeLayoutInput = {
        sourceRole: selectedSource.role,
        newId: trimmedId,
        ...(selectedSource.builtIn ? {} : { sourceLayoutId: selectedSource.id }),
        ...(newName.trim() ? { newName: newName.trim() } : {}),
      };
      const result = await onCustomize(input);
      if (!result.ok) {
        setFormError(result.message);
        return;
      }
      const displayName = newName.trim() || `${selectedSource.name} (custom)`;
      setCreated({ id: result.id, name: displayName, role: selectedSource.role });
      setNewName('');
      setNewId('');
      setIdTouched(false);
      setFeedback({
        kind: 'status',
        message: `Created custom Layout “${displayName}” in .teka/layouts/${result.id}.`,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ backgroundColor: 'rgba(20, 20, 20, 0.5)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="portfolio-layouts-title"
        data-testid="portfolio-layouts-modal"
        onKeyDown={(e) => trapDialogTabKey(e, dialogRef.current)}
        className="w-full max-w-2xl max-h-[85vh] overflow-y-auto border rounded-[8px] p-6 flex flex-col gap-5 text-[13px]"
        style={{
          backgroundColor: 'var(--surface-panel)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text-primary)',
        }}
      >
        <div className="flex items-center justify-between gap-4 border-b border-[var(--border-hairline)] pb-3">
          <div>
            <h2 id="portfolio-layouts-title" className="text-[15px] font-medium">
              Layouts
            </h2>
            <p className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
              Assigned for {targetLabel}. Custom files live in .teka/layouts/ and are kept across app updates.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="portfolio-layouts-reload"
              className={button}
              disabled={reloading}
              onClick={() => void handleReload()}
            >
              {reloading ? 'Reloading…' : 'Reload layouts'}
            </button>
            <button
              ref={closeBtnRef}
              type="button"
              data-testid="portfolio-layouts-close"
              className={button}
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </div>

        {feedback && (
          <p
            role={feedback.kind === 'error' ? 'alert' : 'status'}
            data-testid={
              feedback.kind === 'error' ? 'portfolio-layouts-feedback-error' : 'portfolio-layouts-feedback'
            }
            className="text-[12px]"
            style={feedback.kind === 'error' ? { color: 'var(--alert-error)' } : undefined}
          >
            {feedback.message}
          </p>
        )}

        {created && (
          <div className="flex flex-wrap items-center gap-4 text-[12px]" data-testid="portfolio-layouts-created">
            <button
              type="button"
              data-testid="portfolio-layouts-created-show"
              className={link}
              onClick={() => void handleShowFolder(created.id)}
            >
              Show folder
            </button>
            {!readOnly && (
              <button
                type="button"
                data-testid="portfolio-layouts-created-assign"
                className={link}
                onClick={() => {
                  onAssignRole(created.role, created.id);
                  setFeedback({
                    kind: 'status',
                    message: `Assigned “${created.name}” to ${ROLE_META[created.role].label}.`,
                  });
                }}
              >
                Assign to {ROLE_META[created.role].label}
              </button>
            )}
          </div>
        )}

        <section aria-label="Role assignments" className="flex flex-col gap-3">
          <h3 className="text-[13px] font-medium">Role assignments</h3>
          {LAYOUT_ROLES.map((role) => {
            const meta = ROLE_META[role];
            const assignedId = assignedLayouts[role] ?? role;
            const inheritedId = inheritedLayouts?.[role];
            const status = roleAssignmentStatus(role, assignedId, layouts);
            const options = validLayouts.filter((l) => l.role === role);
            const selectValue = status.broken ? '' : assignedId;
            const builtInValue = inheritedId && inheritedId !== role ? role : undefined;
            return (
              <div
                key={role}
                className="flex flex-col gap-1 border-b border-[var(--border-hairline)] pb-2.5 last:border-b-0"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-col gap-0.5">
                    <span className="font-medium">{meta.label}</span>
                    <span className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                      {meta.expectation}
                    </span>
                  </div>
                  <select
                    aria-label={`${meta.label} layout`}
                    data-testid={`portfolio-layouts-assign-${role}`}
                    className={select}
                    disabled={readOnly}
                    value={selectValue}
                    onChange={(e) => {
                      const chosen = e.target.value;
                      onAssignRole(role, chosen === role ? builtInValue : chosen);
                    }}
                  >
                    {status.broken && (
                      <option value="" disabled>
                        Using built-in ({status.fallbackName})
                      </option>
                    )}
                    {options.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </div>
                {status.broken && status.message && (
                  <p
                    role="alert"
                    data-testid={`portfolio-layouts-role-fallback-${role}`}
                    className="text-[12px]"
                    style={{ color: 'var(--alert-error)' }}
                  >
                    {status.message}{' '}
                    {!readOnly && (
                      <button
                        type="button"
                        data-testid={`portfolio-layouts-use-builtin-${role}`}
                        className="underline underline-offset-2"
                        onClick={() => onAssignRole(role, builtInValue)}
                      >
                        Use built-in
                      </button>
                    )}
                  </p>
                )}
              </div>
            );
          })}
        </section>

        <section aria-label="Available layouts" className="flex flex-col gap-2">
          <h3 className="text-[13px] font-medium">Available layouts</h3>
          {layouts.length === 0 ? (
            <p
              data-testid="portfolio-layouts-empty"
              className="text-[12px]"
              style={{ color: 'var(--text-muted)' }}
            >
              No Layouts found. Reload Layouts or check that the vault folder is available.
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-[var(--border-hairline)]">
              {layouts.map((layout) => {
                const expectations = describeLayoutExpectations(layout);
                const fallbackName = builtInNameForRole(layout.role, layouts);
                return (
                  <li
                    key={layout.id}
                    data-testid={`portfolio-layout-item-${layout.id}`}
                    className="py-2.5 flex flex-col gap-1"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span className="font-medium">{layout.name}</span>
                        <span className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                          {layout.id} · {layout.builtIn ? 'Built-in' : 'Custom'} ·{' '}
                          {ROLE_META[layout.role].label} · {layout.valid ? 'Valid' : 'Needs fix'}
                        </span>
                      </div>
                      <div className="flex items-center gap-3">
                        {layout.valid && !readOnly && (
                          <button
                            type="button"
                            data-testid={`portfolio-layout-copy-${layout.id}`}
                            className={link}
                            onClick={() => pickCopySource(layout)}
                          >
                            Customise copy
                          </button>
                        )}
                        {!layout.builtIn && (
                          <button
                            type="button"
                            data-testid={`portfolio-layout-folder-${layout.id}`}
                            className={link}
                            onClick={() => void handleShowFolder(layout.id)}
                          >
                            Show folder
                          </button>
                        )}
                      </div>
                    </div>
                    {expectations && (
                      <p className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                        {expectations}
                      </p>
                    )}
                    {!layout.valid && (
                      <div
                        role="alert"
                        data-testid={`portfolio-layout-error-${layout.id}`}
                        className="text-[12px] flex flex-col gap-0.5"
                        style={{ color: 'var(--alert-error)' }}
                      >
                        <p>
                          {layout.summary} TEKA falls back to the built-in “{fallbackName}” Layout.
                        </p>
                        {layout.issues && layout.issues.length > 0 && (
                          <ul className="list-disc pl-5">
                            {layout.issues.map((issue, idx) => (
                              <li key={`${issue.area}-${idx}`}>{issue.message}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section aria-label="Customise Layout" className="flex flex-col gap-2 border-t border-[var(--border-hairline)] pt-4">
          <h3 className="text-[13px] font-medium">Customise Layout</h3>
          <p className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
            Copies a Layout and its guide into .teka/layouts/ so you can edit it safely without changing built-in files.
          </p>
          <form
            data-testid="portfolio-customize-form"
            className="flex flex-col gap-3"
            onSubmit={(e) => void handleSubmit(e)}
          >
            <label className="flex flex-col gap-0.5 text-[12px]">
              <span style={{ color: 'var(--text-secondary)' }}>Start from</span>
              <select
                data-testid="portfolio-customize-source"
                className={select}
                disabled={readOnly || busy || validLayouts.length === 0}
                value={selectedSource?.id ?? ''}
                onChange={(e) => {
                  setSourceId(e.target.value);
                  setFormError(null);
                }}
              >
                {validLayouts.length === 0 ? (
                  <option value="">No valid Layouts available</option>
                ) : (
                  validLayouts.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({ROLE_META[l.role].label}{l.builtIn ? ', built-in' : ', custom'})
                    </option>
                  ))
                )}
              </select>
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="flex flex-col gap-0.5 text-[12px]">
                <span style={{ color: 'var(--text-secondary)' }}>Display name</span>
                <input
                  type="text"
                  data-testid="portfolio-customize-name"
                  className={inputClass}
                  placeholder="Example Gallery Wide"
                  disabled={readOnly || busy}
                  value={newName}
                  onChange={(e) => handleNameChange(e.target.value)}
                />
              </label>
              <label className="flex flex-col gap-0.5 text-[12px]">
                <span style={{ color: 'var(--text-secondary)' }}>Folder name (id)</span>
                <input
                  type="text"
                  data-testid="portfolio-customize-id"
                  className={inputClass}
                  placeholder="example-gallery-wide"
                  disabled={readOnly || busy}
                  value={newId}
                  onChange={(e) => handleIdChange(e.target.value)}
                />
              </label>
            </div>
            {formError && (
              <p
                role="alert"
                data-testid="portfolio-customize-error"
                className="text-[12px]"
                style={{ color: 'var(--alert-error)' }}
              >
                {formError}
              </p>
            )}
            <div className="flex justify-end">
              <button
                type="submit"
                data-testid="portfolio-customize-submit"
                className="h-8 px-3 text-[12px] rounded-[5px] bg-[var(--state-selected)] disabled:opacity-40"
                disabled={readOnly || busy || !selectedSource}
                title={readOnly ? 'This portfolio is read-only.' : undefined}
              >
                {busy ? 'Creating…' : 'Create custom Layout'}
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
};
