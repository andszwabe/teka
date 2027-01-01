import crypto from 'node:crypto';
import {
  emptyVenueDetails,
  type Representation,
  type StoredVenue,
  type VenueDetails,
  type VenueRecord,
  type VenueRecordList,
} from '../../shared/entities';
import { isPermanentEventId } from '../db/entity-identity';
import {
  createRecord,
  hasTexts,
  isListOf,
  isObject,
  isRecordId,
  isText,
  isTextList,
  listRecords,
  readRecord,
  readUnchanged,
  replaceRecord,
  stored,
  tombstoneRecord,
  type Json,
  type RecordKind,
} from './record-file';

export { entitiesDir } from './record-file';

function detailsReadable(value: Json): boolean {
  const pub = value.public;
  const priv = value.private;
  return (
    isObject(pub) &&
    hasTexts(pub, ['type', 'name', 'email', 'phone', 'hours', 'description']) &&
    isTextList(pub.otherNames) &&
    hasTexts(pub.address, ['street', 'postalCode', 'city', 'country']) &&
    isListOf(pub.links, ['label', 'url']) &&
    isObject(priv) &&
    isText(priv.notes) &&
    isTextList(priv.eventIds) &&
    isListOf(priv.contacts, ['name', 'role', 'email', 'phone'])
  );
}

const representationsReadable = (value: unknown): boolean =>
  value === undefined ||
  (Array.isArray(value) &&
    value.every(
      (item) =>
        hasTexts(item, ['id', 'personId', 'from', 'to']) &&
        typeof (item as Json).public === 'boolean',
    ));

export const VENUE: RecordKind = {
  kind: 'venue',
  prefix: 'ven',
  noun: 'venue',
  readable: (raw) => detailsReadable(raw) && representationsReadable(raw.representations),
  publicPart: (raw) => ({
    public: raw.public,
    representations: ((raw.representations ?? []) as Representation[]).filter((r) => r.public),
  }),
};

/** Only whether a person's file is there; `person-store` reads the rest. */
const PERSON_FILE: RecordKind = {
  kind: 'person',
  prefix: 'per',
  noun: 'person',
  readable: () => true,
  publicPart: () => null,
};

export function readVenues(vaultRoot: string): VenueRecordList {
  const { records, problems } = listRecords<VenueRecord>(
    vaultRoot,
    VENUE,
    // Venues also answer for stray files; other records have their own prefix.
    (name) => name.startsWith('ven_') || !/^[a-z]+_/.test(name),
    {
      unreadable: 'Your venues could not be read. Nothing was changed. Try again.',
      folder: 'venues',
    },
  );
  records.sort((a, b) => a.record.public.name.localeCompare(b.record.public.name));
  return { venues: records, problems };
}

const trimmed = (value: unknown): unknown => (isText(value) ? value.trim() : value);

/** The new details over the stored ones, so keys this build does not know stay. */
function merged(details: VenueDetails, existing: Json): { public: Json; private: Json } {
  const blank = emptyVenueDetails();
  const oldPublic = isObject(existing.public) ? existing.public : { ...blank.public };
  const oldPrivate = isObject(existing.private) ? existing.private : { ...blank.private };
  const pub: Json = { ...oldPublic, ...details?.public };
  pub.name = trimmed(pub.name);
  if (isObject(pub.address)) {
    pub.address = {
      ...(isObject(oldPublic.address) ? oldPublic.address : {}),
      ...pub.address,
    };
  }
  const priv: Json = { ...oldPrivate, ...details?.private };
  if (Array.isArray(priv.eventIds)) priv.eventIds = [...new Set(priv.eventIds)];
  const next = { public: pub, private: priv };
  if (!detailsReadable(next)) {
    throw new Error('Some of the venue’s details are not readable. Nothing was saved.');
  }
  if (!pub.name) throw new Error('Give the venue a name. Nothing was saved.');
  const known = new Set(isTextList(oldPrivate.eventIds) ? (oldPrivate.eventIds as string[]) : []);
  if ((priv.eventIds as string[]).some((e) => !known.has(e) && !isPermanentEventId(e))) {
    throw new Error('One of those events cannot be linked yet. Nothing was saved.');
  }
  return next;
}

/** A year, a month or a day. */
function isDate(value: string): boolean {
  if (!/^\d{4}(-\d{2}(-\d{2})?)?$/.test(value)) return false;
  const [year, month = 1, day = 1] = value.split('-').map(Number);
  const date = new Date(Date.UTC(2000, month - 1, day));
  date.setUTCFullYear(year);
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * The represented artists as they are to be stored. Entries are matched by their own id, never by a name; a new
 * one gets a random id and is private unless it says otherwise. An entry left out is removed.
 */
function representationsOf(
  vaultRoot: string,
  type: unknown,
  next: readonly Representation[],
  old: readonly Representation[],
): Representation[] {
  const unreadable = 'One of the represented artists is not readable. Nothing was saved.';
  if (!Array.isArray(next)) throw new Error(unreadable);
  const byId = new Map(old.map((entry) => [entry.id, entry]));
  return next.map((entry) => {
    if (!isObject(entry as unknown)) throw new Error(unreadable);
    const before = byId.get(entry.id);
    byId.delete(entry.id);
    const from = String(trimmed(entry.from ?? ''));
    const to = String(trimmed(entry.to ?? ''));
    const result: Representation = {
      ...before,
      ...entry,
      id: before ? before.id : `rep_${crypto.randomUUID()}`,
      personId: before ? before.personId : String(entry.personId),
      from,
      to,
      public: entry.public === true,
    };
    if (!before) {
      if (type !== 'gallery') {
        throw new Error('Only a gallery can represent artists. Nothing was saved.');
      }
      const person = isRecordId('per', result.personId)
        ? readRecord(vaultRoot, PERSON_FILE, result.personId)
        : null;
      if (!person || person.deleted) {
        throw new Error('That person could not be found, so nothing was saved.');
      }
    }
    // What is already stored is left alone, even if this version would not write it.
    if (from === before?.from && to === before?.to) return result;
    if ((from && !isDate(from)) || (to && !isDate(to))) {
      throw new Error(
        'Write dates as a year, year-month or year-month-day, for example 1968-09. Nothing was saved.',
      );
    }
    const length = Math.min(from.length, to.length);
    if (from && to && to.slice(0, length) < from.slice(0, length)) {
      throw new Error('A representation cannot end before it starts. Nothing was saved.');
    }
    return result;
  });
}

const eventIdsOf = (raw: Json): string[] =>
  isObject(raw.private) && isTextList(raw.private.eventIds)
    ? (raw.private.eventIds as string[])
    : [];

/** An event is held at one venue: refuses a newly added one that another record already has. */
function assertNotHeldElsewhere(vaultRoot: string, next: Json, existing: Json): void {
  const known = new Set(eventIdsOf(existing));
  const added = eventIdsOf(next).filter((id) => !known.has(id));
  if (added.length === 0) return;
  const other = readVenues(vaultRoot).venues.find(
    ({ record }) =>
      record.id !== existing.id && added.some((id) => record.private.eventIds.includes(id)),
  );
  if (other) {
    throw new Error(
      `One of those events is already linked to “${other.record.public.name}”, so nothing was saved. Unlink it there first.`,
    );
  }
}

function parts(vaultRoot: string, details: VenueDetails, existing: Json): Json {
  const next: Json = merged(details, existing);
  assertNotHeldElsewhere(vaultRoot, next, existing);
  if (details?.representations === undefined) return next;
  const list = representationsOf(
    vaultRoot,
    (next.public as Json).type,
    details.representations,
    (existing.representations ?? []) as Representation[],
  );
  if (list.length > 0 || existing.representations !== undefined) next.representations = list;
  return next;
}

export function createVenue(
  vaultRoot: string,
  originVaultId: string,
  details: VenueDetails,
): StoredVenue {
  return stored<VenueRecord>(
    createRecord(vaultRoot, VENUE, originVaultId, parts(vaultRoot, details, {})),
  );
}

export function saveVenue(
  vaultRoot: string,
  id: string,
  details: VenueDetails,
  token: string,
): StoredVenue {
  const current = readUnchanged(vaultRoot, VENUE, id, token);
  return stored<VenueRecord>(
    replaceRecord(vaultRoot, VENUE, current, parts(vaultRoot, details, current.raw)),
  );
}

/**
 * Links an event or exhibition to one venue, or to none. The link is the event's permanent id in the venue's
 * record, and nothing else: no photo or exhibition file is written. Any other record holding it lets go, so an
 * event chosen twice (say on two synced computers) ends up in one place.
 */
export function linkEventVenue(vaultRoot: string, eventId: string, venueId: string | null): void {
  if (venueId !== null && !isPermanentEventId(eventId)) {
    throw new Error('Save the event’s details first, then link it. Nothing was changed.');
  }
  const { venues } = readVenues(vaultRoot);
  const target = venues.find((v) => v.record.id === venueId);
  if (venueId !== null && !target) {
    throw new Error('That venue could not be found, so nothing was changed.');
  }
  const holders = venues.filter(
    (v) => v !== target && v.record.private.eventIds.includes(eventId),
  );
  const joining = target && !target.record.private.eventIds.includes(eventId) ? target : null;
  // Every record is checked before the first one is written.
  const changes = [...holders, ...(joining ? [joining] : [])].map((v) => ({
    current: readUnchanged(vaultRoot, VENUE, v.record.id, v.token),
    eventIds:
      v === joining
        ? [...v.record.private.eventIds, eventId]
        : v.record.private.eventIds.filter((id) => id !== eventId),
  }));
  for (const { current, eventIds } of changes) {
    replaceRecord(vaultRoot, VENUE, current, {
      private: { ...(current.raw.private as Json), eventIds },
    });
  }
}

export function deleteVenue(vaultRoot: string, id: string, token: string): void {
  tombstoneRecord(vaultRoot, VENUE, readUnchanged(vaultRoot, VENUE, id, token));
}
