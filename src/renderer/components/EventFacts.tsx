import React from 'react';
import { formatIsoDate, type DateFormatPreference } from '../../shared/date-format';
import type { PhotoEventFacts } from '../lib/photo-event';
import { useDateFormat } from './DateField';
import { EVENT_KIND_OPTIONS } from './import/StepContext';

export interface EventFactsProps {
  /** Null when there is nothing to list, only the note. */
  facts: PhotoEventFacts | null;
  note: string | null;
  venueRequired?: boolean;
  onEditEvent?: () => void;
  dateFormat?: DateFormatPreference;
}

/** An event's details on one of its photos: quiet text, changed only on the event. */
export const EventFacts: React.FC<EventFactsProps> = ({
  facts,
  note,
  venueRequired = false,
  onEditEvent,
  dateFormat,
}) => {
  const format = useDateFormat(dateFormat);
  const date = (iso: string): string => formatIsoDate(iso, format) || iso;
  const rows: Array<[key: string, label: string, value: string]> = facts
    ? [
        [
          'kind',
          'Kind',
          EVENT_KIND_OPTIONS.find((option) => option.value === facts.eventKind)?.label ?? '',
        ],
        ['opening-date', 'Opening date', date(facts.openingDate)],
        ['closing-date', 'End date', date(facts.closingDate)],
        ['venue', 'Venue', facts.venue],
        ['place', 'Place', [facts.city, facts.country].filter(Boolean).join(', ')],
        ['curator', 'Curator', facts.curator.join(', ')],
        ['text-by', 'Text by', facts.exhibitionTextAuthor.join(', ')],
      ]
    : [];

  return (
    <div data-testid="details-event-facts" className="flex flex-col gap-1 text-[11px]">
      {rows.length > 0 && (
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {rows.map(([key, label, value]) => (
            <React.Fragment key={key}>
              <dt style={{ color: 'var(--text-muted)' }}>{label}</dt>
              <dd
                data-testid={`details-event-${key}`}
                className="m-0 break-words"
                style={{ color: value ? 'var(--text-primary)' : 'var(--text-muted)' }}
              >
                {value || (key === 'venue' && venueRequired ? 'Not set (needed)' : 'Not set')}
              </dd>
            </React.Fragment>
          ))}
        </dl>
      )}
      {note && (
        <p data-testid="details-event-note" className="m-0" style={{ color: 'var(--text-secondary)' }}>
          {note}
        </p>
      )}
      {onEditEvent && (
        <button
          type="button"
          data-testid="details-edit-event"
          onClick={onEditEvent}
          className="self-start p-0 border-0 bg-transparent underline cursor-pointer"
          style={{ color: 'var(--text-primary)' }}
        >
          Edit event
        </button>
      )}
    </div>
  );
};
