import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  emptyVenueDetails,
  venuesNamed,
  VENUE_TYPE_LABELS,
  VENUE_TYPES,
  type StoredVenue,
  type VenueDetails,
  type VenuePrivate,
  type VenuePublic,
  type VenueRecordList,
} from '../../shared/entities';
import type { EventSummary } from '../../shared/types';
import { areaClass, buttonClass, Field, inputClass, Rows } from './record-fields';
import { RecordsImport } from './RecordsImport';
import { RepresentedArtists } from './RepresentedArtists';
import { PERMANENT_EVENT_ID as PERMANENT_ID } from './VenueLinkField';
import type { ExhibitionView } from '../../shared/exhibitions';
import type { DraftStore } from '../lib/draft-store';
import { useStoredDraft } from '../lib/use-stored-draft';

export interface VenueDraft {
  /** Null while the venue has not been saved for the first time. */
  id: string | null;
  token: string;
  readOnly: boolean;
  details: VenueDetails;
  /** As typed, one name per line. */
  otherNames: string;
  /** A name typed for a new represented artist and not added yet. */
  newArtist: string;
  /** What the form held when it was opened, to tell whether anything was typed. */
  opened: string;
  /** A save or delete is on its way, even if the screen was left and opened again. */
  saving?: boolean;
}

type FormContent = Omit<VenueDraft, 'opened' | 'saving'>;

const contentOf = ({ details, otherNames, newArtist }: FormContent): string =>
  JSON.stringify([details, otherNames, newArtist]);

const opening = (form: FormContent): VenueDraft => ({ ...form, opened: contentOf(form) });

export const isVenueDraftUnsaved = (draft: VenueDraft): boolean =>
  contentOf(draft) !== draft.opened;

interface VenueRecordsProps {
  /** Held by the app, so typing outlasts this screen. */
  drafts: DraftStore<VenueDraft>;
  /** The vault and archive the typing belongs to. */
  draftKey: string;
  /** A linked archive is only looked at. */
  readOnly: boolean;
  /** Reads the list again when this changes. */
  refreshKey?: unknown;
  onOpenEvent: (eventId: string) => void;
  /** Shows and edits this one record only, as the Gallery view does. */
  onlyId?: string;
  onSaved?: () => void;
}

const typeLabel = (type: string): string =>
  (VENUE_TYPE_LABELS as Record<string, string>)[type] ?? 'Other';

const eventLine = (event: EventSummary): string =>
  [event.title, event.year, event.venue, event.city].filter(Boolean).join(' · ');

function draftOf({ record, token, readOnly }: StoredVenue): VenueDraft {
  return opening({
    id: record.id,
    token,
    readOnly,
    // The objects are passed on whole, so keys this version does not know go back with them.
    details: {
      public: record.public,
      private: record.private,
      representations: record.representations,
    },
    otherNames: record.public.otherNames.join('\n'),
    newArtist: '',
  });
}

export const VenueRecords: React.FC<VenueRecordsProps> = ({
  drafts,
  draftKey,
  readOnly,
  refreshKey,
  onOpenEvent,
  onlyId,
  onSaved,
}) => {
  const [list, setList] = useState<VenueRecordList | null>(null);
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [exhibitions, setExhibitions] = useState<ExhibitionView[]>([]);
  const [draft, setDraft] = useStoredDraft(drafts, draftKey);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const busyRef = useRef(false);
  const available = typeof window.teka?.listVenueRecords === 'function';

  const reload = useCallback(async () => {
    if (!available) return;
    const [reply, allEvents, listed] = await Promise.all([
      window.teka.listVenueRecords(),
      window.teka.listEvents({}),
      window.teka.listExhibitions?.(),
    ]);
    setEvents(allEvents);
    if (listed?.ok) setExhibitions(listed.value.exhibitions);
    if (reply.ok) setList(reply.value);
    else setMessage(reply.message);
  }, [available]);

  useEffect(() => {
    void reload();
  }, [reload, refreshKey]);

  // The one record is always open. An untouched form follows the stored record; typing is never replaced.
  useEffect(() => {
    if (!onlyId) return;
    const entry = list?.venues.find((v) => v.record.id === onlyId);
    if (entry && (!draft || (!isVenueDraftUnsaved(draft) && draft.token !== entry.token))) {
      setDraft(draftOf(entry));
    }
  }, [onlyId, draft, list, setDraft]);

  if (!available) return null;

  const open = (next: VenueDraft | null) => {
    setMessage(null);
    setConfirmDelete(false);
    setDraft(next);
  };

  const create = (details: VenueDetails) =>
    open(
      opening({
        id: null,
        token: '',
        readOnly: false,
        details,
        otherNames: '',
        newArtist: '',
      }),
    );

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

  const whileSaving = async (work: () => Promise<void>) => {
    setDraft((d) => (d ? { ...d, saving: true } : d));
    try {
      await work();
    } finally {
      setDraft((d) => (d?.saving ? { ...d, saving: false } : d));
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
      await whileSaving(async () => {
        const reply = draft.id
          ? await window.teka.saveVenueRecord(draft.id, details, draft.token)
          : await window.teka.createVenueRecord(details);
        // The draft stays on a refusal, so nothing typed is lost.
        if (!reply.ok) {
          setMessage(reply.message);
          return;
        }
        // Read first, so a single record is not reopened as it was before this save.
        await reload();
        setDraft(null);
        onSaved?.();
      });
    });

  const remove = () =>
    run(async () => {
      if (!draft?.id) return;
      if (!confirmDelete) {
        setConfirmDelete(true);
        return;
      }
      const { id, token } = draft;
      await whileSaving(async () => {
        const reply = await window.teka.deleteVenueRecord(id, token);
        setConfirmDelete(false);
        if (!reply.ok) {
          setMessage(reply.message);
          return;
        }
        setDraft(null);
        await reload();
      });
    });

  const exportRecords = () =>
    run(async () => {
      if (!draft?.id) return;
      const reply = await window.teka.exportVenueRecords(draft.id);
      if (!reply.ok) setMessage(reply.message);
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
  // Events and exhibitions share ids, so one that is both is listed once, as the exhibition.
  const names = new Map(
    events.filter((e) => PERMANENT_ID.test(e.eventId)).map((e) => [e.eventId, eventLine(e)]),
  );
  for (const { record } of exhibitions) {
    names.set(
      record.eventId,
      ['Exhibition', record.title, record.venue, record.city].filter(Boolean).join(' · '),
    );
  }
  const nameOf = (id: string) => names.get(id) ?? 'A linked event that is not in the vault now';
  const heldElsewhere = (eventId: string) =>
    list?.venues.find(
      (v) => v.record.id !== draft?.id && v.record.private.eventIds.includes(eventId),
    )?.record.public.name;

  const linkSuggested = (eventId: string, venueId: string) =>
    run(async () => {
      const reply = await window.teka.setEventVenue(eventId, venueId);
      await reload();
      if (!reply.ok) setMessage(reply.message);
    });
  const pub = draft?.details.public;
  const priv = draft?.details.private;
  const locked = readOnly || Boolean(draft?.readOnly);
  const saving = busy || Boolean(draft?.saving);

  return (
    <section data-testid="venue-records" className="flex flex-col gap-2 pb-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)] m-0">
          {onlyId ? 'Gallery details and represented artists' : 'Venue records'}
        </h2>
        {!readOnly && !onlyId && !draft && (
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

      {/* Not offered over typing, which the import could make out of date. */}
      {!readOnly && (!draft || !isVenueDraftUnsaved(draft)) && (
        <RecordsImport
          onImported={async () => {
            await reload();
            // A form left open would hold the version from before the import.
            if (!onlyId) open(null);
            onSaved?.();
          }}
        />
      )}

      {!onlyId && !draft && list?.venues.length === 0 && (
        <p className="m-0 text-[12px] text-[var(--text-muted)]">No venue records yet.</p>
      )}
      {!onlyId &&
        !draft &&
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
            {entry.record.private.eventIds.map((id) => (
              <div
                key={id}
                data-testid="venue-record-linked"
                className="text-[11px] text-[var(--text-secondary)]"
              >
                {nameOf(id)}
              </div>
            ))}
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
          <fieldset disabled={locked || saving} className="contents">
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

            {(pub.type === 'gallery' || Boolean(draft.details.representations?.length)) && (
              <RepresentedArtists
                entries={draft.details.representations ?? []}
                canAdd={pub.type === 'gallery' && !locked}
                newName={draft.newArtist}
                onNewNameChange={(newArtist) => setDraft((d) => (d ? { ...d, newArtist } : d))}
                onChange={(representations) =>
                  setDraft((d) =>
                    d ? { ...d, details: { ...d.details, representations } } : d,
                  )
                }
              />
            )}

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
            {(names.size > 0 || priv.eventIds.length > 0) && (
              <div className="flex flex-col gap-1 text-[12px]">
                <div className="text-[11px] text-[var(--text-muted)]">
                  Events and exhibitions held here
                </div>
                {[...new Set([...names.keys(), ...priv.eventIds])].map((id) => {
                  const checked = priv.eventIds.includes(id);
                  const other = heldElsewhere(id);
                  return (
                    <label key={id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!checked && Boolean(other)}
                        onChange={(e) =>
                          changePrivate({
                            eventIds: e.target.checked
                              ? [...priv.eventIds, id]
                              : priv.eventIds.filter((held) => held !== id),
                          })
                        }
                      />
                      {nameOf(id)}
                      {other && (
                        <span className="text-[11px] text-[var(--text-muted)]">
                          Linked to {other}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            )}
          </fieldset>
          <div className="flex flex-wrap gap-2">
            {!locked && (
              <button
                type="submit"
                data-testid="venue-record-save"
                className={buttonClass}
                disabled={saving}
              >
                Save
              </button>
            )}
            <button type="button" className={buttonClass} onClick={() => open(null)}>
              {locked ? 'Close' : 'Cancel'}
            </button>
            {draft.id && (
              <button
                type="button"
                data-testid="venue-record-export"
                className={buttonClass}
                disabled={saving || isVenueDraftUnsaved(draft)}
                title={
                  isVenueDraftUnsaved(draft)
                    ? 'Save your changes first.'
                    : 'Saves the public details of this venue and its public artists to a file you can send. Private details stay here.'
                }
                onClick={() => void exportRecords()}
              >
                Export to share…
              </button>
            )}
            {!locked && !onlyId && draft.id && (
              <button
                type="button"
                data-testid="venue-record-delete"
                className={buttonClass}
                disabled={saving}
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
              {!readOnly &&
                PERMANENT_ID.test(event.eventId) &&
                venuesNamed(list?.venues ?? [], event.venue ?? '').map(({ record }) => (
                  <button
                    key={record.id}
                    type="button"
                    data-testid="venue-record-suggestion"
                    className={buttonClass}
                    disabled={busy}
                    onClick={() => void linkSuggested(event.eventId, record.id)}
                  >
                    Link to{' '}
                    {[record.public.name, record.public.address.city].filter(Boolean).join(' · ')}
                  </button>
                ))}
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
