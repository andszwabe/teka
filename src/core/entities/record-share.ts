/**
 * Portable venue and people records (F-028). The file is built field by field, so nothing private and no key
 * this version does not know can get into it. Importing replaces public details only.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  emptyPersonDetails,
  emptyVenueDetails,
  ENTITY_SCHEMA_VERSION,
  type PersonPublic,
  type Representation,
  type VenueLink,
  type VenuePublic,
} from '../../shared/entities';
import {
  RECORD_SHARE_FORMAT,
  RECORD_SHARE_MAX_BYTES,
  RECORD_SHARE_SCHEMA_VERSION,
  type RecordImportChange,
  type RecordImportChoices,
  type RecordImportItem,
  type RecordImportPreview,
  type RecordImportResult,
  type RecordImportStatus,
} from '../../shared/record-share';
import { writeJsonAtomic } from '../import-session/atomic-json';
import { isVaultId } from '../vault/vault-id';
import { PERSON } from './person-store';
import {
  hasTexts,
  isListOf,
  isObject,
  isRecordId,
  isText,
  isTextList,
  readRecord,
  writeRecord,
  type Json,
  type RawRecord,
  type RecordKind,
} from './record-file';
import { VENUE } from './venue-store';

const NOT_OURS =
  'TEKA could not read this file as shared venue and people records, so nothing was changed. Ask for it to be exported again.';
const TOO_LARGE =
  'This file is too large to be shared venue and people records, so nothing was changed. Check that you chose the right file.';
const NEWER =
  'This file was made by a newer TEKA, so nothing was changed. Update TEKA, then import it again.';
const MOVED_ON =
  'The file or your records changed after you looked at them, so nothing was imported. Open the file again.';

type SharedKind = 'venue' | 'person';

interface SharedRecord {
  schemaVersion: number;
  id: string;
  kind: SharedKind;
  revision: string;
  ancestors: string[];
  originVaultId: string;
  public: VenuePublic | PersonPublic;
  /** Venues only; public entries only. */
  representations?: Representation[];
}

const links = (value: VenueLink[]): VenueLink[] => value.map(({ label, url }) => ({ label, url }));

function venuePublic(p: VenuePublic): VenuePublic {
  const { street, postalCode, city, country } = p.address;
  return {
    type: p.type,
    name: p.name,
    otherNames: [...p.otherNames],
    address: { street, postalCode, city, country },
    email: p.email,
    phone: p.phone,
    hours: p.hours,
    links: links(p.links),
    description: p.description,
  };
}

const personPublic = (p: PersonPublic): PersonPublic => ({
  name: p.name,
  professions: [...p.professions],
  links: links(p.links),
  bio: p.bio,
});

const publicRepresentations = (value: unknown): Representation[] =>
  ((value ?? []) as Representation[])
    .filter((r) => r.public === true)
    .map(({ id, personId, from, to }) => ({ id, personId, from, to, public: true }));

/** What of a stored or shared record another vault may see. */
function shareable(kind: SharedKind, raw: Json): SharedRecord {
  return {
    schemaVersion: ENTITY_SCHEMA_VERSION,
    id: raw.id as string,
    kind,
    revision: raw.revision as string,
    ancestors: [...(raw.ancestors as string[])],
    originVaultId: raw.originVaultId as string,
    ...(kind === 'venue'
      ? {
          public: venuePublic(raw.public as VenuePublic),
          representations: publicRepresentations(raw.representations),
        }
      : { public: personPublic(raw.public as PersonPublic) }),
  };
}

const kindOf = (kind: SharedKind): RecordKind => (kind === 'venue' ? VENUE : PERSON);

/** Writes the venue and its public represented artists to `filePath`. */
export function exportVenue(vaultRoot: string, venueId: string, filePath: string): void {
  const read = (kind: SharedKind, id: string): SharedRecord => {
    const found = readRecord(vaultRoot, kindOf(kind), id);
    if (!found || found.deleted) {
      throw new Error(`That ${kind} could not be found, so nothing was exported.`);
    }
    if (found.readOnly) {
      throw new Error(
        `This ${kind} was saved by a newer TEKA, so nothing was exported. Update TEKA, then try again.`,
      );
    }
    return shareable(kind, found.raw);
  };
  const venue = read('venue', venueId);
  const people = [...new Set(venue.representations!.map((r) => r.personId))].map((id) =>
    read('person', id),
  );
  const payload = {
    format: RECORD_SHARE_FORMAT,
    schemaVersion: RECORD_SHARE_SCHEMA_VERSION,
    records: [venue, ...people],
  };
  if (Buffer.byteLength(JSON.stringify(payload, null, 2)) >= RECORD_SHARE_MAX_BYTES) {
    throw new Error('These records are too large to share in one file, so nothing was exported.');
  }
  writeJsonAtomic(filePath, payload, { createDir: false });
}

const isVersionId = (value: unknown): boolean =>
  isText(value) && value.length > 0 && value.length <= 100;

function isShared(value: unknown): value is Json {
  if (!isObject(value) || (value.kind !== 'venue' && value.kind !== 'person')) return false;
  const pub = value.public;
  if (
    !isText(value.id) ||
    !isRecordId(kindOf(value.kind).prefix, value.id) ||
    !isVersionId(value.revision) ||
    !Array.isArray(value.ancestors) ||
    !value.ancestors.every(isVersionId) ||
    !isText(value.originVaultId) ||
    !isVaultId(value.originVaultId) ||
    !isObject(pub) ||
    !isText(pub.name) ||
    !pub.name.trim() ||
    !isListOf(pub.links, ['label', 'url'])
  ) {
    return false;
  }
  if (value.kind === 'person') return isText(pub.bio) && isTextList(pub.professions);
  return (
    hasTexts(pub, ['type', 'email', 'phone', 'hours', 'description']) &&
    isTextList(pub.otherNames) &&
    hasTexts(pub.address, ['street', 'postalCode', 'city', 'country']) &&
    Array.isArray(value.representations) &&
    value.representations.every(
      (r) =>
        hasTexts(r, ['id', 'personId', 'from', 'to']) &&
        (r as Json).public === true &&
        isRecordId('rep', (r as Json).id as string),
    )
  );
}

/** One venue and exactly the people it names; anything else is refused whole. */
function readShared(filePath: string): { records: SharedRecord[]; bytes: Buffer } {
  let bytes: Buffer;
  let parsed: unknown;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new Error(NOT_OURS);
    if (stat.size > RECORD_SHARE_MAX_BYTES) throw new Error(TOO_LARGE);
    bytes = fs.readFileSync(filePath);
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    if (err instanceof Error && err.message === TOO_LARGE) throw err;
    throw new Error(NOT_OURS, { cause: err });
  }
  if (!isObject(parsed) || parsed.format !== RECORD_SHARE_FORMAT) throw new Error(NOT_OURS);
  if (typeof parsed.schemaVersion !== 'number') throw new Error(NOT_OURS);
  if (parsed.schemaVersion > RECORD_SHARE_SCHEMA_VERSION) throw new Error(NEWER);
  const list = parsed.records;
  if (!Array.isArray(list) || !list.every(isShared)) throw new Error(NOT_OURS);
  const records = list.map((raw) => shareable(raw.kind as SharedKind, raw));
  const venues = records.filter((r) => r.kind === 'venue');
  if (venues.length !== 1) throw new Error(NOT_OURS);
  const represented = venues[0].representations!;
  const people = records.filter((r) => r.kind === 'person').map((r) => r.id);
  const named = new Set(represented.map((r) => r.personId));
  if (
    new Set(represented.map((r) => r.id)).size !== represented.length ||
    new Set(people).size !== people.length ||
    people.length !== named.size ||
    !people.every((id) => named.has(id))
  ) {
    throw new Error(NOT_OURS);
  }
  return { records, bytes };
}

/** The same text for the same public content, whatever order keys and represented artists are in. */
const content = (record: SharedRecord): string =>
  JSON.stringify(
    [record.public, [...(record.representations ?? [])].sort((a, b) => a.id.localeCompare(b.id))],
    (_key, item) => (isObject(item) ? Object.fromEntries(Object.entries(item).sort()) : item),
  );

function statusOf(theirs: SharedRecord, local: RawRecord | null): RecordImportStatus {
  if (!local) return 'new';
  if (local.readOnly) return 'locked';
  if (local.deleted) return 'conflict';
  const mine = shareable(theirs.kind, local.raw);
  if (content(mine) === content(theirs) || mine.revision === theirs.revision) return 'same';
  if (theirs.ancestors.includes(mine.revision)) return 'update';
  if (mine.ancestors.includes(theirs.revision)) return 'older';
  return 'conflict';
}

const LABELS: ReadonlyArray<[string, string]> = [
  ['name', 'Name'],
  ['type', 'Type'],
  ['otherNames', 'Other names'],
  ['address', 'Address'],
  ['email', 'Email'],
  ['phone', 'Phone'],
  ['hours', 'Opening hours'],
  ['links', 'Links'],
  ['description', 'Description'],
  ['professions', 'Professions'],
  ['bio', 'Biography'],
];

function words(value: unknown): string {
  if (Array.isArray(value)) return value.map(words).filter(Boolean).join('; ');
  if (isObject(value)) return Object.values(value).map(words).filter(Boolean).join(', ');
  return isText(value) ? value : '';
}

function changesOf(
  theirs: SharedRecord,
  mine: SharedRecord,
  nameOf: (personId: string) => string,
): RecordImportChange[] {
  const before = mine.public as unknown as Json;
  const after = theirs.public as unknown as Json;
  const changes = LABELS.map(([key, label]) => ({
    label,
    mine: words(before[key]),
    theirs: words(after[key]),
  }));
  const artists = (list: Representation[] = []) =>
    list
      .map((r) =>
        [nameOf(r.personId), r.from && `from ${r.from}`, r.to && `to ${r.to}`]
          .filter(Boolean)
          .join(' '),
      )
      .sort()
      .join('; ');
  changes.push({
    label: 'Represented artists',
    mine: artists(mine.representations),
    theirs: artists(theirs.representations),
  });
  return changes.filter((change) => change.mine !== change.theirs);
}

interface Entry {
  theirs: SharedRecord;
  local: RawRecord | null;
  item: RecordImportItem;
}

/** Reads the file and every record it touches; any that cannot be read stops the whole import here. */
function plan(
  vaultRoot: string,
  filePath: string,
): { preview: RecordImportPreview; entries: Entry[] } {
  const { records, bytes } = readShared(filePath);
  const names = new Map(records.map((r) => [r.id, r.public.name]));
  const nameOf = (personId: string): string => {
    const shared = names.get(personId);
    if (shared) return shared;
    const local = readRecord(vaultRoot, PERSON, personId);
    return local && !local.deleted ? (local.raw.public as PersonPublic).name : 'Another person';
  };
  const entries = records.map((theirs): Entry => {
    const local = readRecord(vaultRoot, kindOf(theirs.kind), theirs.id);
    const status = statusOf(theirs, local);
    const changes =
      local && !local.deleted && (status === 'update' || status === 'conflict')
        ? changesOf(theirs, shareable(theirs.kind, local.raw), nameOf)
        : [];
    return {
      theirs,
      local,
      item: {
        id: theirs.id,
        kind: theirs.kind,
        name: theirs.public.name,
        status,
        deletedHere: Boolean(local?.deleted),
        changes,
      },
    };
  });
  const stamp = crypto.createHash('sha256').update(bytes);
  for (const { local } of entries) stamp.update(`\n${local?.token ?? ''}`);
  return { preview: { stamp: stamp.digest('hex'), items: entries.map((e) => e.item) }, entries };
}

/** What an import would do. Writes nothing. */
export function previewImport(vaultRoot: string, filePath: string): RecordImportPreview {
  return plan(vaultRoot, filePath).preview;
}

/** The stored record with their public details; private details and unknown keys stay. */
function adopted(theirs: SharedRecord, local: RawRecord | null): Json {
  const now = new Date().toISOString();
  const old: Json = local && !local.deleted ? local.raw : {};
  const blank = theirs.kind === 'venue' ? emptyVenueDetails() : emptyPersonDetails();
  const oldPublic = (old.public ?? {}) as Json;
  const pub: Json = { ...oldPublic, ...theirs.public };
  if (theirs.kind === 'venue') {
    pub.address = {
      ...(oldPublic.address as Json | undefined),
      ...(theirs.public as VenuePublic).address,
    };
  }
  const seen = local
    ? [...(local.raw.ancestors as string[]), local.raw.revision as string, ...theirs.ancestors]
    : theirs.ancestors;
  const next: Json = {
    ...old,
    schemaVersion: ENTITY_SCHEMA_VERSION,
    id: theirs.id,
    kind: theirs.kind,
    revision: theirs.revision,
    ancestors: [...new Set(seen)].filter((revision) => revision !== theirs.revision),
    originVaultId: local ? local.raw.originVaultId : theirs.originVaultId,
    createdAt: local ? local.raw.createdAt : now,
    updatedAt: now,
    public: pub,
    private: old.private ?? blank.private,
  };
  if (theirs.kind === 'venue') {
    const before = (old.representations ?? []) as Representation[];
    const byId = new Map(before.map((r) => [r.id, r]));
    const incoming = theirs.representations!.map((r) => ({ ...byId.get(r.id), ...r }));
    const ids = new Set(incoming.map((r) => r.id));
    const mineOnly = before.filter((r) => !r.public && !ids.has(r.id));
    const list = [...incoming, ...mineOnly];
    if (list.length > 0 || old.representations !== undefined) next.representations = list;
  }
  return next;
}

/**
 * Imports what `previewImport` showed. Running it again with the same file changes nothing. People are written
 * before the venue that names them.
 */
export function applyImport(
  vaultRoot: string,
  filePath: string,
  stamp: string,
  choices: RecordImportChoices,
): RecordImportResult {
  const { preview, entries } = plan(vaultRoot, filePath);
  if (preview.stamp !== stamp) throw new Error(MOVED_ON);
  const writes = entries.filter(
    ({ item }) =>
      item.status === 'new' ||
      item.status === 'update' ||
      (item.status === 'conflict' && choices[item.id] === 'theirs'),
  );
  const written = new Set(writes.map((w) => w.item.id));
  // A venue being written may not name somebody who stays deleted here.
  for (const { theirs, item } of writes) {
    if (theirs.kind !== 'venue') continue;
    const gone = entries.find(
      (e) =>
        e.item.kind === 'person' &&
        e.item.deletedHere &&
        !written.has(e.item.id) &&
        theirs.representations!.some((r) => r.personId === e.item.id),
    );
    if (gone) {
      throw new Error(
        `“${item.name}” lists ${gone.item.name}, whom you deleted here, so nothing was imported. Choose “Use theirs” for ${gone.item.name} as well.`,
      );
    }
  }
  writes.sort((a, b) => Number(a.item.kind === 'venue') - Number(b.item.kind === 'venue'));
  for (const { theirs, local } of writes) {
    writeRecord(vaultRoot, kindOf(theirs.kind), theirs.id, adopted(theirs, local));
  }
  const added = writes.filter((w) => w.item.status === 'new').length;
  return { added, updated: writes.length - added };
}
