import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  emptyVenueDetails,
  VENUE_TYPE_LABELS,
  VENUE_TYPES,
  type StoredVenue,
  type VenueDetails,
  type VenuePrivate,
  type VenuePublic,
  type VenueRecordList,
} from '../../shared/entities';
import type { EventSummary } from '../../shared/types';

interface Draft {
  /** Null while the venue has not been saved for the first time. */
  id: string | null;
  token: string;
  readOnly: boolean;
  details: VenueDetails;
  /** As typed, one name per line. */
  otherNames: string;
}

interface VenueRecordsProps {
  /** A linked archive is only looked at. */
  readOnly: boolean;
  /** Reads the list again when this changes. */
  refreshKey?: unknown;
  onOpenEvent: (eventId: string) => void;
}

const inputClass =
  'w-full h-7 px-2 text-[12px] border rounded-[5px] bg-transparent text-[var(--text-primary)] border-[var(--border-strong)]';
const areaClass =
  'w-full px-2 py-1.5 text-[12px] border rounded-[5px] bg-transparent text-[var(--text-primary)] border-[var(--border-strong)]';
const buttonClass =
  'h-7 px-2.5 text-[12px] border rounded-[5px] bg-transparent text-[var(--text-primary)] border-[var(--border-strong)] cursor-pointer hover:bg-[var(--state-hover)] disabled:opacity-40 disabled:cursor-default';

const PERMANENT_ID = /^ev_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <label className="flex flex-col gap-1 text-[11px] text-[var(--text-muted)]">
    {label}
    {children}
  </label>
);

const typeLabel = (type: string): string =>
  (VENUE_TYPE_LABELS as Record<string, string>)[type] ?? 'Other';

const eventLine = (event: EventSummary): string =>
  [event.title, event.year, event.venue, event.city].filter(Boolean).join(' · ');

function draftOf({ record, token, readOnly }: StoredVenue): Draft {
  return {
    id: record.id,
    token,
    readOnly,
    // The objects are passed on whole, so keys this version does not know go back with them.
    details: { public: record.public, private: record.private },
    otherNames: record.public.otherNames.join('\n'),
  };
}

/** Rows of text fields, such as links or contacts. */
function Rows<T extends object>({
  title,
  addLabel,
  columns,
  rows,
  blank,
  onChange,
}: {
  title: string;
  addLabel: string;
  columns: ReadonlyArray<[keyof T & string, string]>;
  rows: T[];
  blank: T;
  onChange: (rows: T[]) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="text-[11px] text-[var(--text-muted)]">{title}</div>
      {rows.map((row, index) => (
        <div key={index} className="flex gap-1">
          {columns.map(([key, label]) => (
            <input
              key={key}
              aria-label={label}
              placeholder={label}
              className={inputClass}
              value={String(row[key] ?? '')}
              onChange={(e) =>
                onChange(rows.map((r, i) => (i === index ? { ...r, [key]: e.target.value } : r)))
              }
            />
          ))}
          <button
            type="button"
            className={buttonClass}
            onClick={() => onChange(rows.filter((_, i) => i !== index))}
          >
            Remove
          </button>
        </div>
      ))}
      <button
        type="button"
        className={`${buttonClass} self-start`}
        onClick={() => onChange([...rows, blank])}
      >
        {addLabel}
      </button>
    </div>
  );
}

export const VenueRecords: React.FC<VenueRecordsProps> = ({
  readOnly,
  refreshKey,
  onOpenEvent,
}) => {
  const [list, setList] = useState<VenueRecordList | null>(null);
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const busyRef = useRef(false);
  const available = typeof window.teka?.listVenueRecords === 'function';

  const reload = useCallback(async () => {
    if (!available) return;
    const [reply, allEvents] = await Promise.all([
      window.teka.listVenueRecords(),
      window.teka.listEvents({}),
    ]);
    setEvents(allEvents);
    if (reply.ok) setList(reply.value);
    else setMessage(reply.message);
  }, [available]);

  useEffect(() => {
    void reload();
  }, [reload, refreshKey]);

  if (!available) return null;

  const open = (next: Draft | null) => {
    setMessage(null);
    setConfirmDelete(false);
    setDraft(next);
  };

  const create = (details: VenueDetails) =>
    open({ id: null, token: '', readOnly: false, details, otherNames: '' });

  const createFrom = (event: EventSummary) => {
    const blank = emptyVenueDetails();
    create({
      public: {
        ...blank.public,
        name: event.venue ?? '',
        address: {
          ...blank.public.address,
          city: event.city ?? '',
          country: event.country ?? '',
        },
      },
      private: {
        ...blank.private,
        eventIds: PERMANENT_ID.test(event.eventId) ? [event.eventId] : [],
      },
    });
  };

  const run = async (work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setMessage(null);
    try {
      await work();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      if (!draft) return;
      const details: VenueDetails = {
        ...draft.details,
        public: {
          ...draft.details.public,
          otherNames: draft.otherNames
            .split('\n')
            .map((name) => name.trim())
            .filter(Boolean),
        },
      };
      const reply = draft.id
        ? await window.teka.saveVenueRecord(draft.id, details, draft.token)
        : await window.teka.createVenueRecord(details);
      // The draft stays on a refusal, so nothing typed is lost.
      if (!reply.ok) {
        setMessage(reply.message);
        return;
      }
      setDraft(null);
      await reload();
    });

  const remove = () =>
    run(async () => {
      if (!draft?.id) return;
      if (!confirmDelete) {
        setConfirmDelete(true);
        return;
      }
      const reply = await window.teka.deleteVenueRecord(draft.id, draft.token);
      setConfirmDelete(false);
      if (!reply.ok) {
        setMessage(reply.message);
        return;
      }
      setDraft(null);
      await reload();
    });

  const changePublic = (patch: Partial<VenuePublic>) =>
    setDraft((d) =>
      d
        ? { ...d, details: { ...d.details, public: { ...d.details.public, ...patch } } }
        : d,
    );
  const changePrivate = (patch: Partial<VenuePrivate>) =>
    setDraft((d) =>
      d
        ? { ...d, details: { ...d.details, private: { ...d.details.private, ...patch } } }
        : d,
    );

  const linked = new Set(list?.venues.flatMap((v) => v.record.private.eventIds));
  const unlinked = events.filter((e) => e.venue?.trim() && !linked.has(e.eventId));
  const linkable = events.filter((e) => PERMANENT_ID.test(e.eventId));
  const pub = draft?.details.public;
  const priv = draft?.details.private;
  const locked = readOnly || Boolean(draft?.readOnly);

  return (
    <section data-testid="venue-records" className="flex flex-col gap-2 pb-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)] m-0">
          Venue records
        </h2>
        {!readOnly && !draft && (
          <button
            type="button"
            data-testid="venue-record-new"
            className={buttonClass}
            onClick={() => create(emptyVenueDetails())}
          >
            New venue
          </button>
        )}
      </div>

      {message && (
        <p role="alert" data-testid="venue-record-message" className="m-0 text-[12px]">
          {message}
        </p>
      )}
      {list?.problems.map((problem) => (
        <p key={problem} className="m-0 text-[11px] text-[var(--text-secondary)]">
          {problem}
        </p>
      ))}

      {!draft && list?.venues.length === 0 && (
        <p className="m-0 text-[12px] text-[var(--text-muted)]">No venue records yet.</p>
      )}
      {!draft &&
        list?.venues.map((entry) => (
          <button
            key={entry.record.id}
            type="button"
            data-testid="venue-record-row"
            className="text-left px-3 py-1.5 border-0 rounded-[5px] bg-transparent cursor-pointer text-[var(--text-primary)] hover:bg-[var(--state-hover)]"
            onClick={() => open(draftOf(entry))}
          >
            <div className="font-editorial text-[16px] break-words">{entry.record.public.name}</div>
            <div className="text-[11px] text-[var(--text-muted)]">
              {[typeLabel(entry.record.public.type), entry.record.public.address.city]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </button>
        ))}

      {draft && pub && priv && (
        <form
          data-testid="venue-record-form"
          className="max-w-[640px] flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {draft.readOnly && (
            <p className="m-0 text-[12px]">
              A newer TEKA saved this venue, so you can only look at it here.
            </p>
          )}
          <fieldset disabled={locked || busy} className="contents">
            <Field label="Name">
              <input
                data-testid="venue-record-name"
                className={inputClass}
                placeholder="Example Gallery"
                value={pub.name}
                onChange={(e) => changePublic({ name: e.target.value })}
              />
            </Field>
            <Field label="Type">
              <select
                data-testid="venue-record-type"
                className={inputClass}
                value={pub.type}
                onChange={(e) => changePublic({ type: e.target.value })}
              >
                {!(VENUE_TYPES as readonly string[]).includes(pub.type) && (
                  <option value={pub.type}>Other</option>
                )}
                {VENUE_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {VENUE_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Other names, one per line">
              <textarea
                className={areaClass}
                rows={2}
                value={draft.otherNames}
                onChange={(e) => setDraft({ ...draft, otherNames: e.target.value })}
              />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  ['street', 'Street'],
                  ['postalCode', 'Postal code'],
                  ['city', 'City'],
                  ['country', 'Country'],
                ] as const
              ).map(([key, label]) => (
                <Field key={key} label={label}>
                  <input
                    className={inputClass}
                    value={pub.address[key]}
                    onChange={(e) =>
                      changePublic({ address: { ...pub.address, [key]: e.target.value } })
                    }
                  />
                </Field>
              ))}
              {(
                [
                  ['email', 'Email'],
                  ['phone', 'Phone'],
                ] as const
              ).map(([key, label]) => (
                <Field key={key} label={label}>
                  <input
                    className={inputClass}
                    value={pub[key]}
                    onChange={(e) => changePublic({ [key]: e.target.value })}
                  />
                </Field>
              ))}
            </div>
            <Field label="Opening hours">
              <textarea
                className={areaClass}
                rows={2}
                value={pub.hours}
                onChange={(e) => changePublic({ hours: e.target.value })}
              />
            </Field>
            <Rows
              title="Links"
              addLabel="Add link"
              columns={[
                ['label', 'Label'],
                ['url', 'Web address'],
              ]}
              rows={pub.links}
              blank={{ label: '', url: '' }}
              onChange={(links) => changePublic({ links })}
            />
            <Field label="Description">
              <textarea
                className={areaClass}
                rows={3}
                value={pub.description}
                onChange={(e) => changePublic({ description: e.target.value })}
              />
            </Field>

            <h3 className="text-[12px] font-medium m-0">Private — only for you</h3>
            <Rows
              title="Contacts"
              addLabel="Add contact"
              columns={[
                ['name', 'Name'],
                ['role', 'Role'],
                ['email', 'Email'],
                ['phone', 'Phone'],
              ]}
              rows={priv.contacts}
              blank={{ name: '', role: '', email: '', phone: '' }}
              onChange={(contacts) => changePrivate({ contacts })}
            />
            <Field label="Notes">
              <textarea
                className={areaClass}
                rows={3}
                value={priv.notes}
                onChange={(e) => changePrivate({ notes: e.target.value })}
              />
            </Field>
            {linkable.length > 0 && (
              <div className="flex flex-col gap-1 text-[12px]">
                <div className="text-[11px] text-[var(--text-muted)]">Events held here</div>
                {linkable.map((event) => (
                  <label key={event.eventId} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={priv.eventIds.includes(event.eventId)}
                      onChange={(e) =>
                        changePrivate({
                          eventIds: e.target.checked
                            ? [...priv.eventIds, event.eventId]
                            : priv.eventIds.filter((id) => id !== event.eventId),
                        })
                      }
                    />
                    {eventLine(event)}
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          <div className="flex flex-wrap gap-2">
            {!locked && (
              <button
                type="submit"
                data-testid="venue-record-save"
                className={buttonClass}
                disabled={busy}
              >
                Save
              </button>
            )}
            <button type="button" className={buttonClass} onClick={() => open(null)}>
              {locked ? 'Close' : 'Cancel'}
            </button>
            {!locked && draft.id && (
              <button
                type="button"
                data-testid="venue-record-delete"
                className={buttonClass}
                disabled={busy}
                onClick={() => void remove()}
              >
                {confirmDelete ? 'Delete this venue and its details' : 'Delete venue'}
              </button>
            )}
          </div>
        </form>
      )}

      {!draft && unlinked.length > 0 && (
        <div data-testid="venue-unlinked-events" className="flex flex-col gap-1">
          <div className="text-[11px] text-[var(--text-muted)]">
            Events with a venue that has no record yet
          </div>
          {unlinked.map((event) => (
            <div key={event.eventId} className="flex flex-wrap items-center gap-2 text-[12px]">
              <button
                type="button"
                className="border-0 bg-transparent p-0 text-left cursor-pointer text-[var(--text-primary)] hover:underline"
                onClick={() => onOpenEvent(event.eventId)}
              >
                {eventLine(event)}
              </button>
              {!readOnly && (
                <button type="button" className={buttonClass} onClick={() => createFrom(event)}>
                  Create venue
                </button>
              )}
              {!PERMANENT_ID.test(event.eventId) && (
                <span className="text-[11px] text-[var(--text-muted)]">
                  Save the event’s details again before linking it.
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
