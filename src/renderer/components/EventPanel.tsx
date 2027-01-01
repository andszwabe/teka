import React, { useContext, useEffect, useRef, useState } from 'react';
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
import { commitFocusedField } from '../lib/keyboard-focus';
import { DateField, INCOMPLETE_DATE_SAVE_MESSAGE } from './DateField';
import { HistoryControls, MetadataHistoryContext } from './DetailsPanel';
import { FieldLabel } from './FieldLabel';
import { SaveButton, type SaveButtonState } from './SaveButton';
import { isSaveShortcut, useSaveShortcut } from './save-shortcut';
import { PAPER_FIELD_CLASS, SmartCombobox, type ComboboxOption } from './SmartCombobox';
import { EVENT_KIND_OPTIONS } from './import/StepContext';
import { VenueLinkField } from './VenueLinkField';

/** Everything typed into one event's form, with what its photos said when typing started. */
export interface EventDraft {
  /** The name the event has now, to say where the unsaved work is. */
  eventTitle: string;
  baseline: EventFields;
  fields: EventFields;
  /** Text in a date field that is not a date yet. */
  openingDateText: string;
  closingDateText: string;
}

function freshDraft(loaded: EventFields): EventDraft {
  return {
    eventTitle: loaded.title,
    baseline: loaded,
    fields: loaded,
    openingDateText: '',
    closingDateText: '',
  };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function isEventDraftDirty(draft: EventDraft): boolean {
  return (
    Boolean(draft.openingDateText || draft.closingDateText) || !same(draft.fields, draft.baseline)
  );
}

function eventDraftProblem(draft: EventDraft): string | null {
  const unfinished = Boolean(draft.openingDateText || draft.closingDateText);
  return eventFieldsProblem(draft.fields) ?? (unfinished ? INCOMPLETE_DATE_SAVE_MESSAGE : null);
}

/**
 * Puts typed changes on top of what the photos say now. Fields nobody typed in follow the photos, so
 * saving never writes back an old value; `overlap` says a typed field also changed underneath.
 */
export function rebaseEventDraft(
  draft: EventDraft,
  loaded: EventFields,
): { draft: EventDraft; overlap: boolean } {
  const fields: Record<string, unknown> = { ...loaded };
  let overlap = false;
  for (const key of Object.keys(loaded) as Array<keyof EventFields>) {
    if (same(draft.fields[key], draft.baseline[key])) continue;
    fields[key] = draft.fields[key];
    if (!same(loaded[key], draft.baseline[key]) && !same(loaded[key], draft.fields[key])) {
      overlap = true;
    }
  }
  return {
    draft: {
      ...draft,
      eventTitle: loaded.title,
      baseline: loaded,
      fields: fields as unknown as EventFields,
    },
    overlap,
  };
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

// Quiet paper field with bottom hairline, hover fill, accent focus underline and visible focus ring.
const fieldClass = PAPER_FIELD_CLASS;

export interface EventPanelProps {
  eventId: string;
  /** Typed changes outlive the panel here, under `draftKey`. */
  drafts: DraftStore<EventDraft>;
  draftKey: string;
  /** Any value that changes when the vault is read again. */
  revision?: unknown;
  /** "Edit event" asked for the first field; `onTitleFocused` says it has it. */
  focusTitle?: boolean;
  onTitleFocused?: () => void;
  onSave: (eventId: string, correction: EventCorrection) => Promise<CorrectEventReply>;
  /** Overrides the Settings date format; dates are always saved as ISO. */
  dateFormat?: DateFormatPreference;
}

/** Corrects an event once, for every photo of it. */
export const EventPanel: React.FC<EventPanelProps> = ({
  eventId,
  drafts,
  draftKey,
  revision,
  focusTitle = false,
  onTitleFocused,
  onSave,
  dateFormat,
}) => {
  const historyCtx = useContext(MetadataHistoryContext);
  const rehydrateSeq = historyCtx?.rehydrateSeq ?? 0;
  const [form, setForm] = useState<EventDraft | null>(() => drafts.get(draftKey) ?? null);
  const formRef = useRef(form);
  formRef.current = form;
  const [busy, setBusy] = useState(false);
  const [saveState, setSaveState] = useState<SaveButtonState>('idle');
  const [failure, setFailure] = useState<{ message: string; files: readonly string[] } | null>(null);
  const [loadProblem, setLoadProblem] = useState<string | null>(null);
  const [overlap, setOverlap] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let active = true;
    void window.teka
      .getEventFields(eventId)
      .then((loaded) => {
        if (!active) return;
        if (!loaded) {
          setLoadProblem('This event is no longer in the vault.');
          return;
        }
        setLoadProblem(null);
        const current = formRef.current;
        if (!current || !isEventDraftDirty(current)) {
          setForm(freshDraft(loaded));
          setOverlap(false);
          return;
        }
        const rebased = rebaseEventDraft(current, loaded);
        setForm(rebased.draft);
        if (rebased.overlap) setOverlap(true);
      })
      .catch(() => {
        if (active) setLoadProblem('The event could not be read. Open it again to retry.');
      });
    return () => {
      active = false;
    };
  }, [eventId, rehydrateSeq, revision]);

  useEffect(
    () =>
      drafts.attach(() => {
        const current = formRef.current;
        if (!current) return;
        if (isEventDraftDirty(current)) drafts.set(draftKey, current);
        else drafts.delete(draftKey);
      }),
    [drafts, draftKey],
  );

  const isDirty = form ? isEventDraftDirty(form) : false;
  const onDirtyChangeRef = useRef(historyCtx?.onDirtyChange);
  onDirtyChangeRef.current = historyCtx?.onDirtyChange;
  useEffect(() => {
    onDirtyChangeRef.current?.(isDirty);
    if (isDirty) setSaveState((prev) => (prev === 'saved' || prev === 'error' ? 'idle' : prev));
    else setLocalNotice(null);
  }, [isDirty]);
  useEffect(() => () => onDirtyChangeRef.current?.(false), []);

  const loadedForm = form !== null;
  useEffect(() => {
    if (!loadedForm || !focusTitle) return;
    titleRef.current?.focus();
    onTitleFocused?.();
  }, [focusTitle, loadedForm, onTitleFocused]);

  useSaveShortcut('[data-testid="event-panel-save-btn"]');

  // The form is off while saving, which drops the focus. After Ctrl+S it goes back to the field.
  const refocusRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (busy) return;
    const field = refocusRef.current;
    refocusRef.current = null;
    const active = document.activeElement;
    // Somewhere else by now means the user moved there; that stays. A field with a list would open
    // it again, so it is left alone, as the save shortcut does.
    if (!field || (active && active !== document.body)) return;
    if (field.getAttribute('role') !== 'combobox') field.focus();
  }, [busy]);

  // The ref is written at once: Ctrl+S hands over a typed date or name and saves before the next render.
  const update = (patch: (prev: EventDraft) => Partial<EventDraft>): void => {
    const prev = formRef.current;
    if (!prev) return;
    const next = { ...prev, ...patch(prev) };
    formRef.current = next;
    setStatusNote(null);
    setForm(next);
  };
  const updateFields = (patch: (prev: EventFields) => Partial<EventFields>): void =>
    update((prev) => ({ fields: { ...prev.fields, ...patch(prev.fields) } }));

  const problem = form ? eventDraftProblem(form) : null;
  const historyBusy = historyCtx?.busy ?? false;

  const discard = (): void => {
    if (!form) return;
    drafts.delete(draftKey);
    setForm(freshDraft(form.baseline));
    setFailure(null);
    setOverlap(false);
    setLocalNotice(null);
    historyCtx?.onDismissDirtyNotice();
  };

  const save = async (): Promise<boolean> => {
    const typed = formRef.current;
    if (!typed || !isEventDraftDirty(typed)) return true;
    const draftProblem = eventDraftProblem(typed);
    if (draftProblem) {
      setLocalNotice(draftProblem);
      return false;
    }
    if (busy || historyBusy) return false;
    setBusy(true);
    setSaveState('saving');
    setFailure(null);
    setStatusNote(null);
    const reply = await onSave(eventId, eventCorrectionFromFields(typed.baseline, typed.fields));
    if (!reply.ok) {
      setBusy(false);
      setSaveState('error');
      setFailure(reply);
      return false;
    }
    // Saved: nothing typed is waiting any more, even if the panel has gone meanwhile.
    drafts.delete(draftKey);
    formRef.current = null;
    const loaded = await window.teka.getEventFields(reply.eventId).catch(() => null);
    const next = freshDraft(loaded ?? typed.fields);
    formRef.current = next;
    setForm(next);
    setOverlap(false);
    setBusy(false);
    setSaveState('saved');
    return true;
  };

  const flushPendingRef = useRef<() => Promise<boolean>>(async () => true);
  flushPendingRef.current = async () => {
    commitFocusedField();
    return save();
  };
  useEffect(() => {
    const register = historyCtx?.registerPendingSaveFlusher;
    if (!register) return;
    register(() => flushPendingRef.current());
    return () => register(null);
  }, [historyCtx?.registerPendingSaveFlusher]);

  const textField = (key: 'title' | 'year' | 'venue' | 'city' | 'country', label: string) => {
    const invalid =
      form !== null &&
      ((key === 'title' && !form.fields.title.trim()) ||
        (key === 'year' &&
          Boolean(form.fields.year.trim()) &&
          !/^(19|20)\d{2}$/.test(form.fields.year.trim())));
    return (
      <label className="flex flex-col gap-0.5 text-[11px] min-w-0">
        <FieldLabel label={label} required={key === 'title'} />
        <input
          ref={key === 'title' ? titleRef : undefined}
          data-testid={`event-edit-${key}`}
          value={form?.fields[key] ?? ''}
          placeholder="Not set"
          aria-invalid={invalid ? 'true' : undefined}
          onChange={(event) => {
            const { value } = event.target;
            updateFields(() => ({ [key]: value }));
          }}
          className={fieldClass}
          style={invalid ? { borderColor: 'var(--alert-error)' } : undefined}
        />
      </label>
    );
  };

  const dateField = (
    key: 'openingDate' | 'closingDate',
    textKey: 'openingDateText' | 'closingDateText',
    testId: string,
    label: string,
  ) => (
    <label className="flex flex-col gap-0.5 text-[11px]">
      <FieldLabel label={label} />
      <DateField
        data-testid={testId}
        dateFormat={dateFormat}
        value={form?.fields[key] ?? ''}
        invalidText={form?.[textKey]}
        onInvalidTextChange={(text) => update(() => ({ [textKey]: text }))}
        onChange={(iso) =>
          updateFields((prev) =>
            key === 'openingDate' ? withOpeningDate(prev, iso) : { closingDate: iso },
          )
        }
        className={`${fieldClass} tabular-nums`}
      />
    </label>
  );

  const peopleField = (
    key: 'curators' | 'textAuthors',
    label: string,
    suggest: 'curator' | 'person',
    placeholder: string,
  ) => (
    <div className="flex flex-col gap-0.5 text-[11px] min-w-0">
      <FieldLabel label={label} />
      <SmartCombobox
        mode="chips"
        inputTestId={`event-edit-${key}-input`}
        chipTestId={`event-edit-${key}-chip`}
        chips={(form?.fields[key] ?? []).map((name) => ({ key: name, label: name, value: name }))}
        loadOptions={(query) => suggestPeople(suggest, query)}
        limit={12}
        placeholder={placeholder}
        onAddChip={(name) =>
          updateFields((prev) => ({ [key]: personNames([...prev[key], name]) }))
        }
        onRemoveChip={(index) =>
          updateFields((prev) => ({ [key]: prev[key].filter((_, i) => i !== index) }))
        }
      />
    </div>
  );

  const message = problem ?? failure?.message ?? loadProblem;

  return (
    <aside
      data-testid="event-panel"
      className="w-84 shrink-0 border-l flex flex-col min-h-0 overflow-y-auto"
      style={{ backgroundColor: 'var(--surface-panel)', borderColor: 'var(--border-hairline)' }}
    >
      <div className="p-5 flex flex-col gap-4">
        <div>
          <h2 className="font-editorial text-[22px] font-normal m-0">Event details</h2>
          <p className="text-[11px] m-0 mt-1 leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            Saving applies these details to every photo of the event. Files and folders keep their
            names.
          </p>
        </div>

        {form && (
          <fieldset
            disabled={busy}
            onKeyDown={(event) => {
              if (isSaveShortcut(event)) refocusRef.current = event.target as HTMLElement;
            }}
            className="m-0 p-0 border-0 min-w-0 flex flex-col gap-3"
          >
            {textField('title', 'Event name')}
            <label className="flex flex-col gap-0.5 text-[11px]">
              <FieldLabel label="Kind" />
              <select
                data-testid="event-edit-kind"
                value={form.fields.kind}
                onChange={(event) => {
                  const kind = event.target.value as EventFields['kind'];
                  updateFields(() => ({ kind }));
                }}
                className={`${fieldClass} cursor-pointer`}
              >
                <option value="">Not set</option>
                {EVENT_KIND_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            {dateField('openingDate', 'openingDateText', 'event-edit-opening-date', 'Opening date')}
            {dateField('closingDate', 'closingDateText', 'event-edit-closing-date', 'End date')}
            {textField('year', 'Year')}
            {textField('venue', 'Venue')}
            {textField('city', 'City')}
            {textField('country', 'Country')}
            {peopleField('curators', 'Curator', 'curator', 'Add curator…')}
            {peopleField('textAuthors', 'Text by', 'person', 'Add author…')}
          </fieldset>
        )}

        {form && (
          <VenueLinkField
            eventId={eventId}
            venueName={form.baseline.venue}
            saveFirst="Save this event’s details first, then you can link it to a venue."
          />
        )}

        {overlap && (
          <div data-testid="event-edit-overlap" role="status" className="text-[11px]">
            The photos of this event changed while you were typing. Your changes are kept. Check them
            before you save.
          </div>
        )}

        {message && (
          <div
            data-testid="event-edit-problem"
            role="alert"
            className="text-[12px] flex flex-col gap-1"
            style={{ color: 'var(--alert-error)' }}
          >
            <span>{message}</span>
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

        <SaveButton
          type="button"
          data-testid="event-panel-save-btn"
          onClick={() => void save()}
          state={saveState}
          label="Save"
          savingLabel="Saving…"
          title="Save (Ctrl+S)"
          disabled={busy || historyBusy || !form || Boolean(problem) || Boolean(loadProblem)}
          className="h-8 text-[12px] font-medium border-0 rounded-[5px] cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-50"
        />

        {isDirty && (
          <div
            data-testid="event-unsaved"
            role="status"
            className="flex items-center justify-between gap-2 text-[11px]"
          >
            <span style={{ color: 'var(--text-secondary)' }}>Not saved yet</span>
            <button
              type="button"
              data-testid="event-unsaved-discard-btn"
              disabled={busy}
              onClick={discard}
              className="underline cursor-pointer border-0 bg-transparent p-0 rounded-[4px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--text-primary)] disabled:opacity-40"
              style={{ color: 'var(--text-primary)' }}
            >
              Discard changes
            </button>
          </div>
        )}

        <HistoryControls
          isDirty={isDirty}
          saving={busy}
          onDiscard={discard}
          onStatus={setStatusNote}
          dirtyNotice={historyCtx?.dirtyDraftNotice ?? localNotice}
          onLocalDirtyNotice={setLocalNotice}
          onDismissNotice={() => {
            setLocalNotice(null);
            historyCtx?.onDismissDirtyNotice();
          }}
        />

        {statusNote && (
          <div data-testid="event-status-note" className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            {statusNote}
          </div>
        )}
      </div>
    </aside>
  );
};
