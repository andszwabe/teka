import React, { useState } from 'react';
import type {
  RecordImportChoice,
  RecordImportChoices,
  RecordImportItem,
  RecordImportPreview,
} from '../../shared/record-share';
import { buttonClass } from './record-fields';

const STATUS: Record<RecordImportItem['status'], string> = {
  new: 'New',
  update: 'Will be updated',
  same: 'No change',
  older: 'Yours is newer, so it is kept',
  conflict: 'Changed in both places',
  locked: 'Saved here by a newer TEKA, so it is left as it is',
};

const CHOICES: ReadonlyArray<[RecordImportChoice, string]> = [
  ['mine', 'Keep mine'],
  ['theirs', 'Use theirs'],
];

/** Opens a shared records file, shows what would change, and imports only when asked. */
export const RecordsImport: React.FC<{ onImported: () => void | Promise<void> }> = ({
  onImported,
}) => {
  const [preview, setPreview] = useState<RecordImportPreview | null>(null);
  const [choices, setChoices] = useState<RecordImportChoices>({});
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (typeof window.teka?.pickRecordsImport !== 'function') return null;

  const pick = async () => {
    setBusy(true);
    setMessage(null);
    const reply = await window.teka.pickRecordsImport();
    setBusy(false);
    if (!reply.ok) setMessage(reply.message);
    setChoices({});
    setPreview(reply.ok ? reply.value : null);
  };

  const apply = async () => {
    if (!preview) return;
    setBusy(true);
    setMessage(null);
    const reply = await window.teka.applyRecordsImport(preview.stamp, choices);
    if (reply.ok) {
      setPreview(null);
      setMessage(
        reply.value.added + reply.value.updated === 0
          ? 'Nothing was changed.'
          : `Imported. New: ${reply.value.added}. Updated: ${reply.value.updated}.`,
      );
      await onImported();
    } else {
      setMessage(reply.message);
    }
    setBusy(false);
  };

  const canImport = preview?.items.some(
    ({ status }) => status === 'new' || status === 'update' || status === 'conflict',
  );

  return (
    <div data-testid="records-import" className="flex flex-col gap-2">
      {!preview && (
        <button
          type="button"
          data-testid="records-import-pick"
          className={`${buttonClass} self-start`}
          disabled={busy}
          onClick={() => void pick()}
        >
          Import records…
        </button>
      )}
      {message && (
        <p role="status" data-testid="records-import-message" className="m-0 text-[12px]">
          {message}
        </p>
      )}
      {preview && (
        <div className="max-w-[640px] flex flex-col gap-2">
          {preview.items.map((item) => (
            <div key={item.id} data-testid="records-import-item" className="text-[12px]">
              <div className="break-words">
                {item.name}
                <span className="text-[var(--text-muted)]">
                  {' · '}
                  {item.kind === 'venue' ? 'Venue' : 'Person'}
                  {' · '}
                  {item.deletedHere ? 'You deleted this here' : STATUS[item.status]}
                </span>
              </div>
              {item.changes.map((change) => (
                <div key={change.label} className="text-[11px] text-[var(--text-secondary)]">
                  {change.label}: yours “{change.mine}”, theirs “{change.theirs}”
                </div>
              ))}
              {item.status === 'conflict' && (
                <div className="flex gap-3 pt-1">
                  {CHOICES.map(([choice, label]) => (
                    <label key={choice} className="flex items-center gap-1">
                      <input
                        type="radio"
                        name={`records-import-${item.id}`}
                        data-testid={`records-import-${choice}`}
                        checked={(choices[item.id] ?? 'mine') === choice}
                        onChange={() => setChoices((c) => ({ ...c, [item.id]: choice }))}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              )}
            </div>
          ))}
          <p className="m-0 text-[11px] text-[var(--text-muted)]">
            {canImport
              ? 'Your private contacts and notes are kept.'
              : 'There is nothing new to import from this file.'}
          </p>
          <div className="flex gap-2">
            {canImport && (
              <button
                type="button"
                data-testid="records-import-apply"
                className={buttonClass}
                disabled={busy}
                onClick={() => void apply()}
              >
                Import
              </button>
            )}
            <button
              type="button"
              className={buttonClass}
              disabled={busy}
              onClick={() => setPreview(null)}
            >
              {canImport ? 'Cancel' : 'Close'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
