import React, { useEffect, useState } from 'react';
import type { DateFormatPreference } from '../../shared/date-format';
import {
  eventCorrectionFromFields,
  eventFieldsProblem,
  withOpeningDate,
  type CorrectEventReply,
  type EventCorrection,
  type EventFields,
} from '../../shared/event-fields';
import { personNames } from '../../shared/person-names';
import type { DraftStore } from '../lib/draft-store';
import { DateField, INCOMPLETE_DATE_SAVE_MESSAGE } from './DateField';
import { FieldLabel } from './FieldLabel';
import { SmartCombobox, type ComboboxOption } from './SmartCombobox';
import { EVENT_KIND_OPTIONS, inputClass } from './import/StepContext';

/** Text in the date fields of one event that is not a date yet. */
export interface EventDatesDraft {
  eventTitle: string;
  openingDate: string;
  closingDate: string;
}

const NO_UNFINISHED_DATES: EventDatesDraft = { eventTitle: '', openingDate: '', closingDate: '' };

export interface EventEditDialogProps {
  eventId: string;
  /** Unfinished dates outlive the dialog here, under `draftKey` (the event id when not given). */
  drafts?: DraftStore<EventDatesDraft>;
  draftKey?: string;
  onSave: (eventId: string, correction: EventCorrection) => Promise<CorrectEventReply>;
  onClose: () => void;
  /** Overrides the Settings date format; dates are always saved as ISO. */
  dateFormat?: DateFormatPreference;
}

async function suggestPeople(field: 'curator' | 'person', query: string): Promise<ComboboxOption[]> {
  if (typeof window.teka?.suggestField !== 'function') return [];
  try {
    const hits = await window.teka.suggestField(field, query, 12);
    return hits.map((hit) => ({
      key: `${hit.source}-${hit.value}`,
      value: hit.value,
      label: hit.label ?? hit.value,
    }));
  } catch {
    return [];
  }
}

/** Corrects an event once, for every photo of it. */
export const EventEditDialog: React.FC<EventEditDialogProps> = ({
  eventId,
  drafts,
  draftKey = eventId,
  onSave,
  onClose,
  dateFormat,
}) => {
  const [saved, setSaved] = useState<EventFields | null>(null);
  const [fields, setFields] = useState<EventFields | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ message: string; files: readonly string[] } | null>(null);
  const [unfinished, setUnfinished] = useState(() => drafts?.get(draftKey) ?? NO_UNFINISHED_DATES);

  useEffect(() => {
    let active = true;
    void window.teka
      .getEventFields(eventId)
      .then((loaded) => {
        if (!active) return;
        if (!loaded) {
          setFailure({ message: 'This event is no longer in the vault.', files: [] });
          return;
        }
        setSaved(loaded);
        setFields(loaded);
      })
      .catch(() => {
        if (active) setFailure({ message: 'The event could not be read. Close this and try again.', files: [] });
      });
    return () => {
      active = false;
    };
  }, [eventId]);

  const update = (patch: Partial<EventFields>): void =>
    setFields((prev) => (prev ? { ...prev, ...patch } : prev));

  const keepUnfinished = (patch: Partial<EventDatesDraft>): void => {
    const next = { ...unfinished, ...patch, eventTitle: saved?.title ?? unfinished.eventTitle };
    setUnfinished(next);
    if (next.openingDate || next.closingDate) drafts?.set(draftKey, next);
    else drafts?.delete(draftKey);
  };

  const hasUnfinishedDate = Boolean(unfinished.openingDate || unfinished.closingDate);
  const problem = fields
    ? (eventFieldsProblem(fields) ?? (hasUnfinishedDate ? INCOMPLETE_DATE_SAVE_MESSAGE : null))
    : null;

  const save = async (): Promise<void> => {
    if (!saved || !fields || problem || busy) return;
    setBusy(true);
    setFailure(null);
    const reply = await onSave(eventId, eventCorrectionFromFields(saved, fields));
    setBusy(false);
    if (reply.ok) onClose();
    else setFailure(reply);
  };

  const textField = (key: 'title' | 'year' | 'venue' | 'city' | 'country', label: string) => (
    <label className="flex flex-col gap-1 text-[11px]">
      <FieldLabel label={label} required={key === 'title'} />
      <input
        data-testid={`event-edit-${key}`}
        value={fields?.[key] ?? ''}
        onChange={(event) => update({ [key]: event.target.value })}
        className={inputClass}
      />
    </label>
  );

  const peopleField = (
    key: 'curators' | 'textAuthors',
    label: string,
    suggest: 'curator' | 'person',
    placeholder: string,
  ) => (
    <div className="flex flex-col gap-1 text-[11px]">
      <FieldLabel label={label} />
      <SmartCombobox
        mode="chips"
        inputTestId={`event-edit-${key}-input`}
        chipTestId={`event-edit-${key}-chip`}
        chips={(fields?.[key] ?? []).map((name) => ({ key: name, label: name, value: name }))}
        loadOptions={(query) => suggestPeople(suggest, query)}
        limit={12}
        placeholder={placeholder}
        onAddChip={(name) =>
          setFields((prev) => (prev ? { ...prev, [key]: personNames([...prev[key], name]) } : prev))
        }
        onRemoveChip={(index) =>
          setFields((prev) =>
            prev ? { ...prev, [key]: prev[key].filter((_, i) => i !== index) } : prev,
          )
        }
      />
    </div>
  );

  return (
    <div
      data-testid="event-edit-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ backgroundColor: 'rgba(20, 20, 20, 0.5)' }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="event-edit-title"
        className="w-full max-w-2xl max-h-full overflow-y-auto border p-6 flex flex-col gap-4"
        style={{ backgroundColor: 'var(--surface-panel)', borderColor: 'var(--border-strong)' }}
      >
        <h2 id="event-edit-title" className="font-editorial text-[20px] font-normal m-0">
          Edit event
        </h2>
        <p className="text-[12px] m-0 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          Saving applies these details to every photo of the event. Files and folders keep their names.
        </p>

        {fields && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {textField('title', 'Event name')}
            <label className="flex flex-col gap-1 text-[11px]">
              <FieldLabel label="Kind" />
              <select
                data-testid="event-edit-kind"
                value={fields.kind}
                onChange={(event) => update({ kind: event.target.value as EventFields['kind'] })}
                className={inputClass}
              >
                <option value="">Not set</option>
                {EVENT_KIND_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[11px]">
              <FieldLabel label="Opening date" />
              <DateField
                data-testid="event-edit-opening-date"
                dateFormat={dateFormat}
                value={fields.openingDate}
                invalidText={unfinished.openingDate}
                onInvalidTextChange={(text) => keepUnfinished({ openingDate: text })}
                onChange={(iso) => setFields((prev) => (prev ? withOpeningDate(prev, iso) : prev))}
                className={`${inputClass} tabular-nums`}
              />
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                Leave empty if unknown.
              </span>
            </label>
            <label className="flex flex-col gap-1 text-[11px]">
              <FieldLabel label="End date" />
              <DateField
                data-testid="event-edit-closing-date"
                dateFormat={dateFormat}
                value={fields.closingDate}
                invalidText={unfinished.closingDate}
                onInvalidTextChange={(text) => keepUnfinished({ closingDate: text })}
                onChange={(iso) => update({ closingDate: iso })}
                className={`${inputClass} tabular-nums`}
              />
            </label>
            {textField('year', 'Year')}
            {textField('venue', 'Venue')}
            {textField('city', 'City')}
            {textField('country', 'Country')}
            {peopleField('curators', 'Curator', 'curator', 'Add curator…')}
            {peopleField('textAuthors', 'Text by', 'person', 'Add author…')}
          </div>
        )}

        {(problem || failure) && (
          <div
            data-testid="event-edit-problem"
            role="alert"
            className="text-[12px] flex flex-col gap-1"
            style={{ color: 'var(--alert-error)' }}
          >
            <span>{problem ?? failure?.message}</span>
            {!problem && failure && failure.files.length > 0 && (
              <ul className="m-0 pl-4 list-disc text-[11px] max-h-24 overflow-y-auto">
                {failure.files.map((file) => (
                  <li key={file} className="break-all">
                    {file}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            data-testid="event-edit-cancel"
            disabled={busy}
            onClick={onClose}
            className="h-8 px-3 text-[12px] border cursor-pointer disabled:opacity-40"
            style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }}
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="event-edit-save"
            disabled={busy || !fields || Boolean(problem)}
            onClick={() => void save()}
            className="h-8 px-4 text-[12px] font-medium border cursor-pointer disabled:opacity-40"
            style={{
              backgroundColor: 'var(--accent-bg)',
              color: 'var(--accent-fg)',
              borderColor: 'var(--accent-bg)',
            }}
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
};
