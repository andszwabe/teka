/**
 * Person records. Two people with one name are two records: nothing here looks a person up by name, and no
 * artwork is attached to one.
 */
import {
  emptyPersonDetails,
  type PersonDetails,
  type PersonRecord,
  type PersonRecordList,
  type StoredPerson,
} from '../../shared/entities';
import {
  createRecord,
  hasTexts,
  isListOf,
  isObject,
  isText,
  isTextList,
  listRecords,
  readUnchanged,
  replaceRecord,
  stored,
  tombstoneRecord,
  type Json,
  type RecordKind,
} from './record-file';
import { readVenues } from './venue-store';

function detailsReadable(value: Json): boolean {
  const pub = value.public;
  const priv = value.private;
  return (
    isObject(pub) &&
    hasTexts(pub, ['name', 'bio']) &&
    isTextList(pub.professions) &&
    isListOf(pub.links, ['label', 'url']) &&
    isObject(priv) &&
    isText(priv.notes) &&
    isListOf(priv.contacts, ['name', 'role', 'email', 'phone'])
  );
}

export const PERSON: RecordKind = {
  kind: 'person',
  prefix: 'per',
  noun: 'person',
  readable: detailsReadable,
  publicPart: (raw) => raw.public,
};

export function readPeople(vaultRoot: string): PersonRecordList {
  const { records, problems } = listRecords<PersonRecord>(
    vaultRoot,
    PERSON,
    (name) => name.startsWith('per_'),
    {
      unreadable: 'Your people records could not be read. Nothing was changed. Try again.',
      folder: 'records',
    },
  );
  records.sort((a, b) => a.record.public.name.localeCompare(b.record.public.name));
  return { people: records, problems };
}

/** The new details over the stored ones, so keys this build does not know stay. */
function merged(details: PersonDetails, existing: Json): Json {
  const blank = emptyPersonDetails();
  const pub: Json = {
    ...(isObject(existing.public) ? existing.public : blank.public),
    ...details?.public,
  };
  if (isText(pub.name)) pub.name = pub.name.trim();
  const priv: Json = {
    ...(isObject(existing.private) ? existing.private : blank.private),
    ...details?.private,
  };
  const next = { public: pub, private: priv };
  if (!detailsReadable(next)) {
    throw new Error('Some of the person’s details are not readable. Nothing was saved.');
  }
  if (!pub.name) throw new Error('Give the person a name. Nothing was saved.');
  return next;
}

export function createPerson(
  vaultRoot: string,
  originVaultId: string,
  details: PersonDetails,
): StoredPerson {
  return stored<PersonRecord>(
    createRecord(vaultRoot, PERSON, originVaultId, merged(details, {})),
  );
}

export function savePerson(
  vaultRoot: string,
  id: string,
  details: PersonDetails,
  token: string,
): StoredPerson {
  const current = readUnchanged(vaultRoot, PERSON, id, token);
  return stored<PersonRecord>(
    replaceRecord(vaultRoot, PERSON, current, merged(details, current.raw)),
  );
}

export function deletePerson(vaultRoot: string, id: string, token: string): void {
  const current = readUnchanged(vaultRoot, PERSON, id, token);
  const gallery = readVenues(vaultRoot).venues.find((venue) =>
    venue.record.representations?.some((entry) => entry.personId === id),
  );
  if (gallery) {
    throw new Error(
      `This person is listed as a represented artist of “${gallery.record.public.name}”, so nothing was deleted. Remove them from that list first.`,
    );
  }
  tombstoneRecord(vaultRoot, PERSON, current);
}
