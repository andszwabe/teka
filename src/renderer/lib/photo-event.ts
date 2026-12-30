/**
 * What a photo's event facts are, and what they become when the photo moves to another event.
 * A photo never edits these facts itself: they stay as its file has them, or come from the event it joins.
 */
import type { EventFields } from '../../shared/event-fields';
import { personNames } from '../../shared/person-names';
import type { DualLayerMetadata, EventKind, EventSummary } from '../../shared/types';

export interface PhotoEventFacts {
  eventKind: EventKind | null;
  openingDate: string;
  closingDate: string;
  venue: string;
  city: string;
  country: string;
  countryCode: string | null;
  curator: string[];
  exhibitionTextAuthor: string[];
}

export const NO_EVENT_FACTS: PhotoEventFacts = {
  eventKind: null,
  openingDate: '',
  closingDate: '',
  venue: '',
  city: '',
  country: '',
  countryCode: null,
  curator: [],
  exhibitionTextAuthor: [],
};

export function photoEventFacts(meta: DualLayerMetadata): PhotoEventFacts {
  return {
    eventKind: meta.eventKind ?? null,
    openingDate: meta.openingDate ?? '',
    closingDate: meta.closingDate ?? '',
    venue: meta.venue ?? '',
    city: meta.city ?? '',
    country: meta.country ?? '',
    countryCode: meta.countryCode ?? null,
    curator: personNames(meta.curator),
    exhibitionTextAuthor: personNames(meta.exhibitionTextAuthor),
  };
}

/** The facts of the event a photo joins. The country code only survives with the country it was for. */
export function joinedEventFacts(fields: EventFields, own: PhotoEventFacts): PhotoEventFacts {
  return {
    eventKind: fields.kind || null,
    openingDate: fields.openingDate,
    closingDate: fields.closingDate,
    venue: fields.venue,
    city: fields.city,
    country: fields.country,
    countryCode: fields.country === own.country ? own.countryCode : null,
    curator: fields.curators,
    exhibitionTextAuthor: fields.textAuthors,
  };
}

const nameOf = (value: string | null | undefined): string =>
  (value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().toLocaleLowerCase();

/** Of the events with one name, the one at this venue and year; else at this venue; else the first. */
function closestEvent(
  named: readonly EventSummary[],
  venue: string | null | undefined,
  year: string | null | undefined,
): EventSummary | null {
  const sameVenue = named.filter((event) => nameOf(event.venue) === nameOf(venue));
  return sameVenue.find((event) => event.year === (year ?? null)) ?? sameVenue[0] ?? named[0] ?? null;
}

/** The event a photo is in now, by its permanent id, or by name for an event that has none yet. */
export function findPhotoEvent(
  events: readonly EventSummary[],
  meta: DualLayerMetadata | null,
  stackYear: string | null,
): EventSummary | null {
  if (!meta) return null;
  const byId = events.find((event) => event.eventId === meta.eventId);
  if (byId) return byId;
  if (!nameOf(meta.eventTitle)) return null;
  const named = events.filter((event) => nameOf(event.title) === nameOf(meta.eventTitle));
  return closestEvent(named, meta.venue, meta.eventYear ?? stackYear);
}

export type PhotoEventMove =
  /** Still the same event, or still none. */
  | { kind: 'stay' }
  | { kind: 'join'; event: EventSummary }
  /** A name no event has yet. */
  | { kind: 'new' }
  | { kind: 'leave' };

export function resolvePhotoEventMove(input: {
  savedTitle: string;
  title: string;
  /** The event chosen from the list, which tells apart events that share a name. */
  pickedEventId: string;
  current: EventSummary | null;
  events: readonly EventSummary[];
  venue: string;
  year: string | null;
}): PhotoEventMove {
  const { savedTitle, title, pickedEventId, current, events } = input;
  const typed = nameOf(title);
  if (!typed) return nameOf(savedTitle) ? { kind: 'leave' } : { kind: 'stay' };
  const to = (event: EventSummary): PhotoEventMove =>
    event.eventId === current?.eventId ? { kind: 'stay' } : { kind: 'join', event };
  const picked = events.find((event) => event.eventId === pickedEventId);
  if (picked && nameOf(picked.title) === typed) return to(picked);
  if (typed === nameOf(savedTitle)) return { kind: 'stay' };
  const named = events.filter((event) => nameOf(event.title) === typed);
  const match = closestEvent(named, input.venue, input.year);
  return match ? to(match) : { kind: 'new' };
}

/** True when the move can be told without the list of events. */
export function keepsOrLeavesEvent(savedTitle: string, title: string, pickedEventId: string): boolean {
  return !nameOf(title) || (!pickedEventId && nameOf(title) === nameOf(savedTitle));
}

/** Puts the event facts a save must carry onto the metadata built from the photo form. */
export function withEventFacts(
  metadata: DualLayerMetadata,
  facts: PhotoEventFacts,
  joined?: { title: string; year: string | null; eventId: string },
): DualLayerMetadata {
  return {
    ...metadata,
    ...(joined
      ? { eventId: joined.eventId, eventTitle: joined.title, eventYear: joined.year || null }
      : {}),
    eventKind: facts.eventKind,
    openingDate: facts.openingDate || null,
    closingDate: facts.closingDate || null,
    venue: facts.venue || null,
    city: facts.city || null,
    country: facts.country || null,
    countryCode: facts.countryCode,
    curator: facts.curator.length > 0 ? facts.curator : null,
    ...(facts.exhibitionTextAuthor.length > 0
      ? { exhibitionTextAuthor: facts.exhibitionTextAuthor }
      : metadata.exhibitionTextAuthor !== undefined
        ? { exhibitionTextAuthor: null }
        : {}),
  };
}
