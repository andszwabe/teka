import React, { useCallback, useEffect, useState } from 'react';
import { venuesNamed, type StoredVenue } from '../../shared/entities';
import { buttonClass, inputClass } from './record-fields';

export const PERMANENT_EVENT_ID =
  /^ev_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface VenueLinkFieldProps {
  /** Null while there is nothing saved to link yet. */
  eventId: string | null;
  /** What the event or exhibition calls its venue; used for suggestions only. */
  venueName: string;
  /** Said instead of the choice while there is no permanent id. */
  saveFirst: string;
}

const venueLine = ({ record }: StoredVenue): string =>
  [record.public.name, record.public.address.city].filter(Boolean).join(' · ');

/** Chooses the one venue record an event or exhibition belongs to. A choice is saved at once. */
export const VenueLinkField: React.FC<VenueLinkFieldProps> = ({
  eventId,
  venueName,
  saveFirst,
}) => {
  const [venues, setVenues] = useState<StoredVenue[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const available =
    typeof window !== 'undefined' &&
    typeof window.teka?.listVenueRecords === 'function' &&
    typeof window.teka?.setEventVenue === 'function';

  const reload = useCallback(async () => {
    if (!available) return;
    const reply = await window.teka.listVenueRecords();
    if (reply.ok) setVenues(reply.value.venues);
    else setMessage(reply.message);
  }, [available]);

  useEffect(() => {
    setMessage(null);
    void reload();
  }, [reload, eventId]);

  if (!available) return null;

  const permanent = eventId !== null && PERMANENT_EVENT_ID.test(eventId);
  const holders = permanent
    ? (venues?.filter((v) => v.record.private.eventIds.includes(eventId)) ?? [])
    : [];
  const linked = holders.length === 1 ? holders[0].record.id : '';
  const suggestions = permanent && holders.length === 0 ? venuesNamed(venues ?? [], venueName) : [];

  const link = async (venueId: string | null) => {
    if (!eventId) return;
    setBusy(true);
    setMessage(null);
    try {
      const reply = await window.teka.setEventVenue(eventId, venueId);
      await reload();
      if (!reply.ok) setMessage(reply.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="venue-link" className="flex flex-col gap-1 text-[11px]">
      <div className="text-[var(--text-muted)]">Venue record</div>
      {!permanent ? (
        <p className="m-0 text-[var(--text-muted)]">{saveFirst}</p>
      ) : venues?.length === 0 ? (
        <p className="m-0 text-[var(--text-muted)]">
          There are no venue records yet. Add one in Venues to link it here.
        </p>
      ) : (
        <select
          data-testid="venue-link-select"
          aria-label="Venue record"
          className={inputClass}
          disabled={busy || !venues}
          value={holders.length > 1 ? 'several' : linked}
          onChange={(e) => void link(e.target.value || null)}
        >
          {holders.length > 1 && (
            <option value="several" disabled>
              More than one venue
            </option>
          )}
          <option value="">Not linked</option>
          {venues?.map((venue) => (
            <option key={venue.record.id} value={venue.record.id}>
              {venueLine(venue)}
            </option>
          ))}
        </select>
      )}
      {holders.length > 1 && (
        <p className="m-0">
          This is linked to {holders.map(venueLine).join(' and ')}. Choose the one it belongs to.
        </p>
      )}
      {suggestions.map((venue) => (
        <div key={venue.record.id} className="flex flex-wrap items-center gap-2">
          <span>Same name: {venueLine(venue)}</span>
          <button
            type="button"
            data-testid="venue-link-suggestion"
            className={buttonClass}
            disabled={busy}
            onClick={() => void link(venue.record.id)}
          >
            Link
          </button>
        </div>
      ))}
      {message && (
        <p role="alert" className="m-0">
          {message}
        </p>
      )}
    </div>
  );
};
